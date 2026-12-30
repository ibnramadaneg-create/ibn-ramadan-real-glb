/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Explicit conversation state machine states driven strictly by real
 * WebSocket, microphone capture, and audio playback events.
 */
export enum ConversationState {
  IDLE = 'IDLE',
  CONNECTING = 'CONNECTING',
  LISTENING = 'LISTENING',
  THINKING = 'THINKING',
  SPEAKING = 'SPEAKING',
  INTERRUPTED = 'INTERRUPTED',
  ERROR = 'ERROR',
}

export type AddressForm = 'auto' | 'masculine' | 'feminine' | 'neutral';

export const CONVERSATION_STATE_LABELS: Record<ConversationState, string> = {
  [ConversationState.IDLE]: 'اضغط على ابن رمضان للتحدث',
  [ConversationState.CONNECTING]: 'جاري الاتصال...',
  [ConversationState.LISTENING]: 'بيسمعك...',
  [ConversationState.THINKING]: 'بيفكر...',
  [ConversationState.SPEAKING]: 'بيتكلم...',
  [ConversationState.INTERRUPTED]: 'تمت المقاطعة — اتكلم',
  [ConversationState.ERROR]: 'حدث خطأ — اضغط للمحاولة',
};

/**
 * Maps the explicit conversation state machine to the existing 3D stage visual status
 * so the GLB character lighting, halo, and waveforms stay cleanly synchronized.
 */
export function toCharacterVisualStatus(
  state: ConversationState,
  muted: boolean
): 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error' | 'muted' {
  switch (state) {
    case ConversationState.CONNECTING:
      return 'connecting';
    case ConversationState.SPEAKING:
      return 'speaking';
    case ConversationState.THINKING:
      return 'thinking';
    case ConversationState.INTERRUPTED:
      return muted ? 'muted' : 'listening';
    case ConversationState.LISTENING:
      return muted ? 'muted' : 'listening';
    case ConversationState.ERROR:
      return 'error';
    case ConversationState.IDLE:
    default:
      return 'idle';
  }
}
