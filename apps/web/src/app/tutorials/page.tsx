import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, BookOpen, Clock3, NotepadText } from "lucide-react";
import { chapterDocs, docHref, getNavigation, type NavChapter, type NavDocumentItem } from "@/lib/api";

export const metadata: Metadata = {
  title: "教程目录",
  description: "按学习章节整理的无人机从 0 到 1 教程与实践笔记。",
};

type SearchParams = Record<string, string | string[] | undefined>;

function first(value?: string | string[]) {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function LessonCard({ doc }: { doc: NavDocumentItem }) {
  const Icon = doc.type === "process" ? NotepadText : BookOpen;
  return (
    <Link href={docHref(doc)} className="lesson-card">
      {doc.cover_asset_id && <img src={"/api/v1/public/assets/" + encodeURIComponent(doc.cover_asset_id)} alt="" />}
      <div className="lesson-info">
        <div className="lesson-meta">
          <span><Icon size={16} />{doc.type === "process" ? "实践笔记" : "图文教程"}</span>
          {doc.reading_minutes && <span><Clock3 size={14} />约 {doc.reading_minutes} 分钟</span>}
        </div>
        <h3>{doc.title}</h3>
        {doc.summary && <p>{doc.summary}</p>}
        <div className="lesson-tags">
          {doc.tags?.slice(0, 3).map(tag => <small key={tag}>{tag}</small>)}
          <ArrowUpRight size={17} />
        </div>
      </div>
    </Link>
  );
}

function ChapterGroup({ chapter, type, active }: { chapter: NavChapter; type: string; active: boolean }) {
  const docs = chapterDocs(chapter, type);
  const query = new URLSearchParams();
  if (type === "process") query.set("type", type);
  if (!active) query.set("chapter", chapter.id);
  return (
    <section className="lesson-group">
      <header className="lesson-heading">
        <h2>{chapter.title}</h2>
        <Link href={query.size ? "/tutorials?" + query : "/tutorials"}>
          {active ? "全部章节" : "查看本章 · " + docs.length} <ArrowUpRight size={14} />
        </Link>
      </header>
      <div className="lesson-grid">
        {(active ? docs : docs.slice(0, 3)).map(doc => <LessonCard key={doc.slug} doc={doc} />)}
      </div>
    </section>
  );
}

export default async function TutorialsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const [sp, navigation] = await Promise.all([searchParams, getNavigation()]);
  const type = first(sp.type) === "process" ? "process" : "workflow";
  const chapters = navigation?.chapters?.filter(ch => chapterDocs(ch, type).length) ?? [];
  const active = chapters.find(ch => ch.id === first(sp.chapter));
  return (
    <div className="container library">
      <header className="page-header">
        <h1 className="page-title">教程目录</h1>
        <nav className="filter-tabs" aria-label="教程内容类型">
          {[["workflow","最终流程"], ["process","实践笔记"]].map(([key,label]) => (
            <Link key={key} href={key === "workflow" ? "/tutorials" : "/tutorials?type=process"}
              className={type === key ? "filter-tab filter-tab-active" : "filter-tab"} aria-current={type === key ? "page" : undefined}>
              {label}
            </Link>
          ))}
        </nav>
      </header>
      {!navigation ? <p className="empty-line">暂时无法读取课程，请稍后重试。</p>
        : chapters.length === 0 ? <p className="empty-line">{type === "process" ? "暂无已发布的实践笔记。" : "暂无已发布的教程章节。"}</p>
        : (active ? [active] : chapters).map(ch => <ChapterGroup key={ch.id} chapter={ch} type={type} active={Boolean(active)} />)}
    </div>
  );
}
