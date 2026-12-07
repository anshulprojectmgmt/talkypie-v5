import React, { useCallback, useEffect, useState, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { usePorcupine } from "@picovoice/porcupine-react";
import Vapi from "@vapi-ai/web";
import Daily from "@daily-co/daily-js";
import { WebVoiceProcessor } from "@picovoice/web-voice-processor";
import {
  FiPhoneCall,
  FiPhoneOff,
  FiLoader,
  FiMic,
  FiMicOff,
} from "react-icons/fi";
import {
  FaRobot,
  FaExclamationTriangle,
  FaCheckCircle,
  FaVolumeUp,
  FaWifi,
} from "react-icons/fa";
import { MdWifiOff } from "react-icons/md";
import { useESP32 } from "./contexts/ESP32Context";
import { useMicrophone } from "./contexts/MicrophoneContext";
import { apiRequest, isUnauthorizedError } from "./config/api";
import { useAuth } from "./contexts/AuthContext";

import VoiceBoosterControls from "./components/VoiceBoosterControls";
import { createVoiceBooster, readBoosterSettings, saveBoosterSettings } from "./audio/voiceBooster";

const VoiceWidget = () => {
  // Microphone context
  const { stream, acquireMicrophone, releaseMicrophone } = useMicrophone();

  // Microphone mute state
  const [isMicMuted, setIsMicMuted] = useState(false);

  const toggleMicrophone = () => {
    if (boosterBusyRef.current) return;
    if (
      vapiRef.current &&
      typeof vapiRef.current.setMuted === "function"
    ) {
      vapiRef.current.setMuted(!isMicMuted);
      setIsMicMuted((prev) => !prev);
      console.log(
        !isMicMuted ? "Microphone muted (Vapi)" : "Microphone unmuted (Vapi)",
      );
    } else {
      console.warn(
        "Vapi instance not available, falling back to global mic mute.",
      );
    }
  };

  const location = useLocation();
  const navigate = useNavigate();
  const { logout } = useAuth();
  const queryParams = new URLSearchParams(location.search);
  const {
    espCharacteristic,
    isConnected,
    connectionLost,
    acknowledgeConnectionLoss,
  } = useESP32();

  const vapiRef = useRef(null);
  const callTrackRef = useRef(null);
  const boosterRef = useRef(null);
  const boosterAttachedRef = useRef(false);
  const boosterBusyRef = useRef(false);
  const [boosterSettings, setBoosterSettings] = useState(readBoosterSettings);
  const [boosterSession, setBoosterSession] = useState(null);
  const [boosterActive, setBoosterActive] = useState(false);
  const [boosterBusy, setBoosterBusy] = useState(false);
  const [boosterError, setBoosterError] = useState("");

  const disposeCallBooster = useCallback(() => {
    boosterRef.current?.dispose();
    boosterRef.current = null;
    boosterAttachedRef.current = false;
    if (mountedRef.current) {
      setBoosterSession(null);
      setBoosterActive(false);
    }
  }, []);

  const changeBooster = async (next) => {
    if (boosterBusyRef.current) return;
    const client = vapiRef.current;
    if (!isAssistantOnRef.current || !client) {
      setBoosterSettings(saveBoosterSettings(next));
      return;
    }
    boosterBusyRef.current = true;
    setBoosterBusy(true);
    setBoosterError("");
    const rawTrack = callTrackRef.current;
    let session = boosterRef.current;
    const wasAttached = boosterAttachedRef.current;
    const previousTrack = wasAttached ? session?.outputTrack : rawTrack;
    const wasMuted = client.isMuted();
    try {
      if (!session || session.state === "closed") {
        session = createVoiceBooster(rawTrack, next);
        boosterRef.current = session;
      }
      // Resume is requested directly from the control click on mobile.
      await session.resume();
      if (!mountedRef.current || vapiRef.current !== client) {
        session.dispose();
        return;
      }
      session.setSettings(next);
      if (next.enabled && !wasAttached) {
        try {
          await client.setInputDevicesAsync({ audioSource: session.outputTrack });
          if (vapiRef.current !== client) { session.dispose(); return; }
          client.setMuted(wasMuted);
          boosterAttachedRef.current = true;
        } catch (switchError) {
          if (vapiRef.current !== client) { session.dispose(); return; }
          try {
            await client.setInputDevicesAsync({ audioSource: previousTrack });
            client.setMuted(wasMuted);
          } catch {
            detachVapiEventHandlers();
            vapiRef.current = null;
            await client.stop().catch(() => {});
            disposeCallBooster();
            rawTrack?.stop();
            callTrackRef.current = null;
            isAssistantOnRef.current = false;
            setIsAssistantOn(false);
            setWakeWordDetected(false);
            setMediaDetect(false);
            setErrorMessage("The microphone could not be restored. Tap Connect to reconnect.");
          }
          throw switchError;
        }
      }
      if (vapiRef.current !== client) { session.dispose(); return; }
      setBoosterSession(session);
      setBoosterActive(Boolean(next.enabled && boosterAttachedRef.current));
      setBoosterSettings(saveBoosterSettings(next));
    } catch (error) {
      if (!wasAttached) {
        session?.dispose();
        if (boosterRef.current === session) {
          boosterRef.current = null;
          setBoosterSession(null);
        }
      }
      if (mountedRef.current && (vapiRef.current === client || !vapiRef.current)) {
        setBoosterError(error?.message || "Voice boosting could not be enabled. Try again.");
      }
    } finally {
      boosterBusyRef.current = false;
      if (mountedRef.current) setBoosterBusy(false);
    }
  };
  const connectingRef = useRef(false);
  const mountedRef = useRef(false);
  const wakeProcessorRef = useRef(Promise.resolve());
  const errorAudioIntervalRef = useRef(null);

  // Ref for the intro audio loop to ensure we can clear it reliably
  const introAudioIntervalRef = useRef(null);
  const currentIntroAudioRef = useRef(null);

  const [isAssistantOn, setIsAssistantOn] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [childName, setChildName] = useState(
    queryParams.get("childName") || "",
  );
  const [interests, setInterests] = useState(
    queryParams.get("interests") || "",
  );
  const [age, setAge] = useState(queryParams.get("age") || "");
  const [gender, setGender] = useState(queryParams.get("gender") || "");
  const [currentLearning, setCurrentLearning] = useState(
    queryParams.get("currentLearning") || "",
  );
  const [prompt, setPrompt] = useState(queryParams.get("prompt") || "");
  const [porcupineKey, setPorcupineKey] = useState(
    queryParams.get("porcupineKey") || "",
  );
  const [toyName, setToyName] = useState(
    queryParams.get("toyName") || "Talkypie",
  );
  const [isFormSubmitted, setIsFormSubmitted] = useState(
    queryParams.get("isFormSubmitted") === "true",
  );
  const customTranscript = queryParams.get("customTranscript") === "true";

  const [wakeWordDetected, setWakeWordDetected] = useState(false);
  const [assistantId, setAssistantId] = useState(null);
  const [mediaDetection, setMediaDetect] = useState(false);

  // Assistant creation states
  const [assistantStatus, setAssistantStatus] = useState("pending"); // pending, created, failed
  const [isCreatingAssistant, setIsCreatingAssistant] = useState(false);
  const [assistantError, setAssistantError] = useState("");
  const [finalPrompt, setFinalPrompt] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [showConversation, setShowConversation] = useState(
    () => localStorage.getItem("talkypie_show_conversation") === "true"
  );
  const conversationEnabledRef = useRef(showConversation);
  const [conversation, setConversation] = useState([]);
  const conversationBoxRef = useRef(null);

  useEffect(() => {
    const syncConversationSetting = () => {
      const enabled = localStorage.getItem("talkypie_show_conversation") === "true";
      conversationEnabledRef.current = enabled;
      setShowConversation(enabled);
      if (!enabled) setConversation([]);
    };
    window.addEventListener("storage", syncConversationSetting);
    window.addEventListener("focus", syncConversationSetting);
    window.addEventListener("talkypie-conversation-setting", syncConversationSetting);
    return () => {
      window.removeEventListener("storage", syncConversationSetting);
      window.removeEventListener("focus", syncConversationSetting);
      window.removeEventListener("talkypie-conversation-setting", syncConversationSetting);
    };
  }, []);

  useEffect(() => {
    const box = conversationBoxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [conversation, showConversation]);

  const isAssistantOnRef = useRef(isAssistantOn);
  const inactivityTimeoutRef = useRef(null);
  const wakeUpIntervalRef = useRef(null);
  const wakeUpAudioRef = useRef(null);
  const deepgramSocketRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const vapiEventHandlersRef = useRef(null);

  const DEEPGRAM_API_KEY = "2434d902a6a617075faae7044e92fca628228f9a";

  const vapiPrivateKey =
    queryParams.get("vapiKey") || localStorage.getItem("vapiKey");
  const vapiPublicKey =
    queryParams.get("vapiPublicKey") ||
    localStorage.getItem("vapiPublicKey") ||
    "b693f553-7e24-437d-8230-f2517f82b582";
  // "1f568b16-001f-4f1c-8f34-02a4aa1ea376";

  const {
    keywordDetection,
    isLoaded,
    isListening,
    error,
    init,
    start,
    stop,
  } = usePorcupine();

  const porcupineKeyword = {
    publicPath: "assets/Hi-coco_en_wasm_v3_0_0.ppn",
    label: "Hello coco",
  };

  const porcupineModel = {
    publicPath: "assets/porcupine_params.pv",
  };

  useEffect(() => {
    console.log("isAssistantOn changed:", isAssistantOn);
    isAssistantOnRef.current = isAssistantOn;
  }, [isAssistantOn]);

  // Setup ESP32 characteristic
  useEffect(() => {
    if (espCharacteristic) {
      console.log("ESP32 characteristic available, setting up event listener");

      const handleCharacteristicValueChanged = async (event) => {
        const value = new TextDecoder().decode(event.target.value);
        console.log("Received from ESP:", value);

        if (value === "SUPPORT") {
          console.log("Hardware button pressed");

          if (!assistantId) {
            console.log("Assistant not created. Creating...");
            await createAssistant();
          } else {
            // Only toggle if we aren't already toggling
            toggleAssistant();
          }
        }
      };

      espCharacteristic
        .startNotifications()
        .then(() => {
          espCharacteristic.addEventListener(
            "characteristicvaluechanged",
            handleCharacteristicValueChanged,
          );
          console.log("ESP32 characteristic event listener added");
        })
        .catch((err) => {
          console.error("Failed to start ESP32 notifications:", err);
        });

      return () => {
        if (espCharacteristic) {
          espCharacteristic.removeEventListener(
            "characteristicvaluechanged",
            handleCharacteristicValueChanged,
          );
          console.log("ESP32 characteristic event listener removed");
        }
      };
    }
  }, [espCharacteristic, assistantId]); // Added assistantId dependency

  // Error Audio Helpers
  const playErrorAudio = (errorMessage) => {
    if ("speechSynthesis" in window) {
      const utterance = new SpeechSynthesisUtterance(errorMessage);
      utterance.rate = 0.8;
      utterance.pitch = 1;
      utterance.volume = 0.8;
      speechSynthesis.speak(utterance);
    }
  };

  const startErrorAudioInterval = (errorMessage) => {
    if (errorAudioIntervalRef.current) {
      clearInterval(errorAudioIntervalRef.current);
    }
    playErrorAudio(errorMessage);
    errorAudioIntervalRef.current = setInterval(() => {
      playErrorAudio(errorMessage);
    }, 10000);
  };

  const stopErrorAudioInterval = () => {
    if (errorAudioIntervalRef.current) {
      clearInterval(errorAudioIntervalRef.current);
      errorAudioIntervalRef.current = null;
    }
    if ("speechSynthesis" in window) {
      speechSynthesis.cancel();
    }
  };

  // Helper to reliably stop intro audio
  const stopIntroAudio = () => {
    console.log("🛑 Stopping intro audio loop");
    if (introAudioIntervalRef.current) {
      clearInterval(introAudioIntervalRef.current);
      introAudioIntervalRef.current = null;
    }
    if (currentIntroAudioRef.current) {
      currentIntroAudioRef.current.pause();
      currentIntroAudioRef.current.currentTime = 0;
      currentIntroAudioRef.current = null;
    }
  };

  // Create assistant
  const createAssistant = async () => {
    if (!childName) {
      console.log("Missing required parameters");
      setAssistantStatus("failed");
      const errorMsg = "Missing required information for assistant creation.";
      setAssistantError(errorMsg);
      startErrorAudioInterval(errorMsg);
      return;
    }

    try {
      setIsCreatingAssistant(true);
      setAssistantError("");
      stopErrorAudioInterval();

      let customPrompt = ``;
      if (interests) {
        customPrompt += `Child's Interests & Preferences: ${interests}\n`;
      }
      if (currentLearning) {
        customPrompt += `Current Learning in School: ${currentLearning}\n`;
      }

      const response = await apiRequest("/vapi/create-assistant", {
        method: "POST",
        body: {
          childName,
          age,
          gender,
          customPrompt,
          vapiKey: vapiPrivateKey,
          prompt,
          toyName,
          customTranscript,
          interests,
          currentLearning,
        },
      });

      console.log("Assistant created:", response);
      const newAssistantId = response.assistantId;
      const receivedFinalPrompt = response.finalPrompt;

      setAssistantId(newAssistantId);
      setFinalPrompt(receivedFinalPrompt || "");
      setAssistantStatus("created");
      setIsLoading(true);
    } catch (error) {
      console.error("Failed to create assistant:", error);
      setAssistantStatus("failed");

      let errorMsg = "";
      if (isUnauthorizedError(error)) {
        errorMsg = "Your login session expired. Please login again.";
        logout();
        navigate("/login", {
          replace: true,
          state: { from: `/vapi${location.search}` },
        });
      } else if (
        error?.status === 402 ||
        error?.message?.toLowerCase().includes("credits")
      ) {
        errorMsg =
          "VAPI credits exhausted. Please check your VAPI account and add more credits.";
      } else if (error?.status === 401) {
        errorMsg =
          "Invalid VAPI private key. Please check your VAPI private key and try again.";
      } else {
        errorMsg =
          "Failed to create AI assistant. Please check your VAPI private key and try again.";
      }

      setAssistantError(errorMsg);
      startErrorAudioInterval(errorMsg);
    } finally {
      setIsCreatingAssistant(false);
    }
  };

  // Start assistant when created
  useEffect(() => {
    if (assistantId && assistantStatus === "created") {
      toggleAssistant();
    }
  }, [assistantId, assistantStatus]);

  // Auto-create assistant
  useEffect(() => {
    if (isFormSubmitted && childName && assistantStatus === "pending") {
      createAssistant();
    }
  }, [isFormSubmitted, childName, vapiPrivateKey]);

  // Cleanup on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopErrorAudioInterval();
      stopIntroAudio();
      detachVapiEventHandlers();
      const client = vapiRef.current;
      vapiRef.current = null;
      client?.stop().catch(() => {});
      disposeCallBooster();
      callTrackRef.current?.stop();
      releaseMicrophone();
    };
  }, [releaseMicrophone, disposeCallBooster]);

  const sendBlinkCommand = async () => {
    try {
      if (!espCharacteristic) return;
      const encoder = new TextEncoder();
      await espCharacteristic.writeValue(encoder.encode("BLINK"));
    } catch (error) {
      console.error("Failed to send blink command:", error);
    }
  };

  const sendOnCommand = async () => {
    try {
      if (!espCharacteristic) return;
      const encoder = new TextEncoder();
      await espCharacteristic.writeValue(encoder.encode("ON"));
    } catch (error) {
      console.error("Failed to send on command:", error);
    }
  };

  const sendOffCommand = async () => {
    try {
      if (!espCharacteristic) return;
      const encoder = new TextEncoder();
      await espCharacteristic.writeValue(encoder.encode("STOP"));
    } catch (error) {
      console.error("Failed to send off command:", error);
    }
  };

  const removeVapiListener = (eventName, handler) => {
    if (!vapiRef.current || typeof handler !== "function") return;

    try {
      if (typeof vapiRef.current.removeListener === "function") {
        vapiRef.current.removeListener(eventName, handler);
        return;
      }

      if (typeof vapiRef.current.off === "function") {
        vapiRef.current.off(eventName, handler);
      }
    } catch (e) {
      console.warn(`Failed to remove Vapi listener for ${eventName}:`, e);
    }
  };

  const detachVapiEventHandlers = () => {
    const handlers = vapiEventHandlersRef.current;
    if (!handlers) return;

    Object.entries(handlers).forEach(([eventName, handler]) => {
      removeVapiListener(eventName, handler);
    });
    vapiEventHandlersRef.current = null;
  };

  const idleMicrophone = isFormSubmitted && assistantStatus === "created" &&
    stream?.active && !isAssistantOn && !isLoading &&
    !mediaDetection && !wakeWordDetected;

  useEffect(() => {
    if (!idleMicrophone) return;
    let cancelled = false;
    const deviceId = stream.getAudioTracks()[0]?.getSettings().deviceId;
    // Serialize subscriptions so a quick reconnect cannot stop the new listener.
    const run = wakeProcessorRef.current.then(async () => {
      if (cancelled) return;
      WebVoiceProcessor.setOptions({ deviceId });
      await init(porcupineKey, porcupineKeyword, porcupineModel);
      if (!cancelled) await start();
    });
    wakeProcessorRef.current = run.catch((err) => console.error("Wake word setup failed:", err));
    return () => {
      cancelled = true;
      wakeProcessorRef.current = wakeProcessorRef.current.then(async () => {
        if (mountedRef.current) await stop();
      }).catch((err) => console.error("Wake word cleanup failed:", err));
    };
  }, [init, start, stop, idleMicrophone, stream, porcupineKey]);

  // Deepgram + Wake Audio
  useEffect(() => {
    if (!idleMicrophone) return;
    let cancelled = false;

    const audio = new Audio("/wake up.mp3");
    audio.loop = false;

    const playAudio = () => {
      if (!audio.paused) return;
      console.log("🔊 Replaying wake up.mp3...");
      audio.currentTime = 0;
      audio.play().catch((e) => console.warn("Audio play failed:", e));
      wakeUpAudioRef.current = audio;
    };

    audio.play().catch((e) => console.warn("Initial play failed:", e));
    wakeUpAudioRef.current = audio;

    const intervalId = setInterval(() => {
      if (!wakeWordDetected && !isAssistantOnRef.current) {
        playAudio();
      }
    }, 10000);

    const initializeDeepgram = async () => {
      try {
        const socket = new WebSocket(
          "wss://api.deepgram.com/v1/listen?punctuate=true&language=en",
          ["token", DEEPGRAM_API_KEY],
        );
        deepgramSocketRef.current = socket;

        socket.onopen = async () => {
          try {
            if (cancelled || !stream.active) return;
            const recorder = new MediaRecorder(stream, MediaRecorder.isTypeSupported("audio/webm")
              ? { mimeType: "audio/webm" }
              : undefined);
            mediaRecorderRef.current = recorder;

            recorder.ondataavailable = (e) =>
              e.data.size > 0 && socket.readyState === 1 && socket.send(e.data);
            recorder.start(250);
            console.log("🎙 Deepgram listening...");
          } catch (err) {
            console.error("Mic error:", err);
            setErrorMessage("Microphone error: " + err.message);
          }
        };

        socket.onmessage = ({ data }) => {
          if (cancelled || isAssistantOnRef.current) return;

          const transcript =
            JSON.parse(
              data,
            )?.channel?.alternatives?.[0]?.transcript?.toLowerCase();
          const triggers = [
            "help me",
            "hi eva",
            "eva",
            "hello eva",
            "hey eva",
            "hello",
            "hi coco",
            "coco",
            "hello coco",
          ];
          if (transcript && triggers.some((w) => transcript.includes(w))) {
            console.log("🟢 Wake word:", transcript);
            setWakeWordDetected(true);
            // socket.close(); // let trigger logic handle close via cleanup
            // mediaRecorderRef.current?.stop();
          }
        };

        socket.onerror = (e) => setErrorMessage("Deepgram error.");
        socket.onclose = () => console.log("🔌 Deepgram closed");
      } catch (e) {
        console.error("Deepgram init failed:", e);
      }
    };

    initializeDeepgram();

    return () => {
      console.log("🧹 Cleanup Deepgram + Audio");
      cancelled = true;
      audio.pause?.();
      clearInterval(intervalId);

      deepgramSocketRef.current?.close?.();
      if (
        mediaRecorderRef.current?.state &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        mediaRecorderRef.current.stop();
      }
    };
  }, [idleMicrophone, stream]);

  useEffect(() => {
    if (keywordDetection) {
      console.log("Wake word detected:", keywordDetection.label);
      setWakeWordDetected(true);
    }
  }, [keywordDetection]);

  // The Fixed Intro Audio Function
  const introAudio = async () => {
    console.log("Starting intro audio... before connecting tovapi");

    // Clear any existing intro audio loop first
    stopIntroAudio();

    if (wakeUpAudioRef.current) {
      wakeUpAudioRef.current.pause();
      console.log("Paused wake-up audio before starting intro audio.");
      wakeUpAudioRef.current.currentTime = 0;
    }

    const audio = new Audio("/connect.mp3");
    currentIntroAudioRef.current = audio; // Track this audio
    try {
      await audio.play();
    } catch {
      // A browser may block the optional cue during automatic startup.
      return;
    }
    if (!mountedRef.current || currentIntroAudioRef.current !== audio) return;

    await sendBlinkCommand();
    if (!mountedRef.current || currentIntroAudioRef.current !== audio) return;

    // Loop the intro audio every 5 seconds until speech starts
    // Storing ID in Ref so we can clear it reliably
    introAudioIntervalRef.current = setInterval(() => {
      const repeatedAudio = new Audio("/connect.mp3");
      currentIntroAudioRef.current = repeatedAudio;
      repeatedAudio
        .play()
        .catch((e) => console.log("Intro loop play error", e));
      console.log("Playing intro audio loop...");
    }, 5000);
  };

  // Start listener for wake word
  useEffect(() => {
    if (
      (mediaDetection || wakeWordDetected) &&
      isFormSubmitted &&
      assistantStatus === "created"
    ) {
      if (isAssistantOnRef.current) {
        console.log("Assistant is already on, no need to start again.");
        return;
      }

      setIsLoading(true);
      toggleAssistant();
    }
  }, [wakeWordDetected, isFormSubmitted, mediaDetection, assistantStatus]);

  // Backend Socket
  useEffect(() => {
    if (!isFormSubmitted) return;
    const socket = new WebSocket(
      "wss://talkypie-backend-test-repo.onrender.com/api/custom-transcriber",
    );

    socket.onopen = () => console.log("Connected to backend WebSocket");
    socket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (
          data.type === "MEDIA_KEY" &&
          data.message.toLowerCase().includes("next")
        ) {
          setMediaDetect(true);
        }
      } catch (err) {
        console.error("Invalid JSON from backend:", event.data);
      }
    };
    return () => socket.close();
  }, [isFormSubmitted]);

  const startVapiAssistant = async () => {
    if (!assistantId) {
      console.error("No assistant ID available");
      stopIntroAudio(); // Safety
      return;
    }

    setIsLoading(true);
    try {
      detachVapiEventHandlers();

      const assistantOverrides = {
        firstMessageInterruptionsEnabled: true,
        stopSpeakingPlan: {
          numWords: 0,
          voiceSeconds: 0.2,
          backoffSeconds: 0.6,
        },
      };

      await wakeProcessorRef.current;
      if (!mountedRef.current) return;
      const microphone = await acquireMicrophone();
      if (!mountedRef.current) return;
      const input = microphone.getAudioTracks()[0];
      if (input?.readyState !== "live") throw new Error("The selected microphone is unavailable.");
      const track = input.clone();
      callTrackRef.current = track;
      setConversation([]);
      const preferences = readBoosterSettings();
      setBoosterSettings(preferences);
      setBoosterError("");
      let callInput = track;
      if (preferences.enabled) {
        let session;
        try {
          session = createVoiceBooster(track, preferences);
          boosterRef.current = session;
          await session.resume();
          if (!mountedRef.current || callTrackRef.current !== track) {
            session.dispose();
            return;
          }
          session.setSettings(preferences);
          callInput = session.outputTrack;
          boosterAttachedRef.current = true;
          setBoosterSession(session);
        } catch (error) {
          session?.dispose();
          if (boosterRef.current === session) boosterRef.current = null;
          if (mountedRef.current) {
            setBoosterError("The call is using your normal microphone. Tap Enable booster to allow processing.");
          }
        }
      }
      if (!mountedRef.current || callTrackRef.current !== track) return;
      const client = new Vapi(vapiPublicKey, undefined, undefined, { audioSource: callInput });
      vapiRef.current = client;
      let ended = false;
      const finishCall = () => {
        if (ended) return;
        ended = true;
        if (vapiRef.current !== client) return;
        detachVapiEventHandlers();
        stopIntroAudio();
        disposeCallBooster();
        track.stop();
        callTrackRef.current = null;
        vapiRef.current = null;
        isAssistantOnRef.current = false;
        setIsAssistantOn(false);
        setIsMicMuted(false);
        setIsLoading(false);
        setWakeWordDetected(false);
        setMediaDetect(false);
      };

      const handleAssistantSpeechStart = () => {
        stopIntroAudio();
        sendOnCommand();
      };

      const handleAssistantSpeechEnd = () => {
        sendBlinkCommand();
      };

      const handleMessage = (message) => {
        try {
          if (message?.type === "speech-update") {
            if (message.role === "assistant") {
              if (message.status === "started") {
                handleAssistantSpeechStart();
              } else {
                handleAssistantSpeechEnd();
              }
              return;
            }

            if (message.role === "user") return;
          }

          if (message?.type === "user-interrupted") {
            sendBlinkCommand();
            return;
          }

          const isTranscriptMessage =
            message?.type === "transcript" ||
            message?.type === "transcript[transcriptType='final']";
          if (!isTranscriptMessage) return;

          const text = (message.transcript || "").toLowerCase().trim();
          const isUser =
            message.role === "user" ||
            message.role === "speaker" ||
            message.role === 0;
          if (conversationEnabledRef.current && text) {
            const role = isUser ? "user" : (
              message.role === "assistant" || message.role === "bot" ? "assistant" : null
            );
            if (role) {
              const final = message.transcriptType === "final" ||
                message.type === "transcript[transcriptType='final']";
              setConversation((previous) => {
                const entries = [...previous];
                const draftIndex = entries.findLastIndex(
                  (entry) => entry.role === role && !entry.final
                );
                const entry = { role, text: message.transcript.trim(), final };
                if (draftIndex >= 0) entries[draftIndex] = entry;
                else entries.push(entry);
                return entries.slice(-200);
              });
            }
          }
          if (!isUser) return;

          if (message.transcriptType !== "final" || !text) return;

          const farewells = ["bye bye", "goodbye", "bye", "see you", "see ya"];
          if (farewells.some((f) => text.includes(f))) {
            console.log("Farewell detected:", text);
            if (isAssistantOnRef.current) {
              toggleAssistant();
            }
          }
        } catch (e) {
          console.error("Error in Vapi message handler:", e);
        }
      };

      const handleCallEnd = () => {
        finishCall();
        void endCallProcessing();
      };
      const handleError = (event) => {
        console.error("Vapi call error:", event?.type);
        if (!isAssistantOnRef.current) {
          setErrorMessage(event?.error?.message || "Could not connect the voice call. Try Connect again.");
        }
      };

      vapiEventHandlersRef.current = {
        "speech-start": handleAssistantSpeechStart,
        "speech-end": handleAssistantSpeechEnd,
        message: handleMessage,
        "call-end": handleCallEnd,
        error: handleError,
      };

      vapiRef.current.on("speech-start", handleAssistantSpeechStart);
      vapiRef.current.on("speech-end", handleAssistantSpeechEnd);

      try {
        vapiRef.current.on("message", handleMessage);
      } catch (e) {
        console.warn("Vapi message register failed:", e);
      }

      client.once("call-end", handleCallEnd);
      client.on("error", handleError);

      const call = await client.start(assistantId, assistantOverrides);
      if (!mountedRef.current || ended) {
        await client.stop();
        return;
      }
      if (!call) throw new Error("Could not connect the voice call. Try Connect again.");
      const noiseCancellationEnabled =
        localStorage.getItem("talkypie_vapi_noise_cancellation") === "true";
      const daily = client.getDailyCallObject();
      if (!daily) throw new Error("The microphone connection is unavailable. Try Connect again.");

      // The constructor already supplies this track. Replacing it after joining
      // can interrupt mobile capture. Configure only the optional processor.
      const supportsAudioProcessing = Daily.supportedBrowser().supportsAudioProcessing;
      if (supportsAudioProcessing) {
        try {
          await daily.updateInputSettings({
            audio: {
              processor: { type: noiseCancellationEnabled ? "noise-cancellation" : "none" },
            },
          });
        } catch (processingError) {
          console.warn("Optional audio processing could not be applied:", processingError?.name);
          if (noiseCancellationEnabled) {
            try {
              await daily.updateInputSettings({ audio: { processor: { type: "none" } } });
            } catch (fallbackError) {
              console.warn("Audio processing fallback unavailable:", fallbackError?.name);
            }
          }
        }
      }

      if (!mountedRef.current || ended) {
        await client.stop();
        return;
      }
      // Browser-reported processor settings and device IDs vary on mobile.
      // A missing setting must not disconnect a live microphone.
      if (track.readyState !== "live") {
        throw new Error("The selected microphone disconnected. Check its connection and try again.");
      }
      client.setMuted(false);
      setIsMicMuted(false);
      stopIntroAudio();
      setIsLoading(false);
      setBoosterActive(boosterAttachedRef.current && preferences.enabled);
      setIsAssistantOn(true);
      isAssistantOnRef.current = true;
    } catch (error) {
      console.error("Error starting call:", error);
      if (!mountedRef.current) return;
      setErrorMessage(error?.message || "Could not start the voice call.");
      detachVapiEventHandlers();
      const client = vapiRef.current;
      vapiRef.current = null;
      client?.stop().catch(() => {});
      disposeCallBooster();
      callTrackRef.current?.stop();
      callTrackRef.current = null;
      setIsLoading(false);
      stopIntroAudio(); // CRITICAL: Stop sound if call fails
      setWakeWordDetected(false);
      setMediaDetect(false);
    }
  };

  const endCallProcessing = async () => {
    console.log("End call processing started...");
    stopIntroAudio(); // Safety check
    try {
      const audio = new Audio("/disconnect.mp3");
      await audio.play();
      await new Promise((resolve) => {
        audio.onended = () => {
          resolve();
        };
      });
      await sendOffCommand();
    } catch (error) {
      console.error("Error processing end call:", error);
    }
  };

  const toggleAssistant = async () => {
    // 🔒 Prevent reconnect if ID missing
    if (!assistantId && !isAssistantOnRef.current) {
      console.warn("Assistant ID missing. Creating assistant...");
      await createAssistant();
      return;
    }

    if (isAssistantOnRef.current) {
      // --- TURNING OFF ---
      setIsLoading(true);

      // Stop the intro loop if it's running!
      stopIntroAudio();
      detachVapiEventHandlers();

      setIsMicMuted(false);
      const client = vapiRef.current;
      vapiRef.current = null;
      client?.stop().catch(() => {});
      disposeCallBooster();
      callTrackRef.current?.stop();
      callTrackRef.current = null;
      setIsAssistantOn(false);
      isAssistantOnRef.current = false;

      await endCallProcessing();
      console.log("call disconnected");

      setIsLoading(false);
      setWakeWordDetected(false);
      setMediaDetect(false);
    } else {
      // --- TURNING ON ---
      if (connectingRef.current) return;
      connectingRef.current = true;
      setErrorMessage("");
      setIsLoading(true);
      void introAudio();
      try {
        await startVapiAssistant();
      } finally {
        connectingRef.current = false;
      }
    }
  };

  useEffect(() => {
    if (isAssistantOn && !stream?.active) {
      setErrorMessage("The selected microphone disconnected. Reconnect it or choose another microphone in setup.");
      void toggleAssistant();
    }
  }, [stream, isAssistantOn]);

  const retryCreateAssistant = () => {
    setAssistantStatus("pending");
    setAssistantError("");
    stopErrorAudioInterval();
    createAssistant();
  };

  if (error) {
    <div>Error initializing Porcupine: {error.message}</div>;
  }

  // Show connection lost warning
  if (connectionLost) {
    return (
      <div className="max-w-lg mx-auto bg-white p-8 rounded-xl shadow-xl mb-20 md:mb-0">
        <div className="text-center space-y-4">
          <div className="flex items-center justify-center">
            <MdWifiOff className="w-12 h-12 text-red-500" />
          </div>
          <h2 className="text-2xl font-bold text-gray-900">Connection Lost</h2>
          <div className="bg-red-50 border border-red-200 rounded-lg p-4">
            <p className="text-red-700 text-sm mb-3">
              Your ESP32 connection was lost due to a page reload. Please
              reconnect your Talkypie device to continue.
            </p>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => (window.location.href = "/permissions")}
                className="w-full py-2 px-4 bg-red-600 text-white font-medium rounded-lg hover:bg-red-700 transition-all duration-300"
              >
                Reconnect Talkypie
              </button>
              <button
                onClick={acknowledgeConnectionLoss}
                className="w-full py-2 px-4 bg-gray-600 text-white font-medium rounded-lg hover:bg-gray-700 transition-all duration-300"
              >
                Continue Without Hardware
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Show loading state while creating assistant
  if (assistantStatus === "pending" || isCreatingAssistant) {
    return (
      <div className="max-w-lg mx-auto bg-white p-8 rounded-xl shadow-xl mb-20 md:mb-0">
        <div className="text-center space-y-4">
          <div className="flex items-center justify-center">
            <FiLoader className="w-12 h-12 text-indigo-600 animate-spin" />
          </div>
          <h2 className="text-2xl font-bold text-gray-900">
            Setting up your AI Assistant
          </h2>
          <p className="text-gray-600">
            Creating a personalized assistant for {childName} with {toyName}...
          </p>
          <div className="bg-indigo-50 rounded-lg p-4">
            <div className="flex items-center gap-3">
              <FaRobot className="text-2xl text-indigo-600" />
              <div className="text-left">
                <p className="font-semibold text-indigo-900">
                  Personalizing Experience
                </p>
                <p className="text-sm text-indigo-700">
                  This may take a few moments
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Show error state if assistant creation failed
  if (assistantStatus === "failed") {
    return (
      <div className="max-w-lg mx-auto bg-white p-8 rounded-xl shadow-xl mb-20 md:mb-0">
        <div className="text-center space-y-4">
          <div className="flex items-center justify-center">
            <FaExclamationTriangle className="w-12 h-12 text-red-500" />
          </div>
          <h2 className="text-2xl font-bold text-gray-900">
            Assistant Setup Failed
          </h2>
          <div className="bg-red-50 border border-red-200 rounded-lg p-4">
            <div className="flex items-center gap-2 mb-2">
              <FaVolumeUp className="text-red-500" />
              <p className="text-red-700 text-sm font-medium">
                Audio Error Notifications Active
              </p>
            </div>
            <p className="text-red-700 text-sm">{assistantError}</p>
          </div>
          <button
            onClick={retryCreateAssistant}
            disabled={isCreatingAssistant}
            className="w-full py-3 px-4 bg-red-600 text-white font-medium rounded-lg hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-300"
          >
            {isCreatingAssistant ? "Retrying..." : "Retry Setup"}
          </button>
          <button
            onClick={stopErrorAudioInterval}
            className="w-full py-2 px-4 bg-gray-600 text-white font-medium rounded-lg hover:bg-gray-700 transition-all duration-300"
          >
            Stop Audio Notifications
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto mb-20 md:mb-0 space-y-6">
      {showConversation && (
        <section className="bg-white rounded-xl shadow-xl p-6" aria-label="Live conversation">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h2 className="text-lg font-semibold text-gray-900">Live conversation</h2>
            <button type="button" onClick={() => setConversation([])}
              className="text-sm text-indigo-700 underline">Clear text</button>
          </div>
          <p className="text-sm text-gray-600 mb-3">
            Shows speech recognized during the call. Hide this panel in Settings under Testing.
          </p>
          <div ref={conversationBoxRef} role="log" aria-label="Conversation transcript"
            aria-live="off"
            className="h-64 overflow-y-auto rounded-lg border border-gray-200 bg-gray-50 p-4 space-y-3">
            {conversation.length === 0 && (
              <p className="text-sm text-gray-500">
                {isAssistantOn ? "Listening for recognized speech?" : "Start a call to see conversation text."}
              </p>
            )}
            {conversation.map((entry, index) => (
              <p key={index} className="text-sm text-gray-900 whitespace-pre-wrap break-words">
                <strong>{entry.role === "user" ? "You" : toyName || "Talkypie"}{": "}</strong>
                {entry.text}
                {!entry.final && <span className="text-gray-500"> (recognizing?)</span>}
              </p>
            ))}
          </div>
          <p className="mt-2 text-xs text-gray-500">
            Missing text can indicate a microphone, connection, or speech-recognition issue.
          </p>
        </section>
      )}
      <VoiceBoosterControls settings={boosterSettings} onChange={changeBooster}
        session={boosterSession} active={boosterActive} muted={isMicMuted}
        inCall={isAssistantOn} busy={isLoading || boosterBusy}
        microphoneLabel={stream?.getAudioTracks()[0]?.label || ""}
        error={boosterError} />
      {/* Main Voice Widget */}
      <div className="max-w-lg mx-auto bg-white p-8 rounded-xl shadow-xl">
        <div className="space-y-4">
          {/* Assistant Ready Indicator */}
          <div className="bg-green-50 border border-green-200 rounded-lg p-3 mb-4">
            <div className="flex items-center gap-2">
              <FaCheckCircle className="text-green-500 text-lg" />
              <p className="text-green-700 text-sm font-medium">
                {toyName} AI Assistant ready for {childName}!
              </p>
            </div>
          </div>

          <h1 className="text-2xl font-bold text-center text-gray-900">
            Voice Assistant Status
          </h1>
          <div className="space-y-2 text-lg">
            <p className="text-gray-700">
              Listening:{" "}
              <span
                className={`font-semibold ${
                  isListening ? "text-green-600" : "text-red-600"
                }`}
              >
                {isAssistantOn || isListening ? "Active" : "Inactive"}
              </span>
            </p>
            <p className="text-gray-700">
              Wake Word Detection:{" "}
              <span
                className={`font-semibold ${
                  wakeWordDetected ? "text-green-600" : "text-yellow-600"
                }`}
              >
                {wakeWordDetected
                  ? "Detected! Vapi is ready."
                  : "Waiting for 'Hello coco'..."}
              </span>
            </p>
            <p className="text-gray-700">
              ESP32 Connection:{" "}
              <span
                className={`font-semibold flex items-center gap-1 ${
                  isConnected ? "text-green-600" : "text-red-600"
                }`}
              >
                {isConnected ? (
                  <>
                    <FaWifi className="text-sm" />
                    Connected & Listening
                  </>
                ) : (
                  <>
                    <MdWifiOff className="text-sm" />
                    Not Connected
                  </>
                )}
              </span>
            </p>
          </div>

          {errorMessage && (
            <div role="alert" className="mb-4 text-center text-sm text-red-700">
              <p>{errorMessage}</p>
              {!stream?.active && (
                <button type="button" className="underline"
                  onClick={() => navigate("/permissions" + location.search)}>
                  Choose a microphone
                </button>
              )}
            </div>
          )}
          <div className="flex justify-center">
            <div className="flex gap-4">
              <button
                onClick={toggleAssistant}
                className={`rounded-full p-4 text-white shadow-lg transition-transform duration-300 ease-in-out ${
                  isAssistantOn
                    ? "bg-red-600 hover:bg-red-700"
                    : isLoading
                      ? "bg-yellow-500"
                      : "bg-green-600 hover:bg-green-700"
                }`}
                disabled={isLoading}
                title={isAssistantOn ? "Disconnect" : "Connect"}
              >
                {isLoading ? (
                  <FiLoader className="w-8 h-8 animate-spin" />
                ) : isAssistantOn ? (
                  <FiPhoneOff className="w-8 h-8" />
                ) : (
                  <FiPhoneCall className="w-8 h-8 animate-pulse" />
                )}
              </button>
              {isAssistantOn && (
                <button
                  onClick={toggleMicrophone}
                  className={`rounded-full p-4 shadow-lg transition-transform duration-300 ease-in-out ${
                    !stream
                      ? "bg-gray-400 text-gray-200 cursor-not-allowed"
                      : isMicMuted
                        ? "bg-red-600 text-white hover:bg-red-700"
                        : "bg-blue-600 text-white hover:bg-blue-700"
                  }`}
                  disabled={!stream || boosterBusy}
                  title={
                    !stream
                      ? "Microphone unavailable"
                      : isMicMuted
                        ? "Unmute Microphone"
                        : "Mute Microphone"
                  }
                >
                  {isMicMuted ? (
                    <FiMicOff className="w-8 h-8" />
                  ) : (
                    <FiMic className="w-8 h-8" />
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Final Prompt Display */}
      {finalPrompt && (
        <div className="bg-white rounded-xl shadow-xl p-6">
          <div className="flex items-center gap-3 mb-4">
            <FaRobot className="text-2xl text-indigo-600" />
            <h2 className="text-xl font-bold text-gray-900">
              AI Assistant Instructions
            </h2>
          </div>
          <div className="bg-gradient-to-r from-indigo-50 to-purple-50 rounded-lg p-4 border border-indigo-200">
            <p className="text-sm text-gray-600 mb-2 font-medium">
              This is how your AI assistant has been configured to interact with{" "}
              {childName}:
            </p>
            <div className="bg-white rounded-lg p-4 border border-indigo-100">
              <pre className="text-sm text-gray-800 whitespace-pre-wrap font-mono leading-relaxed">
                {finalPrompt}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default VoiceWidget;
