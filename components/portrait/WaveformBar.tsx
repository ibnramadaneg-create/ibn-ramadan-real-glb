/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect, useRef } from 'react';
import { audioTelemetry, sampleFrequencies } from '@/lib/audio-state';

const BAR_COUNT = 27;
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
  /** Active character accent hex color */
  color: string;
}

/**
 * Sleek high-DPI equalizer waveform bar sitting cleanly beneath the portrait
 * frame and above the bottom controls. Updates at 60fps with zero React re-renders.
 */
export default function WaveformBar({ color }: WaveformBarProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const colorRef = useRef<string>(color);

  useEffect(() => {
    colorRef.current = color || '#24c1e0';
  }, [color]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const outFreq = new Uint8Array(FREQ_BIN_COUNT);
    const micFreq = new Uint8Array(FREQ_BIN_COUNT);
    const barLevels = new Float32Array(BAR_COUNT);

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
        (audioTelemetry.outputVolume > 0.025 || now - audioTelemetry.lastOutputSpeechAt < 280);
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
        (audioTelemetry.micVolume > 0.03 || now - audioTelemetry.lastMicSpeechAt < 400);

      const barW = Math.max(2.5 * dpr, (W * 0.48) / BAR_COUNT);
      const gap = (W - BAR_COUNT * barW) / (BAR_COUNT - 1);
      const centerY = H / 2;
      const maxH = H * 0.86;
      const minH = 3.5 * dpr;

      const activeColor = isListening ? '#22d3ee' : colorRef.current || '#24c1e0';

      for (let i = 0; i < BAR_COUNT; i++) {
        const norm = i / (BAR_COUNT - 1);
        const dist = Math.abs(norm - 0.5) * 2; // 0 at center, 1 at ends
        const envelope = Math.max(0.18, Math.pow(1 - dist * dist, 1.15));

        let target = 0.06 + 0.04 * Math.sin(elapsed * 2.0 + dist * 3.2);

        if (isSpeaking) {
          const binIdx = Math.min(FREQ_BIN_COUNT - 1, 1 + Math.floor(dist * 24));
          const freqNorm = hasOut ? outFreq[binIdx] / 255 : 0;
          const volBoost = Math.min(1, audioTelemetry.outputVolume * 3.0);
          target = Math.min(
            1,
            (0.12 + freqNorm * 0.92 + volBoost * 0.35 * (0.7 + 0.3 * Math.sin(elapsed * 14 + i * 0.8))) *
              envelope
          );
        } else if (isListening) {
          const binIdx = Math.min(FREQ_BIN_COUNT - 1, 2 + Math.floor(dist * 20));
          const freqNorm = hasMic ? micFreq[binIdx] / 255 : 0;
          const micBoost = Math.min(1, audioTelemetry.micVolume * 3.2);
          target = Math.min(
            1,
            (0.1 + freqNorm * 0.65 + micBoost * 0.45) * envelope
          );
        } else if (isThinking) {
          const sweep = (Math.sin(elapsed * 3.6) * 0.5 + 0.5) * (BAR_COUNT - 1);
          const bump = Math.exp(-Math.pow((i - sweep) * 0.36, 2));
          target = 0.08 + bump * 0.42;
        }

        const speed = target > barLevels[i] ? 22 : 9.5;
        barLevels[i] = barLevels[i] + (target - barLevels[i]) * (1 - Math.exp(-speed * dt));

        const h = Math.max(minH, barLevels[i] * maxH);
        const x = i * (barW + gap);
        const y = centerY - h / 2;
        const r = Math.min(barW / 2, h / 2);

        ctx.globalAlpha =
          isSpeaking || isListening
            ? 0.4 + 0.6 * Math.min(1, barLevels[i] * 1.4)
            : isThinking
              ? 0.32 + 0.55 * barLevels[i]
              : 0.24 + 0.14 * envelope;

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
  }, []);

  return (
    <div className="waveform-bar-wrap" aria-hidden="true">
      <canvas ref={canvasRef} className="waveform-bar-canvas" />
    </div>
  );
}
