import type { HardwarePart } from "./index";

function quadcopterPart(icon: HardwarePart["icon"]) {
  switch (icon) {
    case "rotor":
      return <>
        {[0, 180].map(angle => <g key={angle} transform={"rotate(" + angle + " 30 27)"}>
          <path d="M29 26Q35 16 51 11l5 4Q49 23 32 29Z" fill="#304344" />
          <path d="M31 26Q42 18 53 15" stroke="#819590" />
          <path d="m46 13 5-2 5 4-4 4Z" fill="#6bddbd" />
        </g>)}
        <path d="M23 25v4a7 4 0 0 0 14 0v-4" fill="#263735" />
        <ellipse cx="30" cy="25" rx="7" ry="4" fill="#ccdcd9" />
        <ellipse cx="30" cy="25" rx="2.2" ry="1.3" fill="#526965" />
      </>;
    case "motor":
      return <>
        <ellipse cx="30" cy="36" rx="17" ry="9" fill="#8da49e" />
        <path d="M13 21v13a17 9 0 0 0 34 0V21" fill="#2c3d3f" />
        <path d="M14 30a16 8 0 0 0 32 0" stroke="#d49a59" strokeWidth="2.4" />
        <ellipse cx="30" cy="21" rx="17" ry="9" fill="#4c6160" />
        <ellipse cx="30" cy="21" rx="12" ry="5.6" stroke="#ffb665" strokeWidth="3.2" strokeDasharray="4 3" />
        <path d="M25 11v10a5 3 0 0 0 10 0V11" fill="#9bafb0" />
        <ellipse cx="30" cy="11" rx="5" ry="3" fill="#e4ece9" />
      </>;
    case "frame":
      return <>
        <path d="m11 14 38 23m0-23L11 37" strokeWidth="9" />
        <path d="m11 12 38 23m0-23L11 35" strokeWidth="5.4" stroke="#4b605f" />
        <path d="m17 24 13-7 13 7v4l-13 7-13-7Z" fill="#243535" />
        <path d="m17 24 13-7 13 7-13 7Z" fill="#738b87" />
        <path d="m25 24 5-3 5 3-5 3Z" fill="#152625" />
        {[[11, 12], [49, 12], [11, 35], [49, 35]].map(([x,y]) =>
          <g key={x + "-" + y} transform={"translate(" + x + " " + y + ")"}>
            <path d="M-6 0v3a6 3.5 0 0 0 12 0V0" fill="#273937" />
            <ellipse rx="6" ry="3.5" fill={y === 35 ? "#6bddbd" : "#cbdad8"} />
            <ellipse rx="2" ry="1" fill="#253936" />
          </g>)}
      </>;
    case "battery":
      return <>
        <path d="m8 23 25-13 19 9v13L27 46 8 36Z" fill="#243b3b" />
        <path d="m8 23 25-13 19 9-25 14Z" fill="#546e6c" />
        <path d="m8 23 19 10v13L8 36Z" fill="#364e50" />
        <path d="m13 30 9 5v5l-9-5Z" fill="#192b29" />
        <path d="m15 33 5 3" stroke="#efb249" strokeWidth="2.5" strokeDasharray="1 3" />
        <path d="m36 14-14 7 6 2-5 6 15-9-6-1Z" fill="#d8f88f" stroke="none" />
        <path d="m32 35 12-7" stroke="#7ce6c6" strokeWidth="2.6" strokeDasharray="1 3" />
      </>;
    case "shell":
      return <>
        <path d="M7 30q0-9 18-16 10-5 20 1l8 5v8q-2 8-22 14-9 3-20-4Z" fill="#92aaa7" />
        <path d="m7 30 4-7q9-9 23-13 8-1 16 6l3 4q-4 8-23 15-10 3-23-5Z" fill="#e9f1ef" />
        <path d="M20 19q13 1 21 11l6-4q-11-10-21-11Z" fill="#62d9b5" stroke="#2d887b" />
        <path d="m11 32 7 3 6 1-3 4-8-3Z" fill="#263b3a" />
        <path d="m36 35 1 2m3-4 1 2m3-4 1 2" strokeWidth="2" />
      </>;
    case "camera":
      return <>
        <path d="M13 25V14h33v17H36" strokeWidth="7" />
        <path d="M13 25V14h33v17H36" stroke="#738987" strokeWidth="3" />
        <path d="M21 9v5a9 4 0 0 0 18 0V9" fill="#324844" />
        <ellipse cx="30" cy="9" rx="9" ry="4" fill="#c5d4d3" />
        <path d="m14 24 15-7 13 6v15l-14 7-14-6Z" fill="#253735" />
        <path d="m14 24 15-7 13 6-14 7Z" fill="#627975" />
        <circle cx="44" cy="31" r="5" fill="#97adaa" />
        <path d="m20 25 10 5q6 7-2 16l-8 2Z" fill="#435a58" />
        <ellipse cx="19" cy="36" rx="10" ry="12" fill="#182725" transform="rotate(-20 19 36)" />
        <ellipse cx="19" cy="36" rx="6.5" ry="8" fill="#294e6d" stroke="#7a9fbc" transform="rotate(-20 19 36)" />
        <circle cx="17" cy="33" r="2.4" fill="#bee9ff" stroke="none" />
      </>;
    default:
      return null;
  }
}

