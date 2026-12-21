"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, BookMarked, BookOpen, Bot, ChevronDown, CircleDot, CircuitBoard, Globe2, Library, Route, Search, Sparkles, X } from "lucide-react";
import { shelfHref } from "@/lib/api";
import { installSiteAgent } from "@/lib/siteAgent";

const links = [
  { name: "书架", href: "/", icon: Library },
  { name: "教程", href: "/tutorials", icon: BookOpen },
  { name: "笔记", href: "/tutorials?type=process", icon: BookMarked },
  { name: "流程", href: "/process", icon: Route },
  { name: "问题", href: "/issues", icon: CircleDot },
  { name: "资源", href: "/resources", icon: Globe2 },
  { name: "在线设计", href: "/?view=design", icon: CircuitBoard },
];
const assistantName = "无所不知得范爸爸";

export function Workspace({ name, topics, adminUrl, children }: {
  name: string;
  topics: string[];
  adminUrl: string;
  children: React.ReactNode;
}) {
  const path = usePathname();
  const router = useRouter();
  useEffect(() => installSiteAgent(href => router.push(href)), [router]);
  const params = useSearchParams();
  const [open, setOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const assistant = useRef<HTMLDialogElement>(null);
  const designing = path === "/" && params.get("view") === "design";
  const active = designing ? links.at(-1) : path === "/" || (path === "/tutorials" && params.has("book")) ? links[0]
    : path.startsWith("/process/") || (path === "/tutorials" && params.get("type") === "process") ? links[2]
    : links.find(({ href }) => path === href || path.startsWith(href + "/"));

  useEffect(() => {
    setOpen(false);
    assistant.current?.close();
  }, [path, params]);

  useEffect(() => {
    function listen(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
      const editing = e.target instanceof Element && e.target.closest("input,textarea,[contenteditable]");
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || editing || assistant.current?.open) return;
      e.preventDefault();
      search.current?.focus();
    }
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  return (
    <div className="deck academy">
      <header className="reader-header">
        <Link href="/" className="reader-brand" title={name}>
          <span className="icon-tile"><Library size={22} strokeWidth={1.8} /></span>
          <span>{name}</span>
        </Link>
        <nav className="reader-links" aria-label="主导航">
          {links.map(link => {
            const { href, icon: Icon, name } = link;
            const hasMenu = href === "/" && topics.length > 0;
            return (
              <div key={href} className={active === link ? "reader-tab on" : "reader-tab"}
                onPointerEnter={e => { if (hasMenu && e.pointerType === "mouse") setOpen(true); }}
                onMouseLeave={() => setOpen(false)}
                onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
                <Link href={href} aria-current={active === link ? "page" : undefined} onClick={() => setOpen(false)}>
                  <Icon size={16} strokeWidth={1.7} />{name}
                </Link>
                {hasMenu && <>
                  <button aria-label="按主题浏览书架" aria-expanded={open}
                    onClick={() => setOpen(value => !value)}><ChevronDown size={13} /></button>
                  {open && <div className="reader-flyout">
                    <div className="card">
                      {topics.map(topic => <Link key={topic} href={shelfHref(topic)} onClick={() => setOpen(false)}>
                        {topic}<ArrowUpRight size={14} />
                      </Link>)}
                    </div>
                  </div>}
                </>}
              </div>
            );
          })}
        </nav>
        <div className="reader-tools">
          <form className="atlas-search" action="/search" role="search">
            <Search size={15} />
            <input type="search" name="q" ref={search} placeholder="搜索书与文章" aria-label="站内搜索" required />
            <kbd>/</kbd>
          </form>
          <button className="btn btn-primary" aria-label={assistantName} title={assistantName}
            onClick={() => designing ? window.dispatchEvent(new Event("pcb-assistant")) : assistant.current?.showModal()}>
            <Sparkles size={16} color="var(--lime)" /> <span>助手</span>
          </button>
        </div>
      </header>
      <main className="site-main">{children}</main>
      <footer className="site-footer">
        <div className="site-footer-inner">
          <span>{name}</span>
          <div className="footer-links">
            <Link href="/search">站内搜索</Link>
            <a href={adminUrl}>管理端 <ArrowUpRight size={13} /></a>
          </div>
        </div>
      </footer>
      <dialog ref={assistant} aria-labelledby="assistant-title" className="agent-preview"
        onClick={e => { if (e.target === assistant.current) assistant.current.close(); }}>
        <div>
          <button className="close-preview" aria-label="关闭" onClick={() => assistant.current?.close()}><X size={19} /></button>
          <span className="icon-tile"><Bot size={24} /></span>
          <h2 id="assistant-title">{assistantName}</h2>
          <p>公开问答暂未开放。可以先搜索书架上的书籍、教程、笔记和问题。</p>
          <p><Link href="/?view=design">进入在线设计，用中文绘制 PCB →</Link></p>
          <form action="/search" className="atlas-search">
            <input type="search" name="q" placeholder="搜索学习资料" required aria-label="搜索学习资料" />
            <button type="submit" aria-label="搜索"><ArrowRight size={18} /></button>
          </form>
        </div>
      </dialog>
    </div>
  );
}
