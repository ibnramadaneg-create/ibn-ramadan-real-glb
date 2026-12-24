/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { audioTelemetry, sampleFrequencies } from '@/lib/audio-state';
import { VisorRenderer } from './visor-renderer';
import character from '@/src/assets/characters/ibn-ramadan/manifest.json';

export type AssistantStatus = 'idle' | 'connecting' | 'listening' | 'speaking' | 'muted';

export interface CompanionStageProps {
  /** Called only when discrete assistant state transitions (idle/connecting/listening/speaking) */
  onStatusChange?: (status: AssistantStatus) => void;
}

const FREQ_BIN_COUNT = 64;
const PARTICLE_COUNT = 96;

// Pre-allocated color helpers aligned with brand electric-cyan & titanium palette (zero GC)
const _idleCyan = new THREE.Color('#00d4ff');
const _idleSecondary = new THREE.Color('#38bdf8');
const _listenCyan = new THREE.Color('#3ef2ff');
const _speakCyan = new THREE.Color('#00d4ff');
const _speakSecondary = new THREE.Color('#7dd3fc');
const _accentColor = new THREE.Color('#00d4ff');
const _secondaryColor = new THREE.Color('#38bdf8');
const _tmpColor = new THREE.Color();

/**
 * Generates a soft radial sprite texture for ambient micro-particles & subtle backdrop glow.
 */
function createSoftDotTexture(size = 64): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const g = ctx.createRadialGradient(half, half, 0, half, half, half);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.28, 'rgba(186,240,255,0.68)');
    g.addColorStop(0.62, 'rgba(0,212,255,0.18)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Disposes every geometry, material, and texture belonging to an Object3D subtree.
 */
function disposeObject3D(root: THREE.Object3D) {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  const texs = new Set<THREE.Texture>();

  root.traverse(obj => {
    const m = obj as THREE.Mesh;
    if (m.geometry && !geos.has(m.geometry)) {
      geos.add(m.geometry);
      m.geometry.dispose();
    }
    const list = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of list) {
      if (mats.has(mat)) continue;
      mats.add(mat);
      const rec = mat as unknown as Record<string, unknown>;
      for (const v of Object.values(rec)) {
        if (v instanceof THREE.Texture && !texs.has(v)) {
          texs.add(v);
          v.dispose();
        }
      }
      mat.dispose();
    }
  });
}

/**
 * Sleek animated CSS/SVG glowing robot face fallback used gracefully whenever WebGL
 * is unavailable or fails to initialize, keeping the full app experience intact.
 */
