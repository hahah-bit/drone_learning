"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { Check, ChevronDown, Copy, Expand, RotateCcw, X } from "lucide-react";
import { ResponseCurve } from "@drone/ui/flow-art";

gsap.registerPlugin(useGSAP, ScrollTrigger);

type Node = {title: string; depth: number; number: string};

export function Story({stage, outline, children}: {stage: string; outline: Node[]; children: ReactNode}) {
  const root = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const [active, setActive] = useState(0);
  const [percent, setPercent] = useState(0);
  const [opened, setOpened] = useState(false);
  const current = outline[active];
  useGSAP(() => {
    const container = root.current!;
    const content = container.querySelector("article")!;
    const sections = Array.from(content.querySelectorAll<HTMLElement>(".story-entry"));
    if (!sections.length) return;
    const sync = ({progress}: ScrollTrigger) => {
      const railTop = Number.parseFloat(getComputedStyle(sections[0]).scrollMarginTop);
      const readLine = Math.max(railTop + 16, window.innerHeight * .35);
      let focus = 0;
      for (const [i, node] of sections.entries()) {
        if (node.getBoundingClientRect().top <= readLine) focus = i;
        else break;
      }
      if (progress >= .999) focus = sections.length - 1;
      const start = sections[focus].getBoundingClientRect().top;
      const end = sections[focus+1]?.getBoundingClientRect().top ?? start;
      const fraction = end > start ? Math.max(0, Math.min(1, (readLine-start)/(end-start))) : 0;
      rail.current?.style.setProperty("--advance", (100 * fraction).toFixed(1) + "%");
      setActive(focus);
      setPercent(Math.round(progress * 100));
    };
    ScrollTrigger.create({
      trigger: content, start: "clamp(top 36%)", end: "clamp(bottom 96%)",
      onUpdate: sync, onRefresh: sync, invalidateOnRefresh: true,
    });
    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      for (const section of sections) {
        if (section.getBoundingClientRect().top < innerHeight) continue;
        gsap.from(section.querySelector(".entry-reveal"), {
          y: 21, opacity: .38, ease: "power2.out", duration: .55, clearProps: "transform,opacity",
          scrollTrigger: {trigger: section, start: "clamp(top bottom)", once: true},
        });
      }
    });
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => ScrollTrigger.refresh());
    });
    observer.observe(content);
    // A shared section link may resolve before Next has hydrated the article and its fonts.
    const hash = location.hash;
    const entry = sections.find(el => "#" + el.id === hash);
    const controller = new AbortController();
    if (entry) {
      const abort = () => controller.abort();
      for (const event of ["wheel", "touchstart", "pointerdown", "keydown"])
        window.addEventListener(event, abort, { passive: true, signal: controller.signal });
      document.fonts.ready.then(() => {
        requestAnimationFrame(() => {
          if (controller.signal.aborted || hash !== location.hash) return;
          entry.scrollIntoView({behavior:"instant"});
          controller.abort();
        });
      });
    }
    return () => { controller.abort(); mm.revert(); observer.disconnect(); cancelAnimationFrame(frame); };
  }, {scope: root, dependencies: [outline], revertOnUpdate:true});

  useEffect(() => {
    const nav = rail.current;
    const item = nav?.querySelector<HTMLElement>("[aria-current]");
    if (!nav || !item) return;
    const delta = item.getBoundingClientRect().top - nav.getBoundingClientRect().top;
    if (delta < 0 || delta + item.offsetHeight > nav.clientHeight)
      nav.scrollTop += delta - (nav.clientHeight - item.offsetHeight) / 2;
  }, [active, opened]);

  function jump(event: React.MouseEvent<HTMLAnchorElement>, index: number) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const target = document.getElementById("step-" + (index+1));
    if (!target) return;
    event.preventDefault();
    setOpened(false);
    history.replaceState(null, "", event.currentTarget.href);
    target.focus({preventScroll:true});
    target.scrollIntoView({behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"});
  }

  return <div className={"case-layout"+(current?"":" case-empty")} ref={root}>
    {current && <aside className="case-rail" onKeyDown={e => { if (e.key === "Escape") setOpened(false); }}>
      <header>
        <strong>流程目录</strong>
        <button aria-label="流程目录" aria-expanded={opened} onClick={() => setOpened(open => !open)}>
          <span>{current.number}　{current.title}</span><ChevronDown size={15}/>
        </button>
        <output aria-label="阅读进度">{percent}%</output>
      </header>
      <div className="case-meter"><i style={{width: percent + "%"}}/></div>
      <nav className={opened?"expanded":""} ref={rail} aria-label="按步骤阅读">
        {outline.map((node,i) => <a key={i} href={"?stage=" + encodeURIComponent(stage) + "#step-" + (i+1)} onClick={e => jump(e,i)}
          aria-current={active===i?"step":undefined}
          className={"rail-level-"+node.depth + (i<active?" is-past":"")}>
          <i/><span>{node.number}</span><b>{node.title}</b>
        </a>)}
      </nav>
    </aside>}
    <article className="case-sheet">{children}</article>
  </div>;
}

