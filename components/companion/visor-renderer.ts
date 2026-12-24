/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface VisorDrawState {
  elapsed: number;
  dt: number;
  /** Cursor gaze normalized [-1..1] */
  gazeX: number;
  gazeY: number;
  /** 0 = open, 1 = fully blinked closed */
  blink: number;
  /** Smoothly blended living states [0..1] */
  listenBlend: number;
  thinkBlend: number;
  speakBlend: number;
  /** Smoothed audio amplitudes [0..1] */
  micAmp: number;
  outAmp: number;
  /** Live outgoing frequency bins (length >= 32, fftSize=128 at 24kHz → ~187Hz/bin) */
  outFreq: Uint8Array;
  /** Live microphone frequency bins (length >= 32) */
  micFreq: Uint8Array;
  hasOutFreq: boolean;
  hasMicFreq: boolean;
}

const W = 1024;
const H = 512;
const INNER_WAVE_PTS = 24;

function damp(current: number, target: number, speed: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-speed * dt));
}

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

function avgBand(bins: Uint8Array, start: number, end: number): number {
  let sum = 0;
  let count = 0;
  const maxIdx = bins.length - 1;
  for (let i = Math.max(0, start); i <= Math.min(maxIdx, end); i++) {
    sum += bins[i];
    count++;
  }
  return count > 0 ? sum / (count * 255) : 0;
}

/**
 * High-resolution 2D canvas renderer mapped onto the curved 3D OLED visor display.
 * Drives organic 3-band Web Audio lip-sync (low → jaw open, mid → smile width,
 * high → O/E rounding & inner energy fill), expressive eyebrow arcs, natural blinking,
 * cursor gaze tracking, happy speaking squints, and subtle glowing cheek accents.
 */
export class VisorRenderer {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly bgCanvas: HTMLCanvasElement;

  // Smoothed real-time lip-sync parameters
  private jawOpen = 0;
  private mouthStretch = 0;
  private lipRound = 0;
  private energyPeak = 0;
  private readonly waveHeights = new Float32Array(INNER_WAVE_PTS);

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = W;
    this.canvas.height = H;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Could not acquire 2D visor canvas context');
    this.ctx = ctx;

