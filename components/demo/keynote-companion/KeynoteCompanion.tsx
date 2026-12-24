/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
*/
import { useEffect, useRef, useState } from 'react';
import { Modality } from '../../../genaiProxy';

import GlbCharacterStage, { type CharacterStatus } from '../../companion/GlbCharacterStage';
import WaveformBar from '../../portrait/WaveformBar';
import { useLiveAPIContext } from '../../../contexts/LiveAPIContext';
import { createSystemInstructions } from '@/lib/prompts';
import { useAgent, useUser } from '@/lib/state';
import { updateCharacterEnvironment } from '@/lib/character-activity';

const STATUS_LABELS: Record<CharacterStatus, string> = {
  idle: 'جاهز للمحادثة',
  listening: 'بيسمعك...',
  speaking: 'بيتكلم...',
  thinking: 'بيفكر...',
  executing: 'جاري تنفيذ الطلب...',
  success: 'تمت العملية',
  error: 'حدث خطأ',
  muted: 'الميكروفون غير نشط',
};

type TranscriptEntry = { id: number; role: 'user' | 'assistant'; text: string };

export default function KeynoteCompanion() {
  const { client, connected, setConfig } = useLiveAPIContext();
  const user = useUser();
  const { current } = useAgent();
  const [status, setStatus] = useState<CharacterStatus>('idle');
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const entryId = useRef(0);
  const lastRole = useRef<TranscriptEntry['role'] | null>(null);
  const topicText = useRef('');
  const transcriptRef = useRef<HTMLDivElement>(null);
  const followTranscript = useRef(true);
  const sentGreetingRef = useRef(false);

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
      const append = lastRole.current === entry.role;
      lastRole.current = entry.role;
      const id = ++entryId.current;
      if (entry.role === 'user') {
        topicText.current = (topicText.current + entry.text).slice(-1000);
        updateCharacterEnvironment(topicText.current);
      }
      setEntries(previous => {
        const last = previous[previous.length - 1];
        if (append && last?.role === entry.role) {
          return [...previous.slice(0, -1), { ...last, text: (last.text + entry.text).slice(-20000) }];
        }
        return [...previous, { id, ...entry }].slice(-100);
      });
    };
    const onTurnComplete = () => { lastRole.current = null; topicText.current = ''; };
    client.on('transcript', onTranscript);
    client.on('turncomplete', onTurnComplete);
    return () => { client.off('transcript', onTranscript); client.off('turncomplete', onTurnComplete); };
  }, [client]);

  useEffect(() => {
    const panel = transcriptRef.current;
    if (panel && followTranscript.current) panel.scrollTop = panel.scrollHeight;
  }, [entries]);

  // Initiate the session once per Live API connection so follow-up turn-taking stays clean
  useEffect(() => {
    if (!connected) {
      sentGreetingRef.current = false;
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

  const waveColor =
    status === 'speaking'
      ? '#00d4ff'
      : status === 'listening'
        ? '#3ef2ff'
        : status === 'muted'
          ? '#64748b'
          : '#38bdf8';

  return (
    <div className={`keynote-companion glb-companion ${entries.length ? 'has-transcript' : ''}`}>
      <GlbCharacterStage onStatusChange={setStatus} />
      <div className={`assistant-status-pill is-${status}`} role="status" aria-live="polite">
        <span className="assistant-status-dot" aria-hidden="true" />
        <span>{STATUS_LABELS[status]}</span>
      </div>
      <WaveformBar color={waveColor} />
      <section className="conversation-panel" aria-label="نص المحادثة">
        <div className="conversation-heading">المحادثة</div>
        <div ref={transcriptRef} className="conversation-scroll" role="log" aria-live="polite"
          onScroll={event => {
            const panel = event.currentTarget;
            followTranscript.current = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 40;
          }}>
          {entries.length ? entries.map(entry => <div className="conversation-entry" key={entry.id}>
            <span className="conversation-role">{entry.role === 'user' ? 'أنت' : 'ابن رمضان AI'}</span>
            <p dir="auto">{entry.text}</p>
          </div>) : <p className="conversation-empty">هيظهر نص المحادثة هنا عند توفر التفريغ الصوتي.</p>}
        </div>
      </section>
    </div>
  );
}
