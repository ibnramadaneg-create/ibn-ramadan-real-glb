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

import {
  createWorketFromSrc,
  registeredWorklets,
  revokeWorkletSrc,
} from './audioworklet-registry';
import { isAudioContextInactive, resumeAudioContext } from './utils';

export class AudioStreamer {
  private sampleRate: number = 24000;
  private bufferSize: number = 7680;
  // A queue of audio buffers to be played. Each buffer is a Float32Array.
  private audioQueue: Float32Array[] = [];
  private isPlaying: boolean = false;
  // Indicates if the stream has finished playing, e.g., interrupted.
  private isStreamComplete: boolean = false;
  private checkInterval: number | null = null;
  private nextBufferTimer: number | null = null;
  private scheduledTime: number = 0;
  private initialBufferTime: number = 0.1; // 100ms initial buffer
  // Web Audio API nodes. source => gain => analyser => destination
  public gainNode: GainNode;
  public analyser: AnalyserNode;
  private zeroGain: GainNode;
  private endOfQueueAudioSource: AudioBufferSourceNode | null = null;
  private activeSources: Set<AudioBufferSourceNode> = new Set();
  private outputMuted: boolean = false;

  public onComplete = () => {};

  constructor(public context: AudioContext) {
    this.gainNode = this.context.createGain();
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 128;
    this.analyser.smoothingTimeConstant = 0.68;
    this.zeroGain = this.context.createGain();
    this.zeroGain.gain.value = 0;
    this.gainNode.connect(this.analyser);
    this.analyser.connect(this.context.destination);
    this.zeroGain.connect(this.context.destination);
    this.addPCM16 = this.addPCM16.bind(this);
  }

  /** Silences or restores playback gain without interrupting the WebSocket or mic pipeline. */
  setOutputMuted(muted: boolean) {
    this.outputMuted = muted;
    if (this.context.state === 'closed') return;
    try {
      const now = this.context.currentTime;
      this.gainNode.gain.cancelScheduledValues(now);
      this.gainNode.gain.setValueAtTime(muted ? 0 : 1, now);
    } catch {}
  }

  async addWorklet<T extends (d: any) => void>(
    workletName: string,
    workletSrc: string,
    handler: T
  ): Promise<this> {
    if (!this.context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      return this;
    }

    let workletsRecord = registeredWorklets.get(this.context);
    if (workletsRecord && workletsRecord[workletName]) {
      workletsRecord[workletName].handlers.push(handler);
      return Promise.resolve(this);
    }

    if (!workletsRecord) {
      registeredWorklets.set(this.context, {});
      workletsRecord = registeredWorklets.get(this.context)!;
    }

    workletsRecord[workletName] = { handlers: [handler] };

    const src = createWorketFromSrc(workletName, workletSrc);
    try {
      await this.context.audioWorklet.addModule(src);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/already registered/i.test(msg)) {
        delete workletsRecord[workletName];
        throw err;
      }
    } finally {
      revokeWorkletSrc(src);
    }

    const worklet = new AudioWorkletNode(this.context, workletName, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    const record = workletsRecord[workletName];
    worklet.port.onmessage = (ev: MessageEvent) => {
      record.handlers.forEach(h => {
        h.call(worklet.port, ev);
      });
    };
    // Connect once through a silent sink so WebKit keeps the meter worklet active
    // without duplicating audio output.
    this.gainNode.connect(worklet);
    worklet.connect(this.zeroGain);
    record.node = worklet;

    return this;
  }

  private _processPCM16Chunk(chunk: Uint8Array): Float32Array {
    const sampleCount = Math.floor(chunk.byteLength / 2);
    const float32Array = new Float32Array(sampleCount);
    const dataView = new DataView(chunk.buffer, chunk.byteOffset, sampleCount * 2);

    for (let i = 0; i < sampleCount; i++) {
      const int16 = dataView.getInt16(i * 2, true);
      float32Array[i] = int16 / 32768;
    }
    return float32Array;
  }

  addPCM16(chunk: Uint8Array) {
    if (this.context.state === 'closed' || chunk.byteLength < 2) return;
    this.isStreamComplete = false;
    if (isAudioContextInactive(this.context)) {
      void resumeAudioContext(this.context).catch(() => {});
    }

    let processingBuffer = this._processPCM16Chunk(chunk);
    while (processingBuffer.length >= this.bufferSize) {
      const buffer = processingBuffer.slice(0, this.bufferSize);
      this.audioQueue.push(buffer);
      processingBuffer = processingBuffer.slice(this.bufferSize);
    }
    if (processingBuffer.length > 0) {
      this.audioQueue.push(processingBuffer);
    }
    if (!this.isPlaying) {
      this.isPlaying = true;
      this.scheduledTime = this.context.currentTime + this.initialBufferTime;
      this.scheduleNextBuffer();
    }
  }

