import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { audioTelemetry } from '@/lib/audio-state';
import { getCharacterActivity, getCharacterEnvironment, type CharacterEnvironment } from '@/lib/character-activity';

export type CharacterStatus = 'idle' | 'listening' | 'thinking' | 'speaking' | 'executing' | 'success' | 'error' | 'muted';

const MODEL_URL = `${import.meta.env.BASE_URL}characters/ibn-ramadan/character.glb`;
let modelBytes: Promise<ArrayBuffer> | undefined;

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
  general: 0x70a8d0, web: 0x58a8cf, ai: 0x87a7df,
  business: 0x86a7bc, finance: 0x78a99f, media: 0x9993d1,
};
const statusColors: Record<CharacterStatus, number> = {
  idle: 0x70a8d0, listening: 0x69c5da, thinking: 0x9b9edb,
  speaking: 0x78c4df, executing: 0x89a9e2, success: 0x81bea7,
  error: 0xd49487, muted: 0x8193a3,
};

function getStatus(): CharacterStatus {
  const activity = getCharacterActivity();
  if (activity) return activity;
  const now = performance.now();
  if (audioTelemetry.connecting) return 'thinking';
  if (!audioTelemetry.connected) return 'idle';
  if (audioTelemetry.outputVolume > 0.025 ||
      (audioTelemetry.lastOutputSpeechAt > 0 && now - audioTelemetry.lastOutputSpeechAt < 300)) return 'speaking';
  if (audioTelemetry.thinking || now < audioTelemetry.thinkingUntil) return 'thinking';
  return audioTelemetry.micMuted || !audioTelemetry.micActive ? 'muted' : 'listening';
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

export default function GlbCharacterStage({ onStatusChange }: { onStatusChange?: (status: CharacterStatus) => void }) {
  const mount = useRef<HTMLDivElement>(null);
  const callback = useRef(onStatusChange);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { callback.current = onStatusChange; }, [onStatusChange]);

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
    let lastStatus: CharacterStatus | undefined;
    let lastDraw = 0;
    let lastFrame = 0;
    let visible = true;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const fail = (error: unknown) => {
      if (cancelled) return;
      console.error('[GLB character] Unable to display supplied model:', error);
      setLoadState('error');
      callback.current?.('error');
    };
    const contextLost = (event: Event) => { event.preventDefault(); cancelAnimationFrame(frame); fail(new Error('WebGL context lost')); };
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
        const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
        renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'default' });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.12;
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        renderer.domElement.setAttribute('aria-label', 'نموذج ابن رمضان ثلاثي الأبعاد');
        renderer.domElement.setAttribute('role', 'img');
        renderer.domElement.addEventListener('webglcontextlost', contextLost);
        element.appendChild(renderer.domElement);

        const pmrem = new THREE.PMREMGenerator(renderer);
        const room = new RoomEnvironment();
        try { environment = pmrem.fromScene(room, 0.04); scene.environment = environment.texture; }
        finally { room.dispose(); pmrem.dispose(); }
        scene.environmentIntensity = 0.65;
        scene.add(new THREE.HemisphereLight(0xdcecff, 0x263044, 1.6));
        const key = new THREE.DirectionalLight(0xfff2df, 3.1);
        key.position.set(3, 4, 4);
        key.castShadow = true;
        key.shadow.mapSize.set(1024, 1024);
        key.shadow.camera.left = key.shadow.camera.bottom = -2.5;
        key.shadow.camera.right = key.shadow.camera.top = 2.5;
        key.shadow.normalBias = 0.025;
        scene.add(key);
        const fill = new THREE.DirectionalLight(0xb6d9ff, 1.25);
        fill.position.set(-3, 1.5, 2);
        scene.add(fill);
        const rim = new THREE.DirectionalLight(0x70a8d0, 2.2);
        rim.position.set(-2, 2, -3);
        scene.add(rim);

        model.traverse(object => {
          const mesh = object as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.castShadow = mesh.receiveShadow = true;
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
        // The parent normalizes the original mesh without changing the GLB file.
        presentation.scale.setScalar(scale);
        presentation.add(model);
        scene.add(presentation);
        const floor = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.74, 0.055, 64), new THREE.MeshStandardMaterial({ color: 0x101a26, roughness: 0.82, metalness: 0.25 }));
        floor.position.y = -1.245;
        floor.receiveShadow = true;
        scene.add(floor);
        const trim = new THREE.Mesh(new THREE.TorusGeometry(0.705, 0.006, 8, 64), new THREE.MeshStandardMaterial({ color: 0x59768c, metalness: 0.5, roughness: 0.45 }));
        trim.rotation.x = Math.PI / 2;
        trim.position.y = -1.215;
        scene.add(trim);
        if (gltf.animations.length) {
          mixer = new THREE.AnimationMixer(model);
          const idle = gltf.animations.find(clip => /idle/i.test(clip.name));
          if (idle) mixer.clipAction(idle).play();
        }
        const resize = () => {
          if (!renderer) return;
          const width = Math.max(1, element.clientWidth), height = Math.max(1, element.clientHeight);
          camera.aspect = width / height;
          const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
          const distance = Math.max(1.2, size.x * scale / (2 * camera.aspect)) / Math.tan(halfFov) * 1.22;
          camera.position.set(0, 0.24, distance);
          camera.lookAt(0, -0.02, 0);
          camera.updateProjectionMatrix();
          renderer.setSize(width, height, false);
        };
        observer = new ResizeObserver(resize);
        observer.observe(element);
        resize();
        const target = new THREE.Color();
        const envColor = new THREE.Color();
        const draw = (time: number) => {
          if (cancelled || !renderer || !scene) return;
          if (visible && !document.hidden && time - lastDraw >= (motion.matches ? 100 : 33)) {
            const dt = lastFrame ? Math.min(0.1, (time - lastFrame) / 1000) : 0;
            lastFrame = time;
            lastDraw = time;
            const status = getStatus();
            if (status !== lastStatus) { lastStatus = status; callback.current?.(status); }
            target.setHex(statusColors[status]);
            envColor.setHex(environmentColors[getCharacterEnvironment()]);
            target.lerp(envColor, status === 'idle' ? 0.7 : 0.25);
            rim.color.lerp(target, Math.min(1, dt * 4));
            rim.intensity = THREE.MathUtils.damp(rim.intensity, status === 'speaking' ? 2.5 : 2.2, 4, dt);
            if (!motion.matches) presentation.position.y = Math.sin(time * 0.0014) * 0.008;
            else presentation.position.y = 0;
            mixer?.update(motion.matches ? 0 : dt);
            renderer.render(scene, camera);
          }
          frame = requestAnimationFrame(draw);
        };
        const intersection = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(entries => { visible = entries[0]?.isIntersecting ?? true; lastFrame = 0; }) : undefined;
        intersection?.observe(element);
        document.addEventListener('visibilitychange', onVisibility);
        stopIntersection = () => intersection?.disconnect();
        element.dataset.modelState = 'ready';
        setLoadState('ready');
        frame = requestAnimationFrame(draw);
      } catch (error) { fail(error); }
    })();
    let stopIntersection: (() => void) | undefined;
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      stopIntersection?.();
      document.removeEventListener('visibilitychange', onVisibility);
      mixer?.stopAllAction();
      if (model) mixer?.uncacheRoot(model);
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
    <div className="glb-character-stage" data-testid="glb-character-stage">
      <div className="glb-stage-canvas" ref={mount} />
      {loadState === 'loading' && <div className="glb-stage-message" role="status">جاري تحميل الشخصية ثلاثية الأبعاد...</div>}
      {loadState === 'error' && <div className="glb-stage-message" role="alert">
        <span>تعذر عرض الشخصية ثلاثية الأبعاد.</span>
        <button type="button" onClick={() => setAttempt(value => value + 1)}>إعادة المحاولة</button>
      </div>}
    </div>
  );
}
