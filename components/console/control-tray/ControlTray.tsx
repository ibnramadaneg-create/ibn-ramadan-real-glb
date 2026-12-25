/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import cn from 'classnames';
import { memo, ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { AudioRecorder } from '../../../lib/audio-recorder';
import { useLiveAPIContext } from '../../../contexts/LiveAPIContext';
import { useUI } from '@/lib/state';
import { audioTelemetry } from '@/lib/audio-state';
import WaveformBar from '../../portrait/WaveformBar';
import type { CharacterStatus } from '../../companion/GlbCharacterStage';

export type ControlTrayProps = {
  children?: ReactNode;
  status?: CharacterStatus;
  onOpenDrawer?: () => void;
};

function ControlTray({ children, status = 'idle', onOpenDrawer }: ControlTrayProps) {
  const [audioRecorder] = useState(() => new AudioRecorder());
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const micButtonRef = useRef<HTMLButtonElement>(null);

  const { showAgentEdit, showUserConfig } = useUI();
  const { client, connected, connecting, connect, disconnect } = useLiveAPIContext();

  // Track real fullscreen state
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Reset mute whenever a new connection closes
  useEffect(() => {
    if (!connected) setMuted(false);
  }, [connected]);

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
        audioTelemetry.thinkingUntil = Math.max(audioTelemetry.thinkingUntil, now + 2600);
      }
      if (micButtonRef.current) {
        const px = Math.min(18, Math.max(0, volume * 110));
        micButtonRef.current.style.setProperty('--volume', `${px.toFixed(1)}px`);
      }
    };
    if (connected && !muted && audioRecorder) {
      audioRecorder
        .on('data', onData)
        .on('volume', onVolume)
        .start()
        .then(() => {
          if (cancelled) return;
          audioTelemetry.micActive = true;
          if (audioRecorder.analyser) {
            audioTelemetry.micAnalyser = audioRecorder.analyser;
          }
        })
        .catch(err => {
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

  // Center circular microphone button: connects if idle, toggles mute if connected
  const handleMicClick = useCallback(() => {
    if (connecting) return;
    if (!connected) {
      void connect();
    } else {
      setMuted(prev => !prev);
    }
  }, [connecting, connected, connect]);

  // Fullscreen toggle with graceful fallback to Services/Tools drawer (e.g. iOS Safari / sandboxed iframe)
  const handleUtilityClick = useCallback(() => {
    if (typeof document !== 'undefined' && document.fullscreenEnabled) {
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => onOpenDrawer?.());
      } else {
        void document.documentElement.requestFullscreen().catch(() => onOpenDrawer?.());
      }
      return;
    }
    onOpenDrawer?.();
  }, [onOpenDrawer]);

  const waveColor =
    status === 'speaking'
      ? '#00f0ff'
      : status === 'listening'
        ? '#22e8ff'
        : status === 'error'
          ? '#f87171'
          : status === 'success'
            ? '#34d399'
            : status === 'muted'
              ? '#64748b'
              : '#00d8ff';

  const canFullscreen =
    typeof document !== 'undefined' && Boolean(document.fullscreenEnabled);

  return (
    <section className="control-tray ref-control-dock" dir="ltr" aria-label="أزرار التحكم">
      <button
        type="button"
        className="dock-side-btn"
        onClick={handleUtilityClick}
        title={canFullscreen ? (isFullscreen ? 'إنهاء ملء الشاشة' : 'ملء الشاشة') : 'الخدمات والأدوات'}
        aria-label={canFullscreen ? (isFullscreen ? 'إنهاء ملء الشاشة' : 'ملء الشاشة') : 'الخدمات والأدوات'}
      >
        <span className="material-symbols-outlined">
          {canFullscreen ? (isFullscreen ? 'fullscreen_exit' : 'fullscreen') : 'apps'}
        </span>
      </button>

      <WaveformBar color={waveColor} variant="flank-left" barCount={15} />

      <button
        ref={micButtonRef}
        type="button"
        className={cn('dock-mic-btn', {
          connected,
          connecting,
          muted: connected && muted,
        })}
        onClick={handleMicClick}
        disabled={connecting}
        title={
          connecting
            ? 'جاري الاتصال...'
            : !connected
              ? 'ابدأ المحادثة الصوتية'
              : muted
                ? 'تشغيل الميكروفون'
                : 'كتم الميكروفون'
        }
        aria-label={
          connecting
            ? 'جاري الاتصال...'
            : !connected
              ? 'ابدأ المحادثة الصوتية'
              : muted
                ? 'تشغيل الميكروفون'
                : 'كتم الميكروفون'
        }
      >
        <span className="material-symbols-outlined filled">
          {connecting ? 'hourglass_top' : connected && muted ? 'mic_off' : 'mic'}
        </span>
      </button>

      <WaveformBar color={waveColor} variant="flank-right" barCount={15} />

      <button
        type="button"
        className={cn('dock-side-btn dock-stop-btn', { active: connected })}
        onClick={() => {
          if (connected) disconnect();
        }}
        disabled={!connected}
        title="إيقاف المحادثة"
        aria-label="إيقاف المحادثة"
      >
        <span className="material-symbols-outlined filled">stop</span>
      </button>

      {children}
    </section>
  );
}

export default memo(ControlTray);
