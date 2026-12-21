"use client";

import { useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import type { HardwareItem } from "@drone/ui";
import { HardwareView } from "@drone/ui/hardware-view";
import "./atlas.css";

export function HardwareShelf({ name, items, back, initial }: {
  name: string; items: HardwareItem[]; back: string; initial: string;
}) {
  const [index, setIndex] = useState(() => Math.max(0, items.findIndex(item => item.id === initial)));
  const track = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const active = useRef(index);
  const swipeStart = useRef<number | null>(null);
  const dragged = useRef(false);
  const frame = useRef(0);

  function show(next: number, instant = false) {
    const box = track.current;
    if (!box || next < 0 || next >= items.length) return;
    box.scrollTo({ left: box.clientWidth * next,
      behavior: instant || matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }
  useLayoutEffect(() => {
    const box = track.current!;
    let width = box.clientWidth;
    show(active.current, true);
    const observer = new ResizeObserver(() => {
      if (width === box.clientWidth) return;
      width = box.clientWidth;
      show(active.current, true);
    });
    observer.observe(box);
    return () => { observer.disconnect(); cancelAnimationFrame(frame.current); };
  }, []);
  useLayoutEffect(() => {
    const row = strip.current!;
    const tab = row.children[index] as HTMLElement;
    row.scrollTo({ left: tab.offsetLeft + (tab.clientWidth - row.clientWidth) / 2, behavior: "instant" });
  }, [index]);

  function scroll() {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const box = track.current!;
      const next = Math.round(box.scrollLeft / box.clientWidth);
      if (!items[next] || next === active.current) return;
      active.current = next;
      setIndex(next);
      const url = new URL(window.location.href);
      url.searchParams.set("hardware", items[next].id);
      window.history.replaceState(null, "", url);
    });
  }
  return <section className="hw-book" aria-label={name}>
    <header>
      <div className="hw-crumb">
        <Link href={back} title="返回书架"><ArrowLeft size={16} />书架</Link>
        <i /><h1>{name}</h1>
      </div>
      <div className="hw-strip" role="group" aria-label="选择硬件" ref={strip}>
        {items.map((item, i) => <button type="button" key={item.id}
          aria-pressed={i === index} onClick={() => show(i)} title={item.name}>
          <span>{String(i + 1).padStart(2, "0")}</span>{item.name}
        </button>)}
      </div>
      {items.length > 1 && <div className="hw-pager">
        <span aria-live="polite">{index + 1} / {items.length}</span>
        <button aria-label="上一款硬件" disabled={index === 0} onClick={() => show(index - 1)}><ChevronLeft size={16} /></button>
        <button aria-label="下一款硬件" disabled={index === items.length - 1} onClick={() => show(index + 1)}><ChevronRight size={16} /></button>
      </div>}
    </header>
    <div className="hw-track" ref={track} onScroll={scroll} role="region" aria-label="横向滚动切换硬件" tabIndex={0}
      onPointerDown={e => {
        swipeStart.current = null;
        dragged.current = false;
        if (e.pointerType === "mouse" && e.button === 0 && items.length > 1 &&
          !(e.target as Element).closest(".at-viewport,.at-tools,.at-focus,.at-actions,dialog:modal,a")) {
          swipeStart.current = e.clientX;
        }
      }}
      onPointerMove={e => {
        if (swipeStart.current === null || e.buttons !== 1) return;
        const distance = e.clientX - swipeStart.current;
        if (Math.abs(distance) < 38) return;
        swipeStart.current = null;
        dragged.current = true;
        show(index + (distance < 0 ? 1 : -1));
      }}
      onPointerUp={() => { swipeStart.current = null; }}
      onClickCapture={e => {
        if (!dragged.current || e.detail === 0) return;
        e.preventDefault(); e.stopPropagation();
      }}
      onKeyDown={e => {
        if (e.target !== e.currentTarget || !["ArrowRight","ArrowLeft"].includes(e.key)) return;
        e.preventDefault();
        show(index + (e.key === "ArrowRight" ? 1 : -1));
      }}>
      {items.map((item, i) => <div key={item.id} className="hw-slide" inert={i !== index}>
        {i === index ? <HardwareView item={item} /> : <div className="hw-other">{item.name}</div>}
      </div>)}
    </div>
    <footer>{items[index].visual !== "quadcopter"
      ? <Link className="btn" href={"/?view=design&hardware=" + encodeURIComponent(items[index].id)}>用这款硬件练习画板 <ChevronRight size={14}/></Link>
      : <span>{items.length > 1 && "左右滑动切换硬件"}</span>}
      {items[index].visual === "quadcopter" ? <span>航拍机结构示意 · 转桨为慢速演示</span> :
        items[index].visual !== "image" && items[index].visual !== "glb" &&
        <span>教学示意模型 · 尺寸与布线以原厂资料为准</span>}</footer>
  </section>;
}
