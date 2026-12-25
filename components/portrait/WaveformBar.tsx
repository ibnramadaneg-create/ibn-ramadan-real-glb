/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect, useRef } from 'react';
import { audioTelemetry, sampleFrequencies } from '@/lib/audio-state';

const FREQ_BIN_COUNT = 64;

function traceRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, rad);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export interface WaveformBarProps {
  /** Active accent hex color */
  color: string;
  /** Optional symmetric flank mode matching the reference circular mic dock */
  variant?: 'full' | 'flank-left' | 'flank-right';
  barCount?: number;
}

/**
 * High-DPI equalizer waveform driven STRICTLY by real microphone input levels
 * and received Gemini Live audio amplitude (no fake audio simulation when idle).
 */
export default function WaveformBar({
  color,
  variant = 'full',
  barCount = variant === 'full' ? 27 : 15,
}: WaveformBarProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const colorRef = useRef<string>(color);
  const variantRef = useRef(variant);

  useEffect(() => {
    colorRef.current = color || '#00e5ff';
  }, [color]);

  useEffect(() => {
    variantRef.current = variant;
  }, [variant]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const outFreq = new Uint8Array(FREQ_BIN_COUNT);
    const micFreq = new Uint8Array(FREQ_BIN_COUNT);
    const barLevels = new Float32Array(barCount);

    let rafId = 0;
    let disposed = false;
    let lastTime = performance.now();
    const startTime = lastTime;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);
    window.addEventListener('resize', resize, { passive: true });
    resize();

    const draw = () => {
      if (disposed) return;

      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      const elapsed = (now - startTime) / 1000;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = canvas.width;
      const H = canvas.height;
      ctx.clearRect(0, 0, W, H);

      const hasOut = sampleFrequencies(audioTelemetry.outputAnalyser, outFreq);
      const hasMic = sampleFrequencies(audioTelemetry.micAnalyser, micFreq);

      const isSpeaking =
        audioTelemetry.connected &&
        (audioTelemetry.outputVolume > 0.02 || now - audioTelemetry.lastOutputSpeechAt < 260);
      const isThinking =
        audioTelemetry.connecting ||
        (audioTelemetry.connected &&
          !isSpeaking &&
          (audioTelemetry.thinking || now < audioTelemetry.thinkingUntil));
      const isListening =
        audioTelemetry.connected &&
        !isSpeaking &&
        !isThinking &&
        !audioTelemetry.micMuted &&
        audioTelemetry.micActive &&
        audioTelemetry.micVolume > 0.012;

      const barW = Math.max(2.2 * dpr, (W * 0.44) / barCount);
      const gap = barCount > 1 ? (W - barCount * barW) / (barCount - 1) : 0;
      const centerY = H / 2;
      const maxH = H * 0.88;
      const minH = 2.6 * dpr;

      const activeColor = isListening ? '#22e8ff' : colorRef.current || '#00e5ff';
      const v = variantRef.current;

      // Subtle central hairline horizon on flanking bars (mirrors reference)
      if (v !== 'full') {
        ctx.fillStyle = 'rgba(0, 212, 255, 0.22)';
        ctx.fillRect(0, centerY - 0.75 * dpr, W, 1.5 * dpr);
      }

      for (let i = 0; i < barCount; i++) {
        const norm = barCount > 1 ? i / (barCount - 1) : 0.5;
        // dist = 0 nearest the mic center (or center of full bar), 1 at outer edge
        const dist =
          v === 'flank-left'
            ? 1 - norm
            : v === 'flank-right'
              ? norm
              : Math.abs(norm - 0.5) * 2;
        const envelope = Math.max(0.14, Math.pow(1 - dist * 0.85, 1.15));

        // Idle state: crisp, honest quiet flat baseline (NO fake wave oscillation)
        let target = 0.055 * (0.6 + 0.4 * envelope);

        if (isSpeaking) {
          const binIdx = Math.min(FREQ_BIN_COUNT - 1, 1 + Math.floor(dist * 24));
          const freqNorm = hasOut ? outFreq[binIdx] / 255 : 0;
          const volBoost = Math.min(1, audioTelemetry.outputVolume * 3.2);
          target = Math.min(1, (freqNorm * 0.94 + volBoost * 0.34) * envelope + 0.05);
        } else if (isListening) {
          const binIdx = Math.min(FREQ_BIN_COUNT - 1, 2 + Math.floor(dist * 22));
          const freqNorm = hasMic ? micFreq[binIdx] / 255 : 0;
          const micBoost = Math.min(1, audioTelemetry.micVolume * 3.4);
          target = Math.min(1, (freqNorm * 0.78 + micBoost * 0.48) * envelope + 0.05);
        } else if (isThinking) {
          const sweep = (Math.sin(elapsed * 3.2) * 0.5 + 0.5);
          const bump = Math.exp(-Math.pow((dist - sweep) * 3.1, 2));
          target = 0.07 + bump * 0.24 * envelope;
        }

        const speed = target > barLevels[i] ? 22 : 10.5;
        barLevels[i] = barLevels[i] + (target - barLevels[i]) * (1 - Math.exp(-speed * dt));

        const h = Math.max(minH, barLevels[i] * maxH);
        const x = i * (barW + gap);
        const y = centerY - h / 2;
        const r = Math.min(barW / 2, h / 2);

        ctx.globalAlpha =
          isSpeaking || isListening
            ? 0.42 + 0.58 * Math.min(1, barLevels[i] * 1.45)
            : isThinking
              ? 0.3 + 0.48 * barLevels[i]
              : 0.32 + 0.28 * envelope;

        ctx.fillStyle = activeColor;
        ctx.beginPath();
        traceRoundRect(ctx, x, y, barW, h, r);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, [barCount]);

  return (
    <div className={`waveform-bar-wrap is-${variant}`} aria-hidden="true">
      <canvas ref={canvasRef} className="waveform-bar-canvas" />
    </div>
  );
}
