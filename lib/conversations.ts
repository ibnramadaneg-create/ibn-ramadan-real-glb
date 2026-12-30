/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import type { AddressForm } from './conversation-state';

// Blueprint validation constants (mirrored verbatim from firebase-blueprint.json)
const ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
export const MAX_TITLE_LEN = 120;
export const MAX_PREVIEW_LEN = 240;
export const MAX_PROJECT_TAG_LEN = 60;
export const MAX_MESSAGE_LEN = 8000;
export const MAX_DISPLAY_NAME_LEN = 120;
export const MAX_EMAIL_LEN = 254;
export const MAX_PHOTO_URL_LEN = 1024;

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  addressForm: AddressForm;
  createdAt?: Timestamp | Date | null;
  updatedAt?: Timestamp | Date | null;
}

export interface ConversationSummary {
  id: string;
  ownerId: string;
  title: string;
  preview: string;
  isProject: boolean;
  projectTag: string;
  addressForm: AddressForm;
  messageCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface StoredMessage {
  id: string;
  ownerId: string;
  conversationId: string;
  role: 'user' | 'assistant';
  text: string;
  interrupted: boolean;
  order: number;
  createdAtMs: number;
}

function clampStr(val: string, maxLen: number): string {
  const cleaned = String(val ?? '').trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function safeTimestampMs(val: unknown): number {
  if (!val) return Date.now();
  if (typeof (val as Timestamp).toMillis === 'function') {
    return (val as Timestamp).toMillis();
  }
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'number') return val;
  return Date.now();
}

export function sanitizePhotoUrl(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (trimmed.length <= MAX_PHOTO_URL_LEN && /^https:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

/**
 * Redacts obvious credential/secret patterns before persisting conversation transcripts.
 */
export function sanitizeTranscriptText(raw: string): string {
  let out = String(raw ?? '').trim();
  out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[تم إخفاء مفتاح خاص]');
  out = out.replace(/AIza[0-9A-Za-z\-_]{16,}/g, '[تم إخفاء مفتاح]');
  out = out.replace(/sk-[0-9A-Za-z\-_]{16,}/g, '[تم إخفاء مفتاح]');
  out = out.replace(/(?:ghp_|gho_|github_pat_)[0-9A-Za-z_]{16,}/g, '[تم إخفاء رمز]');
  out = out.replace(/AKIA[0-9A-Z]{16}/g, '[تم إخفاء مفتاح]');
  out = out.replace(/xox[baprs]-[0-9A-Za-z\-]{10,}/g, '[تم إخفاء رمز]');
  out = out.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [تم إخفاء الرمز]');
  out = out.replace(/\b(password|passwd|api[_\s-]?key|client[_\s-]?secret|access[_\s-]?token)\s*[:=]\s*['"]?[^\s'",;]{6,}['"]?/gi, '$1: [تم إخفاء القيمة]');
  return out.length > MAX_MESSAGE_LEN ? out.slice(0, MAX_MESSAGE_LEN) : out;
}

export function generateSafeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  const candidate = `${prefix}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
  return candidate.slice(0, 64);
}

/**
 * Generates a short Arabic conversation title directly from actual user content.
 */
export function generateArabicTitle(firstUserText: string): string {
  const clean = sanitizeTranscriptText(firstUserText)
    .replace(/\s+/g, ' ')
    .replace(/[.,!؟،;:]+$/g, '')
    .trim();
  if (!clean) return 'محادثة جديدة';
  const words = clean.split(' ').slice(0, 6).join(' ');
  const clipped = words.length > 44 ? words.slice(0, 44).trim() + '…' : words;
  return clampStr(clipped || 'محادثة جديدة', MAX_TITLE_LEN);
}

/**
 * Formats recent saved turns as compact historical context for Gemini Live
 * without repeating the initial greeting.
 */
export function buildContextSummary(messages: StoredMessage[], maxChars = 2400): string {
  if (!messages.length) return '';
  const recent = messages.slice(-16);
  const lines: string[] = [];
  let total = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const m = recent[i];
    const speaker = m.role === 'user' ? 'المستخدم' : 'ابن رمضان';
    const tag = m.interrupted ? ' [توقف بسبب مقاطعة]' : '';
    const snippet = m.text.length > 360 ? m.text.slice(0, 360) + '…' : m.text;
    const line = `${speaker}${tag}: ${snippet}`;
    if (total + line.length + 1 > maxChars && lines.length > 0) break;
    lines.unshift(line);
    total += line.length + 1;
  }
  return lines.join('\n');
}

export function assertValidId(id: string, label: string): void {
  if (!ID_RE.test(id)) {
    throw new Error(`Invalid ${label}`);
  }
}

// --- User Profile ---
export async function syncUserProfile(params: {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
}): Promise<UserProfile> {
  assertValidId(params.uid, 'uid');
  const path = `users/${params.uid}`;
  const ref = doc(db, 'users', params.uid);
  const safeDisplay = clampStr(params.displayName || 'مستخدم Google', MAX_DISPLAY_NAME_LEN);
  const safeEmail = clampStr(params.email || '', MAX_EMAIL_LEN);
  const safePhoto = sanitizePhotoUrl(params.photoURL);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const created: UserProfile = {
        uid: params.uid,
        displayName: safeDisplay,
        email: safeEmail,
        photoURL: safePhoto,
        addressForm: 'auto',
      };
      await setDoc(ref, {
        ...created,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return created;
    }

    const existing = snap.data() as Partial<UserProfile>;
    const nextProfile: UserProfile = {
      uid: params.uid,
      displayName: safeDisplay,
      email: safeEmail,
      photoURL: safePhoto,
      addressForm:
        existing.addressForm === 'masculine' ||
        existing.addressForm === 'feminine' ||
        existing.addressForm === 'neutral'
          ? existing.addressForm
          : 'auto',
    };

    // Skip no-op writes to stay quota-efficient
    if (
      existing.displayName !== safeDisplay ||
      existing.email !== safeEmail ||
      existing.photoURL !== safePhoto
    ) {
      await updateDoc(ref, {
        displayName: safeDisplay,
        email: safeEmail,
        photoURL: safePhoto,
        updatedAt: serverTimestamp(),
      });
    }
    return nextProfile;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveUserAddressPreference(
  uid: string,
  addressForm: AddressForm
): Promise<void> {
  assertValidId(uid, 'uid');
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      addressForm,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// --- Conversations ---
export async function listConversations(uid: string): Promise<ConversationSummary[]> {
  assertValidId(uid, 'uid');
  const path = `users/${uid}/conversations`;
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      limit(60)
    );
    const snap = await getDocs(q);
    const items: ConversationSummary[] = snap.docs.map(d => {
      const data = d.data();
      return {
        id: String(data.id || d.id),
        ownerId: String(data.ownerId || uid),
        title: String(data.title || 'محادثة جديدة'),
        preview: String(data.preview || ''),
        isProject: Boolean(data.isProject),
        projectTag: String(data.projectTag || ''),
        addressForm:
          data.addressForm === 'masculine' ||
          data.addressForm === 'feminine' ||
          data.addressForm === 'neutral'
            ? data.addressForm
            : 'auto',
        messageCount: typeof data.messageCount === 'number' ? data.messageCount : 0,
        createdAtMs: safeTimestampMs(data.createdAt),
        updatedAtMs: safeTimestampMs(data.updatedAt),
      };
    });
    // Sort latest first in memory to avoid requiring a custom composite index
    items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadConversationMessages(
  uid: string,
  conversationId: string
): Promise<StoredMessage[]> {
  assertValidId(uid, 'uid');
  assertValidId(conversationId, 'conversationId');
  const path = `users/${uid}/conversations/${conversationId}/messages`;
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      limit(200)
    );
    const snap = await getDocs(q);
    const messages: StoredMessage[] = snap.docs.map(d => {
      const data = d.data();
      return {
        id: String(data.id || d.id),
        ownerId: String(data.ownerId || uid),
        conversationId: String(data.conversationId || conversationId),
        role: data.role === 'user' ? 'user' : 'assistant',
        text: String(data.text || ''),
        interrupted: Boolean(data.interrupted),
        order: typeof data.order === 'number' ? data.order : 0,
        createdAtMs: safeTimestampMs(data.createdAt),
      };
    });
    messages.sort((a, b) => a.order - b.order || a.createdAtMs - b.createdAtMs);
    return messages;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createConversationWithMessage(params: {
  uid: string;
  conversationId: string;
  title: string;
  addressForm: AddressForm;
  message: {
    id: string;
    role: 'user' | 'assistant';
    text: string;
    interrupted: boolean;
    order: number;
  };
}): Promise<ConversationSummary> {
  assertValidId(params.uid, 'uid');
  assertValidId(params.conversationId, 'conversationId');
  assertValidId(params.message.id, 'messageId');

  const safeTitle = clampStr(params.title || 'محادثة جديدة', MAX_TITLE_LEN);
  const safeText = sanitizeTranscriptText(params.message.text);
  if (!safeText) {
    throw new Error('Empty message text');
  }
  const safePreview = clampStr(safeText.replace(/\s+/g, ' '), MAX_PREVIEW_LEN);
  const convRef = doc(db, 'users', params.uid, 'conversations', params.conversationId);
  const msgRef = doc(
    db,
    'users',
    params.uid,
    'conversations',
    params.conversationId,
    'messages',
    params.message.id
  );
  const path = `users/${params.uid}/conversations/${params.conversationId}`;

  try {
    const batch = writeBatch(db);
    batch.set(convRef, {
      id: params.conversationId,
      ownerId: params.uid,
      title: safeTitle,
      preview: safePreview,
      isProject: false,
      projectTag: '',
      addressForm: params.addressForm,
      messageCount: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(msgRef, {
      id: params.message.id,
      ownerId: params.uid,
      conversationId: params.conversationId,
      role: params.message.role,
      text: safeText,
      interrupted: Boolean(params.message.interrupted),
      order: params.message.order,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
    const now = Date.now();
    return {
      id: params.conversationId,
      ownerId: params.uid,
      title: safeTitle,
      preview: safePreview,
      isProject: false,
      projectTag: '',
      addressForm: params.addressForm,
      messageCount: 1,
      createdAtMs: now,
      updatedAtMs: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function appendMessageAtomic(params: {
  uid: string;
  conversationId: string;
  message: {
    id: string;
    role: 'user' | 'assistant';
    text: string;
    interrupted: boolean;
    order: number;
  };
  nextCount: number;
  autoTitle?: string;
}): Promise<void> {
  assertValidId(params.uid, 'uid');
  assertValidId(params.conversationId, 'conversationId');
  assertValidId(params.message.id, 'messageId');

  const safeText = sanitizeTranscriptText(params.message.text);
  if (!safeText) return;
  const safePreview = clampStr(safeText.replace(/\s+/g, ' '), MAX_PREVIEW_LEN);
  const convRef = doc(db, 'users', params.uid, 'conversations', params.conversationId);
  const msgRef = doc(
    db,
    'users',
    params.uid,
    'conversations',
    params.conversationId,
    'messages',
    params.message.id
  );
  const path = `users/${params.uid}/conversations/${params.conversationId}/messages/${params.message.id}`;

  const summaryUpdate: Record<string, unknown> = {
    preview: safePreview,
    messageCount: Math.max(0, Math.min(100000, params.nextCount)),
    updatedAt: serverTimestamp(),
  };
  if (params.autoTitle) {
    summaryUpdate.title = clampStr(params.autoTitle, MAX_TITLE_LEN);
  }

  try {
    const batch = writeBatch(db);
    batch.update(convRef, summaryUpdate);
    batch.set(msgRef, {
      id: params.message.id,
      ownerId: params.uid,
      conversationId: params.conversationId,
      role: params.message.role,
      text: safeText,
      interrupted: Boolean(params.message.interrupted),
      order: params.message.order,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateAssistantMessage(params: {
  uid: string;
  conversationId: string;
  messageId: string;
  text?: string;
  interrupted: boolean;
}): Promise<void> {
  assertValidId(params.uid, 'uid');
  assertValidId(params.conversationId, 'conversationId');
  assertValidId(params.messageId, 'messageId');

  const path = `users/${params.uid}/conversations/${params.conversationId}/messages/${params.messageId}`;
  const msgRef = doc(
    db,
    'users',
    params.uid,
    'conversations',
    params.conversationId,
    'messages',
    params.messageId
  );

  try {
    if (typeof params.text === 'string') {
      const safeText = sanitizeTranscriptText(params.text);
      if (!safeText) return;
      await updateDoc(msgRef, {
        text: safeText,
        interrupted: Boolean(params.interrupted),
      });
    } else {
      await updateDoc(msgRef, {
        interrupted: Boolean(params.interrupted),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function renameConversation(
  uid: string,
  conversationId: string,
  newTitle: string
): Promise<string> {
  assertValidId(uid, 'uid');
  assertValidId(conversationId, 'conversationId');
  const safeTitle = clampStr(newTitle, MAX_TITLE_LEN);
  if (!safeTitle) {
    throw new Error('Title cannot be empty');
  }
  const path = `users/${uid}/conversations/${conversationId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'conversations', conversationId), {
      title: safeTitle,
      updatedAt: serverTimestamp(),
    });
    return safeTitle;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function setConversationProject(
  uid: string,
  conversationId: string,
  isProject: boolean,
  projectTag = ''
): Promise<void> {
  assertValidId(uid, 'uid');
  assertValidId(conversationId, 'conversationId');
  const path = `users/${uid}/conversations/${conversationId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'conversations', conversationId), {
      isProject: Boolean(isProject),
      projectTag: clampStr(projectTag, MAX_PROJECT_TAG_LEN),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateConversationAddressForm(
  uid: string,
  conversationId: string,
  addressForm: AddressForm
): Promise<void> {
  assertValidId(uid, 'uid');
  assertValidId(conversationId, 'conversationId');
  const path = `users/${uid}/conversations/${conversationId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'conversations', conversationId), {
      addressForm,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteConversationAndMessages(
  uid: string,
  conversationId: string
): Promise<void> {
  assertValidId(uid, 'uid');
  assertValidId(conversationId, 'conversationId');
  const path = `users/${uid}/conversations/${conversationId}`;
  try {
    const msgsCol = collection(db, path, 'messages');
    const q = query(msgsCol, where('ownerId', '==', uid), limit(200));
    let snap = await getDocs(q);
    while (!snap.empty) {
      const batch = writeBatch(db);
      snap.docs.forEach(d => batch.delete(d.ref));
      await batch.commit();
      if (snap.size < 200) break;
      snap = await getDocs(q);
    }
    await deleteDoc(doc(db, path));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteAllUserHistory(uid: string): Promise<void> {
  assertValidId(uid, 'uid');
  const path = `users/${uid}/conversations`;
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(60));
    for (let page = 0; page < 25; page++) {
      const snap = await getDocs(q);
      if (snap.empty) break;
      for (const d of snap.docs) {
        await deleteConversationAndMessages(uid, d.id);
      }
      if (snap.size < 60) break;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