// A small isometric drawing for each type of component in the editor.
export function PartArt({ icon }: { icon: HardwarePart["icon"] }) {
  const chip = icon === "chip", led = icon === "led", pin = icon === "pins";
  return <svg className="hw-icon" viewBox="0 0 60 56" fill="none" stroke="#182827" strokeWidth="1.35"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <ellipse cx="30" cy="42" rx="22" ry="7" fill="#254e46" stroke="none" opacity=".16" />
    {quadcopterPart(icon) ?? <g transform={chip ? "translate(0 3)" : undefined}>
      <path d="m7 29 24-13 22 11v5L29 45 7 34z" fill="#203332" />
      <path d="m7 29 24-13 22 11-24 13z" fill={pin ? "#283738" : led ? "#8ba9ab" : "#537265"} />
      {(chip || icon === "antenna") && <path d="m19 31 13-7-3-1 10-5 3 2-8 4 3 1-11 6 4 2 11-6 4 2-14 7"
        stroke="#eeb84a" strokeWidth="2.3" />}
      {chip && <g transform="translate(-3 -2)">
        <path d="m10 24 20-11 17 9v6L27 39l-17-9z" fill="#859590" />
        <path d="m10 24 20-11 17 9-20 11z" fill="#d4e1df" />
        <path d="m19 23 10-5m-7 7 10-5m-4 6 7-4" stroke="#849894" />
      </g>}
      {icon === "button" && <>
        <path d="M14 22 30 13l16 8v9l-16 9-16-8z" fill="#344246" />
        <path d="M14 22 30 13l16 8-16 9z" fill="#cad6d5" />
        <path d="M22 15v5a8 5 0 0 0 16 0v-5" fill="#bb4543" />
        <ellipse cx="30" cy="15" rx="8" ry="4.6" fill="#ff7869" />
      </>}
      {icon === "usb" && <>
        <path d="M12 22 35 10l13 7v12L25 41 12 34z" fill="#94a5a5" />
        <path d="M12 22 35 10l13 7-23 12z" fill="#dae4e3" />
        <path d="m12 22 13 7v12l-13-7z" fill="#485455" />
        <path d="m15 27 7 4v5l-7-4z" fill="#131d22" />
        <path d="m16 30 5 3" stroke="#fbcd62" />
      </>}
      {led && <>
        <path d="m12 25 18-10 18 9v6L30 40l-18-9z" fill="#b8c9c5" />
        <path d="m12 25 18-10 18 9-18 10z" fill="#fff" />
        <ellipse cx="30" cy="24" rx="10" ry="5.4" fill="#476767" />
        {["#ff866d", "#67dfb4", "#85b3ff"].map((color, i) =>
          <circle key={i} cx={24 + 6*i} cy={24} r="2.9" fill={color} stroke="none" />)}
      </>}
      {pin && Array.from({ length: 6 }, (_, i) =>
        <g key={i} transform={"translate(" + (44 - i*5.35) + " " + (19 + i*2.85) + ")"}>
          <path d="M0 12v9" stroke="#9b763a" strokeWidth="2.6" />
          <path d="M-4 1 0-1l5 3v8l-5 3-4-3z" fill="#303f40" />
          <path d="M0-12V2" strokeWidth="3.5" />
          <path d="M.6-11V1" stroke="#dfbd68" />
        </g>)}
      {["other", "sensor", "power", "clock"].includes(icon) && <>
        <path d="m14 22 16-9 16 8v8L30 38l-16-8z" fill="#293636" />
        <path d="m14 22 16-9 16 8-16 9z" fill="#576666" />
        <ellipse cx="30" cy="21" rx="8" ry="4.2" fill="#dce6e1" />
        <ellipse cx="30" cy="21" rx="5" ry="2.8" fill="#202c2d" />
      </>}
    </g>}
  </svg>;
}
