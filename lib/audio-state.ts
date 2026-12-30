/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Shared mutable real-time audio telemetry store.
 * Read directly inside the Three.js requestAnimationFrame loop to avoid
 * triggering React re-renders at 60fps.
 */
export interface AudioTelemetry {
  /** Normalized microphone volume [0..1] */
  micVolume: number;
  /** Normalized Gemini Live output volume [0..1] */
  outputVolume: number;
  /** Live Web Audio analyser for microphone input */
  micAnalyser: AnalyserNode | null;
  /** Live Web Audio analyser for outgoing Gemini Live speech */
  outputAnalyser: AnalyserNode | null;
  /** Whether the user microphone is currently muted */
  micMuted: boolean;
  /** True only while microphone stream is initializing / awaiting first real audio frame */
  micStarting: boolean;
  /** True only after microphone capture has started AND real audio frames are verified */
  micActive: boolean;
  /** Whether the WebSocket Live API session is currently connected */
  connected: boolean;
  /** Whether the Live API session is currently establishing a connection */
  connecting: boolean;
  /** Whether the assistant is currently processing/thinking before replying */
  thinking: boolean;
  /** Whether the assistant was interrupted and is waiting for the user to speak */
  interrupted: boolean;
  /** Timestamp (performance.now()) of last detected user speech */
  lastMicSpeechAt: number;
  /** Timestamp (performance.now()) of last detected assistant audio output */
  lastOutputSpeechAt: number;
  /** Timestamp (performance.now()) when user sent a turn or stopped talking */
  thinkingUntil: number;
}

export const audioTelemetry: AudioTelemetry = {
  micVolume: 0,
  outputVolume: 0,
  micAnalyser: null,
  outputAnalyser: null,
  micMuted: false,
  micStarting: false,
  micActive: false,
  connected: false,
  connecting: false,
  thinking: false,
  interrupted: false,
  lastMicSpeechAt: 0,
  lastOutputSpeechAt: 0,
  thinkingUntil: 0,
};

/**
 * Reusable helper to sample frequency bins from an AnalyserNode into a target
 * Uint8Array without allocating inside the render loop.
 */
export function sampleFrequencies(
  analyser: AnalyserNode | null,
  target: Uint8Array
): boolean {
  if (!analyser) {
    target.fill(0);
    return false;
  }
  try {
    analyser.getByteFrequencyData(target as Uint8Array<ArrayBuffer>);
    return true;
  } catch {
    target.fill(0);
    return false;
  }
}

/**
 * Reset live audio levels on disconnect.
 */
export function resetAudioTelemetry() {
  audioTelemetry.micVolume = 0;
  audioTelemetry.micStarting = false;
  audioTelemetry.micActive = false;
  audioTelemetry.outputVolume = 0;
  audioTelemetry.connecting = false;
  audioTelemetry.thinking = false;
  audioTelemetry.interrupted = false;
  audioTelemetry.thinkingUntil = 0;
  audioTelemetry.micAnalyser = null;
}
