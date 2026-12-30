/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Modality } from '../../../genaiProxy';

import GlbCharacterStage, { type CharacterStatus } from '../../companion/GlbCharacterStage';
import { useLiveAPIContext } from '../../../contexts/LiveAPIContext';
import { useConversations } from '../../../contexts/ConversationContext';
import { useDevices } from '../../../contexts/DevicesContext';
import { useVoiceStudio } from '../../../contexts/VoiceStudioContext';
import { buildGeminiDesktopToolDeclarations } from '@/lib/desktop-tools';
import { createSystemInstructions, FIRST_GREETING_TEXT } from '@/lib/prompts';
import { buildContextSummary } from '@/lib/conversations';
import {
  CONVERSATION_STATE_LABELS,
  ConversationState,
  toCharacterVisualStatus,
} from '@/lib/conversation-state';
import {
  detectExplicitAddressPreference,
  resolveEffectiveAddressForm,
} from '@/lib/voice-gender';
import { useAgent, useUser } from '@/lib/state';
import { updateCharacterEnvironment } from '@/lib/character-activity';

export interface KeynoteCompanionProps {
  onStatusChange?: (status: CharacterStatus) => void;
}

export default function KeynoteCompanion({ onStatusChange }: KeynoteCompanionProps) {
  const {
    client,
    connected,
    connecting,
    muted,
    conversationState,
    voiceEstimate,
    connect,
    interruptResponse,
    endSession,
    setOutputMuted,
    resetVoiceEstimate,
    setConfig,
  } = useLiveAPIContext();

  const {
    selectedGeminiVoice,
    shouldMuteLiveOutput,
    speakAssistantReply,
    cancelAssistantSpeech,
    stopPreview,
  } = useVoiceStudio();

  const {
    messages,
    restoredFromHistory,
    activeAddressForm,
    hasGreetedActive,
    markGreetedActive,
    hasOwnerGreeted,
    markOwnerGreeted,
    startNewConversation,
    clearSession,
    appendTranscriptChunk,
    finalizeTurn,
    markLastAssistantInterrupted,
    setConversationAddressForm,
  } = useConversations();

  const { activeDevice, executeGeminiTool } = useDevices();

  const user = useUser();
  const { current } = useAgent();
  const [panelHidden, setPanelHidden] = useState(false);

  const topicTextRef = useRef('');
  const lastUserTurnTextRef = useRef('');
  const lastAssistantTurnTextRef = useRef('');
  const lastTapAtRef = useRef(0);
  const scrollEndRef = useRef<HTMLDivElement>(null);

  // Sync Gemini Live output mute state so Browser Voice NEVER speaks in parallel with Gemini Live audio
  useEffect(() => {
    setOutputMuted(shouldMuteLiveOutput);
    if (!shouldMuteLiveOutput) {
      cancelAssistantSpeech();
    }
  }, [shouldMuteLiveOutput, setOutputMuted, cancelAssistantSpeech]);

  // Stop any voice preview when a real Live conversation begins
  useEffect(() => {
    if (connected) {
      stopPreview();
    }
  }, [connected, stopPreview]);

  const effectiveAddress = resolveEffectiveAddressForm(activeAddressForm, voiceEstimate);
  const explicitAddressLocked = activeAddressForm !== 'auto';

  const buildLiveConfig = useCallback(
    (resumingContext: boolean) => {
      const contextSummary = buildContextSummary(messages, 2400);
      const isResuming = resumingContext || messages.length > 0;
      const desktopFns =
        activeDevice && activeDevice.online && !activeDevice.controlPaused
          ? buildGeminiDesktopToolDeclarations(activeDevice.permissions)
          : [];
      const tools: any[] = [{ googleSearch: {} }];
      if (desktopFns.length > 0) {
        tools.push({ functionDeclarations: desktopFns });
      }
      return {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: selectedGeminiVoice || current.voice },
          },
        },
        tools,
        systemInstruction: {
          parts: [
            {
              text: createSystemInstructions(current, user, {
                addressPresentation: effectiveAddress,
                explicitAddressLocked,
                conversationContext: contextSummary,
                isResuming,
                activeDesktopDevice: activeDevice
                  ? {
                      deviceName: activeDevice.deviceName,
                      online: activeDevice.online,
                      controlPaused: activeDevice.controlPaused,
                    }
                  : null,
              }),
            },
          ],
        },
      };
    },
    [messages, current, selectedGeminiVoice, user, effectiveAddress, explicitAddressLocked, activeDevice]
  );

  // Sync baseline config whenever agent, user, address form, or context updates
  useEffect(() => {
    setConfig(buildLiveConfig(messages.length > 0));
  }, [setConfig, buildLiveConfig, messages.length]);

  // Propagate honest visual status to App (for WaveformBar / ControlTray accents)
  useEffect(() => {
    onStatusChange?.(toCharacterVisualStatus(conversationState, muted));
  }, [conversationState, muted, onStatusChange]);

  // Stream transcripts into persistent ConversationContext (NEVER cleared on disconnect!)
  useEffect(() => {
    const onTranscript = (entry: { role: 'user' | 'assistant'; text: string }) => {
      if (!entry.text || !entry.text.trim()) return;
      if (entry.role === 'user') {
        topicTextRef.current = (topicTextRef.current + entry.text).slice(-1000);
        lastUserTurnTextRef.current = (lastUserTurnTextRef.current + entry.text).slice(-400);
        updateCharacterEnvironment(topicTextRef.current);

        // Honor explicit user corrections to grammatical gender/address immediately
        const detectedPref = detectExplicitAddressPreference(lastUserTurnTextRef.current);
        if (detectedPref && detectedPref !== activeAddressForm) {
          setConversationAddressForm(detectedPref);
        }
      } else {
        lastAssistantTurnTextRef.current += entry.text;
      }
      setPanelHidden(false);
      appendTranscriptChunk(entry.role, entry.text);
    };

    const onTurnComplete = () => {
      const assistantReply = lastAssistantTurnTextRef.current.trim();
      lastUserTurnTextRef.current = '';
      lastAssistantTurnTextRef.current = '';
      topicTextRef.current = '';
      finalizeTurn();
      // Only speaks when Browser Voice mode with an Arabic device voice is active (Live audio is muted)
      if (assistantReply && shouldMuteLiveOutput) {
        speakAssistantReply(assistantReply);
      }
    };

    const onServerInterrupted = () => {
      lastAssistantTurnTextRef.current = '';
      cancelAssistantSpeech();
      markLastAssistantInterrupted();
    };

    const onOwnerStatus = (status: { verified: boolean }) => {
      if (status?.verified) {
        markOwnerGreeted();
      }
    };

    const onToolCall = async (toolCall: { functionCalls?: Array<{ id: string; name: string; args?: Record<string, unknown> }> }) => {
      const calls = toolCall?.functionCalls || [];
      if (!calls.length) return;
      const functionResponses = [];
      for (const call of calls) {
        const receipt = await executeGeminiTool(call.name, call.args || {});
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: {
            status: receipt.status,
            ok: receipt.status === 'ok',
            message: receipt.message,
            data: receipt.data || {},
          },
        });
      }
      client.sendToolResponse({ functionResponses });
    };

    client.on('transcript', onTranscript);
    client.on('turncomplete', onTurnComplete);
    client.on('interrupted', onServerInterrupted);
    client.on('ownerstatus', onOwnerStatus);
    client.on('toolcall', onToolCall);
    return () => {
      client.off('transcript', onTranscript);
      client.off('turncomplete', onTurnComplete);
      client.off('interrupted', onServerInterrupted);
      client.off('ownerstatus', onOwnerStatus);
      client.off('toolcall', onToolCall);
    };
  }, [
    client,
    activeAddressForm,
    shouldMuteLiveOutput,
    speakAssistantReply,
    cancelAssistantSpeech,
    appendTranscriptChunk,
    finalizeTurn,
    markLastAssistantInterrupted,
    setConversationAddressForm,
    markOwnerGreeted,
    executeGeminiTool,
  ]);

  // Send the short Egyptian Arabic greeting ONLY ONCE on a brand-new empty conversation.
  // Never replay on interruption, reconnection, or restored conversations.
  useEffect(() => {
    if (!connected) return;
    if (hasGreetedActive() || messages.length > 0) return;
    markGreetedActive();
    client.send(
      {
        text: `قول التحية دي بالظبط وباختصار من غير أي إضافات أو تعريف بالشركة: "${FIRST_GREETING_TEXT}"`,
      },
      true
    );
  }, [client, connected, hasGreetedActive, markGreetedActive, messages.length]);

  const showConversation = messages.length > 0 && !panelHidden;

  useEffect(() => {
    if (!showConversation) return;
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, showConversation]);

  /**
   * Direct tap on the 3D robot character:
   * - SPEAKING / THINKING -> INTERRUPT playback immediately (keeps session, mic, and history!).
   * - IDLE / ERROR -> starts or resumes conversation WITH preserved tab session context.
   * - LISTENING / INTERRUPTED -> ignores accidental double-taps (never destroys session!).
   */
  const handleTapTalk = useCallback(() => {
    const now = performance.now();
    if (now - lastTapAtRef.current < 350) return;
    lastTapAtRef.current = now;

    if (connecting) return;

    if (
      conversationState === ConversationState.SPEAKING ||
      conversationState === ConversationState.THINKING
    ) {
      lastAssistantTurnTextRef.current = '';
      cancelAssistantSpeech();
      interruptResponse();
      markLastAssistantInterrupted();
      return;
    }

    if (
      conversationState === ConversationState.LISTENING ||
      conversationState === ConversationState.INTERRUPTED
    ) {
      // Do NOT end or restart the active session on accidental tap
      return;
    }

    void connect(buildLiveConfig(messages.length > 0), {
      skipOwnerGreeting: hasOwnerGreeted(),
    });
  }, [
    connecting,
    conversationState,
    cancelAssistantSpeech,
    interruptResponse,
    markLastAssistantInterrupted,
    connect,
    buildLiveConfig,
    hasOwnerGreeted,
    messages.length,
  ]);

  const handleEndSession = useCallback(() => {
    lastAssistantTurnTextRef.current = '';
    cancelAssistantSpeech();
    stopPreview();
    endSession();
    clearSession();
    resetVoiceEstimate();
    setPanelHidden(false);
  }, [cancelAssistantSpeech, stopPreview, endSession, clearSession, resetVoiceEstimate]);

  const handleNewSession = useCallback(() => {
    lastAssistantTurnTextRef.current = '';
    cancelAssistantSpeech();
    stopPreview();
    if (connected) endSession();
    startNewConversation();
    resetVoiceEstimate();
    setPanelHidden(false);
  }, [cancelAssistantSpeech, stopPreview, connected, endSession, startNewConversation, resetVoiceEstimate]);

  const statusLabel =
    connected && muted && conversationState === ConversationState.LISTENING
      ? 'الميكروفون مكتوم'
      : conversationState === ConversationState.IDLE && messages.length > 0
        ? 'اضغط لمتابعة المحادثة'
        : CONVERSATION_STATE_LABELS[conversationState];

  const visualStatus = toCharacterVisualStatus(conversationState, muted);
  const pillClass =
    conversationState === ConversationState.INTERRUPTED
      ? 'is-interrupted'
      : `is-${visualStatus}`;

  const tapAriaLabel =
    conversationState === ConversationState.SPEAKING
      ? 'مقاطعة ابن رمضان للتحدث الآن'
      : connected
        ? 'جلسة صوتية نشطة'
        : messages.length > 0
          ? 'متابعة المحادثة مع ابن رمضان'
          : 'اضغط على ابن رمضان للتحدث';

  return (
    <div className={`keynote-companion glb-companion${showConversation ? ' has-conversation' : ''}`}>
      <GlbCharacterStage
        onTapTalk={handleTapTalk}
        compact={showConversation}
        tapLabel={tapAriaLabel}
      />

      <div className="companion-hud-stack">
        <div className="companion-status-row">
          {conversationState === ConversationState.IDLE ||
          conversationState === ConversationState.ERROR ||
          conversationState === ConversationState.SPEAKING ? (
            <button
              type="button"
              className={`assistant-status-pill is-interactive ${pillClass}`}
              onClick={handleTapTalk}
              aria-label={statusLabel}
            >
              <span className="material-symbols-outlined assistant-status-icon" aria-hidden="true">
                {conversationState === ConversationState.ERROR
                  ? 'error_outline'
                  : conversationState === ConversationState.SPEAKING
                    ? 'front_hand'
                    : 'touch_app'}
              </span>
              <span>
                {conversationState === ConversationState.SPEAKING
                  ? 'بيتكلم... اضغط للمقاطعة'
                  : statusLabel}
              </span>
            </button>
          ) : (
            <div className={`assistant-status-pill ${pillClass}`} role="status" aria-live="polite">
              <span className="assistant-status-dot" aria-hidden="true" />
              <span>{statusLabel}</span>
            </div>
          )}

          {connected && (
            <button
              type="button"
              className="end-conversation-chip"
              onClick={handleEndSession}
              aria-label="إنهاء الجلسة"
              title="إنهاء الجلسة ومسح بياناتها المؤقتة"
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                call_end
              </span>
              <span>إنهاء الجلسة</span>
            </button>
          )}

          {messages.length > 0 && (
            <button
              type="button"
              className="new-session-chip"
              onClick={handleNewSession}
              aria-label="محادثة جديدة"
              title="بدء محادثة جديدة بجلسة منفصلة"
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                add_comment
              </span>
              <span>محادثة جديدة</span>
            </button>
          )}
        </div>

        {restoredFromHistory && !connected && messages.length > 0 && (
          <div className="restored-context-banner" role="status">
            <span className="material-symbols-outlined" aria-hidden="true">
              history
            </span>
            <span>جلسة مستعادة — اضغط للمتابعة من آخر نقطة</span>
          </div>
        )}

        {messages.length > 0 && panelHidden && (
          <button
            type="button"
            className="conversation-restore-btn"
            onClick={() => setPanelHidden(false)}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              chat
            </span>
            <span>إظهار نص المحادثة ({messages.length})</span>
          </button>
        )}

        {showConversation && (
          <section className="conversation-panel" role="log" aria-live="polite" aria-label="سجل المحادثة">
            <div className="conversation-panel-header">
              <span className="conversation-panel-title">
                المحادثة ({messages.length})
              </span>
              <button
                type="button"
                className="conversation-panel-close"
                onClick={() => setPanelHidden(true)}
                aria-label="إخفاء نص المحادثة"
                title="إخفاء"
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  close
                </span>
              </button>
            </div>
            <div className="conversation-panel-scroll">
              {messages.map(msg => (
                <div
                  key={msg.id}
                  className={`conversation-msg is-${msg.role}${msg.interrupted ? ' is-interrupted' : ''}`}
                >
                  <div className="conversation-msg-meta">
                    <span className="conversation-msg-role">
                      {msg.role === 'user' ? 'أنت' : 'ابن رمضان'}
                    </span>
                    {msg.interrupted && (
                      <span className="conversation-msg-badge">تمت المقاطعة</span>
                    )}
                  </div>
                  <p className="conversation-msg-text" dir="auto">
                    {msg.text}
                  </p>
                </div>
              ))}
              <div ref={scrollEndRef} />
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
