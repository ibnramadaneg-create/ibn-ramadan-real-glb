/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import type { AddressForm } from './conversation-state';

export type EstimatedPresentation = 'masculine' | 'feminine' | 'neutral';

export interface VoiceGenderEstimate {
  presentation: EstimatedPresentation;
  confidence: number;
  voicedFrames: number;
  medianF0: number;
}

const MIN_VOICED_FRAMES = 8;
const MAX_HISTORY_FRAMES = 45;
const MIN_F0_HZ = 75;
const MAX_F0_HZ = 320;
const MIN_CORRELATION = 0.72;

// Conservative thresholds leave an intentional wide neutral band (153-194 Hz)
const MASCULINE_MAX_HZ = 152;
const FEMININE_MIN_HZ = 195;

/**
 * Tentative acoustic fundamental-frequency (F0) estimator operating strictly on
 * voiced user microphone frames (never on assistant output and never on names).
 */
export class VoicePresentationEstimator {
  private f0Samples: number[] = [];
  private buffer: Float32Array<ArrayBuffer> = new Float32Array(1024);

  reset(): void {
    this.f0Samples = [];
  }

  sampleFromAnalyser(analyser: AnalyserNode | null): VoiceGenderEstimate {
    if (!analyser) {
      return this.getEstimate();
    }

    const needed = Math.min(2048, Math.max(512, analyser.fftSize));
    if (this.buffer.length !== needed) {
      this.buffer = new Float32Array(needed);
    }

    try {
      analyser.getFloatTimeDomainData(this.buffer);
    } catch {
      return this.getEstimate();
    }

    // Check frame energy (ignore silence/room noise)
    let rmsSq = 0;
    for (let i = 0; i < this.buffer.length; i++) {
      rmsSq += this.buffer[i] * this.buffer[i];
    }
    const rms = Math.sqrt(rmsSq / this.buffer.length);
    if (rms < 0.03) {
      return this.getEstimate();
    }

    const f0 = estimatePitchAutocorrelation(this.buffer, analyser.context.sampleRate);
    if (f0 !== null && f0 >= MIN_F0_HZ && f0 <= MAX_F0_HZ) {
      this.f0Samples.push(f0);
      if (this.f0Samples.length > MAX_HISTORY_FRAMES) {
        this.f0Samples.shift();
      }
    }

    return this.getEstimate();
  }

  getEstimate(): VoiceGenderEstimate {
    const count = this.f0Samples.length;
    if (count < MIN_VOICED_FRAMES) {
      return { presentation: 'neutral', confidence: 0, voicedFrames: count, medianF0: 0 };
    }

    const sorted = [...this.f0Samples].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const medianF0 =
      sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];

    // Measure interquartile spread to avoid high-confidence guesses on noisy/mixed input
    const q1 = sorted[Math.floor(sorted.length * 0.25)];
    const q3 = sorted[Math.floor(sorted.length * 0.75)];
    const iqr = q3 - q1;
    const stability = Math.max(0, Math.min(1, 1 - iqr / 65));

    if (medianF0 <= MASCULINE_MAX_HZ) {
      const margin = Math.min(1, (MASCULINE_MAX_HZ - medianF0) / 32 + 0.55);
      const confidence = margin * stability * Math.min(1, count / 14);
      if (confidence >= 0.68) {
        return { presentation: 'masculine', confidence, voicedFrames: count, medianF0 };
      }
    } else if (medianF0 >= FEMININE_MIN_HZ) {
      const margin = Math.min(1, (medianF0 - FEMININE_MIN_HZ) / 35 + 0.55);
      const confidence = margin * stability * Math.min(1, count / 14);
      if (confidence >= 0.68) {
        return { presentation: 'feminine', confidence, voicedFrames: count, medianF0 };
      }
    }

    return { presentation: 'neutral', confidence: 0.25, voicedFrames: count, medianF0 };
  }
}

function estimatePitchAutocorrelation(frame: Float32Array, sampleRate: number): number | null {
  const size = frame.length;
  const minLag = Math.floor(sampleRate / MAX_F0_HZ);
  const maxLag = Math.min(size - 2, Math.floor(sampleRate / MIN_F0_HZ));
  if (minLag >= maxLag) return null;

  // Energy normalization (zero-lag)
  let mean = 0;
  for (let i = 0; i < size; i++) mean += frame[i];
  mean /= size;

  let energy0 = 0;
  for (let i = 0; i < size; i++) {
    const v = frame[i] - mean;
    energy0 += v * v;
  }
  if (energy0 < 1e-4) return null;

  let bestLag = -1;
  let bestCorr = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    let energyLag = 0;
    const len = size - lag;
    for (let i = 0; i < len; i++) {
      const a = frame[i] - mean;
      const b = frame[i + lag] - mean;
      corr += a * b;
      energyLag += b * b;
    }
    if (energyLag < 1e-5) continue;
    const norm = corr / Math.sqrt(energy0 * energyLag);
    if (norm > bestCorr) {
      bestCorr = norm;
      bestLag = lag;
    }
  }

  if (bestLag <= 0 || bestCorr < MIN_CORRELATION) return null;
  return sampleRate / bestLag;
}

/**
 * Resolves the effective address form: explicit user preference/correction always
 * overrides the tentative voice-based acoustic estimate.
 */
export function resolveEffectiveAddressForm(
  explicitPref: AddressForm,
  estimate: VoiceGenderEstimate
): EstimatedPresentation {
  if (explicitPref === 'masculine' || explicitPref === 'feminine' || explicitPref === 'neutral') {
    return explicitPref;
  }
  return estimate.confidence >= 0.68 ? estimate.presentation : 'neutral';
}

/**
 * Detects explicit user self-corrections regarding how they prefer to be addressed
 * in Egyptian Arabic (never guesses from the user's name).
 */
export function detectExplicitAddressPreference(text: string): AddressForm | null {
  if (!text) return null;
  const normalized = text
    .replace(/[ًٌٍَُِّْـ]/g, '')
    .trim();

  const femininePatterns = [
    /كلمني\s*(بصيغه|بصيغة|ك|على اساس)?\s*(المؤنث|مؤنث|بنت|ست|أنثى|انثى|واحده|واحدة)/i,
    /انا\s*(بنت|ست|انثى|أنثى|سيده|سيدة|امراة|امرأة)/i,
    /قولي\s*(انتي|إنتي|انتِ|إنتِ|تحبي|محتاجه|محتاجة|عايزه|عايزة)/i,
    /مش\s*راجل/i,
    /address\s*me\s*as\s*(a\s*)?(woman|female|she|her)/i,
  ];
  if (femininePatterns.some(re => re.test(normalized))) {
    return 'feminine';
  }

  const masculinePatterns = [
    /كلمني\s*(بصيغه|بصيغة|ك|على اساس)?\s*(المذكر|مذكر|راجل|رجل|شاب|ذكر|واحد)/i,
    /انا\s*(راجل|رجل|شاب|ذكر|ولد)/i,
    /قولي\s*(انت|إنت|تحب|محتاج|عايز)/i,
    /مش\s*(بنت|ست)/i,
    /address\s*me\s*as\s*(a\s*)?(man|male|he|him)/i,
  ];
  if (masculinePatterns.some(re => re.test(normalized))) {
    return 'masculine';
  }

  const neutralPatterns = [
    /صيغه\s*محايده|صيغة\s*محايدة|كلام\s*محايد|بدون\s*تحديد\s*(جنس|نوع)/i,
    /gender[\s-]*neutral/i,
  ];
  if (neutralPatterns.some(re => re.test(normalized))) {
    return 'neutral';
  }

  return null;
}
