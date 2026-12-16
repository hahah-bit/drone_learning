import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import gsap from "gsap";

// 一片有扭转角和后掠的桨叶，两侧使用同一条翼型曲线。
function bladeGeometry() {
  const vertices: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const chord = .045 + .112 * Math.sin(Math.PI * Math.pow(t, .72)) + .025 * t;
    const sweep = .22 * t ** 3;
    const pitch = .46 - t * .39;
    for (const edge of [-1, 1]) {
      vertices.push(t * 1.56 + .06, edge * chord * Math.sin(pitch), sweep + edge * chord * Math.cos(pitch));
    }
    if (i < 24) {
      const j = 2 * i;
      indices.push(j, j+1, j+2, j+1, j+3, j+2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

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

  const material = (color: number, roughness = .45, metalness = .15) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness });
  const carbon = material(0x1e2228, .41, .52);
  const rubber = material(0x090a0e, .7);
  const silver = material(0xb3bac1, .3, .82);
  const shell = material(0xe7e9e7, .32, .36);
  const seam = material(0x393e45, .45, .7);
  const glass = material(0x132039, .09, .82);
  const lime = material(0xc8f732, .4);
  const indicator = new THREE.MeshBasicMaterial({ color: 0xd3ff39 });
  const blade = material(0x22262d, .42, .32);
  blade.side = THREE.DoubleSide;
  const bladeShape = bladeGeometry();
  const rig = new THREE.Group();
  const top = new THREE.Group();
  const frame = new THREE.Group();
  const base = new THREE.Group();
  const rotors: THREE.Group[] = [];
  scene.add(rig);
  rig.add(top, frame, base);

  function mesh(parent: THREE.Group, shape: THREE.BufferGeometry, finish: THREE.Material, x: number, y: number, z: number) {
    const part = new THREE.Mesh(shape, finish);
    part.position.set(x, y, z);
    parent.add(part);
    return part;
  }
  function block(parent: THREE.Group, finish: THREE.Material, w: number, h: number, d: number,
                 x: number, y: number, z: number, radius = .04) {
    return mesh(parent, new RoundedBoxGeometry(w, h, d, 2, radius), finish, x, y, z);
  }
  function disc(parent: THREE.Group, finish: THREE.Material, radius: number, h: number, x: number, y: number, z: number) {
    return mesh(parent, new THREE.CylinderGeometry(radius, radius, h, 40), finish, x, y, z);
  }

  block(frame, carbon, 1.48, .48, 2.72, 0, .04, 0, .23);
  block(frame, seam, 1.37, .12, 2.58, 0, .29, -.02, .055);
  block(top, shell, 1.49, .49, 2.69, 0, .55, -.06, .22);
  block(top, silver, 1.28, .125, 1.74, 0, .78, -.36, .065);
  block(top, shell, 1.245, .13, 1.69, 0, .795, -.36, .065);
  for (let row = 0; row < 6; row++) {
    block(top, carbon, .68, .014, .045, 0, .865, -.94 + row*.088, .007);
  }
  disc(top, seam, .17, .016, 0, .862, .12);
  disc(top, carbon, .142, .021, 0, .871, .12);
  disc(top, lime, .053, .024, 0, .881, .12);
  for (let i = 0; i < 4; i++) block(top, indicator, .064, .016, .085, -.156 + i*.105, .802, .9);
  block(base, rubber, 1.08, .46, 1.72, 0, -.31, -.25, .18);
  block(base, carbon, .98, .64, .68, 0, -.32, 1.16, .16);
  block(base, seam, .81, .54, .15, 0, -.32, 1.47, .07);
  for (const [finish, radius, z] of [[rubber,.25,1.54], [silver,.214,1.59], [carbon,.198,1.63], [glass,.154,1.675]] as const) {
    disc(base, finish, radius, .09, 0, -.32, z).rotation.x = Math.PI/2;
  }
  for (const side of [-1,1]) {
    block(top, carbon, .07, .19, .6, .738*side, .54, .53);
    for (let i = 0; i < 5; i++) block(top, silver, .078,.145,.021,.737*side,.54,.34+i*.093);
    block(top, lime, .084, .055, .43, .73*side, .58, -.68);
    for (const end of [-1,1]) {
      const pod = new THREE.Group();
      pod.rotation.y = Math.atan2(-end * 1.78, side * 2.24);
      frame.add(pod);
      block(pod, carbon, 2.5, .27, .4, 1.65, .035, 0, .115);
      block(pod, seam, 2.16, .055, .25, 1.71, .17, 0, .025);
      block(pod, shell, 1.54, .13, .39, 1.66, .17, 0, .06);
      block(pod, lime, .085, .28, .41, 2.28, .05, 0, .028);
      disc(pod, carbon, .34, .29, 2.86, .06, 0);
      disc(pod, silver, .279, .1, 2.86, .246, 0);
      disc(pod, rubber, .264, .3, 2.86, .37, 0);
      disc(pod, seam, .28, .19, 2.86, .397, 0);
      disc(pod, lime, .282, .045, 2.86, .31, 0);
      disc(pod, silver, .193, .05, 2.86, .52, 0);
      block(pod, carbon, .26, .64, .25, 2.86, -.31, 0, .092);
      block(pod, rubber, .29, .15, .28, 2.86, -.62, 0, .064);
      block(pod, indicator, .023, .061, .16, 3.001, -.51, 0);
      const rotor = new THREE.Group();
      rotor.position.set(2.86,.64,0);
      pod.add(rotor);
      for (const a of [0,Math.PI]) {
        mesh(rotor, bladeShape, blade, 0, 0, 0).rotation.y = a;
        const tip = block(rotor, lime,.057,.017,.168,1.512 * Math.cos(a), .006,.18 * Math.cos(a),.005);
        tip.rotation.y = -.28;
      }
      disc(rotor, carbon, .164, .168, 0, 0, 0);
      disc(rotor, silver, .092, .061, 0, .087, 0);
      disc(rotor, rubber, .05, .015, 0, .12, 0);
      rotors.push(rotor);
    }
  }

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
    fit();
    if (reduced) render(performance.now());
  });
  resize.observe(canvas);

  function fit() {
    const aspect = canvas.clientWidth / (canvas.clientHeight || 1);
    const span = Math.max(9.6 / aspect, mode === 1 ? 8.1 : mode === 2 ? 8.35 : 6.3);
    camera.top = span/2;
    camera.bottom = -span/2;
    camera.left = -span*aspect/2;
    camera.right = span*aspect/2;
    camera.updateProjectionMatrix();
  }
  function render(t: number) {
    if (!showing) return;
    if (!reduced) frameId = requestAnimationFrame(render);
    if (!canvas.clientWidth || (!reduced && t - lastTime < 1000/45)) return;
    const dt = Math.min(.06,(t-lastTime)/1000);
    lastTime = t;
    const animate = !reduced && mode !== 1;
    rig.rotation.set(pose.pitch + aim.y, pose.yaw + aim.x, pose.roll, "XYZ");
    rig.position.y = pose.lift + (animate ? Math.sin(t*.0017)*.069 : 0) - .07;
    top.position.y = pose.split;
    base.position.y = -pose.split*.75;
    if (animate) rotorAngle += dt * (mode === 2 ? .4 : 1.7);
    rotors.forEach((rotor, i) => {
      rotor.position.y = .64 + pose.split*.69;
      rotor.rotation.y = (.35 + i*.97) + (i === 1 || i === 2 ? -rotorAngle : rotorAngle);
    });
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
      fit();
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
      scene.traverse(node => {
        if (node instanceof THREE.Mesh) {
          node.geometry.dispose();
          node.material.dispose();
        }
      });
      lighting.dispose();
      renderer.dispose();
    }
  };
}
