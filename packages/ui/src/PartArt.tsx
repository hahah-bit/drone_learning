import type { HardwarePart } from "./index";

// A small isometric drawing for each type of component in the editor.
export function PartArt({ icon }: { icon: HardwarePart["icon"] }) {
  const chip = icon === "chip", led = icon === "led", pin = icon === "pins";
  return <svg className="hw-icon" viewBox="0 0 60 56" fill="none" stroke="#182827" strokeWidth="1.35"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <ellipse cx="30" cy="42" rx="22" ry="7" fill="#254e46" stroke="none" opacity=".16" />
    <g transform={chip ? "translate(0 3)" : undefined}>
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
    </g>
  </svg>;
}
