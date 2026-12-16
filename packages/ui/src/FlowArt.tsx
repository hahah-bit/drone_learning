import { useId } from "react";

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const ink = "#22262c", edge = "#13151b", metal = "#d7dbe0", lime = "#d4fb55";
const angles = [0, 90, 180, 270];

// Orthographic illustrations for the four stages. Unique paint IDs allow several on a page.
function Hardware({ name }: { name: string }) {
  const id = useId().replace(/[^a-z0-9]/gi, "");
  const silver = "url(#s" + id + ")", carbon = "url(#c" + id + ")";
  const top = name === "frame";
  const stack = name === "assembly";
  return <svg viewBox="0 0 312 184" fill="none" strokeLinejoin="round" aria-hidden="true">
    <defs>
      <linearGradient id={"s" + id} x2=".8" y2="1">
        <stop stopColor="#fff"/><stop offset=".43" stopColor="#e0e3e7"/><stop offset=".6" stopColor="#b6bcc4"/><stop offset="1" stopColor="#f8faff"/>
      </linearGradient>
      <linearGradient id={"c" + id} x2=".85" y2="1">
        <stop stopColor="#575d67"/><stop offset=".46" stopColor="#30343c"/><stop offset="1" stopColor="#191c21"/>
      </linearGradient>
    </defs>
    {top ? <g transform="matrix(1.05 .53 -1.05 .53 156 94) rotate(-13)">
      {[8,0].map(offset => <g key={offset} transform={"translate("+offset+" "+offset+")"} stroke={edge} fill={offset ? edge : carbon}>
        {angles.map(a => <g key={a} transform={"rotate("+a+")"}>
          <path d="M14 -20 L38 -15 L83 -12 Q97 -12 97 0 Q97 12 83 12 L38 15 L14 20Z"/>
          {!offset && <>
            <path d="M20 -12 L64 -6 L65 6 L20 12Z" stroke="#838893" fill={edge}/>
            <path d="M22 0H66" stroke={lime} strokeWidth="2"/>
            <circle cx="83" r="9.7" fill={silver}/><circle cx="83" r="5.8" fill={ink}/>
            {angles.map(rot => <circle key={rot} transform={"rotate("+rot+" 83 0)"} cx="90" r="1" fill="#888"/>)}
          </>}
        </g>)}
        <path d="M-35 -21 L-14 -36 H14 L35 -21 V21 L14 36 H-14 L-35 21Z" fill={offset ? edge : silver}/>
      </g>)}
      <path d="M-18 -21 H18 L23 -15 V15 L18 21 H-18 L-23 15 V-15Z" fill={carbon} stroke={edge}/>
      {angles.map(a => <circle key={a} cx="24" cy="18" r="2.8" fill={ink} transform={"rotate("+a+")"}/>)}
      <path d="M0 -13 L10 7 L0 2 L-10 7Z" stroke={lime} strokeWidth="2" fill={lime}/>
    </g> : name === "vision" ? <g stroke={edge} strokeWidth="1.4">
      <path d="M104 55L172 21L234 51V123L168 159L104 125Z" fill={ink}/>
      <path d="M104 55L172 21L234 51L167 86Z" fill={silver}/>
      <path d="M167 86L234 51V123L167 159Z" fill={carbon}/>
      <path d="M107 61L162 88V151L107 123Z" fill={carbon}/>
      {range(8).map(i => <path key={i} d={"M"+(127+i*6)+" "+(55+i*3)+"l41 -21"} strokeWidth="2.4"/>)}
      {range(7).map(i => <path key={i} d={"M178 "+(91+i*6)+"l43 -23"} stroke="#848993"/>)}
      <path d="M205 138L220 130" stroke={lime} strokeWidth="3"/>
      {[0,5,12,14,17,20,23,26,29,32,36].map(n =>
        <ellipse key={n} cx={136-n} cy={105+n*.52} rx="29" ry="35" transform={"rotate(-27 "+(136-n)+" "+(105+n*.52)+")"}
          fill={n===5 ? lime : n===0 || n===36 ? silver : carbon}/>)}
      <ellipse cx="99" cy="124" rx="23" ry="29" transform="rotate(-27 99 124)" fill="#10131c"/>
      <ellipse cx="99" cy="124" rx="15" ry="20" transform="rotate(-27 99 124)" fill={carbon} stroke={lime}/>
      <ellipse cx="99" cy="124" rx="10" ry="13" transform="rotate(-27 99 124)" fill={edge}/>
      <circle cx="93" cy="115" r="4" fill="white" opacity=".75"/>
    </g> : <g transform={stack ? "translate(156 97) scale(.79)" : "translate(156 100)"}>
      {stack && [-65,65].map(x => <path key={x} d={"M"+x+" -70v134"} stroke="#666d7a" strokeDasharray="3 4"/>)}
      {(stack ? [49,0,-49] : [0]).map((offset, layer) =>
        <g key={offset} transform={"translate(0 "+offset+") matrix(.96 .49 -.96 .49 0 0) rotate(-9)"} stroke={edge}>
          {[6,3,0].map((n,i) => <rect key={n} x={n-60} y={n-60} width="120" height="120" rx="10" fill={i===0?edge:i===1?lime:stack&&layer!==1?silver:carbon}/>)}
          {angles.map(rot => <g key={rot} transform={"rotate("+rot+")"}>
            <circle cx="-48" cy="-48" r="6.6" fill={metal}/><circle cx="-48" cy="-48" r="4" fill={edge}/>
            {range(7).map(i => <g key={i}>
              <path d={"M"+(i*5-17)+" -22v-"+(6+i)+"l-7 -7v-"+(10-i)} stroke={stack?"#777f8a":lime} strokeWidth=".9"/>
              <circle cx={i*5-24} cy="-48" r="2.5" stroke={edge} fill={stack?ink:metal}/>
              <rect x={i*5-17} y="-26" width="2.4" height="8" fill={metal} stroke="none"/>
            </g>)}
            <rect x="18" y="-52" width="15" height="10" fill={silver}/>
            <rect x="19" y="-55" width="14" height="9" fill={carbon}/>
            <path d="M21 -58v15M29 -58v15" stroke={metal} strokeWidth="2.3"/>
            <rect x="30" y="-30" width="7" height="6" fill={silver}/>
          </g>)}
          <rect x="-19" y="-19" width="38" height="38" rx="2" fill={edge}/>
          <rect x="-24" y="-24" width="39" height="39" rx="2.5" fill={stack?carbon:silver}/>
          <circle cx="-18" cy="-18" r="2" stroke="none" fill={stack?lime:ink}/>
          {range(4).map(n => <path key={n} d={"M-12 "+(n*4-10)+"h16"} stroke={stack?metal:ink} strokeWidth="1.3"/>)}
        </g>
      )}
    </g>}
  </svg>;
}

