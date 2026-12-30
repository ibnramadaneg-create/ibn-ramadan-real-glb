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

type GetAudioContextOptions = AudioContextOptions & {
  id?: string;
};

type AudioContextStateExtended = AudioContextState | 'interrupted';

type NavigatorWithAudioSession = Navigator & {
  audioSession?: {
    type?: 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient' | 'play-and-record';
  };
};

const SHARED_CONTEXT_ID = 'shared-audio';
const map: Map<string, AudioContext> = new Map();

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  );
}

/**
 * Hint iOS Safari (17+) to route both microphone capture and speaker playback
 * cleanly without muting or dropping audio tracks.
 */
export function configureAudioSession(
  type: 'auto' | 'playback' | 'play-and-record'
): void {
  if (typeof navigator === 'undefined') return;
  try {
    const nav = navigator as NavigatorWithAudioSession;
    if (nav.audioSession) {
      nav.audioSession.type = type;
    }
  } catch {
    // Unsupported or restricted by browser policy
  }
}

export function isAudioContextInactive(ctx: AudioContext): boolean {
  const state = ctx.state as AudioContextStateExtended;
  return state === 'suspended' || state === 'interrupted';
}

/**
 * Return the single shared AudioContext using the device's native sample rate
 * (avoiding forced sampleRate mismatches and dual-context conflicts on iOS Safari).
 */
export function getSharedAudioContext(): AudioContext {
  const existing = map.get(SHARED_CONTEXT_ID);
  if (existing && existing.state !== 'closed') {
    return existing;
  }
  const Ctor = getAudioContextConstructor();
  if (!Ctor) {
    throw new Error('AUDIO_CONTEXT_UNSUPPORTED');
  }
  const ctx = new Ctor({ latencyHint: 'interactive' });
  map.set(SHARED_CONTEXT_ID, ctx);
  return ctx;
}

/**
 * Synchronously unlock/resume the shared AudioContext directly inside a user
 * tap gesture handler so iOS Safari allows both capture and playback.
 */
export function unlockAudioContextSync(): AudioContext {
  configureAudioSession('play-and-record');
  const ctx = getSharedAudioContext();

  if (isAudioContextInactive(ctx)) {
    try {
      void ctx.resume().catch(() => {});
    } catch {
      // Ignored here; caller awaits resumeAudioContext() when needed
    }
  }

  // Play a 1-sample silent buffer to unlock Web Audio output on iOS Safari
  try {
    const buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
    source.onended = () => {
      try {
        source.disconnect();
      } catch {}
    };
  } catch {
    // Safe to ignore if already unlocked or context blocked
  }

  return ctx;
}

export async function resumeAudioContext(ctx: AudioContext): Promise<void> {
  if (ctx.state === 'closed') return;
  if (isAudioContextInactive(ctx)) {
    await ctx.resume();
  }
}

/**
 * Backwards-compatible async accessor that returns the single shared
 * AudioContext (native sample rate) without stalling on a one-shot interaction promise.
 */
export const audioContext = async (
  options?: GetAudioContextOptions
): Promise<AudioContext> => {
  if (options?.id && options.id !== 'audio-out' && options.id !== 'audio-recorder') {
    const existing = map.get(options.id);
    if (existing && existing.state !== 'closed') {
      return existing;
    }
  }
  const ctx = getSharedAudioContext();
  if (isAudioContextInactive(ctx)) {
    await ctx.resume().catch(() => {});
  }
  return ctx;
};

export function base64ToArrayBuffer(base64: string) {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes.buffer;
}
