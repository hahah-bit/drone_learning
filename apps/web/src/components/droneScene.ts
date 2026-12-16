import * as THREE from "three";
import { createQuadcopter } from "@drone/ui/quadcopter";
import { disposeTree } from "@drone/ui/model-assets";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import gsap from "gsap";

export function mountDrone(canvas: HTMLCanvasElement, reduced: boolean) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-5, 5, 4, -4, .1, 60);
  camera.position.set(0, 0, 20);
  const studio = new RoomEnvironment();
  const generator = new THREE.PMREMGenerator(renderer);
  const lighting = generator.fromScene(studio, .035);
  scene.environment = lighting.texture;
  scene.environmentIntensity = .87;
  generator.dispose();
  studio.dispose();
  const key = new THREE.DirectionalLight(0xffffff, 2.25);
  key.position.set(-4, 8, 5);
  const rim = new THREE.DirectionalLight(0xe7efff, 1.8);
  rim.position.set(4, 3, -8);
  scene.add(key, rim);

  const { object: rig, parts, offsets, spin, fit: bounds } = createQuadcopter(0xc8f732);
  scene.add(rig);

  let showing = true;
  let frameId = 0;
  let lastTime = 0;
  let mode = 0;
  let rotorAngle = 0;
  const pose = { pitch: .54, yaw: -.49, split: 0, lift: 0, roll: -.08 };
  const aim = { x: 0, y: 0 };
  const resize = new ResizeObserver(() => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    if (reduced) render(performance.now());
  });
  resize.observe(canvas);

  function fit() {
    const aspect = canvas.clientWidth / (canvas.clientHeight || 1);
    const view = bounds(rig.rotation.y, rig.rotation.x, pose.split / 1.73);
    const span = Math.max(Math.max(9.6, view.width + .36) / aspect, view.height + .72, 6.3);
    camera.top = span/2;
    camera.bottom = -span/2;
    camera.left = -span*aspect/2;
    camera.right = span*aspect/2;
    camera.updateProjectionMatrix();
    return view.center;
  }
  function render(t: number) {
    if (!showing) return;
    if (!reduced) frameId = requestAnimationFrame(render);
    if (!canvas.clientWidth || (!reduced && t - lastTime < 1000/45)) return;
    const dt = Math.min(.06,(t-lastTime)/1000);
    lastTime = t;
    const animate = !reduced && mode !== 1;
    rig.rotation.set(pose.pitch + aim.y, pose.yaw + aim.x, pose.roll, "XYZ");
    rig.position.y = pose.lift + (animate ? Math.sin(t*.0017)*.069 : 0) - fit();
    parts.forEach((part, i) => part.position.copy(offsets[i]).multiplyScalar(pose.split / 1.73));
    if (animate) rotorAngle += dt * (mode === 2 ? .4 : 1.7);
    spin(rotorAngle);
    renderer.render(scene, camera);
  }
  if (!reduced) gsap.from(pose, { yaw: -2.2, roll: .26, pitch: 1.1, split: 1.7, lift: 1.8, duration: 1.65, ease: "power3.out" });
  const visibility = new IntersectionObserver(([entry]) => {
    if (showing === entry.isIntersecting) return;
    showing = entry.isIntersecting;
    if (showing) frameId = requestAnimationFrame(render);
    else cancelAnimationFrame(frameId);
  });
  visibility.observe(canvas);
  frameId = requestAnimationFrame(render);
  const pointer = (event: PointerEvent) => {
    if (reduced || mode === 1 || event.pointerType !== "mouse") return;
    const bounds = canvas.getBoundingClientRect();
    gsap.to(aim, { x: ((event.clientX - bounds.left) / bounds.width - .5) * .88,
      y: ((event.clientY - bounds.top) / bounds.height - .5) * .38, duration: .54, overwrite: true });
  };
  const reset = () => gsap.to(aim, { x: 0, y: 0, duration: reduced ? 0 : .65, overwrite: true });
  canvas.addEventListener("pointermove", pointer);
  canvas.addEventListener("pointerleave", reset);
  return {
    view(index: number) {
      mode = index;
      reset();
      const views = [[.54,-.49,0,-.08],[Math.PI/2,0,0,0],[.45,-.66,1.73,0]];
      const [pitch, yaw, split, roll] = views[index];
      const target = { pitch, yaw, split, roll, lift: 0 };
      if (reduced) {
        Object.assign(pose, target);
        render(performance.now());
      } else {
        gsap.to(pose, { ...target, overwrite: true, duration: .85, ease: "power3.inOut" });
      }
    },
    dispose() {
      cancelAnimationFrame(frameId);
      gsap.killTweensOf([pose, aim]);
      resize.disconnect();
      visibility.disconnect();
      canvas.removeEventListener("pointermove", pointer);
      canvas.removeEventListener("pointerleave", reset);
      disposeTree(scene);
      lighting.dispose();
      renderer.dispose();
    }
  };
}
