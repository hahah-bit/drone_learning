import { absolute, nextId, round, same, type Board, type Part, type Point, type Track } from "./pcb.ts";

function distanceToSegment(p:Point, a:Point, b:Point) {
  const dx = b.x-a.x, dy = b.y-a.y;
  const t = Math.min(1, Math.max(0, ((p.x-a.x)*dx+(p.y-a.y)*dy) / (dx*dx+dy*dy || 1)));
  return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);
}

function touches(line:Track, p:Point, margin:number) {
  return line.points.some((end,i) => i>0 && distanceToSegment(p,line.points[i-1],end) < margin);
}

function bounds(p:Part) {
  const pads = p.pads.map(pin => absolute(p,pin));
  return { pads, left:Math.min(...pads.map(q=>q.x))-1.5, right:Math.max(...pads.map(q=>q.x))+1.5,
    top:Math.min(...pads.map(q=>q.y))-1.5, bottom:Math.max(...pads.map(q=>q.y))+1.5 };
}

// Prefer the requested position. For implicit placement, try nearby free space
// without putting a pad on an existing trace or covering another footprint.
function locate(board:Board, part:Part, candidates:Point[], replaced?:Track) {
  const occupied = board.parts.map(bounds);
  for (const at of candidates) {
    const next = {...part,x:round(at.x),y:round(at.y)};
    const box = bounds(next);
    if (box.left<0 || box.top<0 || box.right>board.width || box.bottom>board.height) continue;
    if (occupied.some(o=>box.left<o.right && box.right>o.left && box.top<o.bottom && box.bottom>o.top)) continue;
    if (board.tracks.some(t=>t!==replaced && box.pads.some(p=>touches(t,p,1+t.width/2)))) continue;
    return next;
  }
  throw Error("这里没有足够的空位。请先移开附近元件、走线或放大板框。");
}

export function beside(board:Board, part:Part, anchor:Part, side:unknown, distance?:unknown) {
  if (side!=="left" && side!=="right" && side!=="above" && side!=="below") throw Error("请选择左、右、上或下方。");
  if (distance!==undefined && (typeof distance!=="number" || !Number.isFinite(distance) || distance<=0))
    throw Error("请填写正数间距。");
  const dx = side==="left" ? -1 : side==="right" ? 1 : 0;
  const dy = side==="above" ? -1 : side==="below" ? 1 : 0;
  const steps = distance===undefined ? [10,8,12,6,14,5,16] : [distance];
  return locate(board,part,steps.map(d=>({x:anchor.x+d*dx,y:anchor.y+d*dy})));
}

function linked(board:Board, a:Part, b:Part) {
  const first = a.pads.map(p=>absolute(a,p)), last = b.pads.map(p=>absolute(b,p));
  return board.tracks.filter(t=>{
    const start = t.points[0], end = t.points.at(-1)!;
    return (first.some(p=>same(p,start)) && last.some(p=>same(p,end))) ||
           (first.some(p=>same(p,end)) && last.some(p=>same(p,start)));
  });
}

function hasBranch(board:Board, line:Track) {
  const inside = (p:Point) => !same(p,line.points[0]) && !same(p,line.points.at(-1)!) && touches(line,p,.001);
  return board.tracks.some(t=>t!==line && t.layer===line.layer && t.points.some(inside)) ||
    board.parts.some(p=>p.pads.some(pin=>inside(absolute(p,pin))));
}

function splitLine(board:Board, line:Track, part:Part) {
  const start = line.points[0], end = line.points.at(-1)!;
  const [left,right] = part.pads.map(p=>absolute(part,p));
  const vertical = part.rotation===90;
  const axis = (p:Point)=>vertical ? p.y : p.x;
  const forward = axis(start)<axis(end);
  const [entry,exit] = forward ? [left,right] : [right,left];
  const before = (p:Point,q:Point)=>forward ? axis(p)<axis(q) : axis(p)>axis(q);
  if (!before(start,entry) || !before(exit,end)) throw Error("两个焊盘之间空间不足，无法串联。请移开元件或选择仅放置。");
  // Retain the original bends leading up to each pad. The two halves must
  // have different net names, even when the original net name was empty.
  let i = 1, j = line.points.length-2;
  while (i<=j && before(line.points[i],entry)) i++;
  while (j>=i && before(exit,line.points[j])) j--;
  const leftLine = {...line,points:[...line.points.slice(0,i),entry]};
  const rightLine = {...line,id:nextId(board.tracks.map(t=>t.id),"T"),
    net:nextId(board.tracks.map(t=>t.net),"N_"+part.ref.toUpperCase()+"_"),
    points:[exit,...line.points.slice(j+1)]};
  return board.tracks.flatMap(t=>t===line ? [leftLine,rightLine] : [t]);
}

export function between(board:Board, part:Part, a:Part, b:Part, resistor:boolean, wiring:unknown="auto") {
  if (a===b) throw Error("请指定两个不同的元件。");
  if (wiring!=="auto" && wiring!=="none" && wiring!=="series") throw Error("接线方式应为 auto、none 或 series。");
  const connections = linked(board,a,b);
  const problem = !resistor || part.pads.length!==2 ? "自动串联只支持双脚电阻" :
    !connections.length ? "未找到直接连接的走线" : connections.length>1 ? "存在多条直连走线" :
    hasBranch(board,connections[0]) ? "原走线中途有分支" : "";
  if (wiring==="series" && problem) throw Error(problem+"，请核对焊盘或选择仅放置。");
  const line = wiring==="none" || problem ? undefined : connections[0];
  const start = line?.points[0] ?? a, end = line?.points.at(-1) ?? b;
  const vertical = Math.abs(end.y-start.y)>Math.abs(end.x-start.x);
  const rotation = vertical && part.pads.length===2 && part.pads[0].y===part.pads[1].y ? 90 : 0;
  const center = {x:(a.x+b.x)/2, y:(a.y+b.y)/2};
  const positions = [0,1,-1,2,-2,3,-3,4,-4].map(d=>({x:center.x+(vertical?d:0),y:center.y+(vertical?0:d)}));
  const placed = locate(board,{...part,rotation},positions,line);
  const tracks = line ? splitLine(board,line,placed) : board.tracks;
  const detail = line ? "串联到 "+line.id+"，替换原直连" :
    (resistor && wiring==="auto" && problem ? problem+"，" : "")+"仅放置，保留原走线";
  return {placed,tracks,detail,series:!!line,canSeries:!problem};
}
