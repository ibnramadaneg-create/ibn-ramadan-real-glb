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
import { LiveConnectConfig, Modality } from "../../genaiProxy";
import { AudioStreamer } from '../../lib/audio-streamer';
import { audioContext } from '../../lib/utils';
import VolMeterWorket from '../../lib/worklets/vol-meter';
import { DEFAULT_LIVE_API_MODEL } from '../../lib/constants';
import { audioTelemetry, resetAudioTelemetry } from '../../lib/audio-state';
import { createSystemInstructions } from '../../lib/prompts';
import { useAgent, useUser } from '../../lib/state';
import { setCharacterActivity } from '../../lib/character-activity';

export type UseLiveApiResults = {
  client: GenAILiveClient;
  setConfig: (config: LiveConnectConfig) => void;
  config: LiveConnectConfig;

  connect: () => Promise<void>;
  disconnect: () => void;
  connected: boolean;
  connecting: boolean;

  volume: number;
};

export function useLiveApi({
  apiKey,
  model = DEFAULT_LIVE_API_MODEL,
}: {
  apiKey: string;
  model?: string;
}): UseLiveApiResults {
  const client = useMemo(() => new GenAILiveClient(apiKey, model), [apiKey]);

  const audioStreamerRef = useRef<AudioStreamer | null>(null);

  const [volume, setVolume] = useState(0);
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [config, setConfig] = useState<LiveConnectConfig>({});

  // register audio for streaming server -> speakers
  useEffect(() => {
    let cancelled = false;
    if (!audioStreamerRef.current && typeof window !== 'undefined') {
      audioContext({ id: 'audio-out' })
        .then((audioCtx: AudioContext) => {
          if (cancelled || !audioCtx) return;
          const streamer = new AudioStreamer(audioCtx);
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
              }
              setVolume(v);
            })
            .catch(err => {
              console.error('Error adding worklet:', err);
            });
        })
        .catch(err => {
          console.error('Error initializing AudioContext:', err);
        });
    }
    return () => {
      cancelled = true;
      if (audioTelemetry.outputAnalyser === audioStreamerRef.current?.analyser) {
        audioTelemetry.outputAnalyser = null;
      }
    };
  }, [audioStreamerRef]);

  useEffect(() => {
    const onOpen = () => {
      setConnected(true);
      setConnecting(false);
      audioTelemetry.connected = true;
      audioTelemetry.connecting = false;
      // Show subtle thinking pulse while initial greeting generates
      audioTelemetry.thinking = true;
      audioTelemetry.thinkingUntil = performance.now() + 5000;
    };

    const onClose = () => {
      setConnected(false);
      setConnecting(false);
      audioTelemetry.connected = false;
      resetAudioTelemetry();
    };

    const onError = () => {
      setConnecting(false);
      audioTelemetry.connecting = false;
      setCharacterActivity('error', 3000);
    };

    const stopAudioStreamer = () => {
      if (audioStreamerRef.current) {
        audioStreamerRef.current.stop();
      }
      audioTelemetry.outputVolume = 0;
      audioTelemetry.thinking = false;
      audioTelemetry.thinkingUntil = 0;
    };

    const onAudio = (data: ArrayBuffer) => {
      if (audioStreamerRef.current) {
        audioStreamerRef.current.addPCM16(new Uint8Array(data));
        audioTelemetry.lastOutputSpeechAt = performance.now();
        audioTelemetry.thinking = false;
        audioTelemetry.thinkingUntil = 0;
      }
    };

    // Bind event listeners
    client.on('open', onOpen);
    client.on('close', onClose);
    client.on('error', onError);
    client.on('interrupted', stopAudioStreamer);
    client.on('audio', onAudio);

    return () => {
      // Clean up event listeners
      client.off('open', onOpen);
      client.off('close', onClose);
      client.off('error', onError);
      client.off('interrupted', stopAudioStreamer);
      client.off('audio', onAudio);
    };
  }, [client]);

  const connect = useCallback(async () => {
    try {
      // Ensure output audio context is resumed directly from the user gesture
      if (audioStreamerRef.current) {
        void audioStreamerRef.current.resume().catch(() => {});
      }

      const activeAgent = useAgent.getState().current;
      const activeUser = useUser.getState();
      const guaranteedInstruction = createSystemInstructions(activeAgent, activeUser);
      const effectiveConfig: LiveConnectConfig = {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: activeAgent.voice },
          },
        },
        tools: [{ googleSearch: {} }],
        ...(config || {}),
        systemInstruction: {
          parts: [{ text: guaranteedInstruction }],
        },
      };

      client.disconnect();
      setConnecting(true);
      audioTelemetry.connecting = true;

      try {
        const healthRes = await fetch('/api/health');
        if (healthRes.ok) {
          const health = await healthRes.json();
          if (health && health.hasKey === false) {
            setConnecting(false);
            audioTelemetry.connecting = false;
            setCharacterActivity('error', 3000);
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
        // Proceed to normal Live WebSocket connection if health check cannot be reached
      }

      const ok = await client.connect(effectiveConfig);
      if (!ok) {
        setConnecting(false);
        audioTelemetry.connecting = false;
        setCharacterActivity('error', 3000);
      }
    } catch (err) {
      console.error('[useLiveApi] Failed to connect:', err);
      setConnecting(false);
      audioTelemetry.connecting = false;
      setCharacterActivity('error', 3000);
    }
  }, [client, config]);

  const disconnect = useCallback(async () => {
    client.disconnect();
    setConnected(false);
    setConnecting(false);
    audioTelemetry.connected = false;
    resetAudioTelemetry();
  }, [client]);

  return {
    client,
    config,
    setConfig,
    connect,
    connected,
    connecting,
    disconnect,
    volume,
  };
}