function Circuit() {
  return <svg viewBox="0 0 720 310" role="img" aria-label="一阶低通电路。输入端通过电阻接输出端，输出端通过电容接地。">
    <g fill="none" stroke="#25282c" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M97 115H215M335 115H623M463 115V168M431 168H495 M431 180H495 M463 180V230 M439 230H487 M448 240H478 M457 250H469"/>
      <rect x="215" y="98" width="120" height="34" rx="3" fill={lime}/>
      <circle cx="90" cy="115" r="7" fill="white"/><circle cx="630" cy="115" r="7" fill="white"/>
      <circle cx="463" cy="115" r="5" fill={ink}/>
    </g>
    <g fill={ink} fontSize="21" fontFamily="ui-monospace,monospace" textAnchor="middle">
      <text x="90" y="84">IN</text><text x="630" y="84">OUT</text>
      <text x="275" y="74">R · 1 kΩ</text><text x="577" y="182">C · 100 nF</text>
      <text x="463" y="280" fontSize="17">GND</text>
    </g>
  </svg>;
}

// A logarithmic frequency axis, 10 Hz to 1 MHz. Resistance in kΩ, capacitance in nF.
export function ResponseCurve({ r = 1, c = 100 }: { r?: number; c?: number }) {
  const cutoff = 1e6 / (2 * Math.PI * r * c);
  const x = 62 + (Math.log10(cutoff) - 1) * 120;
  const points = range(241).map(i => {
    const ratio = 10 ** (1 + i / 48) / cutoff;
    return (62+i*2.5) + "," + (42 + 30*Math.log10(1+ratio*ratio)).toFixed(2);
  }).join(" ");
  return <svg viewBox="0 0 720 318" role="img" aria-label={"频率响应，截止频率 " + cutoff.toFixed(1) + " 赫兹"}>
    <g stroke="#abb1bc" strokeDasharray="3 4" strokeWidth=".8">
      {range(6).map(i => <path key={i} d={"M"+(62+120*i)+" 42v240"}/>)}
      {range(5).map(i => <path key={i} d={"M62 "+(42+60*i)+"h600"}/>)}
    </g>
    <g fontSize="16" fontFamily="ui-monospace,monospace" fill="#575e69">
      {["10", "100", "1k", "10k", "100k", "1M"].map((value,i) => <text key={i} x={62+i*120} y="307" textAnchor="middle">{value}</text>)}
      {range(5).map(i => <text key={i} x="49" textAnchor="end" y={48+i*60}>{i*-20}</text>)}
      <text x="40" y="22">dB</text><text x="685" y="307">Hz</text>
    </g>
    <path d={"M"+x+" 51V282"} stroke="#859b3e" strokeDasharray="5 4" strokeWidth="2"/>
    <polyline points={points} fill="none" stroke={ink} strokeWidth="3.5" strokeLinejoin="round"/>
    <circle cx={x} cy="51.03" r="7" fill={lime} stroke={ink} strokeWidth="2"/>
    <text x={x+14} y="32" fontSize="17" fill={ink}>−3.01 dB</text>
  </svg>;
}

export function FlowArt({name}: {name: string}) {
  if (name === "schematic") return <Circuit/>;
  if (name === "rc-plot") return <ResponseCurve/>;
  return <Hardware name={name}/>;
}
