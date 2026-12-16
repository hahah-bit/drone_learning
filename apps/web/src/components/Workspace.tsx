"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight, BookOpen, Bot, BookMarked, ChevronsUpDown, ChevronRight, CircleDot,
  Compass, Drone, FolderClosed, Globe2, LayoutGrid, Menu, PanelLeft, Search, Sparkles, X,
} from "lucide-react";
import { countChapterDocs, docHref, type NavChapter } from "@/lib/api";

const sections = [
  { name: "学习概览", href: "/", icon: LayoutGrid },
  { name: "教程目录", href: "/tutorials", icon: BookOpen },
  { name: "实践笔记", href: "/tutorials?type=process", icon: BookMarked },
  { name: "问题与解决", href: "/issues", icon: CircleDot },
  { name: "外部资源", href: "/resources", icon: Globe2 },
];

export function Workspace({ name, chapters, adminUrl, children }: {
  name: string;
  chapters: NavChapter[];
  adminUrl: string;
  children: React.ReactNode;
}) {
  const path = usePathname();
  const params = useSearchParams();
  const isNote = path.startsWith("/process/") || (path === "/tutorials" && params.get("type") === "process");
  const current = isNote ? sections[2] : sections.find((s) => path === s.href || path.startsWith(s.href + "/"));
  const [compact, setCompact] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [flyout, setFlyout] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const assistant = useRef<HTMLDialogElement>(null);
  const counts = ["workflow", "process", "issue"].map(type =>
    chapters.reduce((n, ch) => n + countChapterDocs(ch, type), 0)
  );

  useEffect(() => {
    setDrawer(false);
    setFlyout(false);
    assistant.current?.close();
  }, [path, params]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setDrawer(false); setFlyout(false); }
      const editing = event.target instanceof Element && event.target.closest("input,textarea,[contenteditable]");
      if (event.key !== "/" || editing || assistant.current?.open) return;
      event.preventDefault();
      setCompact(false);
      if (matchMedia("(max-width:1000px), (max-height:540px)").matches) setDrawer(true);
      requestAnimationFrame(() => search.current?.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggle = () => setCompact(value => !value);
  const openAssistant = () => assistant.current?.showModal();
  return (
    <div className={["deck", "academy", compact && "compact", drawer && "drawer-open"].filter(Boolean).join(" ")}>
      <aside className="rail" aria-label="快捷导航">
        <div className="rail-dark">
          <Link href="/" className="rail-action rail-brand" aria-label="返回首页"><Drone size={26} /></Link>
          {sections.map(({ href, icon: Icon, name }) => (
            <Link href={href} key={href} aria-label={name} className={current?.href === href ? "rail-action active" : "rail-action"}>
              <Icon size={18} strokeWidth={1.6} />
            </Link>
          ))}
          <button className="rail-action" aria-label="打开 SAG 助手" onClick={openAssistant}><Sparkles size={18} /></button>
        </div>
        <div className="rail-spine" aria-hidden="true">DRONE LAB</div>
        <button className="rail-action rail-foot" onClick={toggle} aria-label={compact ? "展开导航" : "收起导航"}><PanelLeft size={18} /></button>
      </aside>
      {drawer && <button className="drawer-shade" aria-label="关闭导航" onClick={() => setDrawer(false)} />}
      <aside className="atlas" aria-label="学习导航">
        <Link href="/" className="atlas-brand"><span className="icon-tile"><Drone size={23} /></span>
          <span>{name}<small>学习工作台</small></span>
        </Link>
        <form className="atlas-search" action="/search" role="search">
          <Search size={15} />
          <input type="search" name="q" ref={search} placeholder="搜索全部内容" aria-label="站内搜索" required />
          <kbd>/</kbd>
        </form>
        <nav aria-label="主导航" onClick={() => setDrawer(false)}>
          <p className="atlas-label">学习空间</p>
          {sections.map(({href, name, icon: Icon}, index) => (
            <Link key={href} href={href} className={current?.href === href ? "atlas-item active" : "atlas-item"}
              aria-current={current?.href === href ? "page" : undefined}>
              <Icon size={16} strokeWidth={1.7} />{name}
              {index > 0 && index < 4 && <small className={index === 3 ? "lime-mark" : ""}>{counts[index-1]}</small>}
            </Link>
          ))}
          {chapters.length > 0 && <><div className="atlas-rule" /><p className="atlas-label">学习章节</p></>}
          {chapters.map(ch => {
            const query = new URLSearchParams({chapter: ch.id});
            const workflows = countChapterDocs(ch, "workflow");
            const notes = countChapterDocs(ch, "process");
            if (!workflows && notes) query.set("type", "process");
            const href = (workflows || notes ? "/tutorials?" : "/issues?") + query;
            return <Link key={ch.id} className={params.get("chapter") === ch.id ? "atlas-item active" : "atlas-item"} href={href}>
              <FolderClosed size={15} strokeWidth={1.6} />{ch.title}<small>{countChapterDocs(ch)}</small>
            </Link>;
          })}
        </nav>
        <div className="atlas-bottom">
          <a href={adminUrl} className="atlas-item"><Compass size={16} />管理端<small><ArrowUpRight size={15} /></small></a>
        </div>
      </aside>
      <div className="desk">
        <header className="desk-head">
          <div className="desk-path">
            <button className="desk-menu" onClick={() => setDrawer(true)} aria-label="打开导航"><Menu size={21} /></button>
            <button className="desktop-collapse" onClick={toggle} aria-label="切换侧栏"><PanelLeft size={16} /></button>
            <Link className="desk-parent" href="/">学习空间</Link>
            <ChevronRight size={13} className="desk-parent" />
            <strong>{current?.name || "站内搜索"}</strong>
          </div>
          <div className="desk-commands">
            <Link className="mobile-search" aria-label="搜索" href="/search"><Search size={17} /></Link>
            <div className="quick-menu" onPointerEnter={e => { if (e.pointerType === "mouse") setFlyout(true); }} onMouseLeave={() => setFlyout(false)}
              onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFlyout(false); }}>
              <button className="btn" aria-expanded={flyout} onClick={() => setFlyout(value => !value)}>
                <BookOpen size={15} />快速阅读<ChevronsUpDown size={13} />
              </button>
              {flyout && <div className="quick-panel">
                <div className="card">
                  {chapters.map(ch => {
                    const doc = ch.documents?.[0];
                    if (!doc) return null;
                    return <Link onClick={() => setFlyout(false)} key={ch.id} href={docHref(doc)} className="atlas-item">{doc.title}</Link>;
                  })}
                  <Link href="/tutorials" className="atlas-item">查看全部教程 <ChevronRight size={15} /></Link>
                </div>
              </div>}
            </div>
            <button className="btn btn-primary" onClick={openAssistant}><Sparkles size={15} color="var(--lime)" />SAG 助手</button>
          </div>
        </header>
        <main className="site-main">{children}</main>
        <footer className="site-footer"><div className="site-footer-inner"><span>{name}</span>
          <div className="footer-links"><Link href="/tutorials">教程</Link><Link href="/issues">问题</Link><Link href="/resources">资源</Link><a href={adminUrl}>管理端</a></div>
        </div></footer>
      </div>
      <dialog ref={assistant} className="agent-preview" onClick={e => { if (e.target === assistant.current) assistant.current.close(); }}>
        <div>
          <button className="close-preview" aria-label="关闭" onClick={() => assistant.current?.close()}><X size={19} /></button>
          <span className="icon-tile"><Bot size={24} /></span>
          <h2>SAG 助手</h2>
          <p>学习空间的问答即将开放。目前可以搜索已发布的教程、笔记和问题。</p>
          <form action="/search" className="atlas-search">
            <input type="search" name="q" placeholder="搜索学习资料" required aria-label="搜索学习资料" />
            <button type="submit" aria-label="搜索"><Search size={18} /></button>
          </form>
        </div>
      </dialog>
    </div>
  );
}