export function Magnifier({label, children}: {label:string; children:ReactNode}) {
  const dialog = useRef<HTMLDialogElement>(null);
  return <>
    <button type="button" className="flow-zoom" aria-label={"放大图片 · " + label} onClick={() => dialog.current?.showModal()}>
      {children}<span><Expand size={15}/></span>
    </button>
    <dialog className="flow-big" ref={dialog} aria-label={label} onClick={() => dialog.current?.close()}>
      {children}<button type="button" aria-label="关闭大图"><X size={18}/></button>
    </dialog>
  </>;
}

export function Playground() {
  const [r, setR] = useState(1);
  const [c, setC] = useState(100);
  const fc = 1e6 / (2 * Math.PI * r * c);
  const gain = (f: number) => -20 * Math.log10(Math.hypot(1, f/fc));
  const display = (f: number) => gain(f) > -.005 ? "≈ 0 dB" : gain(f).toFixed(2) + " dB";
  const valid = gain(100) >= -.1 && gain(1e4) <= -15;
  return <div className="rc-lab">
    <div className="rc-summary">
      <div><small>截止频率</small><strong>{(fc/1000).toFixed(2)} kHz</strong></div>
      <div><small>100 Hz</small><strong>{display(100)}</strong></div>
      <div><small>10 kHz</small><strong>{display(1e4)}</strong></div>
      <output className={valid ? "pass" : ""}>{valid ? "两项达标" : "未全部达标"}</output>
    </div>
    <ResponseCurve r={r} c={c}/>
    <div className="rc-tune">
      <label>电阻 <b>{r.toFixed(1)} kΩ</b>
        <input type="range" min=".5" max="2" step=".1" value={r} onChange={e=>setR(Number(e.target.value))}/>
      </label>
      <label>电容 <b>{c} nF</b>
        <input type="range" min="20" max="200" step="5" value={c} onChange={e=>setC(Number(e.target.value))}/>
      </label>
      <button aria-label="重置参数" title="重置参数" onClick={()=>{setR(1);setC(100);}}><RotateCcw size={17}/></button>
    </div>
  </div>;
}

export function CodeBlock({code,language}: {code:string; language:string}) {
  const [status,setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(""), 2200);
    return () => clearTimeout(t);
  }, [status]);
  return <div className="record-code">
    <div><span>{language || "代码"}</span>
      <button onClick={async () => {
        try { await navigator.clipboard.writeText(code); setStatus("已复制"); }
        catch { setStatus("请手动复制"); }
      }}>{status === "已复制" ? <Check size={14}/> : <Copy size={14}/>}{status || "复制"}</button>
    </div>
    <pre><code>{code}</code></pre>
  </div>;
}
