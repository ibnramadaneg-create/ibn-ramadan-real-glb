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

import cn from 'classnames';

import { memo, ReactNode, useEffect, useRef, useState } from 'react';
import { AudioRecorder } from '../../../lib/audio-recorder';

import { useLiveAPIContext } from '../../../contexts/LiveAPIContext';
import { useUI } from '@/lib/state';
import { audioTelemetry } from '@/lib/audio-state';

export type ControlTrayProps = {
  children?: ReactNode;
};

function ControlTray({ children }: ControlTrayProps) {
  const [audioRecorder] = useState(() => new AudioRecorder());
  const [muted, setMuted] = useState(false);
  const connectButtonRef = useRef<HTMLButtonElement>(null);
  const micButtonRef = useRef<HTMLButtonElement>(null);

  const { showAgentEdit, showUserConfig } = useUI();
  const { client, connected, connecting, connect, disconnect } = useLiveAPIContext();

  // Sync mute state into shared audio telemetry
  useEffect(() => {
    audioTelemetry.micMuted = muted;
    if (muted) {
      audioTelemetry.micVolume = 0;
      audioTelemetry.micAnalyser = null;
      if (micButtonRef.current) {
        micButtonRef.current.style.setProperty('--volume', '0px');
      }
    }
  }, [muted]);

  // Stop the current agent if the user is editing the agent or user config
  useEffect(() => {
    if (showAgentEdit || showUserConfig) {
      if (connected) disconnect();
    }
  }, [showUserConfig, showAgentEdit, connected, disconnect]);

  useEffect(() => {
    if (!connected && connectButtonRef.current) {
      connectButtonRef.current.focus();
    }
  }, [connected]);

  useEffect(() => {
    let cancelled = false;
    const onData = (base64: string) => {
      client.sendRealtimeInput([
        {
          mimeType: 'audio/pcm;rate=16000',
          data: base64,
        },
      ]);
    };
    const onVolume = (volume: number) => {
      audioTelemetry.micVolume = volume;
      if (audioRecorder.analyser) {
        audioTelemetry.micAnalyser = audioRecorder.analyser;
      }
      const now = performance.now();
      if (volume > 0.035) {
        audioTelemetry.lastMicSpeechAt = now;
        audioTelemetry.thinking = false;
      } else if (
        now - audioTelemetry.lastMicSpeechAt > 550 &&
        now - audioTelemetry.lastMicSpeechAt < 2200 &&
        now - audioTelemetry.lastOutputSpeechAt > 900
      ) {
        // User just finished a phrase; show brief thinking shimmer until reply arrives
        audioTelemetry.thinkingUntil = Math.max(audioTelemetry.thinkingUntil, now + 2600);
      }
      if (micButtonRef.current) {
        const px = Math.min(14, Math.max(0, volume * 90));
        micButtonRef.current.style.setProperty('--volume', `${px.toFixed(1)}px`);
      }
    };
    if (connected && !muted && audioRecorder) {
      audioRecorder.on('data', onData).on('volume', onVolume).start().then(() => {
        if (cancelled) return;
        audioTelemetry.micActive = true;
        if (audioRecorder.analyser) {
          audioTelemetry.micAnalyser = audioRecorder.analyser;
        }
      }).catch(err => {
        audioTelemetry.micActive = false;
        console.error('Error starting audio recorder:', err);
      });
    } else {
      audioRecorder.stop();
      audioTelemetry.micActive = false;
      audioTelemetry.micVolume = 0;
      audioTelemetry.micAnalyser = null;
      if (micButtonRef.current) {
        micButtonRef.current.style.setProperty('--volume', '0px');
      }
    }
    return () => {
      cancelled = true;
      audioTelemetry.micActive = false;
      audioRecorder.off('data', onData);
      audioRecorder.off('volume', onVolume);
    };
  }, [connected, client, muted, audioRecorder]);

  return (
    <section className="control-tray" aria-label="أزرار التحكم">
      <nav className={cn('actions-nav', { disabled: !connected })}>
        <button
          ref={micButtonRef}
          type="button"
          className={cn('action-button mic-button', { muted })}
          onClick={() => setMuted(!muted)}
          title="تشغيل / كتم الميكروفون"
          aria-label="تشغيل / كتم الميكروفون"
        >
          {!muted ? (
            <span className="material-symbols-outlined filled">mic</span>
          ) : (
            <span className="material-symbols-outlined filled">mic_off</span>
          )}
        </button>
        {children}
      </nav>

      <div className={cn('connection-container', { connected, connecting })}>
        <div className="connection-button-container">
          <button
            ref={connectButtonRef}
            type="button"
            className={cn('action-button connect-toggle', { connected, connecting })}
            onClick={connected ? disconnect : connect}
            title={connected ? 'إيقاف' : 'ابدأ المحادثة'}
            aria-label={connected ? 'إيقاف' : 'ابدأ المحادثة'}
          >
            <span className="material-symbols-outlined filled">
              {connected ? 'stop' : connecting ? 'hourglass_top' : 'play_arrow'}
            </span>
          </button>
        </div>
      </div>
    </section>
  );
}

export default memo(ControlTray);
