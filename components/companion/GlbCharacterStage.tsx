import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { audioTelemetry } from '@/lib/audio-state';
import { getCharacterActivity, getCharacterEnvironment, type CharacterEnvironment } from '@/lib/character-activity';
import { createHolographicStage, type HolographicStageHandle } from './stage-effects';

export type CharacterStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'executing'
  | 'success'
  | 'error'
  | 'muted';

const MODEL_URL = `${import.meta.env.BASE_URL}characters/ibn-ramadan/character.glb`;
let modelBytes: Promise<ArrayBuffer> | undefined;

const _targetColor = new THREE.Color();
const _envColor = new THREE.Color();

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

function loadModelBytes() {
  if (!modelBytes) {
    modelBytes = fetch(MODEL_URL).then(response => {
      if (!response.ok) throw new Error(`Character request failed (${response.status})`);
      return response.arrayBuffer();
    }).catch(error => { modelBytes = undefined; throw error; });
  }
  return modelBytes;
}

const environmentColors: Record<CharacterEnvironment, number> = {
  general: 0x00d8ff, web: 0x00d4ff, ai: 0x38bdf8,
  business: 0x22d3ee, finance: 0x2dd4bf, media: 0x60a5fa,
};
const statusColors: Record<CharacterStatus, number> = {
  idle: 0x00d8ff, connecting: 0x38bdf8, listening: 0x22e8ff, thinking: 0x60a5fa,
  speaking: 0x00f0ff, executing: 0x38bdf8, success: 0x34d399,
  error: 0xf87171, muted: 0x64748b,
};

function getStatus(): CharacterStatus {
  const activity = getCharacterActivity();
  if (activity) return activity;
  const now = performance.now();
  if (audioTelemetry.connecting) return 'connecting';
  if (!audioTelemetry.connected) return 'idle';
  if (audioTelemetry.outputVolume > 0.025 ||
      (audioTelemetry.lastOutputSpeechAt > 0 && now - audioTelemetry.lastOutputSpeechAt < 320)) return 'speaking';
  if (audioTelemetry.interrupted) return audioTelemetry.micMuted ? 'muted' : 'listening';
  if (audioTelemetry.thinking || now < audioTelemetry.thinkingUntil) return 'thinking';
  if (audioTelemetry.micMuted) return 'muted';
  if (audioTelemetry.micStarting || !audioTelemetry.micActive) return 'connecting';
  return 'listening';
}

function disposeScene(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse(object => {
    const mesh = object as THREE.Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    if (mesh.material) for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      materials.add(material);
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
    }
  });
  geometries.forEach(geometry => geometry.dispose());
  materials.forEach(material => material.dispose());
  textures.forEach(texture => {
    texture.dispose();
    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) texture.image.close();
  });
}

export interface GlbCharacterStageProps {
  onStatusChange?: (status: CharacterStatus) => void;
  onTapTalk?: () => void;
  tapLabel?: string;
  compact?: boolean;
}

