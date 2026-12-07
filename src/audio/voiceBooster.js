const ENABLED_KEY = "talkypie_voice_booster_enabled";
const GAIN_KEY = "talkypie_voice_booster_gain";

export function normalizeBoostGain(value) {
  if (value === null || value === undefined || value === "") return 2;
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? Math.max(1, Math.min(12, Math.round(parsed * 2) / 2))
    : 2;
}

export function readBoosterSettings() {
  try {
    return {
      enabled: localStorage.getItem(ENABLED_KEY) === "true",
      gain: normalizeBoostGain(localStorage.getItem(GAIN_KEY)),
    };
  } catch {
    return { enabled: false, gain: 2 };
  }
}

export function saveBoosterSettings(settings) {
  const normalized = { enabled: Boolean(settings.enabled), gain: normalizeBoostGain(settings.gain) };
  try {
    localStorage.setItem(ENABLED_KEY, String(normalized.enabled));
    localStorage.setItem(GAIN_KEY, String(normalized.gain));
  } catch {
    // The current call can still use the controls if browser storage is disabled.
  }
  return normalized;
}

export function supportsVoiceBooster() {
  return Boolean(window.AudioContext || window.webkitAudioContext);
}

// Owns its cloned input and generated output. Never stops the caller's track.
export function createVoiceBooster(inputTrack, settings = readBoosterSettings()) {
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) throw new Error("Voice boosting is unavailable in this browser.");
  if (inputTrack?.readyState !== "live") throw new Error("The selected microphone is unavailable.");

  const context = new Context();
  let sourceTrack;
  let outputTrack;
  let nodes = [];
  let disposed = false;
  let timer;
  const listeners = new Set();
  let enabled = Boolean(settings.enabled);
  let gain = normalizeBoostGain(settings.gain);
  try {
    sourceTrack = inputTrack.clone();
    // Call mute belongs to the published output. A clone made while muted must
    // still supply samples when the user later unmutes that output.
    sourceTrack.enabled = true;
    const source = context.createMediaStreamSource(new MediaStream([sourceTrack]));
    const inputMeter = context.createAnalyser();
    const amplifier = context.createGain();
    const compressor = context.createDynamicsCompressor();
    const dry = context.createGain();
    const wet = context.createGain();
    const outputMeter = context.createAnalyser();
    const destination = context.createMediaStreamDestination();
    outputTrack = destination.stream.getAudioTracks()[0];
    nodes = [source, inputMeter, amplifier, compressor, dry, wet, outputMeter, destination];
    inputMeter.fftSize = outputMeter.fftSize = 1024;
    compressor.threshold.value = -6;
    compressor.knee.value = 0;
    compressor.ratio.value = 20;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.1;
    amplifier.gain.value = gain;
    dry.gain.value = enabled ? 0 : 1;
    wet.gain.value = enabled ? 1 : 0;
    source.connect(inputMeter);
    inputMeter.connect(dry).connect(outputMeter);
    inputMeter.connect(amplifier).connect(compressor).connect(wet).connect(outputMeter);
    outputMeter.connect(destination);
    const inputSamples = new Float32Array(inputMeter.fftSize);
    const outputSamples = new Float32Array(outputMeter.fftSize);
    const measure = (analyser, samples) => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      let peak = 0;
      for (const sample of samples) {
        sum += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
      }
      const rms = Math.sqrt(sum / samples.length);
      return { db: rms ? Math.max(-100, 20 * Math.log10(rms)) : -100, peak };
    };
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      listeners.clear();
      sourceTrack.removeEventListener("ended", dispose);
      sourceTrack.stop();
      outputTrack.stop();
      nodes.forEach((node) => node.disconnect());
      if (context.state !== "closed") void context.close().catch(() => {});
    };
    sourceTrack.addEventListener("ended", dispose, { once: true });

    return {
      inputTrack,
      outputTrack,
      get state() { return disposed ? "closed" : context.state; },
      async resume() {
        if (disposed) throw new Error("The voice booster has been closed.");
        let timeout;
        try {
          await Promise.race([
            context.resume(),
            new Promise((_, reject) => {
              timeout = setTimeout(() => reject(new Error("Tap Enable booster to allow microphone processing.")), 1500);
            }),
          ]);
          if (disposed || context.state !== "running") throw new Error("Tap Enable booster to allow microphone processing.");
        } finally { clearTimeout(timeout); }
      },
      setSettings(next) {
        if (disposed) throw new Error("The voice booster has been closed.");
        enabled = Boolean(next.enabled);
        gain = normalizeBoostGain(next.gain);
        const smooth = (parameter, value) => {
          parameter.cancelScheduledValues(context.currentTime);
          parameter.setValueAtTime(parameter.value, context.currentTime);
          parameter.linearRampToValueAtTime(value, context.currentTime + 0.03);
        };
        smooth(amplifier.gain, gain);
        smooth(dry.gain, enabled ? 0 : 1);
        smooth(wet.gain, enabled ? 1 : 0);
      },
      subscribe(listener) {
        if (disposed) return () => {};
        listeners.add(listener);
        if (!timer) timer = setInterval(() => {
          if (context.state !== "running") {
            listeners.forEach((notify) => notify({ state: context.state }));
            return;
          }
          const input = measure(inputMeter, inputSamples);
          const output = measure(outputMeter, outputSamples);
          listeners.forEach((notify) => notify({
            state: context.state, inputDb: input.db, outputDb: output.db,
            peak: output.peak, reduction: compressor.reduction,
          }));
        }, 100);
        return () => {
          listeners.delete(listener);
          if (!listeners.size) { clearInterval(timer); timer = undefined; }
        };
      },
      dispose,
    };
  } catch (error) {
    sourceTrack?.stop();
    outputTrack?.stop();
    nodes.forEach((node) => node.disconnect());
    void context.close().catch(() => {});
    throw error;
  }
}
