import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { disposeTree, loadGlb } from "@drone/ui/model-assets";
import { createBoard } from "@drone/ui/hardware-boards";
import { bodies, layout, type Body, type Solid, type AssemblyLine } from "./assemblyModel";

type Record3D = { body: Body; solid: Solid; offset?: T.Vector3 };
type Model = { cancel: AbortController; object?: T.Group; message?: string };
const lime = new T.Color(0xb7ed51);
const material = () => new T.MeshStandardMaterial({ roughness: .44, metalness: .17 });
const geometries = {
  round: () => new RoundedBoxGeometry(1, 1, 1, 1, .09),
  box: () => new T.BoxGeometry(1, 1, 1),
  cylinder: () => new T.CylinderGeometry(.5, .5, 1, 32),
};
type Batch = { mesh: T.InstancedMesh; records: Record3D[] };
type Motion = { node: T.Object3D; start: T.Vector3; delta: T.Vector3 };
type External = { body: Body; object: T.Group; motion: Motion[] };
const corners = new T.Box3(new T.Vector3(-.5, -.5, -.5), new T.Vector3(.5, .5, .5));
function label(body: Body) {
  const { line, index } = body.module;
  const c = body.component;
  return c ? c.ref + " · " + c.name : line.item.name + (line.quantity > 1 ? " · " + (index + 1) : "");
}

function assetKey({ item }: AssemblyLine) {
  if (item.design?.components.length) return "";
  if (item.visual === "glb") return item.asset_id || "";
  if (item.visual === "esp32" || item.visual === "pico" || item.visual === "uno") return item.visual;
  return "";
}

function normalize(asset: T.Group) {
  const bounds = new T.Box3().setFromObject(asset);
  const size = bounds.getSize(new T.Vector3());
  asset.position.sub(bounds.getCenter(new T.Vector3()));
  const wrapper = new T.Group();
  wrapper.scale.set(1 / (size.x || 1), 1 / (size.y || 1), 1 / (size.z || 1));
  wrapper.add(asset);
  return wrapper;
}

function partOffset({ module: { line, h, d }, start }: Body, solid: Solid) {
  const kind = line.item.design!.kind;
  const y = solid.transform.elements[13], z = solid.transform.elements[14];
  if (kind === "camera") {
    const shift = z < 0 ? -.45 : z < .2 ? 0 : z < .35 ? .19 : z < .45 ? .35 : .55;
    return new T.Vector3(0, 0, d * shift).applyQuaternion(new T.Quaternion().setFromRotationMatrix(start));
  }
  if (kind === "motor") {
    const shift = y < -.3 ? -.5 : y < -.2 ? -.25 : y < .24 ? 0 : y < .33 ? .3 : .6;
    return new T.Vector3(0, h * shift, 0);
  }
  if (kind === "component") return new T.Vector3(0, y * h, 0);
}

function assetMotion(asset: T.Group, internal: boolean) {
  const motion: Motion[] = [];
  if (internal) {
    // The board template's first child is its fixed substrate.
    for (const node of asset.children[0].children.slice(1)) {
      motion.push({ node, start: node.position.clone(), delta: new T.Vector3(0, .45 / asset.scale.y, 0) });
    }
  } else {
    asset.updateMatrixWorld();
    asset.traverse(node => {
      if (!(node instanceof T.Mesh) || !node.parent) return;
      const center = new T.Box3().setFromObject(node).getCenter(new T.Vector3());
      const local = node.parent.worldToLocal(center.multiplyScalar(.7));
      const delta = local.sub(node.parent.worldToLocal(new T.Vector3()));
      motion.push({ node, start: node.position.clone(), delta });
    });
  }
  return motion;
}

