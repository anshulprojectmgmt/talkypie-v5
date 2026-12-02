import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

const MicrophoneContext = createContext();

export const useMicrophone = () => {
  const context = useContext(MicrophoneContext);
  if (!context) {
    throw new Error('useMicrophone must be used within a MicrophoneProvider');
  }
  return context;
};

export const MicrophoneProvider = ({ children }) => {
  const [stream, setStream] = useState(null);
  const streamRef = useRef(null);
  const selectedDeviceRef = useRef("");
  const requestRef = useRef(0);
  const capturePreferenceRef = useRef(null);

  const releaseMicrophone = useCallback(() => {
    requestRef.current++;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setStream(null);
  }, []);

  useEffect(() => () => {
    requestRef.current++;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const acquireMicrophone = useCallback(async (deviceId = selectedDeviceRef.current) => {
    const noiseSuppression = localStorage.getItem("talkypie_browser_noise_suppression") === "true";
    const active = streamRef.current;
    if (deviceId === selectedDeviceRef.current && capturePreferenceRef.current === noiseSuppression &&
        active?.getAudioTracks()[0]?.readyState === "live") return active;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone access requires a secure browser connection.");
    }

    const request = ++requestRef.current;
    const next = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        echoCancellation: true,
        noiseSuppression,
        autoGainControl: true,
        channelCount: { ideal: 1 },
      },
    });
    if (request !== requestRef.current) {
      next.getTracks().forEach((track) => track.stop());
      throw new DOMException("Microphone selection changed", "AbortError");
    }

    capturePreferenceRef.current = noiseSuppression;
    const track = next.getAudioTracks()[0];
    selectedDeviceRef.current = deviceId || track.getSettings().deviceId || "";
    track.addEventListener("ended", () => {
      if (streamRef.current === next) releaseMicrophone();
    }, { once: true });
    streamRef.current = next;
    setStream(next);
    active?.getTracks().forEach((oldTrack) => oldTrack.stop());
    return next;
  }, [releaseMicrophone]);

  const value = { stream, acquireMicrophone, releaseMicrophone };

  return (
    <MicrophoneContext.Provider value={value}>
      {children}
    </MicrophoneContext.Provider>
  );
};