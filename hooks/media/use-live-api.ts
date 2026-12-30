/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GenAILiveClient } from '../../lib/genai-live-client';
import { LiveConnectConfig, Modality } from '../../genaiProxy';
import { AudioStreamer } from '../../lib/audio-streamer';
import { AudioCaptureError, AudioRecorder, mapMediaErrorToArabic } from '../../lib/audio-recorder';
import {
  configureAudioSession,
  isAudioContextInactive,
  resumeAudioContext,
  unlockAudioContextSync,
} from '../../lib/utils';
import VolMeterWorket from '../../lib/worklets/vol-meter';
import { DEFAULT_LIVE_API_MODEL } from '../../lib/constants';
import { audioTelemetry, resetAudioTelemetry } from '../../lib/audio-state';
import { createSystemInstructions } from '../../lib/prompts';
import { useAgent, useUser } from '../../lib/state';
import { setCharacterActivity } from '../../lib/character-activity';
import { ConversationState } from '../../lib/conversation-state';
import {
  VoicePresentationEstimator,
  type VoiceGenderEstimate,
} from '../../lib/voice-gender';

export type UseLiveApiResults = {
  client: GenAILiveClient;
  setConfig: (config: LiveConnectConfig) => void;
  config: LiveConnectConfig;

  connect: (
    overrideConfig?: LiveConnectConfig,
    connectOptions?: { skipOwnerGreeting?: boolean }
  ) => Promise<void>;
  /** Explicit End Conversation action — closes WebSocket and releases mic tracks. */
  endSession: () => void;
  /** Backwards-compatible alias for endSession(). */
  disconnect: () => void;
  /** Immediately stops assistant audio playback without closing the session or mic. */
  stopPlayback: () => void;
  /** Interrupts current assistant response while preserving session, mic, and history. */
  interruptResponse: () => void;
  /** Mutes microphone input without closing the WebSocket session. */
  pauseListening: () => void;
  /** Resumes microphone input on the active session. */
  resumeListening: () => void;
  /** Mutes or restores Gemini Live output playback gain (used by Browser Voice mode). */
  setOutputMuted: (muted: boolean) => void;
  toggleMute: () => void;

  connected: boolean;
  connecting: boolean;
  muted: boolean;
  conversationState: ConversationState;
  voiceEstimate: VoiceGenderEstimate;
  resetVoiceEstimate: () => void;

  volume: number;
};

const INITIAL_ESTIMATE: VoiceGenderEstimate = {
  presentation: 'neutral',
  confidence: 0,
  voicedFrames: 0,
  medianF0: 0,
};