export function mountAssembly(canvas: HTMLCanvasElement, backdrop: HTMLCanvasElement, marker: HTMLSpanElement,
  signal: AbortSignal, notice: (message: string) => void, fallback: boolean) {
  const ctx = backdrop.getContext("2d", { willReadFrequently: fallback })!;
  const renderer = fallback ? null : new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  const scale = Math.min(devicePixelRatio || 1, 2);
  if (renderer) {
    renderer.setPixelRatio(scale);
    renderer.toneMapping = T.NeutralToneMapping;
  }
  const scene = new T.Scene();
  const pivot = new T.Group();
  const objects = new T.Group();
  const key = new T.DirectionalLight(0xfffbf4, 2.4);
  const fill = new T.DirectionalLight(0xd6e7ff, 1.68);
  key.position.set(-5, 9, 6);
  fill.position.set(4, 6, -5);
  scene.add(pivot, key, fill, new T.HemisphereLight(0xf2faff, 0xc9cbcf, 1.91));
  pivot.add(objects);
  const camera = new T.OrthographicCamera(-100, 100, 100, -100, .01, 200);

  const ray = new T.Raycaster();
  const cache = new Map<string, Model>();
  const batches: Batch[] = [];
  const external: External[] = [];
  let parts: Body[] = [];
  let active: string | null = null, ref: string | undefined, over: Body | undefined;
  let lastKey = "", frame = 0, lastTime = 0;
  const home = { pitch: .74, yaw: .22, zoom: 1 };
  const to = { ...home, split: 0 }, pose = { ...to, yaw: home.yaw - .12 };
  const properties = Object.keys(pose) as (keyof typeof pose)[];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const tmp = new T.Matrix4(), v = new T.Vector3(), point = new T.Vector3();
  const bounds = new T.Box3(), box = new T.Box3(), shade = new T.Color();

  function wake() {
    if (!signal.aborted && !frame) frame = requestAnimationFrame(draw);
  }
  function clear() {
    for (const { object } of external) {
      object.removeFromParent();
      object.traverse(n => { if (n instanceof T.InstancedMesh) n.dispose(); });
    }
    // Cloned assets share textures and geometries with their templates.
    external.length = batches.length = 0;
    disposeTree(objects);
    objects.clear();
  }
  function disposeAsset(record: Model) {
    record.cancel.abort();
    if (record.object) disposeTree(record.object);
  }

  // The full procedural assembly uses at most three draw calls. Each instance
  // keeps a link to its original BOM line and to the optional component ref.
  function rebuild() {
    clear();
    const dense = parts.length > 250;
    const byShape = new Map<Solid["shape"], Record3D[]>();
    for (const body of parts) {
      const asset = cache.get(assetKey(body.module.line))?.object;
      if (asset) {
        const object = new T.Group();
        const copy = asset.clone(true);
        const design = body.module.line.item.design!;
        // Preserve the aspect of assets whose dimensions were not specified.
        const factor = design.width_mm ? design.width_mm * copy.scale.x :
          design.length_mm ? design.length_mm * copy.scale.z : body.module.w * copy.scale.x;
        body.size.set(design.width_mm || factor / copy.scale.x, design.height_mm || factor / copy.scale.y,
          design.length_mm || factor / copy.scale.z);
        const motion = assetMotion(copy, body.module.line.item.visual !== "glb");
        object.add(copy);
        object.matrixAutoUpdate = false;
        external.push({ object, body, motion });
        objects.add(object);
        continue;
      }
      // Retain every package and its silhouette on large stacks of boards.
      // Tiny cosmetic details such as individual chip leads are subpixel here.
      const shapes = dense && body.component ? body.shapes.slice(0, 3) : body.shapes;
      for (const solid of shapes) {
        if (!byShape.has(solid.shape)) byShape.set(solid.shape, []);
        byShape.get(solid.shape)!.push({ body, solid, offset: partOffset(body, solid) });
      }
    }
    for (const [shape, records] of byShape) {
      const geometry = dense && shape === "round" ? geometries.box() : geometries[shape]();
      const mesh = new T.InstancedMesh(geometry, material(), records.length);
      mesh.frustumCulled = false;
      batches.push({ mesh, records });
      objects.add(mesh);
    }
    const message = Array.from(cache.values()).find(m => m.message)?.message;
    const mode = external.length ? batches.length ? "硬件模型与参数示意" : "硬件模型" : "参数示意";
    notice(fallback ? "简化视图 · 未启用 WebGL" : message || mode);
    wake();
  }
  function update(lines: AssemblyLine[]) {
    const signature = JSON.stringify(lines.map(({ item, ...line }) =>
      [line, item.id, item.name, item.visual, item.asset_id, item.design]));
    if (signature === lastKey) return;
    lastKey = signature;
    parts = layout(lines).flatMap(bodies);
    over = undefined;
    const wanted = new Set(lines.map(assetKey).filter(Boolean));
    for (const [id, entry] of cache) {
      if (!wanted.has(id)) { disposeAsset(entry); cache.delete(id); }
    }
    if (renderer) for (const id of wanted) {
      if (cache.has(id)) continue;
      const entry: Model = { cancel: new AbortController() };
      cache.set(id, entry);
      if (id === "esp32" || id === "pico" || id === "uno") {
        entry.object = normalize(createBoard(id).object);
      } else {
        entry.message = "正在载入 GLB，暂用参数示意";
        const token = entry.cancel.signal;
        loadGlb("/api/v1/admin/assets/" + encodeURIComponent(id), token).then(({ root }) => {
          if (token.aborted) { disposeTree(root); return; }
          entry.object = normalize(root);
          entry.message = "";
          rebuild();
        }).catch(() => {
          if (token.aborted) return;
          entry.message = "GLB 载入失败，已显示参数示意";
          rebuild();
        });
      }
    }
    rebuild();
  }
  function selected(b: Body) {
    return b.module.line.item.id === active && (!ref || b.component?.ref === ref);
  }
  function position(b: Body, out: T.Matrix4) {
    v.setFromMatrixPosition(b.start).addScaledVector(b.delta, pose.split);
    return out.copy(b.start).setPosition(v).scale(b.size);
  }

  function draw(time: number) {
    frame = 0;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (signal.aborted || !w || !h) return;
    const blend = reduced.matches ? 1 : 1 - Math.exp(-Math.min(40, time - lastTime) / 80);
    lastTime = time;
    for (const k of properties) {
      pose[k] += (to[k] - pose[k]) * blend;
      if (Math.abs(pose[k] - to[k]) < .0005) pose[k] = to[k];
      else wake();
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w, h);
    marker.hidden = true;
    if (!parts.length) { renderer?.clear(); return; }
    pivot.rotation.set(pose.pitch, pose.yaw, 0);
    pivot.updateMatrix();
    bounds.makeEmpty();
    // Fit the actual projected silhouettes, including components outside a board
    // and arbitrary offsets. Intentional zoom is applied after this fit.
    for (const b of parts) {
      position(b, tmp).premultiply(pivot.matrix);
      box.copy(corners);
      const kind = b.module.line.item.design!.kind;
      if (cache.get(assetKey(b.module.line))?.object) box.expandByScalar(.45 * pose.split);
      else if (kind === "camera") { box.min.z -= .45 * pose.split; box.max.z += .55 * pose.split; }
      else if (kind === "motor" || kind === "component") {
        box.min.y -= .5 * pose.split;
        box.max.y += .6 * pose.split;
      }
      bounds.union(box.applyMatrix4(tmp));
    }
    const center = bounds.getCenter(point);
    const units = Math.max(.00001, (bounds.max.x - bounds.min.x) / (w * .86),
      (bounds.max.y - bounds.min.y) / (h * .78)) / pose.zoom;
    camera.left = center.x - w*units/2;
    camera.right = center.x + w*units/2;
    camera.bottom = center.y - (h/2+5)*units;
    camera.top = center.y + (h/2-5)*units;
    camera.position.z = bounds.max.z + 1;
    camera.far = bounds.max.z - bounds.min.z + 2;
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    function project(b: Body) {
      return v.setFromMatrixPosition(b.start).addScaledVector(b.delta, pose.split)
        .applyMatrix4(pivot.matrix).project(camera);
    }
    for (const b of parts) {
      if (b.component) continue;
      const p = project(b);
      const radius = Math.max(b.size.x, b.size.z) / units * .8;
      ctx.save();
      ctx.translate((1+p.x)*w/2, (1-p.y)*h/2 + b.size.y / units * .38 + radius * .2);
      ctx.scale(radius, radius * .52);
      const gradient = ctx.createRadialGradient(0, 0, .06, 0, 0, 1);
      gradient.addColorStop(0, selected(b) ? "#47721363" : "#16262946");
      gradient.addColorStop(1, "#23343c00");
      ctx.fillStyle = gradient;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
    for (const { mesh, records } of batches) {
      records.forEach(({ body, solid, offset }, i) => {
        position(body, tmp).multiply(solid.transform);
        if (offset) tmp.setPosition(v.setFromMatrixPosition(tmp).addScaledVector(offset, pose.split));
        mesh.setMatrixAt(i, tmp);
        const tint = over === body || (ref && selected(body)) ? .52 : selected(body) ? .075 : 0;
        mesh.setColorAt(i, shade.copy(solid.color).lerp(lime, tint));
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
      mesh.boundingSphere = null;
    }
    for (const { body, object, motion } of external) {
      for (const { node, start, delta } of motion) node.position.copy(start).addScaledVector(delta, pose.split);
      position(body, object.matrix);
      object.matrixWorldNeedsUpdate = true;
    }
    if (renderer) renderer.render(scene, camera);
    else {
      scene.updateMatrixWorld();
      software(ctx, batches, camera);
    }
    const marked = over || parts.find(selected);
    if (!marked) return;
    const p = project(marked);
    if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1) return;
    const name = label(marked);
    if (marker.textContent !== name) marker.textContent = name;
    marker.hidden = false;
    const gap = Math.min(h * .33, Math.max(12, marked.size.length()/units * .34));
    const px = (1+p.x)*w/2, py = (1-p.y)*h/2;
    marker.style.left = T.MathUtils.clamp(px, marker.offsetWidth/2+4, w-marker.offsetWidth/2-4) + "px";
    marker.style.top = (py-gap > 32 ? py-gap : py+gap+26) + "px";
  }

  function pick(x: number, y: number) {
    ray.setFromCamera(new T.Vector2(2*x-1, 1-2*y), camera);
    const hit = ray.intersectObject(objects, true)[0];
    if (!hit) return;
    const batch = batches.find(b => b.mesh === hit.object);
    if (batch && hit.instanceId != null) return batch.records[hit.instanceId].body;
    return external.find(e => e.object.getObjectById(hit.object.id))?.body;
  }
  const observer = new ResizeObserver(() => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    renderer?.setSize(w, h, false);
    backdrop.width = Math.round(w * scale);
    backdrop.height = Math.round(h * scale);
    wake();
  });
  observer.observe(canvas);
  signal.addEventListener("abort", () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    clear();
    cache.forEach(disposeAsset);
    renderer?.dispose();
    if (renderer && !renderer.getContext().isContextLost()) renderer.forceContextLoss();
  }, { once: true });

  return {
    update,
    select(id: string | null, component?: string) {
      active = id;
      ref = component;
      wake();
    },
    explode(enabled: boolean) {
      to.split = enabled ? 1 : 0;
      wake();
    },
    pick,
    hover(x?: number, y?: number) {
      const body = x != null && y != null ? pick(x, y) : undefined;
      if (over !== body) { over = body; wake(); }
      canvas.style.cursor = body ? "pointer" : "grab";
    },
    rotate(x: number, y: number) {
      to.yaw += x;
      to.pitch = T.MathUtils.clamp(to.pitch + y, -Math.PI / 2, Math.PI / 2);
      wake();
    },
    zoom(by: number) {
      const before = to.zoom;
      to.zoom = T.MathUtils.clamp(to.zoom * by, .5, 5);
      wake();
      return before !== to.zoom;
    },
    home(top = false) {
      Object.assign(to, home, top ? { pitch: Math.PI / 2, yaw: 0 } : {});
      pose.yaw = to.yaw + Math.atan2(Math.sin(pose.yaw - to.yaw), Math.cos(pose.yaw - to.yaw));
      wake();
    },
  };
}

