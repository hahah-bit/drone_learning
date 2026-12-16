import * as T from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { pcbStudy } from "./pcbStudy";
import { disposeTree, loadGlb } from "@drone/ui/model-assets";

export type InspectionView = "front" | "top" | "layers";

export async function inspectModel(canvas: HTMLCanvasElement, source: string, signal: AbortSignal) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const demo = source === "pcb" ? pcbStudy() : null;
  const asset = demo ? null : await loadGlb(source, signal);
  if (asset) {
    asset.root.scale.setScalar(6 / asset.diameter);
    asset.root.rotation.x = Math.PI / 2;
  }
  const subject = demo?.board ?? asset!.root;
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
