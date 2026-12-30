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

import EventEmitter from 'eventemitter3';
import {
  configureAudioSession,
  getSharedAudioContext,
  isAudioContextInactive,
  resumeAudioContext,
} from './utils';
import AudioRecordingWorklet from './worklets/audio-processing';
import VolMeterWorket from './worklets/vol-meter';
import { createWorketFromSrc, revokeWorkletSrc } from './audioworklet-registry';

export type AudioCaptureErrorCode =
  | 'INSECURE_CONTEXT'
  | 'UNSUPPORTED'
  | 'PERMISSION_DENIED'
  | 'NOT_FOUND'
  | 'NOT_READABLE'
  | 'OVERCONSTRAINED'
  | 'AUDIO_CONTEXT_BLOCKED'
  | 'CAPTURE_STALLED'
  | 'TRACK_ENDED'
  | 'UNKNOWN';

export class AudioCaptureError extends Error {
  public readonly code: AudioCaptureErrorCode;
  public readonly arabicMessage: string;

  constructor(code: AudioCaptureErrorCode, arabicMessage: string, cause?: unknown) {
    super(arabicMessage);
    this.name = 'AudioCaptureError';
    this.code = code;
    this.arabicMessage = arabicMessage;
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

export function mapMediaErrorToArabic(err: unknown): AudioCaptureError {
  if (err instanceof AudioCaptureError) return err;
  const domErr = err as { name?: string; message?: string } | null;
  const name = domErr?.name || '';
  const message = domErr?.message || '';

  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    /permission denied|not allowed|denied by user/i.test(message)
  ) {
    return new AudioCaptureError(
      'PERMISSION_DENIED',
      'تم رفض إذن الميكروفون. على iPhone Safari افتح الإعدادات > Safari > الميكروفون أو اضغط أيقونة (aA / القفل) بجانب الرابط واختر «السماح»، ثم أعد المحاولة.',
      err
    );
  }
  if (name === 'SecurityError') {
    return new AudioCaptureError(
      'INSECURE_CONTEXT',
      'متصفح Safari يمنع استخدام الميكروفون إلا عبر اتصال آمن (HTTPS). يرجى فتح الرابط عبر https:// ثم المحاولة مجدداً.',
      err
    );
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return new AudioCaptureError(
      'NOT_FOUND',
      'لم يتم العثور على ميكروفون متصل بهذا الجهاز. تأكد من توصيل الميكروفون ثم أعد المحاولة.',
      err
    );
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return new AudioCaptureError(
      'NOT_READABLE',
      'تعذر تشغيل الميكروفون حالياً (قد يكون قيد الاستخدام من تطبيق آخر أو مكالمة). أغلق التطبيقات الأخرى وأعد المحاولة.',
      err
    );
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return new AudioCaptureError(
      'OVERCONSTRAINED',
      'إعدادات الميكروفون غير متوافقة مع هذا الجهاز. يرجى إعادة المحاولة.',
      err
    );
  }
  if (/AUDIO_CONTEXT_UNSUPPORTED/i.test(message)) {
    return new AudioCaptureError(
      'UNSUPPORTED',
      'هذا المتصفح لا يدعم واجهة الصوت المطلوبة. يرجى تحديث Safari أو استخدام أحدث إصدار.',
      err
    );
  }
  return new AudioCaptureError(
    'UNKNOWN',
    'تعذر التقاط الصوت من الميكروفون. يرجى التأكد من إذن الميكروفون والمحاولة مرة أخرى.',
    err
  );
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

function hasLiveAudioTrack(stream: MediaStream | undefined): boolean {
  if (!stream) return false;
  return stream.getAudioTracks().some(t => t.readyState === 'live');
}

function withTimeout<T>(promise: Promise<T>, ms: number, onTimeoutMsg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(onTimeoutMsg));
    }, ms);
    promise.then(
      val => {
        window.clearTimeout(timer);
        resolve(val);
      },
      err => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

const registeredRecorderWorklets = new WeakMap<AudioContext, Set<string>>();
const RECORDER_WORKLET_NAME = 'audio-recorder-worklet-v2';
const VU_WORKLET_NAME = 'vu-meter-v2';
const WORKLET_WATCHDOG_MS = 1200;
const CAPTURE_VERIFY_TIMEOUT_MS = 3800;

export class AudioRecorder extends EventEmitter {
  stream: MediaStream | undefined;
  audioContext: AudioContext | undefined;
  source: MediaStreamAudioSourceNode | undefined;
  recording: boolean = false;
  recordingWorklet: AudioWorkletNode | undefined;
  vuWorklet: AudioWorkletNode | undefined;
  scriptNode: ScriptProcessorNode | undefined;
  zeroGain: GainNode | undefined;
  analyser: AnalyserNode | undefined;
  framesVerified: boolean = false;

  private acquiring: Promise<MediaStream> | null = null;
  private starting: Promise<void> | null = null;
  private stopRequested: boolean = false;
  private trackCleanup: Array<() => void> = [];
  private contextStateHandler: (() => void) | null = null;
  private workletWatchdog: number | null = null;
  private captureVerifyTimer: number | null = null;
  private muted: boolean = false;
  private usingScriptFallback: boolean = false;

  constructor(public targetSampleRate = 16000) {
    super();
  }

  private clearTimers() {
    if (this.workletWatchdog !== null) {
      window.clearTimeout(this.workletWatchdog);
      this.workletWatchdog = null;
    }
    if (this.captureVerifyTimer !== null) {
      window.clearTimeout(this.captureVerifyTimer);
      this.captureVerifyTimer = null;
    }
  }

  private detachTrackListeners() {
    for (const cleanup of this.trackCleanup) {
      try {
        cleanup();
      } catch {}
    }
    this.trackCleanup = [];
  }

  private detachContextListener() {
    if (this.audioContext && this.contextStateHandler) {
      try {
        this.audioContext.removeEventListener('statechange', this.contextStateHandler);
      } catch {}
    }
    this.contextStateHandler = null;
  }

  private disconnectGraphNodes() {
    if (this.recordingWorklet) {
      try {
        this.recordingWorklet.port.onmessage = null;
        this.recordingWorklet.disconnect();
      } catch {}
      this.recordingWorklet = undefined;
    }
    if (this.vuWorklet) {
      try {
        this.vuWorklet.port.onmessage = null;
        this.vuWorklet.disconnect();
      } catch {}
      this.vuWorklet = undefined;
    }
    if (this.scriptNode) {
      try {
        this.scriptNode.onaudioprocess = null;
        this.scriptNode.disconnect();
      } catch {}
      this.scriptNode = undefined;
    }
    if (this.source) {
      try {
        this.source.disconnect();
      } catch {}
      this.source = undefined;
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {}
      this.analyser = undefined;
    }
    if (this.zeroGain) {
      try {
        this.zeroGain.disconnect();
      } catch {}
      this.zeroGain = undefined;
    }
    this.usingScriptFallback = false;
  }

  private cleanupResources(stopTracks: boolean = true) {
    this.clearTimers();
    this.detachContextListener();
    this.disconnectGraphNodes();
    if (stopTracks) {
      this.detachTrackListeners();
      if (this.stream) {
        this.stream.getTracks().forEach(track => {
          try {
            track.stop();
          } catch {}
        });
        this.stream = undefined;
      }
    }
    this.framesVerified = false;
    this.recording = false;
    this.muted = false;
  }

  private async ensureWorkletModule(
    ctx: AudioContext,
    workletName: string,
    workletSrc: string
  ) {
    if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      throw new Error('AUDIO_WORKLET_UNSUPPORTED');
    }
    let loaded = registeredRecorderWorklets.get(ctx);
    if (!loaded) {
      loaded = new Set<string>();
      registeredRecorderWorklets.set(ctx, loaded);
    }
    if (loaded.has(workletName)) {
      return;
    }
    const src = createWorketFromSrc(workletName, workletSrc);
    try {
      await ctx.audioWorklet.addModule(src);
      loaded.add(workletName);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/already registered/i.test(msg)) {
        loaded.add(workletName);
        return;
      }
      throw err;
    } finally {
      revokeWorkletSrc(src);
    }
  }

  /**
   * Call getUserMedia synchronously inside the user tap handler so iOS Safari
   * preserves transient gesture activation and captures the microphone reliably.
   */
  acquireStream(): Promise<MediaStream> {
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      return Promise.reject(
        new AudioCaptureError(
          'INSECURE_CONTEXT',
          'يتطلب الميكروفون اتصالاً آمناً (HTTPS). يرجى فتح الموقع عبر https:// ثم المحاولة مجدداً.'
        )
      );
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      return Promise.reject(
        new AudioCaptureError(
          'UNSUPPORTED',
          'هذا المتصفح لا يدعم التقاط الصوت عبر الميكروفون. يرجى فتح الرابط باستخدام أحدث إصدار من Safari.'
        )
      );
    }

    if (hasLiveAudioTrack(this.stream)) {
      return Promise.resolve(this.stream!);
    }

    if (this.acquiring) {
      this.stopRequested = false;
      return this.acquiring;
    }

    this.stopRequested = false;
    configureAudioSession('play-and-record');

    const requestWithFallback = async (): Promise<MediaStream> => {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
          video: false,
        });
      } catch (err) {
        const name = (err as { name?: string })?.name || '';
        if (name === 'OverconstrainedError' || name === 'TypeError') {
          return await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        }
        throw err;
      }
    };

    const p = requestWithFallback()
      .then(stream => {
        if (this.stopRequested) {
          stream.getTracks().forEach(track => {
            try {
              track.stop();
            } catch {}
          });
          throw new AudioCaptureError('TRACK_ENDED', 'تم إيقاف الميكروفون.');
        }
        if (!hasLiveAudioTrack(stream)) {
          stream.getTracks().forEach(track => {
            try {
              track.stop();
            } catch {}
          });
          throw new AudioCaptureError(
            'TRACK_ENDED',
            'تم فتح الميكروفون لكن مسار الصوت غير نشط. أغلق أي تطبيق يستخدم الصوت ثم أعد المحاولة.'
          );
        }
        this.stream = stream;
        return stream;
      })
      .catch(err => {
        throw mapMediaErrorToArabic(err);
      })
      .finally(() => {
        this.acquiring = null;
      });

    this.acquiring = p;
    return p;
  }

  private markFrameReceived() {
    if (!this.framesVerified && !this.stopRequested && this.recording) {
      this.framesVerified = true;
      this.clearTimers();
      if (!this.muted && hasLiveAudioTrack(this.stream)) {
        const primaryTrack = this.stream?.getAudioTracks()[0];
        if (!primaryTrack?.muted) {
          this.emit('capture-ready');
          this.emit('micstate', { active: true, reason: 'frames_verified' });
        }
      }
    }
  }

  private attachTrackListeners(stream: MediaStream) {
    this.detachTrackListeners();
    const tracks = stream.getAudioTracks();
    for (const track of tracks) {
      const onEnded = () => {
        if (this.stopRequested) return;
        this.framesVerified = false;
        this.emit('micstate', { active: false, reason: 'track_ended' });
        const err = new AudioCaptureError(
          'TRACK_ENDED',
          'انقطع اتصال الميكروفون بشكل غير متوقع. اضغط على زر الميكروفون لإعادة التشغيل.'
        );
        this.cleanupResources(true);
        this.emit('error', err);
      };
      const onMute = () => {
        if (this.stopRequested) return;
        this.emit('micstate', { active: false, reason: 'track_muted' });
      };
      const onUnmute = () => {
        if (this.stopRequested) return;
        if (this.audioContext && isAudioContextInactive(this.audioContext)) {
          void resumeAudioContext(this.audioContext).catch(() => {});
        }
        if (this.framesVerified && !this.muted) {
          this.emit('micstate', { active: true, reason: 'track_unmuted' });
        }
      };
      track.addEventListener('ended', onEnded);
      track.addEventListener('mute', onMute);
      track.addEventListener('unmute', onUnmute);
      this.trackCleanup.push(() => {
        track.removeEventListener('ended', onEnded);
        track.removeEventListener('mute', onMute);
        track.removeEventListener('unmute', onUnmute);
      });
    }
  }

  private attachContextListener(ctx: AudioContext) {
    this.detachContextListener();
    const onStateChange = () => {
      if (this.stopRequested || !this.recording) return;
      if (isAudioContextInactive(ctx)) {
        this.emit('micstate', { active: false, reason: `context_${ctx.state}` });
      } else if (ctx.state === 'running' && this.framesVerified && !this.muted) {
        const primaryTrack = this.stream?.getAudioTracks()[0];
        if (primaryTrack && primaryTrack.readyState === 'live' && !primaryTrack.muted) {
          this.emit('micstate', { active: true, reason: 'context_running' });
        }
      }
    };
    this.contextStateHandler = onStateChange;
    ctx.addEventListener('statechange', onStateChange);
  }

  private setupScriptProcessorFallback(ctx: AudioContext, source: MediaStreamAudioSourceNode, zeroGain: GainNode) {
    if (this.usingScriptFallback || this.stopRequested) return;
    this.usingScriptFallback = true;

    // Detach silent worklet node if it stalled
    if (this.recordingWorklet) {
      try {
        this.recordingWorklet.port.onmessage = null;
        this.recordingWorklet.disconnect();
      } catch {}
      this.recordingWorklet = undefined;
    }
    if (this.vuWorklet) {
      try {
        this.vuWorklet.port.onmessage = null;
        this.vuWorklet.disconnect();
      } catch {}
      this.vuWorklet = undefined;
    }

    const createLegacy = ctx.createScriptProcessor?.bind(ctx);
    if (!createLegacy) {
      const err = new AudioCaptureError(
        'CAPTURE_STALLED',
        'لم يتمكن Safari من بدء التقاط الصوت عبر الميكروفون. يرجى إعادة تحميل الصفحة والمحاولة مجدداً.'
      );
      this.cleanupResources(true);
      this.emit('error', err);
      return;
    }

    const scriptNode = createLegacy(4096, 1, 1);
    const outBuffer = new Int16Array(2048);
    let writeIndex = 0;
    let resamplePhase = 0;
    let resampleAcc = 0;
    let resampleCount = 0;
    let smoothVol = 0;
    const ratio = ctx.sampleRate / this.targetSampleRate;

    const pushSample = (sample: number) => {
      const clamped = sample > 1 ? 1 : sample < -1 ? -1 : sample;
      outBuffer[writeIndex++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      if (writeIndex >= outBuffer.length) {
        const chunkCopy = outBuffer.slice(0, writeIndex);
        writeIndex = 0;
        if (!this.muted) {
          this.emit('data', arrayBufferToBase64(chunkCopy.buffer));
        }
      }
    };

    scriptNode.onaudioprocess = (ev: AudioProcessingEvent) => {
      if (this.stopRequested || !this.recording) return;
      const input = ev.inputBuffer.getChannelData(0);
      if (!input || input.length === 0) return;

      this.markFrameReceived();

      let sumSq = 0;
      for (let i = 0; i < input.length; i++) {
        const s = input[i];
        sumSq += s * s;
        if (Math.abs(ratio - 1) < 0.001) {
          pushSample(s);
        } else {
          resampleAcc += s;
          resampleCount += 1;
          resamplePhase += 1;
          if (resamplePhase >= ratio) {
            resamplePhase -= ratio;
            const averaged = resampleCount > 0 ? resampleAcc / resampleCount : s;
            resampleAcc = 0;
            resampleCount = 0;
            pushSample(averaged);
          }
        }
      }
      const rms = Math.sqrt(sumSq / input.length);
      smoothVol = Math.max(rms, smoothVol * 0.7);
      if (!this.muted) {
        this.emit('volume', smoothVol);
      }
    };

    source.connect(scriptNode);
    scriptNode.connect(zeroGain);
    this.scriptNode = scriptNode;
  }

  private startCaptureWatchdogs(ctx: AudioContext, source: MediaStreamAudioSourceNode, zeroGain: GainNode) {
    this.clearTimers();

    // If AudioWorklet stays silent on iOS Safari after 1.2s, seamlessly fall back to ScriptProcessorNode
    this.workletWatchdog = window.setTimeout(() => {
      this.workletWatchdog = null;
      if (this.stopRequested || !this.recording || this.framesVerified) return;
      if (isAudioContextInactive(ctx)) {
        void resumeAudioContext(ctx).catch(() => {});
      }
      this.setupScriptProcessorFallback(ctx, source, zeroGain);
    }, WORKLET_WATCHDOG_MS);

    // Final honest verification: never claim LISTENING if no real audio frames ever flowed
    this.captureVerifyTimer = window.setTimeout(() => {
      this.captureVerifyTimer = null;
      if (this.stopRequested || !this.recording || this.framesVerified) return;
      if (isAudioContextInactive(ctx)) {
        const err = new AudioCaptureError(
          'AUDIO_CONTEXT_BLOCKED',
          'أوقف متصفح Safari تشغيل الصوت مؤقتاً. اضغط على زر الميكروفون مرة أخرى للمتابعة.'
        );
        this.emit('micstate', { active: false, reason: 'context_blocked' });
        this.cleanupResources(true);
        this.emit('error', err);
        return;
      }
      const err = new AudioCaptureError(
        'CAPTURE_STALLED',
        'لم يتم التقاط أي إشارة من الميكروفون رغم تفعيل الإذن. تأكد من عدم وجود مكالمة أو تطبيق آخر يستخدم الميكروفون ثم أعد المحاولة.'
      );
      this.emit('micstate', { active: false, reason: 'capture_stalled' });
      this.cleanupResources(true);
      this.emit('error', err);
    }, CAPTURE_VERIFY_TIMEOUT_MS);
  }

  async start(externalCtx?: AudioContext): Promise<void> {
    if (this.recording) {
      if (this.audioContext && isAudioContextInactive(this.audioContext)) {
        await resumeAudioContext(this.audioContext).catch(() => {});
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
        configureAudioSession('play-and-record');
        const stream = await this.acquireStream();
        if (this.stopRequested) {
          this.cleanupResources(true);
          return;
        }

        const ctx = externalCtx && externalCtx.state !== 'closed'
          ? externalCtx
          : getSharedAudioContext();
        this.audioContext = ctx;

        if (isAudioContextInactive(ctx)) {
          try {
            await withTimeout(resumeAudioContext(ctx), 2200, 'RESUME_TIMEOUT');
          } catch {
            // Will check ctx.state below
          }
        }

        if (this.stopRequested || !hasLiveAudioTrack(stream)) {
          this.cleanupResources(true);
          return;
        }

        if (isAudioContextInactive(ctx)) {
          throw new AudioCaptureError(
            'AUDIO_CONTEXT_BLOCKED',
            'متصفح Safari لم يُفعّل نظام الصوت بعد. اضغط على زر الميكروفون مرة أخرى.'
          );
        }

        this.attachTrackListeners(stream);
        this.attachContextListener(ctx);

        const source = ctx.createMediaStreamSource(stream);
        const zeroGain = ctx.createGain();
        zeroGain.gain.value = 0;
        zeroGain.connect(ctx.destination);

        const analyser = ctx.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);

        this.source = source;
        this.zeroGain = zeroGain;
        this.analyser = analyser;
        this.framesVerified = false;
        this.recording = true;
        this.usingScriptFallback = false;

        let workletReady = false;
        try {
          await this.ensureWorkletModule(ctx, RECORDER_WORKLET_NAME, AudioRecordingWorklet);
          await this.ensureWorkletModule(ctx, VU_WORKLET_NAME, VolMeterWorket);

          if (this.stopRequested || !this.stream) {
            this.cleanupResources(true);
            return;
          }

          const recordingWorklet = new AudioWorkletNode(ctx, RECORDER_WORKLET_NAME, {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            processorOptions: {
              targetSampleRate: this.targetSampleRate,
            },
          });
          recordingWorklet.port.onmessage = (ev: MessageEvent) => {
            if (this.stopRequested || !this.recording) return;
            const arrayBuffer = ev.data?.data?.int16arrayBuffer as ArrayBuffer | undefined;
            if (arrayBuffer && arrayBuffer.byteLength > 0) {
              this.markFrameReceived();
              if (!this.muted) {
                this.emit('data', arrayBufferToBase64(arrayBuffer));
              }
            }
          };

          const vuWorklet = new AudioWorkletNode(ctx, VU_WORKLET_NAME, {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
          });
          vuWorklet.port.onmessage = (ev: MessageEvent) => {
            if (this.stopRequested || !this.recording || this.muted) return;
            if (typeof ev.data?.volume === 'number') {
              this.emit('volume', ev.data.volume);
            }
          };

          // Connect through a zero-gain sink to destination so iOS Safari WebKit
          // reliably keeps pulling process() without causing any speaker feedback.
          source.connect(recordingWorklet);
          recordingWorklet.connect(zeroGain);
          source.connect(vuWorklet);
          vuWorklet.connect(zeroGain);

          this.recordingWorklet = recordingWorklet;
          this.vuWorklet = vuWorklet;
          workletReady = true;
        } catch (workletErr) {
          console.warn('[AudioRecorder] AudioWorklet unavailable, falling back to ScriptProcessorNode:', workletErr);
          this.setupScriptProcessorFallback(ctx, source, zeroGain);
        }

        if (!this.stopRequested && this.recording) {
          if (workletReady) {
            this.startCaptureWatchdogs(ctx, source, zeroGain);
          } else {
            // ScriptProcessor fallback still gets honest frame verification
            this.captureVerifyTimer = window.setTimeout(() => {
              this.captureVerifyTimer = null;
              if (this.stopRequested || !this.recording || this.framesVerified) return;
              const err = new AudioCaptureError(
                'CAPTURE_STALLED',
                'لم يتم التقاط أي إشارة من الميكروفون. تأكد من عدم كتمه أو استخدامه في تطبيق آخر ثم أعد المحاولة.'
              );
              this.emit('micstate', { active: false, reason: 'capture_stalled' });
              this.cleanupResources(true);
              this.emit('error', err);
            }, CAPTURE_VERIFY_TIMEOUT_MS);
          }
        }
      } catch (err) {
        const mapped = mapMediaErrorToArabic(err);
        this.cleanupResources(true);
        throw mapped;
      } finally {
        this.starting = null;
      }
    })();

    this.starting = startPromise;
    return startPromise;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (this.stream) {
      this.stream.getAudioTracks().forEach(track => {
        track.enabled = !muted;
      });
    }
    if (!muted && this.audioContext && isAudioContextInactive(this.audioContext)) {
      void resumeAudioContext(this.audioContext).catch(() => {});
    }
    if (muted) {
      this.emit('micstate', { active: false, reason: 'muted' });
      this.emit('volume', 0);
    } else if (this.framesVerified && hasLiveAudioTrack(this.stream)) {
      const primaryTrack = this.stream?.getAudioTracks()[0];
      if (!primaryTrack?.muted) {
        this.emit('micstate', { active: true, reason: 'unmuted' });
      }
    }
  }

  async ensureRunning(): Promise<void> {
    if (this.audioContext && isAudioContextInactive(this.audioContext)) {
      await resumeAudioContext(this.audioContext);
    }
  }

  stop() {
    this.stopRequested = true;
    this.clearTimers();
    // Immediately stop active tracks so iOS Safari releases the mic indicator promptly
    this.cleanupResources(true);
    if (this.starting) {
      this.starting.then(
        () => {
          if (this.stopRequested) this.cleanupResources(true);
        },
        () => {
          if (this.stopRequested) this.cleanupResources(true);
        }
      );
    }
  }
}