  private createAudioBuffer(audioData: Float32Array): AudioBuffer {
    const audioBuffer = this.context.createBuffer(
      1,
      audioData.length,
      this.sampleRate
    );
    audioBuffer.getChannelData(0).set(audioData);
    return audioBuffer;
  }

  private scheduleNextBuffer() {
    if (this.context.state === 'closed') return;
    const SCHEDULE_AHEAD_TIME = 0.2;

    while (
      this.audioQueue.length > 0 &&
      this.scheduledTime < this.context.currentTime + SCHEDULE_AHEAD_TIME
    ) {
      const audioData = this.audioQueue.shift()!;
      const audioBuffer = this.createAudioBuffer(audioData);
      const source = this.context.createBufferSource();
      this.activeSources.add(source);

      if (this.audioQueue.length === 0) {
        if (this.endOfQueueAudioSource) {
          this.endOfQueueAudioSource.onended = null;
        }
        this.endOfQueueAudioSource = source;
        source.onended = () => {
          this.activeSources.delete(source);
          try {
            source.disconnect();
          } catch {}
          if (
            !this.audioQueue.length &&
            this.endOfQueueAudioSource === source
          ) {
            this.endOfQueueAudioSource = null;
            this.onComplete();
          }
        };
      } else {
        source.onended = () => {
          this.activeSources.delete(source);
          try {
            source.disconnect();
          } catch {}
        };
      }

      source.buffer = audioBuffer;
      source.connect(this.gainNode);

      const startTime = Math.max(this.scheduledTime, this.context.currentTime);
      source.start(startTime);
      this.scheduledTime = startTime + audioBuffer.duration;
    }

    if (this.audioQueue.length === 0) {
      if (this.isStreamComplete) {
        this.isPlaying = false;
        if (this.checkInterval) {
          clearInterval(this.checkInterval);
          this.checkInterval = null;
        }
      } else if (!this.checkInterval) {
        this.checkInterval = window.setInterval(() => {
          if (this.audioQueue.length > 0) {
            this.scheduleNextBuffer();
          }
        }, 100) as unknown as number;
      }
    } else {
      if (this.nextBufferTimer) {
        clearTimeout(this.nextBufferTimer);
        this.nextBufferTimer = null;
      }
      const nextCheckTime =
        (this.scheduledTime - this.context.currentTime) * 1000;
      this.nextBufferTimer = window.setTimeout(() => {
        this.nextBufferTimer = null;
        this.scheduleNextBuffer();
      }, Math.max(0, nextCheckTime - 50));
    }
  }

  stop() {
    this.isPlaying = false;
    this.isStreamComplete = true;
    this.audioQueue = [];

    if (this.context.state === 'closed') {
      this.activeSources.clear();
      return;
    }

    this.scheduledTime = this.context.currentTime;

    if (this.endOfQueueAudioSource) {
      this.endOfQueueAudioSource.onended = null;
      this.endOfQueueAudioSource = null;
    }

    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }

    if (this.nextBufferTimer) {
      clearTimeout(this.nextBufferTimer);
      this.nextBufferTimer = null;
    }

    // Swap immediately to a fresh GainNode so any follow-up turn arriving
    // right after an interruption is never connected to a fading/dying node.
    const dyingGain = this.gainNode;
    const now = this.context.currentTime;
    try {
      dyingGain.gain.cancelScheduledValues(now);
      dyingGain.gain.setValueAtTime(dyingGain.gain.value, now);
      dyingGain.gain.linearRampToValueAtTime(0, now + 0.08);
    } catch {}

    const freshGain = this.context.createGain();
    freshGain.gain.setValueAtTime(this.outputMuted ? 0 : 1, now);
    freshGain.connect(this.analyser);
    const worklets = registeredWorklets.get(this.context);
    if (worklets) {
      Object.values(worklets).forEach(graph => {
        if (graph.node) {
          try {
            freshGain.connect(graph.node);
          } catch {}
        }
      });
    }
    this.gainNode = freshGain;

    const dyingSources = Array.from(this.activeSources);
    this.activeSources.clear();
    window.setTimeout(() => {
      for (const src of dyingSources) {
        try {
          src.onended = null;
          src.stop();
        } catch {}
        try {
          src.disconnect();
        } catch {}
      }
      try {
        dyingGain.disconnect();
      } catch {}
    }, 150);
  }

  async resume() {
    if (this.context.state === 'closed') return;
    if (isAudioContextInactive(this.context)) {
      await resumeAudioContext(this.context);
    }
    this.isStreamComplete = false;
    this.scheduledTime = this.context.currentTime + this.initialBufferTime;
    this.gainNode.gain.setValueAtTime(this.outputMuted ? 0 : 1, this.context.currentTime);
  }

  complete() {
    this.isStreamComplete = true;
    this.onComplete();
  }
}