export default function GlbCharacterStage({
  onStatusChange,
  onTapTalk,
  tapLabel = 'اضغط على ابن رمضان للتحدث',
  compact = false,
}: GlbCharacterStageProps) {
  const mount = useRef<HTMLDivElement>(null);
  const callback = useRef(onStatusChange);
  const compactRef = useRef(compact);
  const resizeRef = useRef<(() => void) | null>(null);
  const hoveredRef = useRef(false);
  const tapPulseUntilRef = useRef(0);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [stageStatus, setStageStatus] = useState<CharacterStatus>('idle');
  const [tapActive, setTapActive] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const tapTimerRef = useRef<number | null>(null);

  useEffect(() => { callback.current = onStatusChange; }, [onStatusChange]);
  useEffect(() => {
    compactRef.current = compact;
    resizeRef.current?.();
  }, [compact]);
  useEffect(() => () => {
    if (tapTimerRef.current !== null) window.clearTimeout(tapTimerRef.current);
  }, []);

  const handleTap = () => {
    if (!onTapTalk || loadState === 'error') return;
    tapPulseUntilRef.current = performance.now() + 550;
    setTapActive(true);
    if (tapTimerRef.current !== null) window.clearTimeout(tapTimerRef.current);
    tapTimerRef.current = window.setTimeout(() => setTapActive(false), 380);
    onTapTalk();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!onTapTalk) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handleTap();
    }
  };

  useEffect(() => {
    const element = mount.current;
    if (!element) return;
    let cancelled = false;
    let frame = 0;
    let renderer: THREE.WebGLRenderer | undefined;
    let scene: THREE.Scene | undefined;
    let environment: THREE.WebGLRenderTarget | undefined;
    let observer: ResizeObserver | undefined;
    let mixer: THREE.AnimationMixer | undefined;
    let model: THREE.Object3D | undefined;
    let stageEffects: HolographicStageHandle | undefined;
    let lastStatus: CharacterStatus | undefined;
    let lastDraw = 0;
    let lastFrame = 0;
    let visible = true;
    const isSoftwareGl = detectSoftwareWebGL();
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

    const cancelPendingFrame = () => {
      cancelAnimationFrame(frame);
      clearTimeout(frame);
    };

    const fail = (error: unknown) => {
      if (cancelled) return;
      console.error('[GLB character] Unable to display supplied model:', error);
      setLoadState('error');
      setStageStatus('error');
      callback.current?.('error');
    };
    const contextLost = (event: Event) => {
      event.preventDefault();
      cancelPendingFrame();
      fail(new Error('WebGL context lost'));
    };
    const onVisibility = () => { lastFrame = 0; };
    setLoadState('loading');

    void (async () => {
      try {
        const bytes = await loadModelBytes();
        if (cancelled) return;
        const gltf = await new GLTFLoader().parseAsync(bytes, new URL('.', new URL(MODEL_URL, window.location.href)).href);
        if (cancelled) { disposeScene(gltf.scene); return; }
        model = gltf.scene;
        scene = new THREE.Scene();
        scene.fog = new THREE.FogExp2(0x030c1d, 0.082);

        const camera = new THREE.PerspectiveCamera(33, 1, 0.1, 50);
        renderer = new THREE.WebGLRenderer({
          alpha: true,
          antialias: !isSoftwareGl,
          powerPreference: 'high-performance',
        });
        renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.14;
        renderer.shadowMap.enabled = !isSoftwareGl;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        renderer.domElement.setAttribute('aria-label', 'نموذج ابن رمضان ثلاثي الأبعاد');
        renderer.domElement.setAttribute('role', 'img');
        renderer.domElement.addEventListener('webglcontextlost', contextLost);
        element.appendChild(renderer.domElement);

        const pmrem = new THREE.PMREMGenerator(renderer);
        const room = new RoomEnvironment();
        try {
          environment = pmrem.fromScene(room, 0.04);
          scene.environment = environment.texture;
        } finally {
          room.dispose();
          pmrem.dispose();
        }
        scene.environmentIntensity = 0.72;

        // Dramatic Studio Lighting Rig: Hemisphere + Neutral-Cool Key + Soft Fill + Dual Cyan Rim + Uplight
        scene.add(new THREE.HemisphereLight(0xe4f1ff, 0x09162a, 1.35));

        const key = new THREE.DirectionalLight(0xf4f9ff, 3.15);
        key.position.set(2.2, 4.2, 4.2);
        if (!isSoftwareGl) {
          key.castShadow = true;
          key.shadow.mapSize.set(1024, 1024);
          key.shadow.camera.left = key.shadow.camera.bottom = -2.2;
          key.shadow.camera.right = key.shadow.camera.top = 2.2;
          key.shadow.camera.near = 0.5;
          key.shadow.camera.far = 14;
          key.shadow.bias = -0.0004;
          key.shadow.normalBias = 0.025;
        }
        scene.add(key);

        const fill = new THREE.DirectionalLight(0xa5d8ff, 1.15);
        fill.position.set(-2.8, 1.4, 2.4);
        scene.add(fill);

        const leftRim = new THREE.DirectionalLight(0x00e5ff, 2.8);
        leftRim.position.set(-3.2, 1.8, -2.6);
        scene.add(leftRim);

        const rightRim = new THREE.DirectionalLight(0x38bdf8, 2.6);
        rightRim.position.set(3.2, 1.6, -2.5);
        scene.add(rightRim);

        const underLight = new THREE.PointLight(0x00d4ff, 1.4, 4.0, 2);
        underLight.position.set(0, -1.02, 0.45);
        scene.add(underLight);

        model.traverse(object => {
          const mesh = object as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.castShadow = !isSoftwareGl;
          mesh.receiveShadow = !isSoftwareGl;
          for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            if (material instanceof THREE.MeshStandardMaterial) {
              material.roughness = 0.35;
              material.metalness = 0.35;
              material.needsUpdate = true;
            }
          }
        });

        const bounds = new THREE.Box3().setFromObject(model);
        const size = bounds.getSize(new THREE.Vector3());
        const center = bounds.getCenter(new THREE.Vector3());
        if (!Number.isFinite(size.y) || size.y <= 0) throw new Error('Invalid character bounds');

        const scale = 2.4 / size.y;
        const presentation = new THREE.Group();
        model.position.sub(center);
        presentation.scale.setScalar(scale);
        presentation.rotation.y = -0.08;
        presentation.add(model);
        scene.add(presentation);

        const maxAnisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy() || 1);
        stageEffects = createHolographicStage(maxAnisotropy);
        scene.add(stageEffects.group);

        if (gltf.animations.length) {
          mixer = new THREE.AnimationMixer(model);
          const idle = gltf.animations.find(clip => /idle/i.test(clip.name));
          if (idle) mixer.clipAction(idle).play();
        }

        const resize = () => {
          if (!renderer || !scene) return;
          const width = Math.max(1, element.clientWidth);
          const height = Math.max(1, element.clientHeight);
          camera.aspect = width / height;
          const isNarrow = camera.aspect < 0.82;
          const isCompactVertical = compactRef.current || height < 280;
          const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);

          // Desktop: showcase robot heroically flanked by both angled holopanels + full pedestal
          // Mobile portrait: prioritize face, upper torso, and glowing pedestal without clipping
          // Compact (active chat): frame upper body cleanly so text stays completely unobstructed
          let vDist: number;
          let hSpan: number;
          let targetY: number;
          let camY: number;
          let camX: number;

          if (isCompactVertical) {
            vDist = (1.12 / 0.88) / Math.tan(halfFov);
            hSpan = 1.9;
            targetY = 0.24;
            camY = 0.36;
            camX = 0.12;
          } else if (isNarrow) {
            vDist = (1.36 / 0.88) / Math.tan(halfFov);
            hSpan = 2.08;
            targetY = 0.08;
            camY = 0.32;
            camX = 0.12;
          } else {
            vDist = (1.34 / 0.86) / Math.tan(halfFov);
            hSpan = 3.55;
            targetY = -0.02;
            camY = 0.26;
            camX = 0.18;
          }

          const hDist = ((Math.max(size.x * scale, hSpan) / 2) / (camera.aspect * Math.tan(halfFov))) * 1.04;
          const distance = Math.max(vDist, hDist);
          camera.position.set(camX, camY, distance);
          camera.lookAt(0, targetY, 0);
          camera.updateProjectionMatrix();
          stageEffects?.setLayout(camera.aspect, isCompactVertical);
          renderer.setSize(width, height, false);
          if (isSoftwareGl && element.dataset.modelState === 'ready') {
            renderer.render(scene, camera);
          }
        };
        resizeRef.current = resize;
        observer = new ResizeObserver(resize);
        observer.observe(element);
        resize();

        if (!isSoftwareGl) {
          renderer.compile(scene, camera);
        }

        const afterDraw = (cb: () => void) => {
          if (cancelled || !renderer) return;
          const gl = renderer.getContext() as WebGL2RenderingContext;
          if (typeof gl.fenceSync !== 'function') {
            frame = window.setTimeout(cb, 80);
            return;
          }
          const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
          gl.flush();
          const poll = () => {
            if (cancelled) {
              if (sync) gl.deleteSync(sync);
              return;
            }
            const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
            if (state === gl.UNSIGNALED) {
              frame = window.setTimeout(poll, 5);
            } else {
              if (sync) gl.deleteSync(sync);
              frame = window.setTimeout(cb, 80);
            }
          };
          frame = window.setTimeout(poll, 5);
        };

        const draw = (time: number) => {
          if (cancelled || !renderer || !scene) return;
          const minInterval = motion.matches ? 100 : 16;
          if (visible && !document.hidden && time - lastDraw >= minInterval) {
            const dt = lastFrame ? Math.min(0.1, (time - lastFrame) / 1000) : 0.016;
            lastFrame = time;
            lastDraw = time;

            const status = getStatus();
            if (status !== lastStatus) {
              lastStatus = status;
              setStageStatus(status);
              callback.current?.(status);
            }

            const speakLevel =
              status === 'speaking'
                ? THREE.MathUtils.clamp(Math.max(0.32, audioTelemetry.outputVolume * 4.5), 0, 1)
                : 0;
            const listenLevel =
              status === 'listening'
                ? THREE.MathUtils.clamp(Math.max(0.22, audioTelemetry.micVolume * 4.2), 0, 1)
                : 0;
            const tapRemaining = Math.max(0, tapPulseUntilRef.current - time);
            const tapBoost = tapRemaining > 0 ? Math.min(1, tapRemaining / 550) : 0;

            _targetColor.setHex(statusColors[status]);
            _envColor.setHex(environmentColors[getCharacterEnvironment()]);
            _targetColor.lerp(_envColor, status === 'idle' ? 0.65 : 0.25);

            leftRim.color.lerp(_targetColor, Math.min(1, dt * 4));
            rightRim.color.lerp(_targetColor, Math.min(1, dt * 4));
            leftRim.intensity = THREE.MathUtils.damp(
              leftRim.intensity,
              2.65 + speakLevel * 1.15 + listenLevel * 0.75 + tapBoost * 0.9,
              5,
              dt
            );
            rightRim.intensity = THREE.MathUtils.damp(
              rightRim.intensity,
              2.45 + speakLevel * 1.05 + listenLevel * 0.65 + tapBoost * 0.85,
              5,
              dt
            );
            underLight.intensity = THREE.MathUtils.damp(
              underLight.intensity,
              1.35 + speakLevel * 1.1 + listenLevel * 0.55 + tapBoost * 1.0,
              5,
              dt
            );

            if (!motion.matches) {
              presentation.position.y = Math.sin(time * 0.0014) * 0.009;
              presentation.rotation.y = -0.08 + Math.sin(time * 0.0007) * 0.025;
            } else {
              presentation.position.y = 0;
              presentation.rotation.y = -0.08;
            }

            mixer?.update(motion.matches ? 0 : dt);
            stageEffects?.update({
              time,
              dt,
              reducedMotion: motion.matches,
              speakLevel,
              listenLevel,
              tapBoost,
              hovered: hoveredRef.current,
              status,
              accentColor: _targetColor,
            });

            renderer.render(scene, camera);
            if (isSoftwareGl) {
              afterDraw(() => draw(performance.now()));
              return;
            }
          }
          frame = requestAnimationFrame(draw);
        };

        const intersection = typeof IntersectionObserver !== 'undefined'
          ? new IntersectionObserver(entries => {
              visible = entries[0]?.isIntersecting ?? true;
              lastFrame = 0;
            })
          : undefined;
        intersection?.observe(element);
        document.addEventListener('visibilitychange', onVisibility);
        stopIntersection = () => intersection?.disconnect();
        element.dataset.modelState = 'ready';
        setLoadState('ready');
        frame = requestAnimationFrame(draw);
      } catch (error) {
        fail(error);
      }
    })();

    let stopIntersection: (() => void) | undefined;
    return () => {
      cancelled = true;
      resizeRef.current = null;
      cancelPendingFrame();
      observer?.disconnect();
      stopIntersection?.();
      document.removeEventListener('visibilitychange', onVisibility);
      mixer?.stopAllAction();
      if (model) mixer?.uncacheRoot(model);
      stageEffects?.dispose();
      if (scene) disposeScene(scene);
      else if (model) disposeScene(model);
      environment?.dispose();
      if (renderer) {
        renderer.domElement.removeEventListener('webglcontextlost', contextLost);
        renderer.dispose();
        renderer.domElement.remove();
      }
      delete element.dataset.modelState;
    };
  }, [attempt]);

  return (
    <div
      className={`glb-character-stage is-${stageStatus}${onTapTalk ? ' is-clickable' : ''}${tapActive ? ' is-tapped' : ''}`}
      data-testid="glb-character-stage"
      role={onTapTalk ? 'button' : undefined}
      tabIndex={onTapTalk ? 0 : undefined}
      aria-label={onTapTalk ? tapLabel : undefined}
      onClick={onTapTalk ? handleTap : undefined}
      onKeyDown={onTapTalk ? handleKeyDown : undefined}
      onPointerEnter={() => { hoveredRef.current = true; }}
      onPointerLeave={() => { hoveredRef.current = false; }}
    >
      <div className="glb-stage-halo" aria-hidden="true" />
      <div className="glb-stage-canvas" ref={mount} />
      {loadState === 'loading' && <div className="glb-stage-message" role="status">جاري تحميل الشخصية ثلاثية الأبعاد...</div>}
      {loadState === 'error' && (
        <div className="glb-stage-message" role="alert">
          <span>تعذر عرض الشخصية ثلاثية الأبعاد.</span>
          <button
            type="button"
            onClick={event => {
              event.stopPropagation();
              setAttempt(value => value + 1);
            }}
          >
            إعادة المحاولة
          </button>
        </div>
      )}
    </div>
  );
}
