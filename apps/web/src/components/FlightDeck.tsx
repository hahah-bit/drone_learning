"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { ArrowDownRight, ArrowRight, Box, Layers, Orbit, Pause, Play, Scan } from "lucide-react";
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

export type Lesson = { chapter: string; title: string; href: string; summary: string; minutes?: number };
export function FlightDeck({ name, description, lessons, updates, children, startHref }: {
  startHref?: string;
  name: string;
  description: string;
  lessons: Lesson[];
  updates: {title: string; href: string}[];
  children: React.ReactNode;
}) {
  const scope = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const reel = useRef<HTMLDivElement>(null);
  useGSAP(() => {
    const motion = gsap.matchMedia();
    motion.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.from(".launch-copy > *", { opacity: 0, y: 16, stagger: .08, duration: .6, ease: "power3.out" });
      gsap.from(".orbit-ground", { scale: .4, opacity: 0, duration: 1.2, ease: "expo.out" });
      gsap.to(".vehicle", { yPercent: 21, ease: "none", scrollTrigger: {
        trigger: ".launch", start: "top top", end: "bottom top", scrub: .6,
      }});
      gsap.utils.toArray<HTMLElement>(".reveal").forEach(el => {
        gsap.from(el, { y: 26, opacity: 0, duration: .65, ease: "power2.out",
          scrollTrigger: { trigger: el, start: "top 96%", once: true } });
      });
    });
    motion.add("(min-width: 1001px) and (min-height: 630px) and (prefers-reduced-motion: no-preference)", () => {
      const track = reel.current;
      if (!track || lessons.length < 2) return;
      const distance = () => track.scrollWidth - track.clientWidth;
      gsap.to(track, { scrollLeft: distance, ease: "none", scrollTrigger: {
        trigger: ".story", start: "top 22%", end: () => "+=" + distance()*.68, scrub: .38,
        pin: true, invalidateOnRefresh: true, anticipatePin: 1,
      }});
    });
    let lastWidth = scope.current!.clientWidth;
    let timer: number | undefined;
    const resize = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      if (lastWidth === width) return;
      lastWidth = width;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => ScrollTrigger.refresh(), 120);
    });
    resize.observe(scope.current!);
    return () => {
      window.clearTimeout(timer);
      resize.disconnect();
      motion.revert();
    };
  }, { scope, dependencies: [lessons.length], revertOnUpdate: true });

  return <div ref={scope} className="flight-deck">
    <section className="launch">
      <div className="launch-core">
        <div className="launch-copy">
          <div className="launch-mark"><i />四旋翼实践课程</div>
          <h1>{name}</h1>
          <p>{description}</p>
          <div className="launch-actions">
            <Link className="btn btn-primary" href={startHref || lessons[0]?.href || "/tutorials"}>开始阅读<ArrowRight size={17} /></Link>
            {lessons.length > 0 && <a href="#course" className="story-link">课程导览<ArrowDownRight size={15} /></a>}
          </div>
        </div>
        <DroneStage />
      </div>
      {updates.length > 0 && <div className="bulletin">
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
    </section>
    {children}
    {lessons.length > 0 && <section className="story" id="course">
      <div className="story-title"><h2>课程导览</h2><span>{progress+1} / {lessons.length}</span></div>
      <div className="story-reel" ref={reel} tabIndex={0} aria-label="按章节横向浏览"
        onScroll={e => {
          const track = e.currentTarget;
          const fraction = track.scrollLeft / Math.max(1, track.scrollWidth - track.clientWidth);
          setProgress(Math.round(fraction*(lessons.length-1)));
        }}>
        {lessons.map((lesson, i) => <Link key={lesson.href} href={lesson.href} className="story-step">
          <div className="story-index">{String(i+1).padStart(2,"0")}</div>
          <div><small>{lesson.chapter}{lesson.minutes ? " · 约 " + lesson.minutes + " 分钟" : ""}</small>
            <h3>{lesson.title}</h3><p>{lesson.summary}</p>
            <span>阅读本节 <ArrowRight size={16} /></span>
          </div>
        </Link>)}
      </div>
      <div className="story-meter" aria-hidden="true">{lessons.map((item, i) => <i key={item.href} className={i <= progress ? "on" : ""} />)}</div>
    </section>}
  </div>;
}
