import type { Book } from "@/lib/api";

const editions = ["drone-from-zero", "drone-hardware", "drone-firmware", "drone-simulation", "drone-flight"];

function editionFor(slug: string) {
  const known = editions.indexOf(slug);
  if (known !== -1) return known;
  // The same book keeps its artwork across searches, filters and reordering.
  let hash = 0;
  for (const char of slug) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % editions.length;
}

const series = (n: number) => Array.from({ length: n }, (_, i) => i);

function CoverPrint({ style }: { style: number }) {
  const accent = "var(--ink)";
  const paper = "var(--paper)";
  switch (style) {
    case 5:
      return <g transform="translate(108 80) rotate(-28)">
        <rect x="-79" y="-38" width="158" height="76" rx="6" />
        {series(19).map(i => <g key={i}>
          <circle cx={-68 + i * 7.5} cy="-31" r="1.9" fill={accent} />
          <circle cx={-68 + i * 7.5} cy="31" r="1.9" fill={accent} />
        </g>)}
        <path d="M-84 -21h24v15h-24zM-84 6h24v15h-24zM-60 -14h14l11 10h34M-60 14h14l11-10h34" fill={paper} />
        <rect x="8" y="-22" width="46" height="44" rx="2" fill={accent} />
        <path d="M61 -21h10v5H61v6h10v6H61v6h10v6H61v6h10v6H61" />
        <rect x="-37" y="-10" width="22" height="22" transform="rotate(45 -26 1)" fill={paper} />
        {series(6).map(i => <path d={`M${11+i*8} -26v52`} key={i} stroke={accent} />)}
      </g>;
    case 0:
      return <>
        {series(26).map(i => <ellipse key={i} cx="100" cy="80" rx="38" ry="73" transform={`rotate(${i * 7} 115 80)`} />)}
        <circle cx="115" cy="80" r="12" fill={accent} stroke="none" />
        <circle cx="155" cy="45" r="4.8" fill={accent} stroke={paper} strokeWidth="2" />
      </>;
    case 1:
      return <>
        <path d="M42 45v65m130-65v65M107 12v132" strokeDasharray="2 3" />
        {series(3).map(i => <g key={i} transform={`translate(0 ${i * -29})`}>
          <path d="M39 103l68-34 68 34v6l-68 34-68-34z" fill={i === 1 ? accent : "currentColor"} />
          <path d="M39 103l68-34 68 34-68 34z" fill={i === 1 ? accent : paper} />
          {series(5).map(j => <path key={j} d={`M${48 + j * 12} ${99 - j * 6}l68 34`} opacity=".4" />)}
        </g>)}
        <path d="M70 45l37-19 37 19-37 19z" fill={accent} />
        <path d="M107 26v38M70 45h74" strokeDasharray="2 3" />
      </>;
    case 2:
      return <>
        {series(4).map(i => <g key={i} transform={`rotate(${i * 90} 110 80)`}>
          {series(8).map(j => <path key={j} d={`M${89 + j * 6} 55v-${8+j*2}l-15-15V${6+(j%3)*6}`} />)}
          <circle cx="93" cy="9" r="4" fill={accent} stroke="none" />
        </g>)}
        {series(5).map(i => <rect key={i} x={82+i*5} y={52+i*5} width={56-i*10} height={56-i*10}
          rx={i === 4 ? 2 : 4} fill={i === 4 ? accent : paper} />)}
      </>;
    case 3:
      return <g transform="rotate(-15 110 80)">
        {series(31).map(i => <path key={i} strokeWidth={i % 5 === 0 ? 1.65 : .85}
          d={`M-8 ${18+i*2.3} C60 ${-45+i*6} 65 ${142-i*3} 119 ${56+i*2.6} S170 ${7+i*5} 230 ${36+i*3}`} />)}
      </g>;
    default:
      return <>
        <g transform="rotate(26 108 80)">
          <circle cx="108" cy="80" r="59" />
          {series(8).map(i => <ellipse key={i} cx="108" cy="80" ry="59" rx={3+i*7} opacity=".8" />)}
          {series(9).map(i => <ellipse key={i} cx="108" cy={28+i*13} rx={Math.sqrt(3481-(52-i*13)**2)} ry="5" />)}
        </g>
        <g transform="rotate(-31 108 80)">
          <ellipse cx="108" cy="80" rx="99" ry="24" stroke={paper} strokeWidth="8" />
          <ellipse cx="108" cy="80" rx="99" ry="24" strokeWidth="2.7" />
          <circle cx="202" cy="72" r="8" fill={accent} strokeWidth="1.6" />
        </g>
      </>;
  }
}

export function BookCover({ book, number }: { book: Book; number: number }) {
  const style = book.template === "hardware" ? 5 : editionFor(book.slug);
  return <div className={`book-cover cover-${style}`}>
    <div className="book-face">
      <div className="imprint" aria-hidden="true">
        <span>VOL. {String(number).padStart(2, "0")}</span><i />
      </div>
      <strong className={book.name.length > 10 ? "long-title" : ""}>{book.name}</strong>
      <svg viewBox="0 0 220 160" fill="none" stroke="currentColor" strokeWidth="1.07" aria-hidden="true">
        <CoverPrint style={style} />
      </svg>
      <small>{book.tags[0]}</small>
    </div>
  </div>;
}
