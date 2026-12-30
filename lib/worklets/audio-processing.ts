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

const AudioRecordingWorklet = `
class AudioProcessingWorklet extends AudioWorkletProcessor {
  // Send and clear buffer every 2048 samples at 16kHz (~128ms per chunk)
  buffer = new Int16Array(2048);
  bufferWriteIndex = 0;

  targetSampleRate = 16000;
  resamplePhase = 0;
  resampleAcc = 0;
  resampleCount = 0;

  chunkSumSq = 0;
  chunkSamples = 0;

  constructor(options) {
    super();
    const target = options && options.processorOptions && options.processorOptions.targetSampleRate;
    if (typeof target === "number" && target >= 8000 && target <= 48000) {
      this.targetSampleRate = target;
    }
  }

  /**
   * @param inputs Float32Array[][] [input#][channel#][sample#]
   */
  process(inputs) {
    const input = inputs && inputs[0];
    const channel0 = input && input[0];
    if (channel0 && channel0.length > 0) {
      this.processChunk(channel0);
    }
    return true;
  }

  pushSample(sample) {
    const clamped = sample > 1 ? 1 : (sample < -1 ? -1 : sample);
    this.chunkSumSq += clamped * clamped;
    this.chunkSamples += 1;
    this.buffer[this.bufferWriteIndex++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    if (this.bufferWriteIndex >= this.buffer.length) {
      this.sendAndClearBuffer();
    }
  }

  sendAndClearBuffer() {
    const outLength = this.bufferWriteIndex;
    if (outLength <= 0) return;
    const chunk = this.buffer.slice(0, outLength);
    const rms = this.chunkSamples > 0 ? Math.sqrt(this.chunkSumSq / this.chunkSamples) : 0;
    this.port.postMessage(
      {
        event: "chunk",
        data: {
          int16arrayBuffer: chunk.buffer,
          sampleRate: this.targetSampleRate,
          rms: rms,
        },
      },
      [chunk.buffer]
    );
    this.bufferWriteIndex = 0;
    this.chunkSumSq = 0;
    this.chunkSamples = 0;
  }

  processChunk(float32Array) {
    const ratio = sampleRate / this.targetSampleRate;
    const l = float32Array.length;

    if (Math.abs(ratio - 1) < 0.001) {
      for (let i = 0; i < l; i++) {
        this.pushSample(float32Array[i]);
      }
      return;
    }

    // Anti-aliased box-averaging fractional downsampler (e.g. 48kHz / 44.1kHz -> 16kHz)
    for (let i = 0; i < l; i++) {
      const s = float32Array[i];
      this.resampleAcc += s;
      this.resampleCount += 1;
      this.resamplePhase += 1;
      if (this.resamplePhase >= ratio) {
        this.resamplePhase -= ratio;
        const averaged = this.resampleCount > 0 ? this.resampleAcc / this.resampleCount : s;
        this.resampleAcc = 0;
        this.resampleCount = 0;
        this.pushSample(averaged);
      }
    }
  }
}
`;

export default AudioRecordingWorklet;
