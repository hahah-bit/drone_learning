import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

// The six independent assemblies are shared by the shelf animation and the parts inspector.
// Geometry is illustrative. The nose faces +Z, and +Y is up.
const armX = 2.34, armZ = 1.86, hubY = .75;
const sides = [-1, 1];
const v = (x: number, y: number, z: number) => new T.Vector3(x, y, z);

// Keep a twisted surface over the blade span. The last two strips form the coloured tip.
function bladeGeometry() {
  const vertices: number[] = [], indices: number[] = [];
  for (let i = 0; i <= 32; i++) {
    const t = i / 32;
    const width = .054 + .133 * Math.sin(Math.PI * Math.pow(t, .72)) + .018 * t;
    const sweep = .235 * t ** 3;
    const pitch = .47 - t * .39;
    for (const edge of sides) {
      vertices.push(t * 1.56 + .06, edge * width * Math.sin(pitch), sweep + edge * width * Math.cos(pitch));
    }
    if (i < 32) {
      const j = 2 * i;
      indices.push(j, j+1, j+2, j+1, j+3, j+2);
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute("position", new T.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.addGroup(0, 29 * 6, 0);
  geometry.addGroup(29 * 6, 2 * 6, 1);
  geometry.addGroup(31 * 6, 6, 0);
  return geometry;
}

export function createQuadcopter(accent = 0x17d5ad) {
  const object = new T.Group();
  const parts = Array.from({ length: 6 }, () => new T.Group());
  object.add(...parts);
  const [props, frame, motors, battery, shell, camera] = parts;
  const offsets = [v(0,1.87,0), v(0,-.24,0), v(0,.77,0), v(0,1.8,-1.16), v(0,1,.37), v(0,-1.24,.56)];
  const anchors = [
    v(-armX, hubY+.123, -armZ), v(-1.44,.239,-1.145), v(-armX,.46,armZ+.294),
    v(0,.859,-.92), v(.36,.784,.91), v(0,-.38,1.972),
  ];
  const rotors: T.Group[] = [];
  const guidesGeometry = new T.BufferGeometry().setFromPoints(
    sides.flatMap(s => sides.flatMap(e => [v(s*armX,0,e*armZ), v(s*armX,1,e*armZ)])));
  const axes = new T.LineSegments(guidesGeometry, new T.LineDashedMaterial({
    color: 0x038982, dashSize: .031, gapSize: .024, transparent: true, opacity: .55, depthWrite: false,
  }));
  axes.computeLineDistances();
  axes.visible = false;
  axes.raycast = () => {};
  object.add(axes);
  function guides(split: number) {
    axes.visible = split > .08;
    axes.position.y = .16 + frame.position.y;
    axes.scale.y = hubY + props.position.y - axes.position.y;
  }
  const shapes = new Map<string,T.BufferGeometry>();
  const paints = new Map<T.Object3D, Map<number, T.MeshStandardMaterial>>();
  const carbon = 0x242932, dark = 0x10151d, edge = 0x48515c, pearl = 0xe4ecee, alloy = 0xa3b1ba;
  // Give each part its own finishes so selecting the arms never lights up the propellers.
  function finish(group: T.Object3D, color: number) {
    let part = group;
    while (part.parent && part.parent !== object) part = part.parent;
    if (!paints.has(part)) paints.set(part, new Map());
    const palette = paints.get(part)!;
    if (!palette.has(color)) {
      palette.set(color, new T.MeshStandardMaterial({
        color, roughness: color === dark ? .32 : .46, metalness: color === alloy ? .48 : .12,
      }));
    }
    return palette.get(color)!;
  }
  function mesh(g: T.Group, geo: T.BufferGeometry, color: number, x: number, y: number, z: number) {
    const m = new T.Mesh(geo, finish(g, color));
    m.position.set(x,y,z);
    g.add(m);
    return m;
  }
  function box(g: T.Group, color: number, w: number, h: number, d: number,
               x: number, y: number, z: number, radius = .04) {
    const key = [w,h,d,radius].join("/");
    if (!shapes.has(key)) shapes.set(key, radius ? new RoundedBoxGeometry(w,h,d,2,radius) : new T.BoxGeometry(w,h,d));
    return mesh(g, shapes.get(key)!, color, x,y,z);
  }
  const cylinder = new T.CylinderGeometry(1,1,1,40);
  function disc(g: T.Group, color: number, r: number, h: number, x: number, y: number, z: number) {
    const m = mesh(g,cylinder,color,x,y,z);
    m.scale.set(r,h,r);
    return m;
  }

  // Chassis and the small deck revealed under the canopy.
  box(frame,carbon,1.53,.46,2.83,0,.015,0,.215);
  box(frame,edge,1.5,.12,2.69,0,.23,-.02,.055);
  box(frame,dark,1.32,.28,2.02,0,-.213,-.28,.11);
  box(frame,0x176c60,1.13,.055,1.86,0,.297,-.09,.025);
  box(frame,carbon,.45,.064,.45,0,.35,.02);
  box(frame,alloy,.57,.064,.36,0,.35,.53);
  for (const s of sides) {
    for (let i = 0; i < 5; i++) box(frame,alloy,.068,.046,.087,s*.41,.34,-.59+i*.228,0);
    for (const z of [-.88,.72]) disc(frame,0xd8b877,.06,.07,s*.46,.33,z);
  }

  // Split upper shell, inset visor, intake slits and a mint chevron at the nose.
  box(shell,pearl,1.59,.49,1.66,0,.55,.635,.235);
  box(shell,dark,1.25,.246,.21,0,.468,1.402,.096);
  for (const s of sides) {
    box(shell,pearl,.173,.386,1.32,.699*s,.49,-.73,.084);
    box(shell,accent,.102,.018,.381,.14*s,.797,1.012,.007).rotation.y = -s*.62;
    box(shell,edge,.076,.17,.55,.775*s,.505,.49,.028);
    for (let i=0;i<5;i++) box(shell,dark,.032,.137,.055,.811*s,.51,.29+i*.1,0).rotation.x = -.28;
    disc(shell,edge,.085,.05,.435*s,.49,1.505).rotation.x=Math.PI/2;
    disc(shell,0x152434,.059,.06,.435*s,.49,1.511).rotation.x=Math.PI/2;
    box(shell,accent,.044,.07,.41,.78*s,.48,1.024,.018);
  }
  box(battery,edge,1.223,.4,1.47,0,.572,-.756,.11);
  box(battery,0xc8d3d7,1.223,.185,1.5,0,.764,-.745,.09);
  box(battery,carbon,.81,.023,.314,0,.85,-.652,.011);
  disc(battery,carbon,.129,.022,0,.86,-.263);
  disc(battery,accent,.062,.025,0,.862,-.263);
  for (let i=0;i<4;i++) box(battery,accent,.115,.022,.091,-.235+i*.157,.862,-.652,.009);
  for (let i=0;i<3;i++) box(battery,edge,.67,.014,.037,0,.858,-1.23+i*.09,0);

  // Gimbal yoke, axle caps, concentric lens barrel and a coated glass element.
  box(camera,carbon,1.06,.19,.54,0,-.17,1.115,.07);
  box(camera,edge,.857,.73,.686,0,-.38,1.38,.126);
  box(camera,carbon,.812,.681,.149,0,-.38,1.703,.066);
  for (const s of sides) {
    box(camera,dark,.117,.436,.47,s*.513,-.259,1.233,.05);
    disc(camera,alloy,.183,.147,.492*s,-.38,1.36).rotation.z=Math.PI/2;
    disc(camera,carbon,.13,.155,.497*s,-.38,1.36).rotation.z=Math.PI/2;
  }
  for (const [color,r,z] of [[dark,.305,1.77],[alloy,.278,1.818],[carbon,.252,1.858],
    [0x0e605e,.202,1.9],[0x0a192d,.183,1.924],[0x192d50,.123,1.93]]) {
    disc(camera,color,r,.082,0,-.38,z).rotation.x=Math.PI/2;
  }
  disc(camera,0x91d7ff,.038,.015,-.064,-.314,1.969).rotation.x=Math.PI/2;

  const blade = bladeGeometry();
  const propColors = [finish(props,carbon),finish(props,accent)];
  propColors.forEach(m => { m.side = T.DoubleSide; });
  for (const side of sides) for (const end of sides) {
    const x = side * armX, z = end * armZ, length = Math.hypot(x,z);
    const arm = new T.Group();
    arm.rotation.y = Math.atan2(-z,x);
    frame.add(arm);
    box(arm,carbon,length-.4,.273,.417,(length+.4)/2,.018,0,.114);
    box(arm,pearl,1.78,.135,.399,1.732,.17,0,.065);
    box(arm,accent,.124,.292,.425,2.328,.056,0,.04);
    disc(arm,edge,.329,.27,length,.04,0);
    disc(arm,carbon,.245,.144,1.044,.155,0);
    disc(arm,alloy,.128,.024,1.044,.228,0);
    box(arm,carbon,.214,.756,.246,length,-.394,0,.086);
    box(arm,dark,.27,.14,.273,length,-.763,0,.057);
    box(arm,accent,.024,.076,.149,length+.108,-.545,0,.01);

    disc(motors,alloy,.285,.118,x,.22,z);
    disc(motors,dark,.284,.305,x,.405,z);
    disc(motors,accent,.293,.055,x,.32,z);
    disc(motors,edge,.295,.164,x,.454,z);
    disc(motors,alloy,.22,.038,x,.576,z);
    disc(motors,carbon,.13,.09,x,.61,z);
    for (let i=0;i<10;i++) {
      const a = i * Math.PI/5;
      box(motors,dark,.04,.099,.036,x+.28*Math.sin(a),.46,z+.28*Math.cos(a),0).rotation.y=a;
    }

    const spindle = new T.Group();
    props.add(spindle);
    spindle.position.set(x,hubY,z);
    rotors.push(spindle);
    for (const s of sides) {
      const wing = new T.Mesh(blade,propColors);
      wing.scale.set(s,1,side*end*s);
      spindle.add(wing);
    }
    disc(spindle,dark,.175,.17,0,0,0);
    disc(spindle,alloy,.111,.044,0,.093,0);
    disc(spindle,carbon,.057,.023,0,.115,0);
  }
  const initial = [.09, .46, -.87, .27];
  function spin(angle: number) {
    rotors.forEach((rotor,i) => {
      rotor.rotation.y = initial[i] + (i === 1 || i === 2 ? -angle : angle);
    });
  }
  spin(0);
  // Fit the swept discs instead of the current blade positions to keep the camera still as they spin.
  function fit(turn: number, pitch: number, split: number) {
    const a = Math.abs(Math.sin(turn)), b = Math.abs(Math.cos(turn));
    const rise = Math.cos(pitch), depth = Math.abs(Math.sin(pitch));
    const across = armX * b + armZ * a;
    const along = armX * a + armZ * b;
    const hubs = (hubY + offsets[0].y * split) * rise;
    const swept = (along + 1.66) * depth + .14;
    const feet = (-.85 + offsets[1].y * split) * rise;
    const lens = (-.5 + offsets[5].y * split) * rise;
    const top = Math.max(hubs + swept, feet + (along + .18) * depth,
      (1 + offsets[3].y * split) * rise + (1.65 + split) * depth, lens + (2.2 + split) * depth);
    const bottom = Math.min(hubs - swept, feet - (along + .18) * depth,
      (1 + offsets[3].y * split) * rise - (1.65 + split) * depth, lens - (2.2 + split) * depth - .26);
    return { width: 2 * (across + 1.83), height: top - bottom + .45, center: (top + bottom) / 2 };
  }
  return { object, parts, anchors, offsets, spin, fit, guides };
}
