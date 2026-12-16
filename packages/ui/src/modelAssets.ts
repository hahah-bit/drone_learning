import * as T from "three";

export function disposeTree(root: T.Object3D) {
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

export async function loadGlb(src: string, signal: AbortSignal) {
  const url = new URL(src, location.origin);
  if (url.origin !== location.origin || !/^\/api\/v1\/(public|admin)\/assets\/[\da-f-]{36}$/i.test(url.pathname)) throw Error();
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
  return { root, diameter };
}
