import * as T from "three";
import type { HardwareData } from "./index";
import { createBoard } from "./hardwareBoards";
import { createQuadcopter } from "./quadcopter";
import { disposeTree, loadGlb } from "./modelAssets";

type Pin = { x: number; y: number };
type Anchor = { parent: T.Object3D; point: T.Vector3 };
type Motion = { node: T.Object3D; start: T.Vector3; offset: T.Vector3 };
const clamp = T.MathUtils.clamp;

export async function mountBoard(canvas: HTMLCanvasElement, visual: Exclude<HardwareData["visual"], "image">,
  url: string, signal: AbortSignal, project: (pins: Pin[]) => void) {
  const quad = visual === "quadcopter" ? createQuadcopter() : null;
  const assembly = visual === "glb" ? null : visual === "quadcopter" ? quad : createBoard(visual);
  const asset = assembly ? null : await loadGlb(url, signal);
  const root = assembly?.object ?? asset!.root;
  if (asset) root.scale.setScalar(10 / asset.diameter);
  if (signal.aborted) { disposeTree(root); throw Error(); }

  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = T.NeutralToneMapping;
  const scene = new T.Scene();
  const pivot = new T.Group();
  const camera = new T.OrthographicCamera(-6, 6, 6, -6, .1, 80);
  camera.position.z = 30;
  camera.updateMatrixWorld();
  const key = new T.DirectionalLight(0xfffbf3, 2.2);
  const rim = new T.DirectionalLight(0xe5f8ff, 1.65);
  key.position.set(-5, 8, 6);
  rim.position.set(6, 3, -6);
  scene.add(pivot, key, rim, new T.HemisphereLight(0xf8feff, 0xc4cec9, 1.92));
  pivot.add(root);
  root.updateMatrixWorld(true);
  const ray = new T.Raycaster();
  const motion: Motion[] = [];
  let anchors: Anchor[] = [];
  if (assembly) {
    const heights = [1.5, 1.05, visual === "pico" ? 1.12 : 1.88, 2.2, 1.28, visual === "uno" ? 1.4 : -1.32];
    assembly.parts.forEach((node, index) => {
      anchors.push({ parent: node, point: assembly.anchors[index] });
      const offset = quad?.offsets[index] ?? new T.Vector3(0, heights[index], 0);
      motion.push({ node, start: node.position.clone(), offset });
    });
  } else {
    // Separate independent GLB meshes away from the centre, respecting each parent's transform.
    root.traverse(node => {
      if (!(node instanceof T.Mesh) || !node.parent) return;
      const centre = new T.Box3().setFromObject(node).getCenter(new T.Vector3());
      const offset = node.parent.worldToLocal(centre.multiplyScalar(.65))
        .sub(node.parent.worldToLocal(new T.Vector3()));
      motion.push({ node, start: node.position.clone(), offset });
    });
  }
  // Map the editor's square, front-facing image plane to an actual surface on the GLB.
  // Anchors stay in the picked mesh's coordinate system when the user rotates or separates it.
  function place(pins: Pin[]) {
    if (assembly) return;
    const neutral = new T.Group();
    neutral.add(root);
    for (const { node, start } of motion) node.position.copy(start);
    neutral.updateMatrixWorld(true);
    anchors = pins.map(pin => {
      const point = new T.Vector3((pin.x - 50) * .112, (50 - pin.y) * .112, 0);
      ray.set(new T.Vector3(point.x, point.y, 30), new T.Vector3(0, 0, -1));
      const hit = ray.intersectObject(root, true)[0];
      const parent = hit?.object ?? root;
      return { parent, point: parent.worldToLocal(hit?.point ?? point) };
    });
    pivot.add(root);
    wake();
  }

  const home = { turn: quad ? .4 : assembly ? .54 : 0, pitch: quad ? .51 : assembly ? .73 : 0, split: 0, zoom: 1 };
  const target = { ...home };
  const pose = { ...home, turn: home.turn - (assembly ? .17 : 0) };
  const keys = Object.keys(pose) as (keyof typeof pose)[];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0, last = 0;
  let spinning = false, angle = 0;
  let stationary = false;
  let selected = -1;
  const lift = motion.map(() => 0);
  let highlight = -1;
  let previous: Array<() => void> = [];
  const vector = new T.Vector3();
  function wake() {
    if (!frame && !signal.aborted) frame = requestAnimationFrame(paint);
  }
  function paint(now: number) {
    frame = 0;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h || signal.aborted) return;
    const elapsed = Math.min(40, now - last);
    const blend = reduced.matches ? 1 : 1 - Math.exp(-elapsed / 78);
    last = now;
    let moving = false;
    for (const k of keys) {
      pose[k] += (target[k] - pose[k]) * blend;
      if (Math.abs(target[k] - pose[k]) < .0005) pose[k] = target[k];
      else moving = true;
    }
    pivot.rotation.set(pose.pitch, pose.turn, 0);
    if (spinning && quad) {
      angle = (angle + elapsed * .0022) % (2 * Math.PI);
      quad.spin(angle);
    }
    motion.forEach(({ node, start, offset }, i) => {
      // Keep the propeller above its hub while the selected motor lifts out of the arm.
      const lifted = selected === i || (quad && i === 0 && selected === 2);
      const to = assembly && lifted ? (quad ? .19 : .36) : 0;
      lift[i] += (to - lift[i]) * blend;
      if (Math.abs(lift[i] - to) > .001) moving = true;
      else lift[i] = to;
      node.position.copy(start).addScaledVector(offset, pose.split);
      node.position.y += Math.sign(offset.y) * lift[i] * (1 - pose.split);
    });
    quad?.guides(pose.split);
    // Fit the projected silhouette at any rotation before applying intentional user zoom.
    const wide = visual === "uno";
    const a = Math.abs(Math.sin(pose.turn)), b = Math.abs(Math.cos(pose.turn));
    const width = wide ? 7.45 : 4.38;
    const xRange = 10.55 * b + width * a;
    const yRange = (10.55 * a + width * b) * Math.abs(Math.sin(pose.pitch))
      + ((wide ? 3.4 : 2.25) + 3.3 * pose.split) * Math.abs(Math.cos(pose.pitch));
    const quadView = quad?.fit(pose.turn, pose.pitch, pose.split);
    const units = quadView ? Math.max(quadView.width / w, quadView.height / h)
      : assembly ? Math.max((xRange + .62) / w, (yRange + .65) / h)
      : (11.2 + pose.split * 6) / Math.min(w, h);
    camera.right = units * w / 2 / pose.zoom;
    camera.left = -camera.right;
    camera.top = (quadView?.center ?? 0) + units * h / 2 / pose.zoom;
    camera.bottom = (quadView?.center ?? 0) - units * h / 2 / pose.zoom;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    if (!spinning || moving || !stationary) project(anchors.map(({ parent, point }) => {
      vector.copy(point).applyMatrix4(parent.matrixWorld).project(camera);
      return { x: (1 + vector.x) * w / 2, y: (1 - vector.y) * h / 2 };
    }));
    stationary = !moving;
    if (moving || spinning) wake();
  }
  const resize = new ResizeObserver(() => {
    stationary = false;
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    wake();
  });
  resize.observe(canvas);
  signal.addEventListener("abort", () => {
    resize.disconnect();
    cancelAnimationFrame(frame);
    disposeTree(scene);
    renderer.dispose();
    if (!renderer.getContext().isContextLost()) renderer.forceContextLoss();
  }, { once: true });
  return {
    canSplit: !!assembly || motion.length > 1,
    place,
    spin(on: boolean) {
      spinning = on && !!quad;
      wake();
    },
    rotate(x: number, y: number) {
      stationary = false;
      target.turn += x;
      target.pitch = clamp(target.pitch + y, -Math.PI, Math.PI);
      wake();
    },
    zoom(by: number) {
      stationary = false;
      target.zoom = clamp(target.zoom * by, .54, 2.55);
      wake();
    },
    split(open: boolean) {
      stationary = false;
      target.split = open ? 1 : 0;
      if (!assembly && open) { target.turn = .45; target.pitch = .32; }
      wake();
    },
    reset() {
      spinning = false;
      angle = 0;
      quad?.spin(0);
      Object.assign(target, home);
      pose.turn = home.turn + (pose.turn - home.turn) % (2 * Math.PI);
      if (Math.abs(pose.turn - home.turn) > Math.PI) pose.turn -= Math.sign(pose.turn - home.turn) * Math.PI * 2;
      wake();
    },
    highlight(index: number) {
      if (index === highlight) return;
      highlight = index;
      previous.forEach(restore => restore());
      previous = [];
      const seen = new Set<T.Material>();
      anchors[index]?.parent.traverse(obj => {
        if (!(obj instanceof T.Mesh)) return;
        for (const material of [obj.material].flat()) {
          if (!material.emissive || seen.has(material)) continue;
          seen.add(material);
          const before = material.emissive.clone();
          previous.push(() => material.emissive.copy(before));
          material.emissive.setHex(0x009f92);
        }
      });
      wake();
    },
    pick(x: number, y: number) {
      ray.setFromCamera(new T.Vector2(x * 2 - 1, 1 - y * 2), camera);
      const hit = ray.intersectObject(root, true)[0];
      if (!hit) return -1;
      let nearest = -1, distance = Infinity;
      anchors.forEach(({ parent, point }, i) => {
        if (parent !== hit.object && !parent.getObjectById(hit.object.id)) return;
        const d = vector.copy(point).applyMatrix4(parent.matrixWorld).distanceToSquared(hit.point);
        if (d < distance) { nearest = i; distance = d; }
      });
      return nearest;
    },
    select(index: number) {
      stationary = false;
      selected = index;
      if (index >= 0) {
        target.zoom = Math.min(1, target.zoom);
        // A part chosen from the text should also be visible after inspecting the underside.
        if (assembly && Math.sin(target.pitch) < .25) target.pitch = home.pitch;
      }
      wake();
    },
  };
}
