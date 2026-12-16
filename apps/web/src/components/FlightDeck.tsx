"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { ArrowLeft, ArrowRight, Box, Layers, Orbit, Pause, Play, Scan } from "lucide-react";
import poster from "./drone-poster.png";
import type { mountDrone } from "./droneScene";

gsap.registerPlugin(useGSAP, ScrollTrigger);

const views = [
  { label: "透视", icon: Box },
  { label: "俯视", icon: Scan },
  { label: "分层", icon: Layers },
];

function DroneStage() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const model = useRef<ReturnType<typeof mountDrone> | null>(null);
  const [view, setView] = useState(0);
  const [ready, setReady] = useState(false);
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    if (!canvas.current?.getContext("webgl2", {alpha: true, antialias: true})) {
      setFallback(true);
      return;
    }
    let active = true;
    import("./droneScene").then(({ mountDrone }) => {
      if (!active || !canvas.current) return;
      model.current = mountDrone(canvas.current, window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      setReady(true);
    }).catch(() => { if (active) setFallback(true); });
    return () => { active = false; model.current?.dispose(); };
  }, []);

  return <div className="airspace">
    <div className="orbit-ground" aria-hidden="true"><i /><i /><i /></div>
    <div className="vehicle">
      {fallback && <div className="vehicle-poster" style={{ backgroundImage: "url(" + poster.src + ")" }} role="img" aria-label="四旋翼无人机" />}
      <canvas aria-hidden={fallback} aria-label="可切换角度的四旋翼无人机模型" ref={canvas} />
    </div>
    {!fallback && <div className="view-switch" role="group" aria-label="模型视角">
      {views.map(({label, icon: Icon}, i) => <button key={label} aria-pressed={view === i} disabled={!ready}
        onClick={() => { model.current?.view(i); setView(i); }}>
        <Icon size={14} />{label}
      </button>)}
    </div>}
  </div>;
}

type Lesson = { book: string; title: string; href: string; summary: string; minutes?: number; drone: boolean };

function Tour({ lessons }: { lessons: Lesson[] }) {
  const root = useRef<HTMLElement>(null);
  const touch = useRef(0);
  const [position, setPosition] = useState(0);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(false);
  const [reading, setReading] = useState(false);
  const [hovered, setHovered] = useState(false);
  const count = lessons.length;
  const index = position % count;
  const current = lessons[index];
  const move = (delta: number) => setPosition(i => (i + delta + count) % count);
  const autoplay = count > 1 && visible && !paused && !reading && !hovered;

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setPaused(reduced.matches);
    update();
    reduced.addEventListener("change", update);
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(root.current!);
    return () => {
      observer.disconnect();
      reduced.removeEventListener("change", update);
    };
  }, []);

  useEffect(() => {
    if (!autoplay) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setPosition(i => (i + 1) % count);
    }, 7500);
    return () => window.clearInterval(timer);
  }, [autoplay, count]);

  return <section className="paper-panel story" ref={root} aria-label="课程导览" aria-roledescription="轮播"
    onPointerEnter={e => { if (e.pointerType === "mouse") setHovered(true); }}
    onPointerLeave={() => setHovered(false)}
    onFocus={e => setReading(e.target.matches(":focus-visible"))}
    onBlur={() => setReading(false)}
    onKeyDown={e => {
      if (e.key === "ArrowLeft") move(-1);
      if (e.key === "ArrowRight") move(1);
    }}>
    <header>
      <h2>课程导览</h2>
      {count > 1 && <div className="tour-controls">
        <span>{index + 1} / {count}</span>
        <button aria-label="上一节" onClick={() => move(-1)}><ArrowLeft size={15} /></button>
        <button aria-label={paused ? "自动播放" : "暂停导览"}
          onClick={() => { setReading(false); setPaused(value => !value); }}>
          {paused ? <Play size={13} /> : <Pause size={13} />}
        </button>
        <button aria-label="下一节" onClick={() => move(1)}><ArrowRight size={15} /></button>
      </div>}
    </header>
    <div className="tour-body"
      onTouchStart={e => { touch.current = e.touches[0].clientX; }}
      onTouchEnd={e => {
        const delta = touch.current - e.changedTouches[0].clientX;
        if (Math.abs(delta) > 60) move(delta < 0 ? -1 : 1);
      }}>
      <div className="tour-copy" aria-live={autoplay ? "off" : "polite"} aria-atomic="true">
        <div key={current.href}>
          <small>{current.book}{current.minutes ? " · 约 " + current.minutes + " 分钟" : ""}</small>
          <h3><Link href={current.href}>{current.title}</Link></h3>
          {current.summary && <p>{current.summary}</p>}
          <Link className="btn btn-primary" href={current.href}>阅读本节 <ArrowRight size={15} color="var(--lime)" /></Link>
        </div>
      </div>
      {current.drone ? <DroneStage /> : <div className="page-fan" aria-hidden>
        {Array.from({ length: 14 }, (_, i) => <i key={i} style={{ transform: `rotate(${i * 6 - 36}deg)` }} />)}
      </div>}
    </div>
  </section>;
}

export function FlightDeck({ lessons, updates, children }: {
  lessons: Lesson[];
  updates: {title: string; href: string}[];
  children: React.ReactNode;
}) {
  const scope = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  useGSAP(() => {
    const motion = gsap.matchMedia();
    motion.add("(prefers-reduced-motion: no-preference)", () => {
      const container = scope.current!;
      if (!container.querySelector(".paper-panel")) return;
      gsap.from(container.querySelectorAll(".paper-panel"), {
        y: 20, duration: .6, stagger: .08, ease: "power2.out",
        scrollTrigger: { trigger: container, start: "top 98%", once: true },
      });
      const art = container.querySelector(".tour-body");
      if (art) gsap.fromTo(art.querySelectorAll(".airspace,.page-fan"), { y: 10 }, { y: -10, ease: "none",
        scrollTrigger: { trigger: container, start: "top bottom", end: "bottom top", scrub: .6 } });
    });
    return () => motion.revert();
  }, { scope, dependencies: [lessons.length], revertOnUpdate: true });

  return <div ref={scope} className="flight-deck">
    <div className="home-panels">
      {!!lessons.length && <Tour lessons={lessons} />}
      {children}
    </div>
    {!!updates.length && <div className="bulletin">
      <b><Orbit size={15} />最近更新</b>
      <div className="marquee-clip">
        <div className="marquee" style={{ animationPlayState: paused ? "paused" : undefined }}>
          {[0, 1].map(copy => <div key={copy} aria-hidden={copy === 1}>
            {updates.map(item => <Link tabIndex={copy ? -1 : 0} key={item.href} href={item.href}>{item.title}</Link>)}
          </div>)}
        </div>
      </div>
      <button aria-label={paused ? "播放更新" : "暂停更新"} onClick={() => setPaused(!paused)}>
        {paused ? <Play size={14} /> : <Pause size={14} />}
      </button>
    </div>}
  </div>;
}