function CompanionFallbackFace({
  onStatusChange,
}: {
  onStatusChange?: (status: AssistantStatus) => void;
}) {
  const [status, setStatus] = useState<AssistantStatus>('idle');
  const onStatusRef = useRef(onStatusChange);

  useEffect(() => {
    onStatusRef.current = onStatusChange;
  }, [onStatusChange]);

  useEffect(() => {
    let last: AssistantStatus = 'idle';
    const timer = window.setInterval(() => {
      const now = performance.now();
      const isSpeaking =
        audioTelemetry.connected &&
        (audioTelemetry.outputVolume > 0.03 || now - audioTelemetry.lastOutputSpeechAt < 300);
      const isConnecting = audioTelemetry.connecting;
      const isThinking =
        isConnecting ||
        (audioTelemetry.connected &&
          !isSpeaking &&
          (audioTelemetry.thinking || now < audioTelemetry.thinkingUntil));
      const isListening =
        audioTelemetry.connected &&
        !isSpeaking &&
        !isThinking &&
        !audioTelemetry.micMuted &&
        (audioTelemetry.micVolume > 0.035 || now - audioTelemetry.lastMicSpeechAt < 450);

      let next: AssistantStatus = 'idle';
      if (isConnecting) next = 'connecting';
      else if (isSpeaking) next = 'speaking';
      else if (isListening) next = 'listening';
      else if (audioTelemetry.connected) {
        next = isThinking ? 'connecting' : audioTelemetry.micMuted ? 'muted' : 'listening';
      }

      if (next !== last) {
        last = next;
        setStatus(next);
        onStatusRef.current?.(next);
      }
    }, 120);

    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className={`companion-fallback is-${status}`} aria-label={character.accessibleName}>
      <div className="companion-fallback-ring ring-outer" aria-hidden="true" />
      <div className="companion-fallback-ring ring-inner" aria-hidden="true" />
      <div className="companion-fallback-glow" aria-hidden="true" />

      <svg
        viewBox="0 0 320 260"
        className="companion-fallback-svg"
        role="img"
        aria-label="وجه المساعد الذكي ابن رمضان AI"
      >
        <defs>
          <linearGradient id="fbMetal" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#cbd5e1" />
            <stop offset="48%" stopColor="#64748b" />
            <stop offset="100%" stopColor="#94a3b8" />
          </linearGradient>
          <radialGradient id="fbShell" cx="50%" cy="38%" r="65%">
            <stop offset="0%" stopColor="#162235" />
            <stop offset="68%" stopColor="#0a111c" />
            <stop offset="100%" stopColor="#05080f" />
          </radialGradient>
          <radialGradient id="fbVisor" cx="50%" cy="46%" r="60%">
            <stop offset="0%" stopColor="#0b1f35" />
            <stop offset="68%" stopColor="#050c18" />
            <stop offset="100%" stopColor="#02050b" />
          </radialGradient>
          <linearGradient id="fbCyan" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#e0faff" />
            <stop offset="52%" stopColor="#00d4ff" />
            <stop offset="100%" stopColor="#0284c7" />
          </linearGradient>
        </defs>

        {/* Ear pods */}
        <rect x="26" y="96" width="22" height="62" rx="11" fill="#1e293b" stroke="url(#fbMetal)" strokeWidth="2.5" />
        <rect x="34" y="108" width="5" height="38" rx="2.5" fill="#00d4ff" opacity="0.85" />
        <rect x="272" y="96" width="22" height="62" rx="11" fill="#1e293b" stroke="url(#fbMetal)" strokeWidth="2.5" />
        <rect x="281" y="108" width="5" height="38" rx="2.5" fill="#00d4ff" opacity="0.85" />

        {/* Obsidian helmet shell */}
        <rect x="44" y="42" width="232" height="170" rx="74" fill="url(#fbShell)" stroke="#334155" strokeWidth="2.5" />

        {/* Top status crest jewel */}
        <ellipse cx="160" cy="40" rx="14" ry="5" fill="#00d4ff" className="fb-crest-glow" />

        {/* Brushed titanium visor bezel */}
        <rect x="64" y="64" width="192" height="126" rx="54" fill="url(#fbVisor)" stroke="url(#fbMetal)" strokeWidth="4.5" />

        {/* Eyebrow arcs */}
        <path d="M98 98 Q116 86 134 98" stroke="#7dd3fc" strokeWidth="4" strokeLinecap="round" fill="none" className="fb-brow" />
        <path d="M186 98 Q204 86 222 98" stroke="#7dd3fc" strokeWidth="4" strokeLinecap="round" fill="none" className="fb-brow" />

        {/* Glowing eyes */}
        <g className="fb-eyes">
          <rect x="97" y="106" width="38" height="34" rx="17" fill="url(#fbCyan)" className="fb-eye" />
          <rect x="185" y="106" width="38" height="34" rx="17" fill="url(#fbCyan)" className="fb-eye" />
          <ellipse cx="109" cy="116" rx="6" ry="4" fill="#f0fdff" opacity="0.7" />
          <ellipse cx="197" cy="116" rx="6" ry="4" fill="#f0fdff" opacity="0.7" />
        </g>

        {/* Expressive mouth */}
        <path
          d="M124 158 Q160 176 196 158"
          stroke="url(#fbCyan)"
          strokeWidth="5.5"
          strokeLinecap="round"
          fill="none"
          className="fb-mouth"
        />

        {/* Floating collar & energy orb */}
        <ellipse cx="160" cy="232" rx="46" ry="10" fill="none" stroke="url(#fbMetal)" strokeWidth="4" opacity="0.85" />
        <circle cx="160" cy="232" r="8" fill="#00d4ff" className="fb-crest-glow" />
      </svg>
    </div>
  );
}

/**
 * Sculpted obsidian dark-glass futuristic AI mascot head/core built purely in Three.js.
 * Features brushed titanium bezel & ear-pods, curved high-DPI OLED visor screen,
 * twin translucent gyro halo rings, and subtle ambient micro-particles.
 * Falls back gracefully to an animated SVG robot face if WebGL fails.
 */
export default function CompanionStage({ onStatusChange }: CompanionStageProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const onStatusChangeRef = useRef(onStatusChange);
  const [webglFailed, setWebglFailed] = useState(false);

  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  useEffect(() => {
    if (webglFailed) return;
    const container = mountRef.current;
    if (!container) return;

    let disposed = false;
    let frameId = 0;
    let resizeObserver: ResizeObserver | null = null;
    let renderer: THREE.WebGLRenderer | null = null;
    let envTarget: THREE.WebGLRenderTarget | null = null;
    let companionRoot: THREE.Group | null = null;
    let pGeo: THREE.BufferGeometry | null = null;
    let pMat: THREE.PointsMaterial | null = null;
    let bgHaloMat: THREE.SpriteMaterial | null = null;
    let softDotTex: THREE.CanvasTexture | null = null;
    let visorTex: THREE.CanvasTexture | null = null;

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglFailed(true);
    };
    const onPointerMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
      pointer.targetX = THREE.MathUtils.clamp(nx, -1, 1);
      pointer.targetY = THREE.MathUtils.clamp(ny, -1, 1);
      pointer.lastMoveAt = performance.now();
    };
    const onPointerLeave = () => {
      pointer.targetX = 0;
      pointer.targetY = 0;
    };
    const pointer = {
      targetX: 0,
      targetY: 0,
      lastMoveAt: performance.now(),
    };

    try {
      // Detect software WebGL strictly for frame-rate pacing
      const isSoftwareGl = (() => {
        try {
          const probe = document.createElement('canvas');
          const gl = probe.getContext('webgl2') || probe.getContext('webgl');
          if (!gl) return true;
          const ext = gl.getExtension('WEBGL_debug_renderer_info');
          const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
          const gpu = String(gl.getParameter(param));
          gl.getExtension('WEBGL_lose_context')?.loseContext();
          return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
        } catch {
          return true;
        }
      })();

      const width = Math.max(1, container.clientWidth);
      const height = Math.max(1, container.clientHeight);

      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        alpha: true,
        powerPreference: 'high-performance',
      });
      if (!renderer.getContext()) {
        throw new Error('WebGL context could not be created');
      }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    renderer.setClearColor(0x000000, 0);
    renderer.shadowMap.enabled = false;
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);

    renderer.domElement.addEventListener('webglcontextlost', onContextLost);

    const scene = new THREE.Scene();

    // Subtle procedural studio reflections (calibrated low so obsidian stays deep & glare-free)
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
      scene.environment = envTarget.texture;
      pmrem.dispose();
    } catch (envErr) {
      console.warn('[CompanionStage] RoomEnvironment skipped:', envErr);
    }

    // Camera framed comfortably to show head, ear pods, collar & orbiting rings without clipping
    const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 40);
    const computeCameraZ = (w: number, h: number) => {
      const aspect = w / Math.max(1, h);
      if (aspect < 0.7) return 6.2;
      if (aspect < 0.95) return 5.35;
      if (aspect < 1.25) return 4.7;
      return 4.35;
    };
    camera.position.set(0, 0.1, computeCameraZ(width, height));
    camera.lookAt(0, -0.02, 0);

    // --- Soft Studio Lighting + Electric-Cyan & Cool-Silver Rim Lights (Zero White Hotspot) ---
    const hemiLight = new THREE.HemisphereLight(0xe2f1ff, 0x101824, 0.74);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xf1f7ff, 1.08);
    keyLight.position.set(2.6, 3.2, 3.1);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xa5c8e8, 0.44);
    fillLight.position.set(-2.8, 0.6, 2.2);
    scene.add(fillLight);

    const cyanRimLight = new THREE.DirectionalLight(0x00d4ff, 1.55);
    cyanRimLight.position.set(-3.0, 1.5, -2.2);
    scene.add(cyanRimLight);

    const secondaryRimLight = new THREE.DirectionalLight(0x38bdf8, 1.2);
    secondaryRimLight.position.set(2.8, 0.8, -2.4);
    scene.add(secondaryRimLight);

    const coreGlowLight = new THREE.PointLight(0x00d4ff, 1.45, 5.2, 1.8);
    coreGlowLight.position.set(0, -0.95, 0.8);
    scene.add(coreGlowLight);

    // --- Shared Materials (Obsidian + Brushed Titanium Silver + Electric Cyan) ---
    const obsidianShellMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#0c131d'),
      metalness: 0.3,
      roughness: 0.17,
      clearcoat: 1.0,
      clearcoatRoughness: 0.1,
      envMapIntensity: 0.58,
    });

    const gunmetalMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#1f2937'),
      metalness: 0.8,
      roughness: 0.32,
      envMapIntensity: 0.72,
    });

    const brushedTitaniumMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#8a99ad'),
      metalness: 0.9,
      roughness: 0.25,
      envMapIntensity: 0.85,
    });

    const accentEmissiveMat = new THREE.MeshStandardMaterial({
      color: _idleCyan.clone(),
      emissive: _idleCyan.clone(),
      emissiveIntensity: 1.08,
      roughness: 0.2,
      metalness: 0.1,
      envMapIntensity: 0.2,
    });

    const secondaryEmissiveMat = new THREE.MeshStandardMaterial({
      color: _idleSecondary.clone(),
      emissive: _idleSecondary.clone(),
      emissiveIntensity: 0.92,
      roughness: 0.2,
      metalness: 0.1,
      envMapIntensity: 0.2,
    });

    // --- Root Companion Rig ---
    companionRoot = new THREE.Group();
    scene.add(companionRoot);

    const headGroup = new THREE.Group();
    headGroup.position.y = 0.08;
    companionRoot.add(headGroup);

    // 1. Sculpted Obsidian Dark-Glass Helmet Shell
    const shellGeo = new THREE.SphereGeometry(1, 64, 48);
    const posAttr = shellGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      let x = posAttr.getX(i);
      let y = posAttr.getY(i);
      let z = posAttr.getZ(i);

      // Gentle futuristic rounded squircle-helmet proportions
      x *= 1.13;
      y *= 0.92;
      z *= 0.96;

      // Subtle chin taper and crown fullness
      if (y < 0) {
        const taper = 1 - Math.abs(y) * 0.14;
        x *= taper;
        z *= 0.96 + (1 - Math.abs(y)) * 0.04;
      } else {
        x *= 1 + Math.sin(y * Math.PI * 0.5) * 0.03;
      }

      // Gently flatten the very front to nest the curved visor smoothly
      if (z > 0.25) {
        z -= Math.pow(z - 0.25, 1.5) * 0.14;
      }

      posAttr.setXYZ(i, x, y, z);
    }
    shellGeo.computeVertexNormals();
    const shellMesh = new THREE.Mesh(shellGeo, obsidianShellMat);
    headGroup.add(shellMesh);

    // 2. Curved OLED Visor Screen (mapped with crisp 1024x512 VisorRenderer canvas)
    const visorRenderer = new VisorRenderer();
    visorTex = new THREE.CanvasTexture(visorRenderer.canvas);
    visorTex.colorSpace = THREE.SRGBColorSpace;
    visorTex.minFilter = THREE.LinearFilter;
    visorTex.magFilter = THREE.LinearFilter;
    visorTex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy?.() || 1);

    // Exact front-facing curved patch matching the sculpted shell front
    const buildVisorGeometry = (radiusOffset: number, halfPhi: number, halfTheta: number) => {
      const geo = new THREE.SphereGeometry(
        1,
        48,
        32,
        Math.PI / 2 - halfPhi,
        halfPhi * 2,
        Math.PI / 2 - halfTheta,
        halfTheta * 2
      );
      const p = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        let x = p.getX(i) * 1.13;
        let y = p.getY(i) * 0.92;
        let z = p.getZ(i) * 0.96;

        if (y < 0) {
          const taper = 1 - Math.abs(y) * 0.14;
          x *= taper;
          z *= 0.96 + (1 - Math.abs(y)) * 0.04;
        } else {
          x *= 1 + Math.sin(y * Math.PI * 0.5) * 0.03;
        }
        if (z > 0.25) {
          z -= Math.pow(z - 0.25, 1.5) * 0.14;
        }

        const len = Math.sqrt(x * x + y * y + z * z) || 1;
        const scale = (len + radiusOffset) / len;
        p.setXYZ(i, x * scale, y * scale, z * scale);
      }
      geo.computeVertexNormals();
      return geo;
    };

    const visorScreenGeo = buildVisorGeometry(0.014, 0.9, 0.54);
    const visorScreenMat = new THREE.MeshBasicMaterial({
      map: visorTex,
      transparent: true,
      toneMapped: false, // keep crisp LED cyan/indigo colors without dimming
    });
    const visorScreenMesh = new THREE.Mesh(visorScreenGeo, visorScreenMat);
    headGroup.add(visorScreenMesh);

    // Subtle clear outer glass lens tucked inside the titanium bezel
    const visorGlassGeo = buildVisorGeometry(0.024, 0.875, 0.525);
    const visorGlassMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#0a1220'),
      transparent: true,
      opacity: 0.13,
      metalness: 0.05,
      roughness: 0.06,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      envMapIntensity: 0.42,
      depthWrite: false,
    });
    const visorGlassMesh = new THREE.Mesh(visorGlassGeo, visorGlassMat);
    headGroup.add(visorGlassMesh);

    // 3. Sculpted Brushed Titanium Bezel Framing the Visor Perimeter
    const bezelCurvePoints: THREE.Vector3[] = [];
    const bezelSegs = 64;
    const bHalfPhi = 0.915;
    const bHalfTheta = 0.552;
    for (let i = 0; i < bezelSegs; i++) {
      const a = (i / bezelSegs) * Math.PI * 2;
      // Squircle loop in (phiOffset, thetaOffset) space so bezel hugs the visor smoothly
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const pOff = Math.sign(ca) * Math.pow(Math.abs(ca), 0.72) * bHalfPhi;
      const tOff = Math.sign(sa) * Math.pow(Math.abs(sa), 0.72) * bHalfTheta;
      const phi = Math.PI / 2 + pOff;
      const theta = Math.PI / 2 + tOff;

      let x = -Math.cos(phi) * Math.sin(theta) * 1.13;
      let y = Math.cos(theta) * 0.92;
      let z = Math.sin(phi) * Math.sin(theta) * 0.96;

      if (y < 0) {
        const taper = 1 - Math.abs(y) * 0.14;
        x *= taper;
        z *= 0.96 + (1 - Math.abs(y)) * 0.04;
      } else {
        x *= 1 + Math.sin(y * Math.PI * 0.5) * 0.03;
      }
      if (z > 0.25) {
        z -= Math.pow(z - 0.25, 1.5) * 0.14;
      }
      const len = Math.sqrt(x * x + y * y + z * z) || 1;
      const s = (len + 0.022) / len;
      bezelCurvePoints.push(new THREE.Vector3(x * s, y * s, z * s));
    }
    const bezelCurve = new THREE.CatmullRomCurve3(bezelCurvePoints, true);
    const bezelGeo = new THREE.TubeGeometry(bezelCurve, 80, 0.026, 12, true);
    const bezelMesh = new THREE.Mesh(bezelGeo, brushedTitaniumMat);
    headGroup.add(bezelMesh);

    // 4. Sleek Top Metallic Crest Trim + Pulsing Status Jewel
    const crestArcPoints = [
      new THREE.Vector3(0, 0.78, 0.56),
      new THREE.Vector3(0, 0.94, 0.22),
      new THREE.Vector3(0, 0.96, -0.18),
      new THREE.Vector3(0, 0.81, -0.56),
    ];
    const crestCurve = new THREE.CatmullRomCurve3(crestArcPoints);
    const crestGeo = new THREE.TubeGeometry(crestCurve, 32, 0.034, 10, false);
    const crestMesh = new THREE.Mesh(crestGeo, gunmetalMat);
    headGroup.add(crestMesh);

    const jewelGeo = new THREE.SphereGeometry(0.044, 16, 16);
    const jewelMesh = new THREE.Mesh(jewelGeo, accentEmissiveMat);
    jewelMesh.position.set(0, 0.965, 0.08);
    jewelMesh.scale.set(1.3, 0.55, 1.0);
    headGroup.add(jewelMesh);

    // 5. Left & Right Acoustic Ear-Pod Modules with Brushed Metallic Rings & LED Accents
    const buildEarPod = (side: -1 | 1) => {
      const pod = new THREE.Group();
      pod.position.set(side * 1.11, 0.01, -0.02);
      // Local +Y always points outward away from the helmet center
      pod.rotation.z = -side * (Math.PI / 2);

      const outerHousing = new THREE.Mesh(
        new THREE.CylinderGeometry(0.32, 0.36, 0.14, 32),
        gunmetalMat
      );
      pod.add(outerHousing);

      const innerCap = new THREE.Mesh(
        new THREE.CylinderGeometry(0.22, 0.24, 0.17, 32),
        obsidianShellMat
      );
      innerCap.position.y = 0.01;
      pod.add(innerCap);

      const metalRim = new THREE.Mesh(
        new THREE.TorusGeometry(0.285, 0.022, 12, 40),
        brushedTitaniumMat
      );
      metalRim.rotation.x = Math.PI / 2;
      metalRim.position.y = 0.068;
      pod.add(metalRim);

      const ledRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.215, 0.014, 10, 40),
        accentEmissiveMat
      );
      ledRing.rotation.x = Math.PI / 2;
      ledRing.position.y = 0.084;
      pod.add(ledRing);

      return pod;
    };
    headGroup.add(buildEarPod(-1));
    headGroup.add(buildEarPod(1));

    // 6. Delicate Floating Neck / Core Collar Anchor Below the Chin
    const collarGroup = new THREE.Group();
    collarGroup.position.y = -1.06;
    companionRoot.add(collarGroup);

    const collarBase = new THREE.Mesh(
      new THREE.TorusGeometry(0.46, 0.065, 16, 48),
      gunmetalMat
    );
    collarBase.rotation.x = Math.PI / 2;
    collarBase.scale.set(1.08, 0.9, 0.85);
    collarGroup.add(collarBase);

    const collarTrim = new THREE.Mesh(
      new THREE.TorusGeometry(0.495, 0.016, 10, 48),
      brushedTitaniumMat
    );
    collarTrim.rotation.x = Math.PI / 2;
    collarTrim.position.y = 0.04;
    collarTrim.scale.set(1.08, 0.9, 1);
    collarGroup.add(collarTrim);

    const collarEnergy = new THREE.Mesh(
      new THREE.TorusGeometry(0.39, 0.018, 10, 48),
      secondaryEmissiveMat
    );
    collarEnergy.rotation.x = Math.PI / 2;
    collarEnergy.position.y = 0.015;
    collarEnergy.scale.set(1.06, 0.9, 1);
    collarGroup.add(collarEnergy);

    // Subtle soft glowing core sphere inside the floating collar
    const coreOrbGeo = new THREE.SphereGeometry(0.11, 20, 20);
    const coreOrb = new THREE.Mesh(coreOrbGeo, accentEmissiveMat);
    coreOrb.position.y = 0.02;
    collarGroup.add(coreOrb);

    // 7. Two Delicate Floating Translucent Gyro / Energy Halo Rings Orbiting the Head
    const ring1Mat = new THREE.MeshBasicMaterial({
      color: _idleCyan.clone(),
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const ring2Mat = new THREE.MeshBasicMaterial({
      color: _idleSecondary.clone(),
      transparent: true,
      opacity: 0.30,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const ring1Pivot = new THREE.Group();
    ring1Pivot.position.y = 0.04;
    ring1Pivot.rotation.set(Math.PI * 0.42, 0.18, 0.28);
    companionRoot.add(ring1Pivot);

    const ring1Mesh = new THREE.Mesh(new THREE.TorusGeometry(1.56, 0.012, 10, 96), ring1Mat);
    ring1Pivot.add(ring1Mesh);

    // Subtle brushed metallic orbital beads on ring 1 so rotation reads gracefully
    const nodeGeo = new THREE.SphereGeometry(0.036, 12, 12);
    const ring1NodeA = new THREE.Mesh(nodeGeo, accentEmissiveMat);
    ring1NodeA.position.set(1.56, 0, 0);
    ring1Pivot.add(ring1NodeA);
    const ring1NodeB = new THREE.Mesh(nodeGeo, brushedTitaniumMat);
    ring1NodeB.position.set(-1.56, 0, 0);
    ring1Pivot.add(ring1NodeB);

    const ring2Pivot = new THREE.Group();
    ring2Pivot.position.y = 0.04;
    ring2Pivot.rotation.set(Math.PI * 0.56, -0.35, -0.44);
    companionRoot.add(ring2Pivot);

    const ring2Mesh = new THREE.Mesh(new THREE.TorusGeometry(1.78, 0.01, 10, 96), ring2Mat);
    ring2Pivot.add(ring2Mesh);

    const ring2NodeA = new THREE.Mesh(nodeGeo, secondaryEmissiveMat);
    ring2NodeA.position.set(0, 1.78, 0);
    ring2NodeA.scale.setScalar(0.88);
    ring2Pivot.add(ring2NodeA);
    const ring2NodeB = new THREE.Mesh(nodeGeo, brushedTitaniumMat);
    ring2NodeB.position.set(0, -1.78, 0);
    ring2NodeB.scale.setScalar(0.88);
    ring2Pivot.add(ring2NodeB);

    // 8. Soft Backdrop Studio Halo behind companion (subtle depth, zero glare)
    softDotTex = createSoftDotTexture(96);
    bgHaloMat = new THREE.SpriteMaterial({
      map: softDotTex,
      color: new THREE.Color('#0284c7'),
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const bgHaloSprite = new THREE.Sprite(bgHaloMat);
    bgHaloSprite.scale.set(5.4, 5.4, 1);
    bgHaloSprite.position.set(0, 0.06, -1.9);
    scene.add(bgHaloSprite);

    // 9. Subtle Ambient Floating Micro-Particles
    const pPositions = new Float32Array(PARTICLE_COUNT * 3);
    const pColors = new Float32Array(PARTICLE_COUNT * 3);
    const pPhases = new Float32Array(PARTICLE_COUNT);
    const pBaseRadii = new Float32Array(PARTICLE_COUNT);
    const pBaseAngles = new Float32Array(PARTICLE_COUNT);
    const pBaseY = new Float32Array(PARTICLE_COUNT);

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const radius = 2.0 + Math.random() * 2.2;
      const angle = Math.random() * Math.PI * 2;
      const y = (Math.random() - 0.5) * 3.4;
      pBaseRadii[i] = radius;
      pBaseAngles[i] = angle;
      pBaseY[i] = y;
      pPhases[i] = Math.random() * Math.PI * 2;

      pPositions[i * 3] = Math.cos(angle) * radius;
      pPositions[i * 3 + 1] = y;
      pPositions[i * 3 + 2] = Math.sin(angle) * radius - 0.8;

      const mix = Math.random();
      _tmpColor.copy(_idleCyan).lerp(_idleSecondary, mix);
      pColors[i * 3] = _tmpColor.r;
      pColors[i * 3 + 1] = _tmpColor.g;
      pColors[i * 3 + 2] = _tmpColor.b;
    }
    pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(pPositions, 3));
    pGeo.setAttribute('color', new THREE.BufferAttribute(pColors, 3));
    pMat = new THREE.PointsMaterial({
      size: 0.085,
      map: softDotTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const particles = new THREE.Points(pGeo, pMat);
    scene.add(particles);

    // --- Cursor Gaze Tracking ---
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('pointerleave', onPointerLeave, { passive: true });

    // --- Responsive ResizeObserver ---
    const onResize = () => {
      if (!renderer) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.position.z = computeCameraZ(w, h);
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(onResize);
      resizeObserver.observe(container);
    }
    window.addEventListener('resize', onResize, { passive: true });

    // --- Animation Loop State ---
    const outFreqData = new Uint8Array(FREQ_BIN_COUNT);
    const micFreqData = new Uint8Array(FREQ_BIN_COUNT);

    let gazeX = 0;
    let gazeY = 0;
    let smoothMic = 0;
    let smoothOut = 0;
    let listenBlend = 0;
    let thinkBlend = 0;
    let speakBlend = 0;

    // Natural blink scheduler (every 3–5 seconds)
    let blinkState: 'open' | 'closing' | 'opening' = 'open';
    let blinkValue = 0;
    let pendingDoubleBlink = false;
    let nextBlinkAt = performance.now() + 2800 + Math.random() * 1900;

    let lastStatus: AssistantStatus = 'idle';
    let lastTime = performance.now();
    const startTime = lastTime;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    const afterDraw = (cb: () => void) => {
      if (!renderer) return;
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const statusFlag = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (statusFlag === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const animate = () => {
      if (disposed || !renderer || !companionRoot || !visorTex || !bgHaloMat || !pGeo || !pMat) return;
      try {

      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      const elapsed = reducedMotion.matches ? 0 : (now - startTime) / 1000;

      // 1. Live audio sampling
      const hasOut = sampleFrequencies(audioTelemetry.outputAnalyser, outFreqData);
      const hasMic = sampleFrequencies(audioTelemetry.micAnalyser, micFreqData);

      let outFreqEnergy = 0;
      if (hasOut) {
        let sum = 0;
        for (let i = 1; i <= 26; i++) sum += outFreqData[i];
        outFreqEnergy = Math.min(1, sum / (26 * 155));
      }
      let micFreqEnergy = 0;
      if (hasMic && !audioTelemetry.micMuted) {
        let sum = 0;
        for (let i = 1; i <= 24; i++) sum += micFreqData[i];
        micFreqEnergy = Math.min(1, sum / (24 * 165));
      }

      const rawOut = Math.max(audioTelemetry.outputVolume * 2.5, outFreqEnergy);
      const rawMic = audioTelemetry.micMuted ? 0 : Math.max(audioTelemetry.micVolume * 2.9, micFreqEnergy);

      smoothOut = THREE.MathUtils.damp(smoothOut, THREE.MathUtils.clamp(rawOut, 0, 1), rawOut > smoothOut ? 22 : 11, dt);
      smoothMic = THREE.MathUtils.damp(smoothMic, THREE.MathUtils.clamp(rawMic, 0, 1), rawMic > smoothMic ? 18 : 10, dt);

      // 2. Discrete status & smooth living blends
      const isSpeaking =
        audioTelemetry.connected &&
        (smoothOut > 0.045 || now - audioTelemetry.lastOutputSpeechAt < 300);
      const isConnecting = audioTelemetry.connecting;
      const isThinking =
        isConnecting ||
        (audioTelemetry.connected &&
          !isSpeaking &&
          (audioTelemetry.thinking || now < audioTelemetry.thinkingUntil));
      const isListening =
        audioTelemetry.connected &&
        !isSpeaking &&
        !isThinking &&
        !audioTelemetry.micMuted &&
        (smoothMic > 0.04 || now - audioTelemetry.lastMicSpeechAt < 450);

      let discreteStatus: AssistantStatus = 'idle';
      if (isConnecting) discreteStatus = 'connecting';
      else if (isSpeaking) discreteStatus = 'speaking';
      else if (isListening) discreteStatus = 'listening';
      else if (audioTelemetry.connected) {
        discreteStatus = isThinking
          ? 'connecting'
          : audioTelemetry.micMuted
            ? 'muted'
            : 'listening';
      }

      if (discreteStatus !== lastStatus) {
        lastStatus = discreteStatus;
        onStatusChangeRef.current?.(discreteStatus);
      }

      speakBlend = THREE.MathUtils.damp(speakBlend, isSpeaking ? 1 : 0, 10, dt);
      thinkBlend = THREE.MathUtils.damp(thinkBlend, isThinking ? 1 : 0, 6.5, dt);
      listenBlend = THREE.MathUtils.damp(listenBlend, isListening ? 1 : 0, 8, dt);

      // 3. Natural blinking every 3–5 seconds
      if (reducedMotion.matches) {
        blinkState = 'open';
        blinkValue = 0;
        nextBlinkAt = now + 3000;
      } else if (blinkState === 'open') {
        blinkValue = THREE.MathUtils.damp(blinkValue, 0, 18, dt);
        if (now >= nextBlinkAt) blinkState = 'closing';
      } else if (blinkState === 'closing') {
        blinkValue = THREE.MathUtils.damp(blinkValue, 1, 34, dt);
        if (blinkValue > 0.92) blinkState = 'opening';
      } else {
        blinkValue = THREE.MathUtils.damp(blinkValue, 0, 22, dt);
        if (blinkValue < 0.06) {
          blinkState = 'open';
          if (pendingDoubleBlink) {
            pendingDoubleBlink = false;
            nextBlinkAt = now + 150;
          } else {
            pendingDoubleBlink = Math.random() < 0.18;
            nextBlinkAt = now + 3000 + Math.random() * 2000;
          }
        }
      }

      // 4. Cursor gaze tracking (returns calmly to center when cursor idle)
      const idlePointer = reducedMotion.matches || now - pointer.lastMoveAt > 4200;
      gazeX = THREE.MathUtils.damp(gazeX, idlePointer ? 0 : pointer.targetX, 5.2, dt);
      gazeY = THREE.MathUtils.damp(gazeY, idlePointer ? 0 : pointer.targetY, 5.2, dt);

      // 5. Render high-DPI curved OLED visor face
      visorRenderer.draw({
        elapsed,
        dt,
        gazeX,
        gazeY,
        blink: blinkValue,
        listenBlend,
        thinkBlend,
        speakBlend,
        micAmp: smoothMic,
        outAmp: smoothOut,
        outFreq: outFreqData,
        micFreq: micFreqData,
        hasOutFreq: hasOut,
        hasMicFreq: hasMic,
      });
      visorTex.needsUpdate = true;

      // 6. Living floating / breathing / speaking head kinematics
      const hoverY = Math.sin(elapsed * 1.45) * 0.075;
      const speakBob = speakBlend * smoothOut * Math.sin(elapsed * 8.4) * 0.032;
      companionRoot.position.y = hoverY + speakBob * 0.6;

      // Collar floats gently out-of-phase beneath chin
      collarGroup.position.y = -1.06 + Math.sin(elapsed * 1.45 - 0.85) * 0.03;

      const leanForward = listenBlend * (0.08 + smoothMic * 0.05);
      const thinkTilt = thinkBlend * 0.085;
      const speakNod = speakBlend * smoothOut * Math.sin(elapsed * 7.5) * 0.055;
      const speakRoll = speakBlend * smoothOut * Math.cos(elapsed * 3.8) * 0.035;

      headGroup.rotation.y = THREE.MathUtils.damp(
        headGroup.rotation.y,
        gazeX * 0.28 + Math.sin(elapsed * 0.6) * 0.03,
        6,
        dt
      );
      headGroup.rotation.x = THREE.MathUtils.damp(
        headGroup.rotation.x,
        -gazeY * 0.14 + leanForward + speakNod,
        6,
        dt
      );
      headGroup.rotation.z = THREE.MathUtils.damp(
        headGroup.rotation.z,
        -gazeX * 0.05 + thinkTilt + speakRoll,
        6,
        dt
      );

      // 7. Translucent floating gyro / energy halo rings
      const ringSpeed1 = 0.26 + listenBlend * (0.45 + smoothMic * 0.6) + thinkBlend * 0.95 + speakBlend * (0.25 + smoothOut * 0.55);
      const ringSpeed2 = 0.2 + listenBlend * (0.35 + smoothMic * 0.5) + thinkBlend * 0.82 + speakBlend * (0.2 + smoothOut * 0.45);
      if (!reducedMotion.matches) ring1Pivot.rotation.z += dt * ringSpeed1;
      ring1Pivot.rotation.x = Math.PI * 0.42 + Math.sin(elapsed * 0.75) * 0.09;
      if (!reducedMotion.matches) ring2Pivot.rotation.z -= dt * ringSpeed2;
      ring2Pivot.rotation.y = -0.35 + Math.cos(elapsed * 0.65) * 0.12;

      const targetRingScale =
        1 - thinkBlend * 0.1 + speakBlend * smoothOut * 0.065 + listenBlend * smoothMic * 0.045;
      const curScale = ring1Pivot.scale.x;
      const nextScale = THREE.MathUtils.damp(curScale, targetRingScale, 8, dt);
      ring1Pivot.scale.setScalar(nextScale);
      ring2Pivot.scale.setScalar(THREE.MathUtils.damp(ring2Pivot.scale.x, targetRingScale, 7, dt));

      // 8. Smooth color & energy glow synced to state
      _accentColor.copy(_idleCyan);
      _secondaryColor.copy(_idleSecondary);
      if (listenBlend > 0.04) _accentColor.lerp(_listenCyan, listenBlend);
      if (speakBlend > 0.04) {
        _accentColor.lerp(_speakCyan, speakBlend);
        _secondaryColor.lerp(_speakSecondary, speakBlend);
      }

      accentEmissiveMat.color.copy(_accentColor);
      accentEmissiveMat.emissive.copy(_accentColor);
      accentEmissiveMat.emissiveIntensity =
        0.95 + listenBlend * (0.45 + smoothMic * 1.1) + speakBlend * (0.4 + smoothOut * 1.0) + thinkBlend * 0.35 * Math.sin(elapsed * 4.5);

      secondaryEmissiveMat.color.copy(_secondaryColor);
      secondaryEmissiveMat.emissive.copy(_secondaryColor);
      secondaryEmissiveMat.emissiveIntensity =
        0.75 + speakBlend * (0.4 + smoothOut * 0.95) + thinkBlend * 0.45;

      ring1Mat.color.copy(_accentColor);
      ring1Mat.opacity = THREE.MathUtils.clamp(
        0.26 + listenBlend * (0.18 + smoothMic * 0.35) + speakBlend * (0.18 + smoothOut * 0.3) + thinkBlend * 0.18,
        0.22,
        0.82
      );
      ring2Mat.color.copy(_secondaryColor);
      ring2Mat.opacity = THREE.MathUtils.clamp(
        0.22 + speakBlend * (0.2 + smoothOut * 0.3) + thinkBlend * 0.22 + listenBlend * 0.12,
        0.18,
        0.76
      );

      coreGlowLight.color.copy(_accentColor);
      coreGlowLight.intensity = 1.2 + speakBlend * smoothOut * 1.5 + listenBlend * smoothMic * 1.2;

      bgHaloMat.color.copy(speakBlend > 0.3 ? _secondaryColor : _accentColor);
      bgHaloMat.opacity = THREE.MathUtils.clamp(
        0.15 + speakBlend * (0.09 + smoothOut * 0.1) + listenBlend * (0.07 + smoothMic * 0.1),
        0.12,
        0.34
      );

      // 9. Gentle drift of ambient floating micro-particles
      const pAttr = pGeo.attributes.position as THREE.BufferAttribute;
      const driftRate = 0.045 + speakBlend * 0.04 + listenBlend * 0.03 + thinkBlend * 0.05;
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const ang = pBaseAngles[i] + elapsed * driftRate * (i % 2 === 0 ? 1 : -0.7);
        const rad = pBaseRadii[i] + Math.sin(elapsed * 0.6 + pPhases[i]) * 0.12;
        const py = pBaseY[i] + Math.sin(elapsed * 0.8 + pPhases[i]) * 0.16;
        pAttr.setXYZ(i, Math.cos(ang) * rad, py, Math.sin(ang) * rad - 0.8);
      }
      pAttr.needsUpdate = true;
      pMat.opacity = 0.32 + listenBlend * 0.14 + speakBlend * (0.14 + smoothOut * 0.18);

      // 10. Render frame
      renderer.render(scene, camera);

      if (reducedMotion.matches) {
        frameId = window.setTimeout(animate, 100);
      } else if (isSoftwareGl) {
        afterDraw(animate);
      } else {
        frameId = requestAnimationFrame(animate);
      }
      } catch (renderErr) {
        console.warn('[CompanionStage] WebGL render error, switching to SVG fallback:', renderErr);
        disposed = true;
        setWebglFailed(true);
      }
    };

    animate();

    // --- Full Cleanup on Unmount ---
    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerleave', onPointerLeave);
      if (renderer) {
        renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      }
      try {
        if (companionRoot) disposeObject3D(companionRoot);
        pGeo?.dispose();
        pMat?.dispose();
        bgHaloMat?.dispose();
        softDotTex?.dispose();
        visorTex?.dispose();
        envTarget?.dispose();
        if (renderer) {
          renderer.dispose();
          if (renderer.domElement.parentNode === container) {
            container.removeChild(renderer.domElement);
          }
        }
      } catch {}
    };
    } catch (initErr) {
      console.warn('[CompanionStage] WebGL unavailable, rendering CSS/SVG fallback:', initErr);
      try {
        if (renderer) {
          renderer.dispose();
          if (renderer.domElement.parentNode === container) {
            container.removeChild(renderer.domElement);
          }
        }
      } catch {}
      setWebglFailed(true);
      return () => {
        disposed = true;
        cancelAnimationFrame(frameId);
        window.clearTimeout(frameId);
        resizeObserver?.disconnect();
        window.removeEventListener('pointermove', onPointerMove);
        document.removeEventListener('pointerleave', onPointerLeave);
      };
    }
  }, [webglFailed]);

  return (
    <div className="companion-stage-wrap" aria-label={character.accessibleName}>
      {webglFailed ? (
        <CompanionFallbackFace onStatusChange={onStatusChange} />
      ) : (
        <div ref={mountRef} className="companion-webgl-mount" />
      )}
    </div>
  );
}
