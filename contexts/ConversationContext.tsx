/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { sanitizeTranscriptText, type StoredMessage } from '@/lib/conversations';
import type { AddressForm } from '@/lib/conversation-state';

const SESSION_STORAGE_KEY = 'ibn_ramadan_guest_session_v1';
const MAX_SESSION_MESSAGES = 200;

interface StoredGuestSession {
  sessionId: string;
  messages: StoredMessage[];
  greeted: boolean;
  ownerGreeted: boolean;
  addressForm: AddressForm;
  createdAtMs: number;
  updatedAtMs: number;
}

function createCryptoSessionId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `sess_${crypto.randomUUID().replace(/-/g, '')}`;
    }
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
      return `sess_${hex}`;
    }
  } catch {}
  return `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function isValidAddressForm(val: unknown): val is AddressForm {
  return val === 'auto' || val === 'masculine' || val === 'feminine' || val === 'neutral';
}

function loadGuestSession(): { data: StoredGuestSession; restored: boolean } {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) {
      throw new Error('no sessionStorage');
    }
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) {
      const now = Date.now();
      return {
        data: {
          sessionId: createCryptoSessionId(),
          messages: [],
          greeted: false,
          ownerGreeted: false,
          addressForm: 'auto',
          createdAtMs: now,
          updatedAtMs: now,
        },
        restored: false,
      };
    }
    const parsed = JSON.parse(raw) as Partial<StoredGuestSession>;
    if (!parsed || typeof parsed.sessionId !== 'string' || !/^sess_[a-zA-Z0-9_-]{8,80}$/.test(parsed.sessionId)) {
      throw new Error('invalid session');
    }
    const rawMsgs = Array.isArray(parsed.messages) ? parsed.messages.slice(-MAX_SESSION_MESSAGES) : [];
    const messages: StoredMessage[] = rawMsgs
      .filter(
        m =>
          m &&
          typeof m.id === 'string' &&
          (m.role === 'user' || m.role === 'assistant') &&
          typeof m.text === 'string' &&
          m.text.trim().length > 0
      )
      .map((m, idx) => ({
        id: m.id.slice(0, 64),
        ownerId: 'guest-tab',
        conversationId: parsed.sessionId!,
        role: m.role,
        text: sanitizeTranscriptText(m.text),
        interrupted: Boolean(m.interrupted),
        order: typeof m.order === 'number' ? m.order : idx + 1,
        createdAtMs: typeof m.createdAtMs === 'number' ? m.createdAtMs : Date.now(),
      }));

    return {
      data: {
        sessionId: parsed.sessionId,
        messages,
        greeted: Boolean(parsed.greeted) || messages.length > 0,
        ownerGreeted: Boolean(parsed.ownerGreeted),
        addressForm: isValidAddressForm(parsed.addressForm) ? parsed.addressForm : 'auto',
        createdAtMs: typeof parsed.createdAtMs === 'number' ? parsed.createdAtMs : Date.now(),
        updatedAtMs: typeof parsed.updatedAtMs === 'number' ? parsed.updatedAtMs : Date.now(),
      },
      restored: messages.length > 0,
    };
  } catch {
    const now = Date.now();
    return {
      data: {
        sessionId: createCryptoSessionId(),
        messages: [],
        greeted: false,
        ownerGreeted: false,
        addressForm: 'auto',
        createdAtMs: now,
        updatedAtMs: now,
      },
      restored: false,
    };
  }
}

function persistGuestSession(session: StoredGuestSession): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota or private browsing restrictions gracefully
  }
}

function clearGuestSessionStorage(): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {}
}

export interface ConversationContextValue {
  /** Random client-tab Session ID (UX continuity only — NEVER used as auth or security). */
  sessionId: string;
  activeConversationId: string;
  messages: StoredMessage[];
  restoredFromHistory: boolean;
  activeAddressForm: AddressForm;
  hasGreetedActive: () => boolean;
  markGreetedActive: () => void;
  ownerGreeted: boolean;
  hasOwnerGreeted: () => boolean;
  markOwnerGreeted: () => void;
  /** Explicitly clears the current tab session and starts fresh with a brand-new Session ID. */
  startNewConversation: () => void;
  /** Explicitly wipes the ended session context and sessionStorage data. */
  clearSession: () => void;
  appendTranscriptChunk: (role: 'user' | 'assistant', chunk: string) => void;
  finalizeTurn: () => void;
  markLastAssistantInterrupted: () => void;
  setConversationAddressForm: (form: AddressForm) => void;
}

const ConversationContext = createContext<ConversationContextValue | undefined>(undefined);

export function ConversationProvider({ children }: { children: ReactNode }) {
  const initialRef = useRef<{ data: StoredGuestSession; restored: boolean } | null>(null);
  if (!initialRef.current) {
    initialRef.current = loadGuestSession();
  }

  const [sessionId, setSessionId] = useState<string>(initialRef.current.data.sessionId);
  const [messages, setMessages] = useState<StoredMessage[]>(initialRef.current.data.messages);
  const [restoredFromHistory, setRestoredFromHistory] = useState<boolean>(initialRef.current.restored);
  const [ownerGreeted, setOwnerGreeted] = useState<boolean>(initialRef.current.data.ownerGreeted);
  const [activeAddressForm, setActiveAddressForm] = useState<AddressForm>(
    initialRef.current.data.addressForm
  );

  const sessionIdRef = useRef<string>(initialRef.current.data.sessionId);
  const messagesRef = useRef<StoredMessage[]>(initialRef.current.data.messages);
  const greetedRef = useRef<boolean>(initialRef.current.data.greeted);
  const ownerGreetedRef = useRef<boolean>(initialRef.current.data.ownerGreeted);
  const addressFormRef = useRef<AddressForm>(initialRef.current.data.addressForm);
  const createdAtRef = useRef<number>(initialRef.current.data.createdAtMs);
  const orderCounterRef = useRef<number>(
    initialRef.current.data.messages.reduce((max, m) => Math.max(max, m.order), 0)
  );
  const streamingMsgRef = useRef<{
    sessionId: string;
    msgId: string;
    role: 'user' | 'assistant';
  } | null>(null);

  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    addressFormRef.current = activeAddressForm;
  }, [activeAddressForm]);

  const syncToSessionStorage = useCallback((nextMessages: StoredMessage[], nextGreeted: boolean, nextAddress: AddressForm) => {
    persistGuestSession({
      sessionId: sessionIdRef.current,
      messages: nextMessages.slice(-MAX_SESSION_MESSAGES),
      greeted: nextGreeted,
      ownerGreeted: ownerGreetedRef.current,
      addressForm: nextAddress,
      createdAtMs: createdAtRef.current,
      updatedAtMs: Date.now(),
    });
  }, []);

  // Ensure initial sessionId is persisted in the current tab immediately
  useEffect(() => {
    syncToSessionStorage(messagesRef.current, greetedRef.current, addressFormRef.current);
  }, [syncToSessionStorage]);

  const resetToFreshSession = useCallback(() => {
    clearGuestSessionStorage();
    const freshId = createCryptoSessionId();
    const now = Date.now();
    sessionIdRef.current = freshId;
    messagesRef.current = [];
    greetedRef.current = false;
    ownerGreetedRef.current = false;
    addressFormRef.current = 'auto';
    createdAtRef.current = now;
    orderCounterRef.current = 0;
    streamingMsgRef.current = null;

    setSessionId(freshId);
    setMessages([]);
    setRestoredFromHistory(false);
    setOwnerGreeted(false);
    setActiveAddressForm('auto');

    persistGuestSession({
      sessionId: freshId,
      messages: [],
      greeted: false,
      ownerGreeted: false,
      addressForm: 'auto',
      createdAtMs: now,
      updatedAtMs: now,
    });
  }, []);

  const hasGreetedActive = useCallback(() => {
    return greetedRef.current || messagesRef.current.length > 0;
  }, []);

  const markGreetedActive = useCallback(() => {
    greetedRef.current = true;
    syncToSessionStorage(messagesRef.current, true, addressFormRef.current);
  }, [syncToSessionStorage]);

  const hasOwnerGreeted = useCallback(() => {
    return ownerGreetedRef.current;
  }, []);

  const markOwnerGreeted = useCallback(() => {
    ownerGreetedRef.current = true;
    setOwnerGreeted(true);
    syncToSessionStorage(messagesRef.current, greetedRef.current, addressFormRef.current);
  }, [syncToSessionStorage]);

  const appendTranscriptChunk = useCallback(
    (role: 'user' | 'assistant', chunk: string) => {
      const cleanedChunk = sanitizeTranscriptText(chunk);
      if (!cleanedChunk) return;

      const curSession = sessionIdRef.current;
      const existing = streamingMsgRef.current;

      setMessages(prev => {
        let next: StoredMessage[];
        if (existing && existing.sessionId === curSession && existing.role === role) {
          const idx = prev.findIndex(m => m.id === existing.msgId);
          if (idx !== -1) {
            next = [...prev];
            const merged = sanitizeTranscriptText(next[idx].text + chunk);
            next[idx] = { ...next[idx], text: merged };
          } else {
            next = prev;
          }
        } else {
          const msgId = `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
          const order = ++orderCounterRef.current;
          streamingMsgRef.current = {
            sessionId: curSession,
            msgId,
            role,
          };
          next = [
            ...prev.slice(-(MAX_SESSION_MESSAGES - 1)),
            {
              id: msgId,
              ownerId: 'guest-tab',
              conversationId: curSession,
              role,
              text: cleanedChunk,
              interrupted: false,
              order,
              createdAtMs: Date.now(),
            },
          ];
        }
        messagesRef.current = next;
        greetedRef.current = true;
        syncToSessionStorage(next, true, addressFormRef.current);
        return next;
      });
    },
    [syncToSessionStorage]
  );

  const finalizeTurn = useCallback(() => {
    streamingMsgRef.current = null;
    syncToSessionStorage(messagesRef.current, greetedRef.current, addressFormRef.current);
  }, [syncToSessionStorage]);

  const markLastAssistantInterrupted = useCallback(() => {
    const pending = streamingMsgRef.current;
    setMessages(prev => {
      let targetId = pending && pending.role === 'assistant' ? pending.msgId : null;
      if (!targetId) {
        const lastAssistant = [...prev].reverse().find(m => m.role === 'assistant');
        targetId = lastAssistant && !lastAssistant.interrupted ? lastAssistant.id : null;
      }
      if (!targetId) return prev;
      const next = prev.map(m => (m.id === targetId ? { ...m, interrupted: true } : m));
      messagesRef.current = next;
      syncToSessionStorage(next, greetedRef.current, addressFormRef.current);
      return next;
    });
    streamingMsgRef.current = null;
  }, [syncToSessionStorage]);

  const setConversationAddressForm = useCallback(
    (form: AddressForm) => {
      addressFormRef.current = form;
      setActiveAddressForm(form);
      syncToSessionStorage(messagesRef.current, greetedRef.current, form);
    },
    [syncToSessionStorage]
  );

  return (
    <ConversationContext.Provider
      value={{
        sessionId,
        activeConversationId: sessionId,
        messages,
        restoredFromHistory,
        activeAddressForm,
        hasGreetedActive,
        markGreetedActive,
        ownerGreeted,
        hasOwnerGreeted,
        markOwnerGreeted,
        startNewConversation: resetToFreshSession,
        clearSession: resetToFreshSession,
        appendTranscriptChunk,
        finalizeTurn,
        markLastAssistantInterrupted,
        setConversationAddressForm,
      }}
    >
      {children}
    </ConversationContext.Provider>
  );
}

export function useConversations(): ConversationContextValue {
  const ctx = useContext(ConversationContext);
  if (!ctx) {
    throw new Error('useConversations must be used within a ConversationProvider');
  }
  return ctx;
}