    // Pre-bake deep OLED visor backing + whisper-subtle dot-matrix grid once
    this.bgCanvas = document.createElement('canvas');
    this.bgCanvas.width = W;
    this.bgCanvas.height = H;
    this.bakeBackground();
  }

  private bakeBackground() {
    const b = this.bgCanvas.getContext('2d');
    if (!b) return;

    const grad = b.createRadialGradient(W * 0.5, H * 0.45, 40, W * 0.5, H * 0.5, W * 0.58);
    grad.addColorStop(0, '#0a1829');
    grad.addColorStop(0.55, '#050b16');
    grad.addColorStop(1, '#02050c');
    b.fillStyle = grad;
    b.fillRect(0, 0, W, H);

    // Subtle micro dot-matrix grid for authentic OLED display depth
    b.fillStyle = 'rgba(0, 212, 255, 0.03)';
    const step = 12;
    for (let y = 6; y < H; y += step) {
      for (let x = 6; x < W; x += step) {
        b.fillRect(x, y, 2, 2);
      }
    }

    // Soft perimeter vignette so screen nests seamlessly inside the titanium bezel
    const vig = b.createRadialGradient(W * 0.5, H * 0.5, W * 0.28, W * 0.5, H * 0.5, W * 0.54);
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(1, 'rgba(0, 0, 0, 0.74)');
    b.fillStyle = vig;
    b.fillRect(0, 0, W, H);
  }

  draw(state: VisorDrawState) {
    const ctx = this.ctx;
    const {
      elapsed,
      dt,
      gazeX,
      gazeY,
      blink,
      listenBlend,
      thinkBlend,
      speakBlend,
      micAmp,
      outAmp,
      outFreq,
      micFreq,
      hasOutFreq,
      hasMicFreq,
    } = state;

    // --- 0. Analyze Live Outgoing Audio Into 3 Lip-Sync Frequency Bands ---
    let rawLow = 0;
    let rawMid = 0;
    let rawHigh = 0;

    if (speakBlend > 0.02) {
      if (hasOutFreq) {
        rawLow = Math.min(1, avgBand(outFreq, 1, 5) * 1.48);
        rawMid = Math.min(1, avgBand(outFreq, 6, 14) * 1.75);
        rawHigh = Math.min(1, avgBand(outFreq, 15, 28) * 2.15);
      }
      // Supplement gently with overall PCM volume so mouth stays lively even at soft volume
      const fallback = Math.min(1, outAmp * 1.25);
      rawLow = Math.max(rawLow, fallback * (0.72 + 0.28 * Math.abs(Math.sin(elapsed * 9.5))));
      rawMid = Math.max(rawMid, fallback * (0.45 + 0.35 * Math.sin(elapsed * 6.4 + 0.8) * 0.5 + 0.2));
      rawHigh = Math.max(rawHigh, fallback * Math.max(0, Math.sin(elapsed * 11.8 + 1.4)) * 0.55);
    }

    const targetJaw = rawLow * speakBlend;
    const targetStretch = rawMid * speakBlend;
    const targetRound = rawHigh * speakBlend;
    const targetPeak = Math.min(1, (rawLow * 0.5 + rawMid * 0.35 + rawHigh * 0.3 + outAmp * 0.6) * speakBlend);

    // Snappy attack, smooth organic release
    this.jawOpen = damp(this.jawOpen, targetJaw, targetJaw > this.jawOpen ? 28 : 13, dt);
    this.mouthStretch = damp(this.mouthStretch, targetStretch, targetStretch > this.mouthStretch ? 22 : 11, dt);
    this.lipRound = damp(this.lipRound, targetRound, targetRound > this.lipRound ? 24 : 12, dt);
    this.energyPeak = damp(this.energyPeak, targetPeak, targetPeak > this.energyPeak ? 18 : 9, dt);

    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.beginPath();
    traceRoundRect(ctx, 14, 14, W - 28, H - 28, 185);
    ctx.clip();
    ctx.drawImage(this.bgCanvas, 0, 0);

    // Subtle internal cyan ambiance reacting to speech energy
    const glowAlpha =
      0.06 +
      listenBlend * (0.07 + micAmp * 0.08) +
      speakBlend * (0.08 + this.energyPeak * 0.12) +
      thinkBlend * 0.07;
    const aura = ctx.createRadialGradient(W * 0.5, H * 0.49, 28, W * 0.5, H * 0.49, W * 0.44);
    aura.addColorStop(0, `rgba(0, 212, 255, ${glowAlpha.toFixed(3)})`);
    aura.addColorStop(0.55, `rgba(2, 132, 199, ${(glowAlpha * 0.42).toFixed(3)})`);
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, W, H);

    // Smooth cursor gaze tracking inside visor
    const thinkGlanceX = thinkBlend * Math.sin(elapsed * 1.1) * 28;
    const thinkGlanceY = thinkBlend * -14;
    const gx = gazeX * 52 + thinkGlanceX;
    const gy = -gazeY * 22 + thinkGlanceY;

    // Facial anchor coordinates
    const breathY = Math.sin(elapsed * 1.45) * 3;
    const eyeSpacing = 178;
    const eyeBaseY = 208 + gy + breathY;
    const leftEyeX = W * 0.5 - eyeSpacing + gx;
    const rightEyeX = W * 0.5 + eyeSpacing + gx;

    // --- 1. Soft Glowing Cheek Accents (brighten subtly when smiling or speaking warmly) ---
    const cheekAlpha = Math.min(
      0.34,
      0.08 + speakBlend * (0.1 + this.energyPeak * 0.16) + listenBlend * 0.05
    );
    this.drawCheekGlow(ctx, leftEyeX - 58, eyeBaseY + 72, cheekAlpha);
    this.drawCheekGlow(ctx, rightEyeX + 58, eyeBaseY + 72, cheekAlpha);

    // --- 2. Sleek Glowing Eyebrow Arcs (bounce & tilt naturally with speech/emotions) ---
    this.drawEyebrow(
      ctx,
      leftEyeX,
      eyeBaseY - 76,
      -1,
      listenBlend,
      thinkBlend,
      speakBlend,
      this.energyPeak,
      micAmp,
      elapsed
    );
    this.drawEyebrow(
      ctx,
      rightEyeX,
      eyeBaseY - 76,
      1,
      listenBlend,
      thinkBlend,
      speakBlend,
      this.energyPeak,
      micAmp,
      elapsed
    );

    // --- 3. Expressive Cyan LED Eyes ---
    const normalEyeAlpha = Math.max(0, 1 - thinkBlend * 1.15);
    const arcEyeAlpha = Math.min(1, thinkBlend * 1.2);

    if (normalEyeAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = normalEyeAlpha;
      this.drawLedEye(ctx, leftEyeX, eyeBaseY, -1, blink, listenBlend, speakBlend, micAmp, this.energyPeak, elapsed);
      this.drawLedEye(ctx, rightEyeX, eyeBaseY, 1, blink, listenBlend, speakBlend, micAmp, this.energyPeak, elapsed);
      ctx.restore();
    }

    if (arcEyeAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = arcEyeAlpha;
      this.drawThinkingArc(ctx, leftEyeX, eyeBaseY, elapsed, 1);
      this.drawThinkingArc(ctx, rightEyeX, eyeBaseY, elapsed, -1);
      ctx.restore();
    }

    // --- 4. Real-Time Dynamic Lip-Sync Mouth & Lips ---
    this.drawLipSyncMouth(
      ctx,
      W * 0.5 + gx * 0.52,
      344 + gy * 0.36 + breathY * 0.7,
      elapsed,
      dt,
      listenBlend,
      thinkBlend,
      speakBlend,
      micAmp,
      outFreq,
      micFreq,
      hasOutFreq,
      hasMicFreq
    );

    // Subtle non-blinding upper glass sheen across top visor arc
    const sheen = ctx.createLinearGradient(0, 0, 0, H * 0.38);
    sheen.addColorStop(0, 'rgba(186, 232, 255, 0.05)');
    sheen.addColorStop(0.65, 'rgba(120, 195, 255, 0.01)');
    sheen.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, W, H * 0.38);
    ctx.restore();
  }

  private drawCheekGlow(ctx: CanvasRenderingContext2D, cx: number, cy: number, alpha: number) {
    ctx.save();
    ctx.translate(cx, cy);
    const g = ctx.createRadialGradient(0, 0, 4, 0, 0, 48);
    g.addColorStop(0, `rgba(56, 189, 248, ${alpha.toFixed(3)})`);
    g.addColorStop(0.55, `rgba(0, 212, 255, ${(alpha * 0.4).toFixed(3)})`);
    g.addColorStop(1, 'rgba(0, 212, 255, 0)');
    ctx.fillStyle = g;
    ctx.scale(1.25, 0.62);
    ctx.beginPath();
    ctx.arc(0, 0, 48, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawEyebrow(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    side: -1 | 1,
    listenBlend: number,
    thinkBlend: number,
    speakBlend: number,
    energyPeak: number,
    micAmp: number,
    elapsed: number
  ) {
    const browHalfW = 46;
    // Dynamic vertical lift per state
    const listenLift = listenBlend * (11 + micAmp * 5);
    const speakBounce = speakBlend * (4 + energyPeak * 15 + Math.sin(elapsed * 8.2 + side * 0.4) * 3 * energyPeak);
    const thinkAsym = thinkBlend * (side === -1 ? 12 : -5);
    const yOffset = -listenLift - speakBounce - thinkAsym;

    // Emotional tilt (inward raise when listening/curious, lively bounce when speaking)
    const tilt =
      side * (-0.06 * listenBlend + 0.05 * speakBlend * (0.4 + energyPeak * 0.6)) +
      (thinkBlend * (side === -1 ? -0.14 : 0.1));

    const archHeight = 14 + listenBlend * 5 + speakBlend * (4 + energyPeak * 6);

    ctx.save();
    ctx.translate(cx, cy + yOffset);
    ctx.rotate(tilt);

    const grad = ctx.createLinearGradient(-browHalfW, 0, browHalfW, 0);
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.25)');
    grad.addColorStop(0.5, '#7dd3fc');
    grad.addColorStop(1, 'rgba(56, 189, 248, 0.25)');

    ctx.strokeStyle = grad;
    ctx.lineWidth = 8.5;
    ctx.lineCap = 'round';
    ctx.shadowColor = '#00d4ff';
    ctx.shadowBlur = 14 + energyPeak * 10;

    ctx.beginPath();
    ctx.moveTo(-browHalfW, 4);
    ctx.quadraticCurveTo(0, -archHeight, browHalfW, 4);
    ctx.stroke();

    ctx.restore();
  }

  private drawLedEye(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    side: -1 | 1,
    blink: number,
    listenBlend: number,
    speakBlend: number,
    micAmp: number,
    energyPeak: number,
    elapsed: number
  ) {
    // Attentive widening when listening; subtle happy crescent squint on energetic speech peaks
    const eyeW = 104 + listenBlend * 8 + speakBlend * (4 + energyPeak * 6);
    const baseH =
      94 +
      listenBlend * (18 + micAmp * 10) -
      speakBlend * (6 + energyPeak * 10);
    const openFactor = Math.max(0.08, 1 - blink * 0.94);
    const eyeH = baseH * openFactor;
    const radius = Math.min(eyeW * 0.46, eyeH * 0.5);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(side * (listenBlend * -0.045 + speakBlend * 0.035));

    ctx.shadowColor = listenBlend > 0.35 ? '#3ef2ff' : speakBlend > 0.35 ? '#00d4ff' : '#38bdf8';
    ctx.shadowBlur = 28 + listenBlend * 14 + energyPeak * speakBlend * 14;

    const grad = ctx.createLinearGradient(0, -eyeH * 0.5, 0, eyeH * 0.5);
    if (listenBlend > 0.4) {
      grad.addColorStop(0, '#e0faff');
      grad.addColorStop(0.52, '#00d4ff');
      grad.addColorStop(1, '#0284c7');
    } else if (speakBlend > 0.35) {
      grad.addColorStop(0, '#e0faff');
      grad.addColorStop(0.5, '#38bdf8');
      grad.addColorStop(1, '#00d4ff');
    } else {
      grad.addColorStop(0, '#baf2ff');
      grad.addColorStop(0.55, '#00d4ff');
      grad.addColorStop(1, '#0284c7');
    }

    // Happy upward crescent curve intensifies cleanly on energetic speech peaks
    const squintAmt = speakBlend * (0.35 + energyPeak * 0.65);

    ctx.fillStyle = grad;
    ctx.beginPath();
    if (squintAmt > 0.05 && openFactor > 0.25) {
      const curveLift = squintAmt * (eyeH * 0.34);
      const hw = eyeW * 0.5;
      const hh = eyeH * 0.5;
      const topY = -hh;
      const botY = hh;
      ctx.moveTo(-hw, topY + hh * 0.58);
      ctx.quadraticCurveTo(-hw, topY, 0, topY);
      ctx.quadraticCurveTo(hw, topY, hw, topY + hh * 0.58);
      ctx.quadraticCurveTo(hw, botY, hw * 0.66, botY - curveLift * 0.22);
      ctx.quadraticCurveTo(0, botY - curveLift * 1.24, -hw * 0.66, botY - curveLift * 0.22);
      ctx.quadraticCurveTo(-hw, botY, -hw, topY + hh * 0.58);
      ctx.closePath();
    } else {
      traceRoundRect(ctx, -eyeW / 2, -eyeH / 2, eyeW, eyeH, radius);
    }
    ctx.fill();

    // Jewel-like inner eye glint
    ctx.shadowBlur = 0;
    const glintAlpha = openFactor * (0.52 + 0.08 * Math.sin(elapsed * 2.1));
    ctx.fillStyle = `rgba(240, 253, 255, ${glintAlpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(
      -eyeW * 0.16,
      -eyeH * 0.22,
      eyeW * 0.15,
      Math.max(2, eyeH * 0.12),
      -0.35,
      0,
      Math.PI * 2
    );
    ctx.fill();

    // Crisp horizontal OLED scanlines
    ctx.fillStyle = 'rgba(4, 10, 22, 0.15)';
    for (let y = -eyeH * 0.46; y < eyeH * 0.46; y += 8) {
      ctx.fillRect(-eyeW * 0.52, y, eyeW * 1.04, 2);
    }

    ctx.restore();
  }

  private drawThinkingArc(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    elapsed: number,
    dir: 1 | -1
  ) {
    const r = 46;
    const startAngle = elapsed * 4.3 * dir;
    const arcLen = Math.PI * 1.15;

    ctx.save();
    ctx.translate(cx, cy);

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.2)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();

    const grad = ctx.createLinearGradient(-r, -r, r, r);
    grad.addColorStop(0, '#e0faff');
    grad.addColorStop(0.5, '#00d4ff');
    grad.addColorStop(1, '#0284c7');

    ctx.strokeStyle = grad;
    ctx.lineWidth = 12;
    ctx.lineCap = 'round';
    ctx.shadowColor = '#00d4ff';
    ctx.shadowBlur = 22;
    ctx.beginPath();
    ctx.arc(0, 0, r, startAngle, startAngle + arcLen);
    ctx.stroke();

    const dotAlpha = 0.55 + 0.35 * Math.sin(elapsed * 5.0);
    ctx.fillStyle = `rgba(224, 250, 255, ${dotAlpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(0, 0, 7, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  /**
   * Expressive dynamic mouth & sculpted glowing lips driven by 3 live frequency bands:
   * - Low freqs (jawOpen)      → vertical mouth opening height
   * - Mid freqs (mouthStretch) → horizontal width / smile stretch
   * - High freqs (lipRound)    → subtle O/E lip rounding + bright inner energy fill
   */
  private drawLipSyncMouth(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    elapsed: number,
    dt: number,
    listenBlend: number,
    thinkBlend: number,
    speakBlend: number,
    micAmp: number,
    outFreq: Uint8Array,
    micFreq: Uint8Array,
    hasOutFreq: boolean,
    hasMicFreq: boolean
  ) {
    // 1. Compute organic mouth geometry from 3 frequency bands
    const idleBreath = Math.sin(elapsed * 1.9) * 2.5;
    const roundPull = Math.max(0, this.lipRound - this.mouthStretch * 0.45); // high freqs round lips inward into "O"

    const halfWidth =
      (92 +
        listenBlend * (6 + micAmp * 8) +
        thinkBlend * -18 +
        speakBlend * (16 + this.mouthStretch * 56 - roundPull * 38)) +
      idleBreath * (1 - speakBlend);

    // Total vertical opening between upper & lower inner lip curves
    const listenHum = listenBlend * (6 + micAmp * 16);
    const speakOpen = speakBlend * (12 + this.jawOpen * 62 + roundPull * 18);
    const openHeight = Math.max(0, listenHum + speakOpen);

    // Warm friendly smile lift at the mouth corners (relaxes slightly into "O" shape)
    const cornerLift =
      22 * (1 - thinkBlend * 0.65) +
      listenBlend * 6 +
      speakBlend * (this.mouthStretch * 10 - roundPull * 14);

    // Gentle closed-mouth lip thickness when idle / smiling
    const lipStroke = 6.5 + speakBlend * 2.2 + this.energyPeak * 1.4;
    const cupidDip = 5.5 + this.jawOpen * 4;

    ctx.save();
    ctx.translate(cx, cy);

    // Think state: subtle shimmering dot wave instead of open lips
    if (thinkBlend > 0.68 && speakBlend < 0.15) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, (thinkBlend - 0.5) * 2);
      ctx.shadowColor = '#00d4ff';
      ctx.shadowBlur = 14;
      const dotCount = 5;
      const spacing = 26;
      for (let i = 0; i < dotCount; i++) {
        const x = (i - (dotCount - 1) * 0.5) * spacing;
        const wave = Math.sin(elapsed * 5.2 - i * 0.65);
        const y = wave * 7;
        const r = 4.2 + (wave * 0.5 + 0.5) * 2.8;
        ctx.fillStyle = i % 2 === 0 ? '#00d4ff' : '#7dd3fc';
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      ctx.restore();
      return;
    }

    // 2. Build lip curves
    const leftX = -halfWidth;
    const rightX = halfWidth;
    const cornerY = -cornerLift * 0.45;
    const upperCenterY = -openHeight * 0.42 + (1 - speakBlend) * 2;
    const lowerCenterY = openHeight * 0.62 + 8 + (1 - speakBlend) * 14;

    // 3. Draw dark recessed inner mouth cavity + glowing energy-wave fill when speaking/humming
    if (openHeight > 4.5) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(leftX, cornerY);
      ctx.quadraticCurveTo(-halfWidth * 0.36, upperCenterY - cupidDip, 0, upperCenterY + 1.5);
      ctx.quadraticCurveTo(halfWidth * 0.36, upperCenterY - cupidDip, rightX, cornerY);
      ctx.quadraticCurveTo(halfWidth * 0.45, lowerCenterY, 0, lowerCenterY + openHeight * 0.14);
      ctx.quadraticCurveTo(-halfWidth * 0.45, lowerCenterY, leftX, cornerY);
      ctx.closePath();

      // Deep inner cavity fill with soft cyan core glow on loud peaks
      const cavityGrad = ctx.createRadialGradient(
        0,
        (upperCenterY + lowerCenterY) * 0.5,
        4,
        0,
        (upperCenterY + lowerCenterY) * 0.5,
        Math.max(24, halfWidth * 0.85)
      );
      const energyAlpha = 0.24 + this.energyPeak * 0.52 + listenBlend * micAmp * 0.22;
      cavityGrad.addColorStop(0, `rgba(0, 212, 255, ${energyAlpha.toFixed(3)})`);
      cavityGrad.addColorStop(0.55, `rgba(2, 132, 199, ${(energyAlpha * 0.48).toFixed(3)})`);
      cavityGrad.addColorStop(1, 'rgba(3, 12, 28, 0.88)');
      ctx.fillStyle = cavityGrad;
      ctx.fill();

      // Clip interior for luminous voice energy-wave ribbon dancing inside the open mouth
      ctx.clip();

      const midY = (upperCenterY + lowerCenterY) * 0.52;
      const dampK = speakBlend > 0.2 ? 26 : 12;
      const wavePtsW = halfWidth * 1.72;
      for (let i = 0; i < INNER_WAVE_PTS; i++) {
        const t = i / (INNER_WAVE_PTS - 1);
        const signed = (t - 0.5) * 2;
        const env = Math.max(0.12, 1 - signed * signed);
        let h = 3;
        if (speakBlend > 0.04) {
          const bin = Math.min(30, 1 + Math.floor(Math.abs(signed) * 20));
          const fv = hasOutFreq ? outFreq[bin] / 255 : 0;
          h = (fv * 0.9 + this.jawOpen * 0.75 + this.lipRound * 0.4) * openHeight * 0.58 * env;
        } else if (listenBlend > 0.04) {
          const bin = Math.min(24, 2 + Math.floor(Math.abs(signed) * 16));
          const fv = hasMicFreq ? micFreq[bin] / 255 : 0;
          h = (fv * 0.6 + micAmp * 0.7) * openHeight * 0.48 * env;
        }
        this.waveHeights[i] = damp(this.waveHeights[i], h, dampK, dt);
      }

      // Inner bright cyan equalizer pill-bars inside mouth cavity
      const barCount = 11;
      const barSpan = wavePtsW * 0.82;
      ctx.fillStyle = `rgba(224, 250, 255, ${(0.35 + this.energyPeak * 0.48).toFixed(3)})`;
      for (let b = 0; b < barCount; b++) {
        const idx = Math.round((b / (barCount - 1)) * (INNER_WAVE_PTS - 1));
        const t = b / (barCount - 1);
        const x = (t - 0.5) * barSpan;
        const bh = Math.max(3, this.waveHeights[idx]);
        ctx.beginPath();
        traceRoundRect(ctx, x - 4.2, midY - bh * 0.5, 8.4, bh, 4.2);
        ctx.fill();
      }

      // Subtle bright top dental/rim sheen highlight when speaking wide
      if (this.jawOpen > 0.25) {
        ctx.fillStyle = `rgba(240, 253, 255, ${((this.jawOpen - 0.25) * 0.42).toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(0, upperCenterY + 6, halfWidth * 0.48, 4.5 + this.jawOpen * 4, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }

    // 4. Sculpted Luminous Upper & Lower Lip Curves (crisp, non-glaring cyan edges)
    const lipGrad = ctx.createLinearGradient(leftX, 0, rightX, 0);
    lipGrad.addColorStop(0, 'rgba(56, 189, 248, 0.48)');
    lipGrad.addColorStop(0.22, '#00d4ff');
    lipGrad.addColorStop(0.5, this.energyPeak > 0.35 ? '#e0faff' : '#7dd3fc');
    lipGrad.addColorStop(0.78, '#00d4ff');
    lipGrad.addColorStop(1, 'rgba(56, 189, 248, 0.48)');

    ctx.strokeStyle = lipGrad;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.shadowColor = '#00d4ff';
    ctx.shadowBlur = 18 + this.energyPeak * 14;

    if (openHeight <= 4.5) {
      // Relaxed friendly glowing smile (full sculpted curve, never a flat thin line)
      ctx.lineWidth = lipStroke + 1;
      ctx.beginPath();
      ctx.moveTo(leftX, cornerY);
      ctx.quadraticCurveTo(0, cornerY + cornerLift * 1.48, rightX, cornerY);
      ctx.stroke();

      // Subtle delicate lower-lip highlight beneath smile center for tactile depth
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(186, 236, 255, 0.36)';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(-halfWidth * 0.3, cornerY + cornerLift * 0.96);
      ctx.quadraticCurveTo(0, cornerY + cornerLift * 1.15, halfWidth * 0.3, cornerY + cornerLift * 0.96);
      ctx.stroke();
    } else {
      // Upper lip with gentle cupid-bow contour
      ctx.lineWidth = lipStroke;
      ctx.beginPath();
      ctx.moveTo(leftX, cornerY);
      ctx.quadraticCurveTo(-halfWidth * 0.36, upperCenterY - cupidDip, 0, upperCenterY + 1.5);
      ctx.quadraticCurveTo(halfWidth * 0.36, upperCenterY - cupidDip, rightX, cornerY);
      ctx.stroke();

      // Rounded lower lip slightly thicker for natural facial expressiveness
      ctx.lineWidth = lipStroke + 1.4;
      ctx.beginPath();
      ctx.moveTo(leftX, cornerY);
      ctx.quadraticCurveTo(-halfWidth * 0.45, lowerCenterY, 0, lowerCenterY + openHeight * 0.14);
      ctx.quadraticCurveTo(halfWidth * 0.45, lowerCenterY, rightX, cornerY);
      ctx.stroke();
    }

    ctx.restore();
  }
}
