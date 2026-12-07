import React, { useEffect, useState } from "react";
import { supportsVoiceBooster } from "../audio/voiceBooster";

export default function VoiceBoosterControls({
  settings, onChange, session = null, inCall = false, busy = false,
  microphoneLabel = "", error = "", active = false, defaultsOnly = false, muted = false,
}) {
  const [levels, setLevels] = useState(null);
  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => {
    const updateVisibility = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", updateVisibility);
    return () => document.removeEventListener("visibilitychange", updateVisibility);
  }, []);
  useEffect(() => {
    setLevels(null);
    if (!session || !inCall || !visible) return;
    return session.subscribe(setLevels);
  }, [session, inCall, visible]);

  const supported = supportsVoiceBooster();
  const change = (next) => { void onChange(next); };
  const meter = (label, db) => (
    <label className="block text-sm text-gray-700">
      {label} {typeof db === "number" ? db.toFixed(1) + " dBFS" : "?"}
      <meter min="-100" max="0" value={db ?? -100} className="block w-full" />
    </label>
  );
  return (
    <section className="rounded-xl border border-gray-200 bg-gray-50 p-5 space-y-3" aria-label="Microphone voice booster">
      <h3 className="text-lg font-semibold text-gray-900">Microphone voice booster</h3>
      <label className="flex items-center gap-3 text-gray-800">
        <input type="checkbox" checked={defaultsOnly || !inCall ? settings.enabled : active}
          disabled={!supported || busy}
          onChange={(event) => change({ ...settings, enabled: event.target.checked })}
          className="h-5 w-5" />
        {defaultsOnly ? "Enable booster by default" : !inCall ? "Enable booster for next call" : active ? "Booster on" : "Enable booster"}
      </label>
      <label className="block text-sm font-medium text-gray-700">
        Microphone gain {settings.gain.toFixed(1)}?
        <input type="range" min="1" max="12" step="0.5" value={settings.gain}
          disabled={!supported || busy}
          onChange={(event) => change({ ...settings, gain: Number(event.target.value) })}
          className="block w-full mt-2" />
      </label>
      {microphoneLabel && <p className="text-sm text-gray-600">Selected microphone ? {microphoneLabel}</p>}
      {defaultsOnly ? (
        <p className="text-sm text-gray-600">Saves automatically. Adjust gain live on the call page. Higher gain also amplifies room noise.</p>
      ) : (
        <>
          <p className="text-sm text-gray-600">
            {inCall ? "Levels show the selected input and processed call audio." : "Saved settings apply when the next call connects."}
            {" "}Gain above 1? also raises background noise.
          </p>
          {inCall && <>
            {meter("Input level", levels?.inputDb)}
            {meter("Processed output level", muted ? -100 : levels?.outputDb)}
            {muted && <p className="text-sm text-gray-600">Call microphone muted.</p>}
            {!session && supported && <button type="button" disabled={busy}
              className="text-sm text-indigo-700 underline disabled:opacity-50"
              onClick={() => change({ ...settings, enabled: active })}>Start level meter</button>}
            {session && levels?.state && levels.state !== "running" && (
              <button type="button" disabled={busy} className="text-sm text-indigo-700 underline"
                onClick={() => change({ ...settings, enabled: active })}>Resume microphone processing</button>
            )}
            {levels?.peak >= 0.95 && <p className="text-sm text-amber-700">Output is near its maximum. Reduce gain if speech sounds distorted.</p>}
          </>}
        </>
      )}
      {!supported && <p className="text-sm text-gray-600">This browser does not support the voice booster. Ordinary calling is available.</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </section>
  );
}
