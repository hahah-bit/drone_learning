import * as T from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { pcbStudy } from "./pcbStudy";

function disposeTree(root: T.Object3D) {
  const geometries = new Set<T.BufferGeometry>();
  const materials = new Set<T.Material>();
  const textures = new Set<T.Texture>();
  root.traverse(obj => {
    if (obj instanceof T.InstancedMesh) obj.dispose();
    if (obj instanceof T.Mesh || obj instanceof T.Line || obj instanceof T.Points) {
      geometries.add(obj.geometry);
      for (const material of [obj.material].flat()) materials.add(material);
    }
  });
  geometries.forEach(g => g.dispose());
  materials.forEach(m => {
    for (const value of Object.values(m)) if (value instanceof T.Texture) textures.add(value);
    m.dispose();
  });
  textures.forEach(t => {
    if (typeof ImageBitmap !== "undefined" && t.image instanceof ImageBitmap) t.image.close();
    t.dispose();
  });
}

async function loadGlb(src: string, signal: AbortSignal) {
  const url = new URL(src, location.origin);
  if (url.origin !== location.origin || !/^\/api\/v1\/public\/assets\/[\da-f-]{36}$/i.test(url.pathname)) throw Error();
  const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
  const res = await fetch(url, { signal, redirect: "error" });
  if (!res.ok) throw Error();
  const data = await res.arrayBuffer();
  if (data.byteLength > 20 * 1024 * 1024 || new DataView(data).getUint32(0, true) !== 0x46546c67) throw Error();
  const manager = new T.LoadingManager();
  manager.setURLModifier(value => {
    // GLTFLoader creates temporary blob URLs for embedded PNG/JPEG bufferViews.
    if (!value.startsWith("blob:" + location.origin + "/")) throw Error();
    return value;
  });
  const { scene } = await new GLTFLoader(manager).parseAsync(data, "");
  const bounds = new T.Box3().setFromObject(scene, true);
  const diameter = bounds.getSize(new T.Vector3()).length();
  if (!Number.isFinite(diameter) || diameter <= 0 || signal.aborted) {
    disposeTree(scene);
    throw Error();
  }
  scene.position.sub(bounds.getCenter(new T.Vector3()));
  const root = new T.Group();
  root.add(scene);
  root.scale.setScalar(6 / diameter);
  root.rotation.x = Math.PI / 2; // GLB's up axis is Y. The inspection table faces +Z.
  return root;
}

export type InspectionView = "front" | "top" | "layers";

export async function inspectModel(canvas: HTMLCanvasElement, source: string, signal: AbortSignal) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const demo = source === "pcb" ? pcbStudy() : null;
  const subject = demo?.board ?? await loadGlb(source, signal);
  const scene = new T.Scene();
  const pivot = new T.Group();
  pivot.add(subject);
  scene.add(pivot);
  const camera = new T.OrthographicCamera(-5, 5, 4, -4, .1, 50);
  camera.position.z = 20;
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.toneMapping = T.NeutralToneMapping;
  const room = new RoomEnvironment();
  const generator = new T.PMREMGenerator(renderer);
  const lighting = generator.fromScene(room, .045);
  room.dispose();
  generator.dispose();
  scene.environment = lighting.texture;
  scene.environmentIntensity = .59;
  const key = new T.DirectionalLight(0xfff9f0, 1.76);
  key.position.set(-3, 9, 6);
  if (demo) {
    renderer.shadowMap.enabled = true;
    subject.traverse(obj => {
      if (obj instanceof T.Mesh && !obj.material.transparent) obj.castShadow = obj.receiveShadow = true;
    });
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.normalBias = .012;
    key.shadow.bias = -.00045;
    key.shadow.camera.far = 20;
    key.shadow.camera.updateProjectionMatrix();
  }
  const rim = new T.DirectionalLight(0xe4edff, 1.3);
  rim.position.set(4, -2, -5);
  scene.add(key, rim);

  const home = { pitch: demo ? -.91 : -1.15, roll: .45, split: 0, zoom: 1 };
  const goal = { ...home };
  const pose = { ...home, roll: home.roll - .32, pitch: home.pitch - .28 };
  const keys = Object.keys(pose) as (keyof typeof pose)[];
  let frame = 0, last = 0;
  function draw(now: number) {
    frame = 0;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h || signal.aborted) return;
    const blend = reduced.matches ? 1 : 1 - Math.exp(-Math.min(now - last, 45) / 70);
    last = now;
    let moving = false;
    for (const name of keys) {
      pose[name] += (goal[name] - pose[name]) * blend;
      if (Math.abs(goal[name] - pose[name]) > .001) moving = true;
      else pose[name] = goal[name];
    }
    pivot.rotation.set(pose.pitch, 0, pose.roll);
    demo?.separate(pose.split);
    // Keep the tilted board inside the display as it turns and its layers move apart.
    const length = 6.14 * Math.abs(Math.sin(pose.roll)) + 4.4 * Math.abs(Math.cos(pose.roll));
    const projection = length * Math.abs(Math.cos(pose.pitch)) + (.76 + 2.74 * pose.split) * Math.abs(Math.sin(pose.pitch));
    const span = (demo ? Math.max(5, projection + .5, 8.15 * h / w) : Math.max(6.4, 6.5 * h / w)) / pose.zoom;
    camera.top = span / 2;
    camera.bottom = -camera.top;
    camera.right = w / h * span / 2;
    camera.left = -camera.right;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    if (moving) wake();
  }
  function wake() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  const resize = new ResizeObserver(() => {
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    wake();
  });
  resize.observe(canvas);
  function dispose() {
    resize.disconnect();
    cancelAnimationFrame(frame);
    disposeTree(scene);
    key.shadow.dispose();
    lighting.dispose();
    renderer.dispose();
    if (!renderer.getContext().isContextLost()) renderer.forceContextLoss();
  }
  if (signal.aborted) {
    dispose();
    throw Error();
  }
  signal.addEventListener("abort", dispose, { once: true });
  return {
    view(mode: InspectionView) {
      Object.assign(goal, home);
      if (mode === "top") Object.assign(goal, { pitch: 0, roll: 0 });
      if (mode === "layers") Object.assign(goal, { split: 1, pitch: -1.2, roll: .35 });
      goal.roll += 2 * Math.PI * Math.round((pose.roll - goal.roll) / (2 * Math.PI));
      wake();
    },
    rotate(dx: number, dy: number) {
      goal.roll -= dx * .012;
      goal.pitch = T.MathUtils.clamp(goal.pitch + dy * .01, -Math.PI, 0);
      wake();
    },
    zoom(level: number) {
      goal.zoom = 1.25 ** level;
      wake();
    },
  };
}
