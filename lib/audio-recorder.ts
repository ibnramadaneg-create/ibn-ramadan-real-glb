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

import { audioContext } from './utils';
import AudioRecordingWorklet from './worklets/audio-processing';
import VolMeterWorket from './worklets/vol-meter';

import { createWorketFromSrc } from './audioworklet-registry';
import EventEmitter from 'eventemitter3';

function arrayBufferToBase64(buffer: ArrayBuffer) {
  var binary = '';
  var bytes = new Uint8Array(buffer);
  var len = bytes.byteLength;
  for (var i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

const registeredRecorderWorklets = new WeakMap<AudioContext, Set<string>>();

export class AudioRecorder extends EventEmitter {
  stream: MediaStream | undefined;
  audioContext: AudioContext | undefined;
  source: MediaStreamAudioSourceNode | undefined;
  recording: boolean = false;
  recordingWorklet: AudioWorkletNode | undefined;
  vuWorklet: AudioWorkletNode | undefined;
  analyser: AnalyserNode | undefined;

  private starting: Promise<void> | null = null;
  private stopRequested: boolean = false;

  constructor(public sampleRate = 16000) {
    super();
  }

  private async ensureWorkletModule(
    ctx: AudioContext,
    workletName: string,
    workletSrc: string
  ) {
    let loaded = registeredRecorderWorklets.get(ctx);
    if (!loaded) {
      loaded = new Set<string>();
      registeredRecorderWorklets.set(ctx, loaded);
    }
    if (loaded.has(workletName)) {
      return;
    }
    try {
      const src = createWorketFromSrc(workletName, workletSrc);
      await ctx.audioWorklet.addModule(src);
      loaded.add(workletName);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/already registered/i.test(msg)) {
        loaded.add(workletName);
        return;
      }
      throw err;
    }
  }

  private cleanupResources() {
    try {
      this.source?.disconnect();
    } catch {}
    try {
      this.recordingWorklet?.disconnect();
    } catch {}
    try {
      this.vuWorklet?.disconnect();
    } catch {}
    try {
      this.analyser?.disconnect();
    } catch {}
    this.stream?.getTracks().forEach(track => track.stop());
    this.source = undefined;
    this.stream = undefined;
    this.recordingWorklet = undefined;
    this.vuWorklet = undefined;
    this.analyser = undefined;
    this.recording = false;
  }

  async start(): Promise<void> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Could not request user media');
    }

    if (this.recording) {
      if (this.audioContext && this.audioContext.state === 'suspended') {
        await this.audioContext.resume().catch(() => {});
      }
      return;
    }

    if (this.starting) {
      this.stopRequested = false;
      return this.starting;
    }

    this.stopRequested = false;

    const startPromise = (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (this.stopRequested) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        this.stream = stream;

        const ctx = await audioContext({
          id: 'audio-recorder',
          sampleRate: this.sampleRate,
        });
        if (this.stopRequested) {
          this.cleanupResources();
          return;
        }
        this.audioContext = ctx;

        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
        }

        const workletName = 'audio-recorder-worklet';
        const vuWorkletName = 'vu-meter';
        await this.ensureWorkletModule(ctx, workletName, AudioRecordingWorklet);
        await this.ensureWorkletModule(ctx, vuWorkletName, VolMeterWorket);

        if (this.stopRequested || !this.stream) {
          this.cleanupResources();
          return;
        }

        this.source = ctx.createMediaStreamSource(this.stream);

        this.recordingWorklet = new AudioWorkletNode(ctx, workletName);
        this.recordingWorklet.port.onmessage = (ev: MessageEvent) => {
          const arrayBuffer = ev.data?.data?.int16arrayBuffer;
          if (arrayBuffer) {
            const arrayBufferString = arrayBufferToBase64(arrayBuffer);
            this.emit('data', arrayBufferString);
          }
        };
        this.source.connect(this.recordingWorklet);

        this.vuWorklet = new AudioWorkletNode(ctx, vuWorkletName);
        this.vuWorklet.port.onmessage = (ev: MessageEvent) => {
          if (typeof ev.data?.volume === 'number') {
            this.emit('volume', ev.data.volume);
          }
        };
        this.source.connect(this.vuWorklet);

        // analyser for real-time frequency visualization
        this.analyser = ctx.createAnalyser();
        this.analyser.fftSize = 128;
        this.analyser.smoothingTimeConstant = 0.72;
        this.source.connect(this.analyser);

        this.recording = true;
      } catch (err) {
        this.cleanupResources();
        throw err;
      } finally {
        this.starting = null;
      }
    })();

    this.starting = startPromise;
    return startPromise;
  }

  stop() {
    this.stopRequested = true;
    // It is plausible that stop would be called before start completes,
    // such as if the Websocket immediately hangs up
    const handleStop = () => {
      if (this.stopRequested) {
        this.cleanupResources();
      }
    };
    if (this.starting) {
      this.starting.then(handleStop, handleStop);
      return;
    }
    handleStop();
  }
}
