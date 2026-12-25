import * as THREE from 'three';

const PARTICLE_COUNT = 36;
const _baseCyan = new THREE.Color(0x00e5ff);
const _ringTarget = new THREE.Color();

export type StageCharacterStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'executing'
  | 'success'
  | 'error'
  | 'muted';

export interface HolographicStageHandle {
  group: THREE.Group;
  setLayout: (aspect: number, compactVertical: boolean) => void;
  update: (params: {
    time: number;
    dt: number;
    reducedMotion: boolean;
    speakLevel: number;
    listenLevel: number;
    tapBoost: number;
    hovered: boolean;
    status: StageCharacterStatus;
    accentColor: THREE.Color;
  }) => void;
  dispose: () => void;
}

function makeRadialGlowTexture(
  size: number,
  stops: Array<[number, string]>
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    for (const [offset, color] of stops) {
      grad.addColorStop(offset, color);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSegmentedRingTexture(
  size: number,
  mode: 'ticks' | 'arcs' | 'fine'
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const cx = size / 2;
    const cy = size / 2;
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.translate(cx, cy);

    if (mode === 'ticks') {
      const rOuter = size * 0.455;
      const rInner = size * 0.415;
      const count = 60;
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2;
        const major = i % 5 === 0;
        ctx.strokeStyle = major
          ? 'rgba(186, 248, 255, 0.96)'
          : 'rgba(0, 212, 255, 0.48)';
        ctx.lineWidth = major ? 3.2 : 1.4;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * rInner, Math.sin(a) * rInner);
        ctx.lineTo(
          Math.cos(a) * (major ? rOuter + 6 : rOuter),
          Math.sin(a) * (major ? rOuter + 6 : rOuter)
        );
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(0, 229, 255, 0.48)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, size * 0.39, 0, Math.PI * 2);
      ctx.stroke();
    } else if (mode === 'arcs') {
      const arcs = [
        [0.12, 1.38, 4.2, 'rgba(0, 238, 255, 0.92)'],
        [1.72, 2.86, 2.2, 'rgba(56, 189, 248, 0.65)'],
        [3.22, 4.58, 4.2, 'rgba(0, 238, 255, 0.92)'],
        [4.92, 5.98, 2.4, 'rgba(125, 249, 255, 0.62)'],
      ] as const;
      for (const [start, end, width, stroke] of arcs) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.445, start, end);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(0, 212, 255, 0.32)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([10, 14]);
      ctx.beginPath();
      ctx.arc(0, 0, size * 0.388, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(0, 0, size * 0.465, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(0, 238, 255, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, size * 0.425, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Procedural atmospheric studio horizon texture (futuristic dark-navy command bay
 * silhouette with subtle glowing cyan skyline accents and vertical light piers).
 * Rendered purely via Canvas2D — zero external images or static mockups.
 */
function makeHorizonBackdropTexture(): THREE.CanvasTexture {
  const w = 1024;
  const h = 384;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, w, h);

    // Subtle atmospheric horizon band
    const horizonY = h * 0.72;
    const haze = ctx.createLinearGradient(0, horizonY - 120, 0, h);
    haze.addColorStop(0, 'rgba(6, 24, 51, 0)');
    haze.addColorStop(0.58, 'rgba(0, 148, 224, 0.14)');
    haze.addColorStop(0.74, 'rgba(0, 212, 255, 0.26)');
    haze.addColorStop(0.84, 'rgba(6, 24, 51, 0.18)');
    haze.addColorStop(1, 'rgba(2, 8, 22, 0)');
    ctx.fillStyle = haze;
    ctx.fillRect(0, horizonY - 120, w, h - (horizonY - 120));

    // Faint vertical studio bay pillars on outer flanks
    const pillarXs = [58, 128, 212, w - 212, w - 128, w - 58];
    for (const px of pillarXs) {
      const distNorm = Math.abs(px - w * 0.5) / (w * 0.5);
      const pw = 10 + distNorm * 16;
      const pGrad = ctx.createLinearGradient(px - pw / 2, 0, px + pw / 2, 0);
      pGrad.addColorStop(0, 'rgba(148, 197, 255, 0)');
      pGrad.addColorStop(0.5, `rgba(148, 212, 255, ${0.04 + distNorm * 0.08})`);
      pGrad.addColorStop(1, 'rgba(148, 197, 255, 0)');
      ctx.fillStyle = pGrad;
      ctx.fillRect(px - pw / 2, 0, pw, horizonY + 10);
    }

    // Distant futuristic tower silhouettes along the horizon (very soft & atmospheric)
    const towers: Array<[number, number, number]> = [
      [30, 24, 72], [64, 18, 96], [96, 28, 128], [136, 20, 84],
      [172, 26, 110], [218, 16, 68], [262, 22, 82], [740, 22, 76],
      [784, 18, 98], [820, 28, 134], [860, 20, 90], [898, 26, 116],
      [940, 22, 82], [978, 26, 66],
    ];
    for (const [tx, tw, th] of towers) {
      const topY = horizonY - th;
      const bGrad = ctx.createLinearGradient(tx, topY, tx, horizonY);
      bGrad.addColorStop(0, 'rgba(14, 42, 82, 0.36)');
      bGrad.addColorStop(1, 'rgba(4, 15, 36, 0.72)');
      ctx.fillStyle = bGrad;
      ctx.fillRect(tx, topY, tw, th);

      // Subtle lit edge & faint horizontal window strips
      ctx.fillStyle = 'rgba(56, 189, 248, 0.24)';
      ctx.fillRect(tx, topY, 1.5, th);
      ctx.fillRect(tx + tw - 1.5, topY, 1.5, th);

      for (let wy = topY + 8; wy < horizonY - 6; wy += 9) {
        if ((wy + tx) % 18 < 6) {
          ctx.fillStyle = 'rgba(125, 211, 252, 0.16)';
          ctx.fillRect(tx + 4, wy, Math.max(4, tw - 8), 1.6);
        }
      }
    }

    // Fine glowing horizon line
    const lineGrad = ctx.createLinearGradient(0, 0, w, 0);
    lineGrad.addColorStop(0, 'rgba(0, 212, 255, 0)');
    lineGrad.addColorStop(0.2, 'rgba(0, 212, 255, 0.32)');
    lineGrad.addColorStop(0.5, 'rgba(125, 249, 255, 0.55)');
    lineGrad.addColorStop(0.8, 'rgba(0, 212, 255, 0.32)');
    lineGrad.addColorStop(1, 'rgba(0, 212, 255, 0)');
    ctx.fillStyle = lineGrad;
    ctx.fillRect(0, horizonY - 1, w, 2.5);

    // Subtle soft horizontal bloom under the horizon line
    const floorReflect = ctx.createLinearGradient(0, horizonY, 0, h);
    floorReflect.addColorStop(0, 'rgba(0, 200, 255, 0.18)');
    floorReflect.addColorStop(1, 'rgba(2, 8, 22, 0)');
    ctx.fillStyle = floorReflect;
    ctx.fillRect(0, horizonY, w, h - horizonY);

    // Fade outer left/right edges cleanly to transparent
    ctx.globalCompositeOperation = 'destination-in';
    const edgeMask = ctx.createLinearGradient(0, 0, w, 0);
    edgeMask.addColorStop(0, 'rgba(0,0,0,0)');
    edgeMask.addColorStop(0.14, 'rgba(0,0,0,1)');
    edgeMask.addColorStop(0.86, 'rgba(0,0,0,1)');
    edgeMask.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = edgeMask;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeFloorGridTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const cx = size / 2;
    const cy = size / 2;

    // Deep glossy navy ambient floor fade (transparent at outer edge — ZERO hard box!)
    const pool = ctx.createRadialGradient(cx, cy, size * 0.04, cx, cy, size * 0.48);
    pool.addColorStop(0, 'rgba(6, 36, 76, 0.72)');
    pool.addColorStop(0.32, 'rgba(4, 22, 50, 0.56)');
    pool.addColorStop(0.68, 'rgba(3, 12, 30, 0.22)');
    pool.addColorStop(1, 'rgba(2, 8, 22, 0)');
    ctx.fillStyle = pool;
    ctx.fillRect(0, 0, size, size);

    // Subtle concentric studio rings fading outward
    for (const [rNorm, alpha, width] of [
      [0.19, 0.45, 2.0],
      [0.26, 0.34, 1.5],
      [0.34, 0.2, 1.2],
      [0.42, 0.1, 1.0],
    ] as const) {
      ctx.strokeStyle = `rgba(0, 224, 255, ${alpha})`;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.arc(cx, cy, size * rNorm, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Ultra-subtle radial perspective lines
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.11)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * size * 0.13, cy + Math.sin(a) * size * 0.13);
      ctx.lineTo(cx + Math.cos(a) * size * 0.44, cy + Math.sin(a) * size * 0.44);
      ctx.stroke();
    }

    // Soft circular alpha mask so outer pixels are guaranteed 100% transparent
    ctx.globalCompositeOperation = 'destination-in';
    const mask = ctx.createRadialGradient(cx, cy, size * 0.18, cx, cy, size * 0.49);
    mask.addColorStop(0, 'rgba(0,0,0,1)');
    mask.addColorStop(0.75, 'rgba(0,0,0,0.65)');
    mask.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = mask;
    ctx.fillRect(0, 0, size, size);
    ctx.globalCompositeOperation = 'source-over';
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function drawHoloFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  intensity: number
) {
  ctx.clearRect(0, 0, w, h);

  // Translucent dark-navy holographic glass backing
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, `rgba(6, 28, 60, ${0.56 + intensity * 0.14})`);
  bg.addColorStop(1, `rgba(3, 14, 34, ${0.68 + intensity * 0.14})`);
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(10, 10, w - 20, h - 20, 16);
  ctx.fill();

  // Subtle internal tech grid
  ctx.strokeStyle = `rgba(56, 189, 248, ${0.08 + intensity * 0.04})`;
  ctx.lineWidth = 1;
  for (let x = 36; x < w - 20; x += 34) {
    ctx.beginPath();
    ctx.moveTo(x, 16);
    ctx.lineTo(x, h - 16);
    ctx.stroke();
  }
  for (let y = 36; y < h - 20; y += 34) {
    ctx.beginPath();
    ctx.moveTo(16, y);
    ctx.lineTo(w - 16, y);
    ctx.stroke();
  }

  // Luminous outer border
  ctx.strokeStyle = `rgba(0, 229, 255, ${0.52 + intensity * 0.36})`;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.roundRect(10, 10, w - 20, h - 20, 16);
  ctx.stroke();

  // Secondary inner chamfer line
  ctx.strokeStyle = `rgba(125, 249, 255, ${0.22 + intensity * 0.16})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(18, 18, w - 36, h - 36, 11);
  ctx.stroke();

  // Crisp glowing corner brackets
  const b = 26;
  ctx.strokeStyle = `rgba(186, 250, 255, ${0.85 + intensity * 0.15})`;
  ctx.lineWidth = 3.5;
  ctx.lineCap = 'round';
  const corners: Array<[number, number, number, number]> = [
    [10, 10, 1, 1],
    [w - 10, 10, -1, 1],
    [10, h - 10, 1, -1],
    [w - 10, h - 10, -1, -1],
  ];
  for (const [cx, cy, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx + dx * b, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + dy * b);
    ctx.stroke();
  }

  // Top & bottom subtle accent bars
  ctx.fillStyle = `rgba(0, 238, 255, ${0.75 + intensity * 0.25})`;
  ctx.fillRect(34, 24, 38, 3);
  ctx.fillStyle = 'rgba(125, 211, 252, 0.4)';
  ctx.fillRect(78, 24, 58, 3);
}

/**
 * Left reference panel: Glowing holographic digital globe with rotating meridians,
 * network node links, and subtle architectural city silhouette along the lower rim.
 */
function drawGlobeNetworkPanel(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  energy: number
) {
  drawHoloFrame(ctx, w, h, energy);

  const cx = w * 0.5;
  const cy = h * 0.42;
  const R = Math.min(w, h) * 0.285;

  // Radial globe aura
  const aura = ctx.createRadialGradient(cx, cy, R * 0.1, cx, cy, R * 1.45);
  aura.addColorStop(0, `rgba(0, 229, 255, ${0.3 + energy * 0.2})`);
  aura.addColorStop(0.55, `rgba(14, 165, 233, ${0.14 + energy * 0.1})`);
  aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 1.45, 0, Math.PI * 2);
  ctx.fill();

  // Globe shell
  ctx.strokeStyle = `rgba(125, 249, 255, ${0.72 + energy * 0.25})`;
  ctx.lineWidth = 2.1;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.stroke();

  // Latitude rings
  ctx.strokeStyle = `rgba(56, 189, 248, ${0.3 + energy * 0.2})`;
  ctx.lineWidth = 1.2;
  for (const lat of [-0.58, -0.26, 0, 0.26, 0.58]) {
    const ry = R * Math.cos(Math.asin(lat));
    const y = cy + R * lat;
    ctx.beginPath();
    ctx.ellipse(cx, y, ry, ry * 0.16, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Rotating longitude meridians
  for (let i = 0; i < 6; i++) {
    const phase = (i / 6) * Math.PI + t * (0.28 + energy * 0.22);
    const rx = Math.abs(Math.cos(phase)) * R;
    ctx.strokeStyle = `rgba(0, 229, 255, ${0.2 + Math.abs(Math.sin(phase)) * 0.3})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(2, rx), R, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Glowing network nodes & connecting arcs orbiting on the sphere
  const nodeDefs: Array<[number, number]> = [
    [-0.45, -0.35], [-0.15, -0.58], [0.22, -0.28], [0.48, -0.05],
    [-0.28, 0.18], [0.12, 0.26], [0.36, 0.44], [-0.52, 0.08],
  ];
  const pts: Array<[number, number]> = nodeDefs.map(([ax, ay], idx) => {
    const lon = ax * Math.PI + t * (0.35 + energy * 0.25);
    const x = cx + Math.sin(lon) * Math.cos(ay) * R * 0.9;
    const y = cy + Math.sin(ay) * R * 0.92;
    const pulse = 0.55 + 0.45 * Math.sin(t * 3.0 + idx * 1.1);
    ctx.beginPath();
    ctx.arc(x, y, 3.2 + energy * 1.4 * pulse, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(195, 252, 255, ${0.55 + 0.45 * pulse})`;
    ctx.fill();
    return [x, y];
  });

  ctx.strokeStyle = `rgba(0, 238, 255, ${0.38 + energy * 0.28})`;
  ctx.lineWidth = 1.3;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo((x1 + x2) / 2, (y1 + y2) / 2 - 14, x2, y2);
    ctx.stroke();
  }

  // Lower city/architecture silhouette motif inside panel base
  const baseY = h - 22;
  const bars: Array<[number, number, number]> = [
    [34, 18, 44], [58, 12, 68], [76, 22, 52], [104, 14, 92],
    [124, 24, 74], [154, 16, 58], [176, 20, 82], [202, 16, 62],
    [224, 22, 76], [252, 14, 48], [272, 24, 66], [302, 18, 54],
    [326, 22, 86], [354, 18, 60], [378, 24, 42],
  ];
  for (const [bx, bw, bh] of bars) {
    if (bx + bw > w - 26) continue;
    const g = ctx.createLinearGradient(bx, baseY - bh, bx, baseY);
    g.addColorStop(0, `rgba(125, 249, 255, ${0.52 + energy * 0.24})`);
    g.addColorStop(1, `rgba(2, 132, 199, ${0.14 + energy * 0.1})`);
    ctx.fillStyle = g;
    ctx.fillRect(bx, baseY - bh, bw, bh);
    ctx.fillStyle = 'rgba(224, 252, 255, 0.72)';
    ctx.fillRect(bx, baseY - bh, bw, 2);
  }
}

/**
 * Right reference panel: Neural AI brain network + "AI" readout box
 * + crisp rising analytics bar chart & line trend along the lower section.
 */
function drawAiBrainAnalyticsPanel(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  energy: number
) {
  drawHoloFrame(ctx, w, h, energy);

  // Subtle bilateral AI neural brain cluster (upper left/center)
  const bx = w * 0.36;
  const by = h * 0.37;
  const lobeGlow = ctx.createRadialGradient(bx, by, 8, bx, by, 96);
  lobeGlow.addColorStop(0, `rgba(0, 229, 255, ${0.32 + energy * 0.24})`);
  lobeGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = lobeGlow;
  ctx.beginPath();
  ctx.arc(bx, by, 96, 0, Math.PI * 2);
  ctx.fill();

  const brainNodes: Array<[number, number]> = [
    [-58, -12], [-44, -40], [-14, -50], [18, -48], [46, -34], [60, -8],
    [52, 24], [24, 42], [-10, 44], [-42, 30],
    [-26, -16], [4, -18], [28, -10], [-16, 12], [14, 14], [0, -2],
  ];
  const worldNodes: Array<[number, number]> = brainNodes.map(([nx, ny], i) => [
    bx + nx + Math.sin(t * 1.9 + i * 0.8) * 1.8,
    by + ny + Math.cos(t * 1.7 + i * 1.1) * 1.8,
  ]);

  ctx.strokeStyle = `rgba(56, 189, 248, ${0.34 + energy * 0.3})`;
  ctx.lineWidth = 1.4;
  for (let i = 0; i < worldNodes.length; i++) {
    for (let j = i + 1; j < worldNodes.length; j++) {
      const dx = worldNodes[i][0] - worldNodes[j][0];
      const dy = worldNodes[i][1] - worldNodes[j][1];
      if (dx * dx + dy * dy < 2300) {
        ctx.beginPath();
        ctx.moveTo(worldNodes[i][0], worldNodes[i][1]);
        ctx.lineTo(worldNodes[j][0], worldNodes[j][1]);
        ctx.stroke();
      }
    }
  }
  for (let i = 0; i < worldNodes.length; i++) {
    const [x, y] = worldNodes[i];
    const p = 0.55 + 0.45 * Math.sin(t * 3.4 - i * 0.6);
    ctx.beginPath();
    ctx.arc(x, y, 3.0 + energy * 1.5 * p, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(204, 252, 255, ${0.62 + 0.38 * p})`;
    ctx.fill();
  }

  // Crisp glowing "AI" badge frame (right upper side, matching reference)
  const boxX = w - 122;
  const boxY = 66;
  const boxW = 86;
  const boxH = 82;
  ctx.fillStyle = `rgba(0, 180, 235, ${0.14 + energy * 0.16})`;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, 10);
  ctx.fill();
  ctx.strokeStyle = `rgba(125, 249, 255, ${0.78 + energy * 0.2})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, 10);
  ctx.stroke();

  ctx.fillStyle = '#d9fcff';
  ctx.font = '700 40px Cairo, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('AI', boxX + boxW / 2, boxY + boxH / 2 + 2);

  // Lower analytics bar chart + trend line
  const left = 34;
  const right = w - 34;
  const base = h - 28;
  const maxBH = 94;
  const barCount = 10;
  const gap = 10;
  const bw = (right - left - gap * (barCount - 1)) / barCount;

  ctx.strokeStyle = 'rgba(0, 212, 255, 0.36)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(left - 6, base);
  ctx.lineTo(right + 6, base);
  ctx.stroke();

  const trendPts: Array<[number, number]> = [];
  for (let i = 0; i < barCount; i++) {
    const baseTrend = 0.24 + (i / (barCount - 1)) * 0.56;
    const ripple = 0.08 * Math.sin(t * 2.5 + i * 0.7);
    const audioBoost = energy * (0.2 + 0.16 * Math.sin(t * 8.0 + i));
    const ratio = THREE.MathUtils.clamp(baseTrend + ripple + audioBoost, 0.16, 0.96);
    const bh = maxBH * ratio;
    const x = left + i * (bw + gap);
    const y = base - bh;
    const g = ctx.createLinearGradient(x, y, x, base);
    g.addColorStop(0, `rgba(125, 249, 255, ${0.88 + energy * 0.12})`);
    g.addColorStop(1, `rgba(2, 132, 199, ${0.28 + energy * 0.2})`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.roundRect(x, y, bw, bh, 3);
    ctx.fill();
    ctx.fillStyle = 'rgba(224, 252, 255, 0.95)';
    ctx.fillRect(x, y, bw, 2.5);
    trendPts.push([x + bw / 2, y - 10]);
  }

  ctx.strokeStyle = `rgba(186, 250, 255, ${0.72 + energy * 0.25})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  trendPts.forEach(([tx, ty], i) => {
    if (i === 0) ctx.moveTo(tx, ty);
    else ctx.lineTo(tx, ty);
  });
  ctx.stroke();
  for (const [tx, ty] of trendPts) {
    ctx.beginPath();
    ctx.arc(tx, ty, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = '#e0fcff';
    ctx.fill();
  }
}

export function createHolographicStage(
  maxAnisotropy: number
): HolographicStageHandle {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  // 1. Seamless radial-faded dark navy studio floor + concentric cyan rings (zero hard edges!)
  const floorGridTex = makeFloorGridTexture();
  floorGridTex.anisotropy = maxAnisotropy;
  disposables.push(floorGridTex);
  const floorGridGeo = new THREE.PlaneGeometry(5.8, 5.8);
  const floorGridMat = new THREE.MeshBasicMaterial({
    map: floorGridTex,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    toneMapped: false,
  });
  const floorGrid = new THREE.Mesh(floorGridGeo, floorGridMat);
  floorGrid.rotation.x = -Math.PI / 2;
  floorGrid.position.y = -1.272;
  group.add(floorGrid);
  disposables.push(floorGridGeo, floorGridMat);

  // 2. Subtle atmospheric horizon bay backdrop (procedural, zero external assets)
  const horizonTex = makeHorizonBackdropTexture();
  horizonTex.anisotropy = maxAnisotropy;
  disposables.push(horizonTex);
  const horizonGeo = new THREE.PlaneGeometry(10.6, 3.6);
  const horizonMat = new THREE.MeshBasicMaterial({
    map: horizonTex,
    transparent: true,
    opacity: 0.65,
    depthWrite: false,
    toneMapped: false,
  });
  const horizonPlane = new THREE.Mesh(horizonGeo, horizonMat);
  horizonPlane.position.set(0, -0.34, -3.25);
  group.add(horizonPlane);
  disposables.push(horizonGeo, horizonMat);

  // Curved upper studio bay trim arc (echoing architectural ring overhead in reference)
  const archGeo = new THREE.TorusGeometry(3.2, 0.011, 8, 96, Math.PI * 0.72);
  const archMat = new THREE.MeshBasicMaterial({
    color: 0x00d8ff,
    transparent: true,
    opacity: 0.3,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const archTop = new THREE.Mesh(archGeo, archMat);
  archTop.position.set(0, -0.45, -2.55);
  archTop.rotation.z = Math.PI * 0.14;
  group.add(archTop);
  disposables.push(archGeo, archMat);

  // 3. Radial cyan backlight halo behind robot shoulders/head
  const haloTex = makeRadialGlowTexture(256, [
    [0, 'rgba(140, 250, 255, 0.94)'],
    [0.24, 'rgba(0, 214, 255, 0.56)'],
    [0.56, 'rgba(14, 116, 204, 0.18)'],
    [1, 'rgba(2, 8, 22, 0)'],
  ]);
  disposables.push(haloTex);
  const haloGeo = new THREE.PlaneGeometry(3.6, 3.6);
  const haloMat = new THREE.MeshBasicMaterial({
    map: haloTex,
    transparent: true,
    opacity: 0.62,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  haloMesh.position.set(0, 0.44, -0.62);
  group.add(haloMesh);
  disposables.push(haloGeo, haloMat);

  // 4. Multi-tier Glowing Circular Holographic Pedestal (feet grounded at y = -1.20)
  const pedestalGroup = new THREE.Group();
  group.add(pedestalGroup);

  const discGeo = new THREE.CylinderGeometry(0.7, 0.78, 0.052, 64);
  const discMat = new THREE.MeshStandardMaterial({
    color: 0x061428,
    roughness: 0.34,
    metalness: 0.72,
    envMapIntensity: 0.42,
  });
  const discMesh = new THREE.Mesh(discGeo, discMat);
  discMesh.position.y = -1.226;
  discMesh.receiveShadow = true;
  pedestalGroup.add(discMesh);
  disposables.push(discGeo, discMat);

  const plinthGeo = new THREE.CylinderGeometry(0.86, 0.96, 0.036, 64);
  const plinthMat = new THREE.MeshStandardMaterial({
    color: 0x030c1a,
    roughness: 0.4,
    metalness: 0.68,
    envMapIntensity: 0.35,
  });
  const plinthMesh = new THREE.Mesh(plinthGeo, plinthMat);
  plinthMesh.position.y = -1.256;
  plinthMesh.receiveShadow = true;
  pedestalGroup.add(plinthMesh);
  disposables.push(plinthGeo, plinthMat);

  // Soft contact shadow directly beneath the feet so robot sits solidly grounded
  const contactTex = makeRadialGlowTexture(128, [
    [0, 'rgba(0, 2, 10, 0.72)'],
    [0.5, 'rgba(0, 4, 14, 0.36)'],
    [1, 'rgba(0, 0, 0, 0)'],
  ]);
  disposables.push(contactTex);
  const contactGeo = new THREE.PlaneGeometry(1.15, 1.15);
  const contactMat = new THREE.MeshBasicMaterial({
    map: contactTex,
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
  });
  const contactShadow = new THREE.Mesh(contactGeo, contactMat);
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = -1.199;
  pedestalGroup.add(contactShadow);
  disposables.push(contactGeo, contactMat);

  // Additive radial cyan glow pool under feet
  const floorGlowTex = makeRadialGlowTexture(256, [
    [0, 'rgba(0, 240, 255, 0.92)'],
    [0.32, 'rgba(0, 200, 255, 0.42)'],
    [0.68, 'rgba(2, 132, 199, 0.12)'],
    [1, 'rgba(2, 8, 22, 0)'],
  ]);
  disposables.push(floorGlowTex);
  const floorGlowGeo = new THREE.PlaneGeometry(2.9, 2.9);
  const floorGlowMat = new THREE.MeshBasicMaterial({
    map: floorGlowTex,
    transparent: true,
    opacity: 0.62,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const floorGlow = new THREE.Mesh(floorGlowGeo, floorGlowMat);
  floorGlow.rotation.x = -Math.PI / 2;
  floorGlow.position.y = -1.197;
  pedestalGroup.add(floorGlow);
  disposables.push(floorGlowGeo, floorGlowMat);

  // Concentric glowing electric-cyan rings
  const innerTorusGeo = new THREE.TorusGeometry(0.75, 0.0085, 8, 96);
  const innerTorusMat = new THREE.MeshBasicMaterial({
    color: 0x22e8ff,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const innerTorus = new THREE.Mesh(innerTorusGeo, innerTorusMat);
  innerTorus.rotation.x = Math.PI / 2;
  innerTorus.position.y = -1.201;
  pedestalGroup.add(innerTorus);
  disposables.push(innerTorusGeo, innerTorusMat);

  const midTorusGeo = new THREE.TorusGeometry(0.92, 0.0065, 8, 96);
  const midTorusMat = new THREE.MeshBasicMaterial({
    color: 0x00d4ff,
    transparent: true,
    opacity: 0.68,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const midTorus = new THREE.Mesh(midTorusGeo, midTorusMat);
  midTorus.rotation.x = Math.PI / 2;
  midTorus.position.y = -1.236;
  pedestalGroup.add(midTorus);
  disposables.push(midTorusGeo, midTorusMat);

  const ticksTex = makeSegmentedRingTexture(512, 'ticks');
  ticksTex.anisotropy = maxAnisotropy;
  disposables.push(ticksTex);
  const ticksGeo = new THREE.PlaneGeometry(1.94, 1.94);
  const ticksMat = new THREE.MeshBasicMaterial({
    map: ticksTex,
    transparent: true,
    opacity: 0.78,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const ticksRing = new THREE.Mesh(ticksGeo, ticksMat);
  ticksRing.rotation.x = -Math.PI / 2;
  ticksRing.position.y = -1.206;
  pedestalGroup.add(ticksRing);
  disposables.push(ticksGeo, ticksMat);

  const arcsTex = makeSegmentedRingTexture(512, 'arcs');
  arcsTex.anisotropy = maxAnisotropy;
  disposables.push(arcsTex);
  const arcsGeo = new THREE.PlaneGeometry(2.38, 2.38);
  const arcsMat = new THREE.MeshBasicMaterial({
    map: arcsTex,
    transparent: true,
    opacity: 0.74,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const arcsRing = new THREE.Mesh(arcsGeo, arcsMat);
  arcsRing.rotation.x = -Math.PI / 2;
  arcsRing.position.y = -1.214;
  pedestalGroup.add(arcsRing);
  disposables.push(arcsGeo, arcsMat);

  const outerTex = makeSegmentedRingTexture(512, 'fine');
  outerTex.anisotropy = maxAnisotropy;
  disposables.push(outerTex);
  const outerGeo = new THREE.PlaneGeometry(2.85, 2.85);
  const outerMat = new THREE.MeshBasicMaterial({
    map: outerTex,
    transparent: true,
    opacity: 0.48,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const outerRing = new THREE.Mesh(outerGeo, outerMat);
  outerRing.rotation.x = -Math.PI / 2;
  outerRing.position.y = -1.224;
  pedestalGroup.add(outerRing);
  disposables.push(outerGeo, outerMat);

  // 5. Lightweight Rising Cyan Particles (<= 40 for smooth iPhone FPS)
  const particleTex = makeRadialGlowTexture(64, [
    [0, 'rgba(224, 252, 255, 1)'],
    [0.35, 'rgba(0, 229, 255, 0.72)'],
    [1, 'rgba(0, 212, 255, 0)'],
  ]);
  disposables.push(particleTex);

  const positions = new Float32Array(PARTICLE_COUNT * 3);
  const particleAngles = new Float32Array(PARTICLE_COUNT);
  const particleRadii = new Float32Array(PARTICLE_COUNT);
  const particleSpeeds = new Float32Array(PARTICLE_COUNT);

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const angle = (i / PARTICLE_COUNT) * Math.PI * 2 + (i % 3) * 0.37;
    const radius = 0.62 + ((i * 19) % 17) * 0.042;
    const y = -1.16 + (((i * 29) % PARTICLE_COUNT) / PARTICLE_COUNT) * 2.35;
    particleAngles[i] = angle;
    particleRadii[i] = radius;
    particleSpeeds[i] = 0.14 + ((i * 13) % 11) * 0.016;
    positions[i * 3] = Math.cos(angle) * radius;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = Math.sin(angle) * radius * 0.78 - 0.08;
  }

  const particleGeo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  particleGeo.setAttribute('position', posAttr);
  const particleMat = new THREE.PointsMaterial({
    map: particleTex,
    color: 0x62f0ff,
    size: 0.052,
    transparent: true,
    opacity: 0.62,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true,
    toneMapped: false,
  });
  const particles = new THREE.Points(particleGeo, particleMat);
  group.add(particles);
  disposables.push(particleGeo, particleMat);

  // 6. Two Signature Floating Angled Translucent Holographic Glass Panels
  //    Left: Globe + Network + Cityscape | Right: AI Brain Circuit + "AI" + Analytics Chart
  interface HolopanelItem {
    mesh: THREE.Mesh;
    material: THREE.MeshBasicMaterial;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D | null;
    texture: THREE.CanvasTexture;
    basePos: [number, number, number];
    compactPos: [number, number, number];
    baseY: number;
    phase: number;
    draw: (ctx: CanvasRenderingContext2D, w: number, h: number, t: number, energy: number) => void;
  }

  const createHoloPanel = (
    cw: number,
    ch: number,
    planeW: number,
    planeH: number,
    basePos: [number, number, number],
    compactPos: [number, number, number],
    rotY: number,
    rotX: number,
    phase: number,
    draw: HolopanelItem['draw']
  ): HolopanelItem => {
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    if (ctx) draw(ctx, cw, ch, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = maxAnisotropy;
    disposables.push(texture);

    const geo = new THREE.PlaneGeometry(planeW, planeH);
    const mat = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity: 0.84,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(basePos[0], basePos[1], basePos[2]);
    mesh.rotation.set(rotX, rotY, 0);
    group.add(mesh);
    disposables.push(geo, mat);

    return {
      mesh,
      material: mat,
      canvas,
      ctx,
      texture,
      basePos,
      compactPos,
      baseY: basePos[1],
      phase,
      draw,
    };
  };

  const panels: HolopanelItem[] = [
    createHoloPanel(
      420,
      300,
      1.42,
      1.02,
      [-1.34, 0.24, -0.98],
      [-0.96, 0.34, -1.08],
      0.34,
      0.03,
      0,
      drawGlobeNetworkPanel
    ),
    createHoloPanel(
      420,
      300,
      1.42,
      1.02,
      [1.34, 0.24, -0.98],
      [0.96, 0.34, -1.08],
      -0.34,
      0.03,
      2.1,
      drawAiBrainAnalyticsPanel
    ),
  ];

  let layoutOpacityFactor = 1;
  let smoothSpeak = 0;
  let smoothListen = 0;
  let smoothTap = 0;
  let smoothHover = 0;
  let lastPanelDrawMs = -100;

  return {
    group,
    setLayout: (aspect: number, compactVertical: boolean) => {
      const isNarrow = aspect < 0.82;
      const panelScale = compactVertical ? 0.68 : isNarrow ? 0.66 : aspect < 1.15 ? 0.82 : 1;
      // Reduce secondary panel prominence on tight portrait mobile or active-chat compact stage
      layoutOpacityFactor = compactVertical ? 0.36 : isNarrow ? 0.46 : 1;
      horizonPlane.visible = !compactVertical && !isNarrow;
      archTop.visible = !compactVertical && !isNarrow;

      for (const panel of panels) {
        const p = isNarrow || compactVertical ? panel.compactPos : panel.basePos;
        panel.mesh.position.x = p[0];
        panel.mesh.position.z = p[2];
        panel.baseY = p[1];
        panel.mesh.position.y = p[1];
        panel.mesh.scale.setScalar(panelScale);
      }
    },
    update: ({ time, dt, reducedMotion, speakLevel, listenLevel, tapBoost, hovered, status, accentColor }) => {
      const tSec = time * 0.001;
      const safeDt = dt || 0.016;
      smoothSpeak = THREE.MathUtils.damp(smoothSpeak, speakLevel, 8, safeDt);
      smoothListen = THREE.MathUtils.damp(smoothListen, listenLevel, 8, safeDt);
      smoothTap = THREE.MathUtils.damp(smoothTap, tapBoost, 10, safeDt);
      smoothHover = THREE.MathUtils.damp(smoothHover, hovered ? 1 : 0, 7, safeDt);

      const stateBoost =
        status === 'thinking' || status === 'connecting' || status === 'executing'
          ? 0.28
          : status === 'success'
            ? 0.42
            : status === 'error'
              ? 0.38
              : 0;
      const energy = THREE.MathUtils.clamp(
        smoothSpeak * 1.1 +
          smoothListen * 0.72 +
          smoothTap * 0.72 +
          smoothHover * 0.16 +
          stateBoost,
        0,
        1
      );

      // Pedestal ring speeds tied directly to real runtime states
      const spinMultiplier =
        status === 'executing' || status === 'thinking'
          ? 1.8
          : status === 'connecting'
            ? 1.5
            : status === 'muted'
              ? 0.35
              : 1;

      if (!reducedMotion) {
        ticksRing.rotation.z += safeDt * (0.2 * spinMultiplier + smoothSpeak * 0.42 + smoothListen * 0.2 + smoothTap * 0.65);
        arcsRing.rotation.z -= safeDt * (0.14 * spinMultiplier + smoothSpeak * 0.36 + smoothTap * 0.5);
        outerRing.rotation.z += safeDt * (0.06 * spinMultiplier + smoothTap * 0.22);
      }

      // Color tint reacts cleanly to status (success green, error coral, muted slate, active cyan)
      const baseMix =
        status === 'error' || status === 'success' || status === 'muted' ? 0.18 : 0.6;
      _ringTarget.copy(accentColor).lerp(_baseCyan, baseMix);

      innerTorusMat.color.copy(_ringTarget);
      midTorusMat.color.copy(_ringTarget);
      innerTorusMat.opacity = Math.min(1, 0.76 + energy * 0.24 + smoothTap * 0.22);
      midTorusMat.opacity = Math.min(1, 0.52 + energy * 0.32 + smoothTap * 0.2);
      ticksMat.opacity = Math.min(1, 0.62 + energy * 0.34 + smoothTap * 0.22);
      arcsMat.opacity = Math.min(1, 0.58 + energy * 0.36 + smoothTap * 0.24);
      outerMat.opacity = Math.min(1, 0.36 + smoothListen * 0.32 + smoothSpeak * 0.34 + smoothTap * 0.32);
      floorGlowMat.opacity = Math.min(1, 0.48 + smoothSpeak * 0.36 + smoothListen * 0.24 + smoothTap * 0.34);

      // Backlight halo behind robot head/shoulders
      const haloScale = 1 + smoothSpeak * 0.14 + smoothListen * 0.06 + smoothTap * 0.1 + smoothHover * 0.03;
      haloMesh.scale.setScalar(haloScale);
      haloMat.opacity = Math.min(1, 0.48 + smoothSpeak * 0.36 + smoothListen * 0.2 + smoothTap * 0.28 + smoothHover * 0.08);
      haloMat.color.copy(_ringTarget);

      // Rising particles (in-place Float32Array, zero per-frame allocations)
      if (!reducedMotion) {
        const speedBoost = 1 + smoothSpeak * 1.25 + smoothListen * 0.6 + smoothTap * 0.9;
        for (let i = 0; i < PARTICLE_COUNT; i++) {
          let y = positions[i * 3 + 1] + particleSpeeds[i] * speedBoost * safeDt;
          if (y > 1.22) y = -1.16;
          positions[i * 3 + 1] = y;
          const swirl = particleAngles[i] + tSec * 0.12;
          const r = particleRadii[i];
          positions[i * 3] = Math.cos(swirl) * r;
          positions[i * 3 + 2] = Math.sin(swirl) * r * 0.78 - 0.08;
        }
        posAttr.needsUpdate = true;
      }
      particleMat.opacity = Math.min(1, 0.46 + energy * 0.42);
      particleMat.color.copy(_ringTarget);

      // Throttled ~18–20 Hz redraw of holographic procedural panels
      const shouldRedrawPanels = !reducedMotion && time - lastPanelDrawMs >= 52;
      if (shouldRedrawPanels) {
        lastPanelDrawMs = time;
      }
      for (const panel of panels) {
        if (!reducedMotion) {
          panel.mesh.position.y = panel.baseY + Math.sin(tSec * 1.05 + panel.phase) * 0.022;
        }
        panel.material.opacity = Math.min(
          1,
          (0.76 + smoothSpeak * 0.22 + smoothListen * 0.14 + smoothHover * 0.06) * layoutOpacityFactor
        );
        if (shouldRedrawPanels && panel.ctx) {
          panel.draw(panel.ctx, panel.canvas.width, panel.canvas.height, tSec, energy);
          panel.texture.needsUpdate = true;
        }
      }
    },
    dispose: () => {
      for (const item of disposables) {
        item.dispose();
      }
    },
  };
}