// Depth-test the same triangles when WebGL is unavailable. Painter sorting hides
// packages near the back of a PCB behind its broad top face.
function software(ctx: CanvasRenderingContext2D, batches: Batch[], camera: T.Camera) {
  const w = ctx.canvas.width, h = ctx.canvas.height;
  if (!w || !h) return;
  const image = ctx.getImageData(0, 0, w, h);
  const depth = new Float32Array(w*h).fill(Infinity);
  const screen = new T.Matrix4().makeScale(w/2, -h/2, 1).setPosition(w/2, h/2, 0)
    .multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
  const m = new T.Matrix4(), color = new T.Color(), shade = new T.Color();
  const normals = new T.Matrix3(), n = new T.Vector3(), light = new T.Vector3(-.5, .85, .72).normalize();
  for (const { mesh } of batches) {
    const { index, attributes: { position, normal } } = mesh.geometry;
    const points = Array.from({ length: position.count }, () => new T.Vector3());
    for (let i = 0; i < mesh.count; ++i) {
      mesh.getMatrixAt(i, m);
      m.premultiply(mesh.matrixWorld);
      normals.getNormalMatrix(m);
      m.premultiply(screen);
      mesh.getColorAt(i, color);
      for (let p = 0; p < points.length; p++) points[p].fromBufferAttribute(position, p).applyMatrix4(m);
      for (let j = 0; j < (index?.count ?? points.length); j += 3) {
        const first = index ? index.getX(j) : j;
        const a = points[first], b = points[index ? index.getX(j+1) : j+1], c = points[index ? index.getX(j+2) : j+2];
        const det = (b.y-c.y)*(a.x-c.x) + (c.x-b.x)*(a.y-c.y);
        if (det >= 0) continue;
        const left = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x)));
        const top = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y)));
        const right = Math.min(w, Math.ceil(Math.max(a.x, b.x, c.x)));
        const bottom = Math.min(h, Math.ceil(Math.max(a.y, b.y, c.y)));
        n.fromBufferAttribute(normal, first).applyNormalMatrix(normals);
        const rgb = shade.copy(color).multiplyScalar(.55 + .67 * Math.max(0, n.dot(light))).getHex();
        for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
          const dx = x+.5-c.x, dy = y+.5-c.y;
          const u = ((b.y-c.y)*dx + (c.x-b.x)*dy) / det;
          const v = ((c.y-a.y)*dx + (a.x-c.x)*dy) / det;
          if (u < 0 || v < 0 || u+v > 1) continue;
          const p = y*w+x, z = u*a.z + v*b.z + (1-u-v)*c.z;
          if (z > depth[p]) continue;
          depth[p] = z;
          image.data[4*p] = rgb >> 16;
          image.data[4*p+1] = (rgb >> 8) & 255;
          image.data[4*p+2] = rgb & 255;
          image.data[4*p+3] = 255;
        }
      }
    }
  }
  ctx.putImageData(image, 0, 0);
}
