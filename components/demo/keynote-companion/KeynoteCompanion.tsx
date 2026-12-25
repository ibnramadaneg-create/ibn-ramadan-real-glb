/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Modality } from '../../../genaiProxy';

import GlbCharacterStage, { type CharacterStatus } from '../../companion/GlbCharacterStage';
import { useLiveAPIContext } from '../../../contexts/LiveAPIContext';
import { createSystemInstructions } from '@/lib/prompts';
import { useAgent, useUser } from '@/lib/state';
import { updateCharacterEnvironment } from '@/lib/character-activity';

const STATUS_LABELS: Record<CharacterStatus, string> = {
  idle: 'اضغط على ابن رمضان للتحدث',
  connecting: 'جاري الاتصال...',
  listening: 'بيسمع...',
  thinking: 'بيفكر...',
  speaking: 'بيتكلم...',
  executing: 'جاري تنفيذ الطلب...',
  success: 'تمت العملية',
  error: 'حدث خطأ — اضغط للمحاولة',
  muted: 'الميكروفون مكتوم',
};

type TranscriptEntry = { id: number; role: 'user' | 'assistant'; text: string };

export interface KeynoteCompanionProps {
  onStatusChange?: (status: CharacterStatus) => void;
}

export default function KeynoteCompanion({ onStatusChange }: KeynoteCompanionProps) {
  const { client, connected, connecting, connect, disconnect, setConfig } = useLiveAPIContext();
  const user = useUser();
  const { current } = useAgent();
  const [status, setStatus] = useState<CharacterStatus>('idle');
  const [messages, setMessages] = useState<TranscriptEntry[]>([]);
  const [panelHidden, setPanelHidden] = useState(false);
  const entryId = useRef(0);
  const lastRole = useRef<TranscriptEntry['role'] | null>(null);
  const topicText = useRef('');
  const sentGreetingRef = useRef(false);
  const scrollEndRef = useRef<HTMLDivElement>(null);

  const handleStatusChange = useCallback(
    (next: CharacterStatus) => {
      setStatus(next);
      onStatusChange?.(next);
    },
    [onStatusChange]
  );

  // Set the configuration for the Live API
  useEffect(() => {
    setConfig({
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: current.voice },
        },
      },
      tools: [{ googleSearch: {} }],
      systemInstruction: {
        parts: [
          {
            text: createSystemInstructions(current, user),
          },
        ],
      },
    });
  }, [setConfig, user, current]);

  useEffect(() => {
    const onTranscript = (entry: { role: 'user' | 'assistant'; text: string }) => {
      if (!entry.text || !entry.text.trim()) return;
      const append = lastRole.current === entry.role;
      lastRole.current = entry.role;
      const id = ++entryId.current;
      if (entry.role === 'user') {
        topicText.current = (topicText.current + entry.text).slice(-1000);
        updateCharacterEnvironment(topicText.current);
      }
      setPanelHidden(false);
      setMessages(prev => {
        if (append && prev.length > 0 && prev[prev.length - 1].role === entry.role) {
          const updated = [...prev];
          updated[updated.length - 1] = {
            ...updated[updated.length - 1],
            text: updated[updated.length - 1].text + entry.text,
          };
          return updated;
        }
        return [...prev.slice(-39), { id, role: entry.role, text: entry.text }];
      });
    };
    const onTurnComplete = () => {
      lastRole.current = null;
      topicText.current = '';
    };
    client.on('transcript', onTranscript);
    client.on('turncomplete', onTurnComplete);
    return () => {
      client.off('transcript', onTranscript);
      client.off('turncomplete', onTurnComplete);
    };
  }, [client]);

  // Initiate the session once per Live API connection so follow-up turn-taking stays clean
  useEffect(() => {
    if (!connected) {
      sentGreetingRef.current = false;
      setMessages([]);
      setPanelHidden(false);
      return;
    }
    if (sentGreetingRef.current) return;
    sentGreetingRef.current = true;
    client.send(
      {
        text: 'رحّب بالمستخدم وعرّف بنفسك باختصار ولطف باللهجة المصرية، ثم اسأله كيف تقدر تساعده.',
      },
      true
    );
  }, [client, connected]);

  const showConversation = messages.length > 0 && !panelHidden;

  useEffect(() => {
    if (!showConversation) return;
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, showConversation]);

  const handleTapTalk = useCallback(() => {
    if (connecting) return;
    if (connected) {
      disconnect();
    } else {
      void connect();
    }
  }, [connecting, connected, connect, disconnect]);

  return (
    <div className={`keynote-companion glb-companion${showConversation ? ' has-conversation' : ''}`}>
      <GlbCharacterStage
        onStatusChange={handleStatusChange}
        onTapTalk={handleTapTalk}
        compact={showConversation}
        tapLabel={connected ? 'إيقاف المحادثة الصوتية مع ابن رمضان' : 'اضغط على ابن رمضان للتحدث'}
      />

      <div className="companion-hud-stack">
        {status === 'idle' || status === 'error' ? (
          <button
            type="button"
            className={`assistant-status-pill is-interactive is-${status}`}
            onClick={handleTapTalk}
            aria-label={STATUS_LABELS[status]}
          >
            <span className="material-symbols-outlined assistant-status-icon" aria-hidden="true">
              {status === 'error' ? 'error_outline' : 'touch_app'}
            </span>
            <span>{STATUS_LABELS[status]}</span>
          </button>
        ) : (
          <div className={`assistant-status-pill is-${status}`} role="status" aria-live="polite">
            <span className="assistant-status-dot" aria-hidden="true" />
            <span>{STATUS_LABELS[status]}</span>
          </div>
        )}

        {messages.length > 0 && panelHidden && (
          <button
            type="button"
            className="conversation-restore-btn"
            onClick={() => setPanelHidden(false)}
          >
            <span className="material-symbols-outlined" aria-hidden="true">chat</span>
            <span>إظهار نص المحادثة</span>
          </button>
        )}

        {showConversation && (
          <section className="conversation-panel" role="log" aria-live="polite" aria-label="سجل المحادثة">
            <div className="conversation-panel-header">
              <span className="conversation-panel-title">المحادثة</span>
              <button
                type="button"
                className="conversation-panel-close"
                onClick={() => setPanelHidden(true)}
                aria-label="إخفاء نص المحادثة"
                title="إخفاء"
              >
                <span className="material-symbols-outlined" aria-hidden="true">close</span>
              </button>
            </div>
            <div className="conversation-panel-scroll">
              {messages.map(msg => (
                <div key={msg.id} className={`conversation-msg is-${msg.role}`}>
                  <span className="conversation-msg-role">
                    {msg.role === 'user' ? 'أنت' : 'ابن رمضان AI'}
                  </span>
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