export function useLiveApi({
  apiKey,
  model = DEFAULT_LIVE_API_MODEL,
}: {
  apiKey: string;
  model?: string;
}): UseLiveApiResults {
  const client = useMemo(() => new GenAILiveClient(apiKey, model), [apiKey, model]);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioStreamerRef = useRef<AudioStreamer | null>(null);
  const audioRecorderRef = useRef<AudioRecorder | null>(null);
  const pitchEstimatorRef = useRef<VoicePresentationEstimator>(
    new VoicePresentationEstimator()
  );
  const userInitiatedDisconnectRef = useRef(false);
  const connectAttemptRef = useRef(0);
  const mutedRef = useRef(false);
  const outputMutedRef = useRef(false);
  const errorLatchedRef = useRef(false);
  const lastEstimateUpdateRef = useRef(0);

  const [volume, setVolume] = useState(0);
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [muted, setMuted] = useState(false);
  const [conversationState, setConversationState] = useState<ConversationState>(
    ConversationState.IDLE
  );
  const [voiceEstimate, setVoiceEstimate] = useState<VoiceGenderEstimate>(INITIAL_ESTIMATE);
  const [config, setConfig] = useState<LiveConnectConfig>({});

  const ensureStreamer = useCallback((ctx: AudioContext): AudioStreamer => {
    if (audioStreamerRef.current && audioStreamerRef.current.context === ctx) {
      return audioStreamerRef.current;
    }
    const streamer = new AudioStreamer(ctx);
    streamer.setOutputMuted(outputMutedRef.current);
    audioStreamerRef.current = streamer;
    audioTelemetry.outputAnalyser = streamer.analyser;
    streamer
      .addWorklet<any>('vumeter-out', VolMeterWorket, (ev: any) => {
        const v = ev?.data?.volume ?? 0;
        audioTelemetry.outputVolume = v;
        if (v > 0.025) {
          audioTelemetry.lastOutputSpeechAt = performance.now();
          audioTelemetry.thinking = false;
          audioTelemetry.thinkingUntil = 0;
          audioTelemetry.interrupted = false;
        }
        setVolume(v);
      })
      .catch(err => {
        console.warn('[useLiveApi] Output meter worklet unavailable:', err);
      });
    return streamer;
  }, []);

  const getRecorder = useCallback((): AudioRecorder => {
    if (!audioRecorderRef.current) {
      audioRecorderRef.current = new AudioRecorder(16000);
    }
    return audioRecorderRef.current;
  }, []);

  const stopPlayback = useCallback(() => {
    if (audioStreamerRef.current) {
      audioStreamerRef.current.stop();
    }
    audioTelemetry.outputVolume = 0;
    audioTelemetry.lastOutputSpeechAt = 0;
    audioTelemetry.thinking = false;
    audioTelemetry.thinkingUntil = 0;
    setVolume(0);
  }, []);

  const stopMicAndPlayback = useCallback(() => {
    if (audioRecorderRef.current) {
      audioRecorderRef.current.stop();
    }
    stopPlayback();
    mutedRef.current = false;
    setMuted(false);
    audioTelemetry.micMuted = false;
    configureAudioSession('auto');
    resetAudioTelemetry();
  }, [stopPlayback]);

  /**
   * Separates playback interruption from session termination:
   * stops Gemini audio immediately while keeping WebSocket, mic, and history alive.
   */
  const interruptResponse = useCallback(() => {
    if (!audioTelemetry.connected) {
      stopPlayback();
      return;
    }
    stopPlayback();
    audioTelemetry.interrupted = true;
    errorLatchedRef.current = false;
    setConversationState(ConversationState.INTERRUPTED);

    // Ensure shared AudioContext and mic stay awake on iOS Safari after interruption
    const ctx = audioCtxRef.current;
    if (ctx && isAudioContextInactive(ctx)) {
      void resumeAudioContext(ctx).catch(() => {});
    }
    if (mutedRef.current) {
      mutedRef.current = false;
      setMuted(false);
      audioTelemetry.micMuted = false;
      getRecorder().setMuted(false);
    }
  }, [stopPlayback, getRecorder]);

  const resetVoiceEstimate = useCallback(() => {
    pitchEstimatorRef.current.reset();
    setVoiceEstimate(INITIAL_ESTIMATE);
  }, []);

  // Derive honest explicit ConversationState from real connection + audio telemetry
  useEffect(() => {
    const syncState = () => {
      const now = performance.now();
      let next: ConversationState;
      if (errorLatchedRef.current && !audioTelemetry.connected && !audioTelemetry.connecting) {
        next = ConversationState.ERROR;
      } else if (
        audioTelemetry.connecting ||
        (audioTelemetry.connected &&
          !audioTelemetry.micMuted &&
          (audioTelemetry.micStarting || !audioTelemetry.micActive))
      ) {
        next = ConversationState.CONNECTING;
      } else if (!audioTelemetry.connected) {
        next = ConversationState.IDLE;
      } else if (
        audioTelemetry.outputVolume > 0.025 ||
        (audioTelemetry.lastOutputSpeechAt > 0 && now - audioTelemetry.lastOutputSpeechAt < 320)
      ) {
        next = ConversationState.SPEAKING;
      } else if (audioTelemetry.interrupted) {
        next = ConversationState.INTERRUPTED;
      } else if (audioTelemetry.thinking || now < audioTelemetry.thinkingUntil) {
        next = ConversationState.THINKING;
      } else {
        next = ConversationState.LISTENING;
      }
      setConversationState(prev => (prev === next ? prev : next));
    };

    syncState();
    const timer = window.setInterval(syncState, 140);
    return () => window.clearInterval(timer);
  }, [connected, connecting, muted]);

  // Wire single AudioRecorder events once
  useEffect(() => {
    const recorder = getRecorder();

    const onData = (base64: string) => {
      if (mutedRef.current || client.status !== 'connected') return;
      client.sendRealtimeInput([
        {
          mimeType: 'audio/pcm;rate=16000',
          data: base64,
        },
      ]);
    };

    const onVolume = (v: number) => {
      if (mutedRef.current) return;
      audioTelemetry.micVolume = v;
      if (recorder.analyser) {
        audioTelemetry.micAnalyser = recorder.analyser;
      }
      const now = performance.now();
      const assistantRecentlySpeaking =
        audioTelemetry.outputVolume > 0.015 ||
        (audioTelemetry.lastOutputSpeechAt > 0 && now - audioTelemetry.lastOutputSpeechAt < 450);

      if (v > 0.038) {
        audioTelemetry.lastMicSpeechAt = now;
        audioTelemetry.thinking = false;
        // User started speaking naturally after interrupting — transition cleanly to LISTENING
        if (audioTelemetry.interrupted && !assistantRecentlySpeaking) {
          audioTelemetry.interrupted = false;
        }
        // Tentative acoustic pitch sampling strictly from user speech (never from assistant voice)
        if (!assistantRecentlySpeaking && now - lastEstimateUpdateRef.current > 240) {
          lastEstimateUpdateRef.current = now;
          const est = pitchEstimatorRef.current.sampleFromAnalyser(recorder.analyser);
          setVoiceEstimate(prev =>
            prev.presentation === est.presentation &&
            Math.abs(prev.confidence - est.confidence) < 0.08
              ? prev
              : est
          );
        }
      } else if (
        audioTelemetry.micActive &&
        !audioTelemetry.interrupted &&
        now - audioTelemetry.lastMicSpeechAt > 600 &&
        now - audioTelemetry.lastMicSpeechAt < 2200 &&
        now - audioTelemetry.lastOutputSpeechAt > 900
      ) {
        audioTelemetry.thinkingUntil = Math.max(audioTelemetry.thinkingUntil, now + 2600);
      }
    };

    const onCaptureReady = () => {
      audioTelemetry.micStarting = false;
      if (!mutedRef.current) {
        audioTelemetry.micActive = true;
        if (recorder.analyser) {
          audioTelemetry.micAnalyser = recorder.analyser;
        }
      }
    };

    const onMicState = (state: { active: boolean; reason: string }) => {
      if (!state.active) {
        audioTelemetry.micActive = false;
        audioTelemetry.micVolume = 0;
        if (state.reason === 'muted' || state.reason === 'track_ended') {
          audioTelemetry.micStarting = false;
        }
      } else if (!mutedRef.current) {
        audioTelemetry.micStarting = false;
        audioTelemetry.micActive = true;
        if (recorder.analyser) {
          audioTelemetry.micAnalyser = recorder.analyser;
        }
      }
    };

    const onRecorderError = (err: AudioCaptureError) => {
      userInitiatedDisconnectRef.current = true;
      errorLatchedRef.current = true;
      client.disconnect();
      stopMicAndPlayback();
      setConnected(false);
      setConnecting(false);
      audioTelemetry.connected = false;
      audioTelemetry.connecting = false;
      setConversationState(ConversationState.ERROR);
      setCharacterActivity('error', 3500);
      client.emit(
        'error',
        new ErrorEvent('error', {
          message: err.arabicMessage || 'تعذر التقاط الصوت من الميكروفون.',
          error: err,
        })
      );
    };

    recorder.on('data', onData);
    recorder.on('volume', onVolume);
    recorder.on('capture-ready', onCaptureReady);
    recorder.on('micstate', onMicState);
    recorder.on('error', onRecorderError);

    return () => {
      recorder.off('data', onData);
      recorder.off('volume', onVolume);
      recorder.off('capture-ready', onCaptureReady);
      recorder.off('micstate', onMicState);
      recorder.off('error', onRecorderError);
    };
  }, [client, getRecorder, stopMicAndPlayback]);

  // Wire Gemini Live client events
  useEffect(() => {
    const onOpen = () => {
      errorLatchedRef.current = false;
      setConnected(true);
      setConnecting(false);
      audioTelemetry.connected = true;
      audioTelemetry.connecting = false;
      audioTelemetry.interrupted = false;
      audioTelemetry.thinking = true;
      audioTelemetry.thinkingUntil = performance.now() + 4500;

      // Start mic capture graph using the already-acquired tap-gesture stream & shared AudioContext
      if (!mutedRef.current) {
        audioTelemetry.micStarting = true;
        audioTelemetry.micActive = false;
        getRecorder()
          .start(audioCtxRef.current || undefined)
          .catch(err => {
            const mapped = mapMediaErrorToArabic(err);
            audioTelemetry.micStarting = false;
            audioTelemetry.micActive = false;
            errorLatchedRef.current = true;
            setConversationState(ConversationState.ERROR);
            setCharacterActivity('error', 3500);
            client.emit(
              'error',
              new ErrorEvent('error', {
                message: mapped.arabicMessage,
                error: mapped,
              })
            );
          });
      }
    };

    const onClose = (ev: CloseEvent) => {
      const wasIntentional = userInitiatedDisconnectRef.current;
      userInitiatedDisconnectRef.current = false;
      stopMicAndPlayback();
      setConnected(false);
      setConnecting(false);
      audioTelemetry.connected = false;

      if (!wasIntentional && ev && ev.code && ev.code !== 1000) {
        errorLatchedRef.current = true;
        setConversationState(ConversationState.ERROR);
        setCharacterActivity('error', 3500);
        client.emit(
          'error',
          new ErrorEvent('error', {
            message: 'انقطع الاتصال بالمساعد الصوتي. اضغط للمتابعة مع الحفاظ على المحادثة.',
          })
        );
      } else {
        setConversationState(ConversationState.IDLE);
      }
    };

    const onError = (err: ErrorEvent) => {
      setConnecting(false);
      audioTelemetry.connecting = false;
      audioTelemetry.micStarting = false;
      errorLatchedRef.current = true;
      setCharacterActivity('error', 3500);
      if (client.status !== 'connected') {
        stopMicAndPlayback();
        setConnected(false);
        audioTelemetry.connected = false;
        setConversationState(ConversationState.ERROR);
      }
      if (err?.message && err.message.includes('RATE_LIMITED')) {
        console.warn('[useLiveApi] Rate limit reached for guest live session.');
      }
    };

    const onServerInterrupted = () => {
      // Server-side barge-in: stop audio only, keep session & history open
      stopPlayback();
      audioTelemetry.interrupted = true;
      setConversationState(ConversationState.INTERRUPTED);
    };

    const onAudio = (data: ArrayBuffer) => {
      if (audioStreamerRef.current) {
        audioStreamerRef.current.addPCM16(new Uint8Array(data));
        audioTelemetry.lastOutputSpeechAt = performance.now();
        audioTelemetry.thinking = false;
        audioTelemetry.thinkingUntil = 0;
        audioTelemetry.interrupted = false;
      }
    };

    client.on('open', onOpen);
    client.on('close', onClose);
    client.on('error', onError);
    client.on('interrupted', onServerInterrupted);
    client.on('audio', onAudio);

    return () => {
      client.off('open', onOpen);
      client.off('close', onClose);
      client.off('error', onError);
      client.off('interrupted', onServerInterrupted);
      client.off('audio', onAudio);
    };
  }, [client, getRecorder, stopMicAndPlayback, stopPlayback]);

  // Resume suspended/interrupted iOS AudioContext when returning to the tab
  useEffect(() => {
    const handleVisibilityOrFocus = () => {
      if (document.hidden) return;
      const ctx = audioCtxRef.current;
      if (ctx && isAudioContextInactive(ctx) && audioTelemetry.connected) {
        void resumeAudioContext(ctx).catch(() => {});
      }
      if (audioTelemetry.connected && !mutedRef.current) {
        void getRecorder().ensureRunning().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('pageshow', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('pageshow', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [getRecorder]);

  // Release all audio tracks & resources on unmount
  useEffect(() => {
    return () => {
      userInitiatedDisconnectRef.current = true;
      client.disconnect();
      stopMicAndPlayback();
      if (audioTelemetry.outputAnalyser === audioStreamerRef.current?.analyser) {
        audioTelemetry.outputAnalyser = null;
      }
    };
  }, [client, stopMicAndPlayback]);

  const connect = useCallback(
    async (
      overrideConfig?: LiveConnectConfig,
      connectOptions?: { skipOwnerGreeting?: boolean }
    ) => {
      if (connecting || connected) {
        return;
      }

      const attemptId = ++connectAttemptRef.current;
      const isCurrentAttempt = () => attemptId === connectAttemptRef.current;
      userInitiatedDisconnectRef.current = false;
      errorLatchedRef.current = false;

      const recorder = getRecorder();

      try {
        // 1) Synchronously unlock the single shared AudioContext INSIDE the user tap gesture
        let sharedCtx: AudioContext;
        try {
          sharedCtx = unlockAudioContextSync();
          audioCtxRef.current = sharedCtx;
          const streamer = ensureStreamer(sharedCtx);
          void streamer.resume().catch(() => {});
        } catch (audioErr) {
          const mapped = mapMediaErrorToArabic(audioErr);
          errorLatchedRef.current = true;
          setConversationState(ConversationState.ERROR);
          setCharacterActivity('error', 3500);
          client.emit(
            'error',
            new ErrorEvent('error', {
              message: mapped.arabicMessage,
              error: mapped,
            })
          );
          return;
        }

        // 2) Synchronously request microphone permission INSIDE the tap gesture (iOS Safari)
        const streamPromise = recorder.acquireStream();

        client.disconnect();
        mutedRef.current = false;
        setMuted(false);
        audioTelemetry.micMuted = false;
        audioTelemetry.micStarting = true;
        audioTelemetry.micActive = false;
        audioTelemetry.interrupted = false;
        setConnecting(true);
        audioTelemetry.connecting = true;
        setConversationState(ConversationState.CONNECTING);

        // 3) Wait for mic permission before hitting network
        try {
          await streamPromise;
        } catch (micErr) {
          if (!isCurrentAttempt()) return;
          const mapped = mapMediaErrorToArabic(micErr);
          stopMicAndPlayback();
          setConnecting(false);
          audioTelemetry.connecting = false;
          errorLatchedRef.current = true;
          setConversationState(ConversationState.ERROR);
          setCharacterActivity('error', 3500);
          client.emit(
            'error',
            new ErrorEvent('error', {
              message: mapped.arabicMessage,
              error: mapped,
            })
          );
          return;
        }

        if (!isCurrentAttempt()) {
          recorder.stop();
          return;
        }

        // 4) Quick server key check
        try {
          const healthRes = await fetch('/api/health');
          if (!isCurrentAttempt()) {
            recorder.stop();
            return;
          }
          if (healthRes.ok) {
            const health = await healthRes.json();
            if (health && health.hasKey === false) {
              stopMicAndPlayback();
              setConnecting(false);
              audioTelemetry.connecting = false;
              errorLatchedRef.current = true;
              setConversationState(ConversationState.ERROR);
              setCharacterActivity('error', 3500);
              client.emit(
                'error',
                new ErrorEvent('error', {
                  message: 'GEMINI_API_KEY is not configured on the server.',
                })
              );
              return;
            }
          }
        } catch {
          // Proceed to WebSocket handshake if health endpoint is temporarily unreachable
        }

        if (!isCurrentAttempt()) {
          recorder.stop();
          return;
        }

        // 5) Connect Gemini Live WebSocket as guest session (protected server-side by origin & rate limits)
        const activeAgent = useAgent.getState().current;
        const activeUser = useUser.getState();
        const mergedConfig: LiveConnectConfig = {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: activeAgent.voice },
            },
          },
          tools: [{ googleSearch: {} }],
          ...(config || {}),
          ...(overrideConfig || {}),
        };
        if (!mergedConfig.systemInstruction) {
          mergedConfig.systemInstruction = {
            parts: [{ text: createSystemInstructions(activeAgent, activeUser) }],
          };
        }

        const ok = await client.connect(mergedConfig, undefined, connectOptions);
        if (!isCurrentAttempt()) {
          if (ok) client.disconnect();
          recorder.stop();
          return;
        }
        if (!ok) {
          stopMicAndPlayback();
          setConnecting(false);
          audioTelemetry.connecting = false;
          errorLatchedRef.current = true;
          setConversationState(ConversationState.ERROR);
          setCharacterActivity('error', 3500);
        }
      } catch (err) {
        if (!isCurrentAttempt()) return;
        console.error('[useLiveApi] Failed to connect:', err);
        stopMicAndPlayback();
        setConnecting(false);
        audioTelemetry.connecting = false;
        errorLatchedRef.current = true;
        setConversationState(ConversationState.ERROR);
        setCharacterActivity('error', 3500);
        client.emit(
          'error',
          new ErrorEvent('error', {
            message: 'تعذر بدء المحادثة الصوتية. يرجى المحاولة مرة أخرى.',
            error: err,
          })
        );
      }
    },
    [
      client,
      config,
      connected,
      connecting,
      ensureStreamer,
      getRecorder,
      stopMicAndPlayback,
    ]
  );

  /**
   * Explicit End Conversation action — the ONLY operation that closes
   * the WebSocket session and releases the microphone tracks.
   */
  const endSession = useCallback(() => {
    connectAttemptRef.current += 1;
    userInitiatedDisconnectRef.current = true;
    errorLatchedRef.current = false;
    client.disconnect();
    stopMicAndPlayback();
    setConnected(false);
    setConnecting(false);
    audioTelemetry.connected = false;
    setConversationState(ConversationState.IDLE);
  }, [client, stopMicAndPlayback]);

  const pauseListening = useCallback(() => {
    mutedRef.current = true;
    setMuted(true);
    audioTelemetry.micMuted = true;
    audioTelemetry.micVolume = 0;
    audioTelemetry.micActive = false;
    audioTelemetry.micStarting = false;
    getRecorder().setMuted(true);
  }, [getRecorder]);

  const resumeListening = useCallback(() => {
    mutedRef.current = false;
    setMuted(false);
    audioTelemetry.micMuted = false;

    try {
      const ctx = unlockAudioContextSync();
      audioCtxRef.current = ctx;
    } catch {}

    const recorder = getRecorder();
    if (!audioTelemetry.connected) return;
    if (recorder.recording) {
      recorder.setMuted(false);
    } else {
      audioTelemetry.micStarting = true;
      recorder.start(audioCtxRef.current || undefined).catch(err => {
        const mapped = mapMediaErrorToArabic(err);
        audioTelemetry.micStarting = false;
        audioTelemetry.micActive = false;
        errorLatchedRef.current = true;
        setConversationState(ConversationState.ERROR);
        setCharacterActivity('error', 3500);
        client.emit(
          'error',
          new ErrorEvent('error', {
            message: mapped.arabicMessage,
            error: mapped,
          })
        );
      });
    }
  }, [client, getRecorder]);

  const setOutputMuted = useCallback((shouldMute: boolean) => {
    outputMutedRef.current = shouldMute;
    if (audioStreamerRef.current) {
      audioStreamerRef.current.setOutputMuted(shouldMute);
    }
  }, []);

  const toggleMute = useCallback(() => {
    if (mutedRef.current) {
      resumeListening();
    } else {
      pauseListening();
    }
  }, [pauseListening, resumeListening]);

  return {
    client,
    config,
    setConfig,
    connect,
    connected,
    connecting,
    endSession,
    disconnect: endSession,
    stopPlayback,
    interruptResponse,
    pauseListening,
    resumeListening,
    muted,
    setOutputMuted,
    toggleMute,
    conversationState,
    voiceEstimate,
    resetVoiceEstimate,
    volume,
  };
}
