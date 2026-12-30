/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import cn from 'classnames';
import { memo, ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useLiveAPIContext } from '../../../contexts/LiveAPIContext';
import { useConversations } from '../../../contexts/ConversationContext';
import { useVoiceStudio } from '../../../contexts/VoiceStudioContext';
import { useUI } from '@/lib/state';
import { audioTelemetry } from '@/lib/audio-state';
import { ConversationState } from '@/lib/conversation-state';
import WaveformBar from '../../portrait/WaveformBar';
import type { CharacterStatus } from '../../companion/GlbCharacterStage';

export type ControlTrayProps = {
  children?: ReactNode;
  status?: CharacterStatus;
  onOpenDrawer?: () => void;
};

function ControlTray({ children, status = 'idle', onOpenDrawer }: ControlTrayProps) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const micButtonRef = useRef<HTMLButtonElement>(null);

  const { showAgentEdit, showUserConfig } = useUI();
  const { markLastAssistantInterrupted, clearSession } = useConversations();
  const { studioOpen, toggleStudio, cancelAssistantSpeech, stopPreview } = useVoiceStudio();
  const {
    connected,
    connecting,
    muted,
    conversationState,
    connect,
    endSession,
    interruptResponse,
    toggleMute,
    resetVoiceEstimate,
  } = useLiveAPIContext();

  // Track real fullscreen state
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Drive live mic ring glow purely from real captured microphone telemetry
  useEffect(() => {
    let rafId = 0;
    const updateRing = () => {
      if (micButtonRef.current) {
        const vol =
          connected && !muted && audioTelemetry.micActive ? audioTelemetry.micVolume : 0;
        const px = Math.min(18, Math.max(0, vol * 110));
        micButtonRef.current.style.setProperty('--volume', `${px.toFixed(1)}px`);
      }
      if (connected && !muted) {
        rafId = requestAnimationFrame(updateRing);
      }
    };
    updateRing();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [connected, muted]);

  // Stop active voice session if user opens edit modals
  useEffect(() => {
    if (showAgentEdit || showUserConfig) {
      if (connected) endSession();
    }
  }, [showUserConfig, showAgentEdit, connected, endSession]);

  /**
   * Center circular microphone button:
   * - IDLE / ERROR -> starts/resumes Live session directly from tap gesture.
   * - SPEAKING / THINKING -> interrupts playback immediately without ending the session.
   * - LISTENING / INTERRUPTED -> toggles mic mute cleanly.
   */
  const handleMicClick = useCallback(() => {
    if (connecting) return;
    if (!connected) {
      void connect();
      return;
    }
    if (
      conversationState === ConversationState.SPEAKING ||
      conversationState === ConversationState.THINKING
    ) {
      cancelAssistantSpeech();
      interruptResponse();
      markLastAssistantInterrupted();
      return;
    }
    toggleMute();
  }, [
    connecting,
    connected,
    conversationState,
    connect,
    cancelAssistantSpeech,
    interruptResponse,
    markLastAssistantInterrupted,
    toggleMute,
  ]);

  // Fullscreen toggle with graceful fallback to Services/Tools sidebar (e.g. iOS Safari)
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
    conversationState === ConversationState.INTERRUPTED
      ? '#fbbf24'
      : status === 'speaking'
        ? '#00f0ff'
        : status === 'listening'
          ? '#22e8ff'
          : status === 'error'
            ? '#f87171'
            : status === 'muted'
              ? '#64748b'
              : '#00d8ff';

  const canFullscreen =
    typeof document !== 'undefined' && Boolean(document.fullscreenEnabled);

  const micLabel = connecting
    ? 'جاري الاتصال...'
    : !connected
      ? 'ابدأ المحادثة الصوتية'
      : conversationState === ConversationState.SPEAKING
        ? 'مقاطعة للتحدث'
        : muted
          ? 'تشغيل الميكروفون'
          : 'كتم الميكروفون';

  return (
    <section className="control-tray ref-control-dock" dir="ltr" aria-label="أزرار التحكم">
      <button
        type="button"
        className="dock-side-btn"
        onClick={handleUtilityClick}
        title={canFullscreen ? (isFullscreen ? 'إنهاء ملء الشاشة' : 'ملء الشاشة') : 'القائمة والمحادثات'}
        aria-label={canFullscreen ? (isFullscreen ? 'إنهاء ملء الشاشة' : 'ملء الشاشة') : 'القائمة والمحادثات'}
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
          speaking: conversationState === ConversationState.SPEAKING,
        })}
        onClick={handleMicClick}
        disabled={connecting}
        title={micLabel}
        aria-label={micLabel}
      >
        <span className="material-symbols-outlined filled">
          {connecting
            ? 'hourglass_top'
            : conversationState === ConversationState.SPEAKING
              ? 'front_hand'
              : connected && muted
                ? 'mic_off'
                : 'mic'}
        </span>
      </button>

      <WaveformBar color={waveColor} variant="flank-right" barCount={15} />

      <button
        type="button"
        className={cn('dock-side-btn dock-stop-btn', { active: connected })}
        onClick={() => {
          if (connected) {
            cancelAssistantSpeech();
            stopPreview();
            endSession();
            clearSession();
            resetVoiceEstimate();
          }
        }}
        disabled={!connected}
        title="إنهاء الجلسة"
        aria-label="إنهاء الجلسة"
      >
        <span className="material-symbols-outlined filled">stop</span>
      </button>

      <button
        type="button"
        className={cn('dock-side-btn dock-voice-studio-btn', { active: studioOpen })}
        onClick={toggleStudio}
        aria-expanded={studioOpen}
        aria-label="إعدادات الصوت — استوديو الأصوات"
        title="استوديو الأصوات"
      >
        <span className="material-symbols-outlined">graphic_eq</span>
      </button>

      {children}
    </section>
  );
}

export default memo(ControlTray);
