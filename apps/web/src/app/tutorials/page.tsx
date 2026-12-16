import type { Metadata } from "next";
import Link from "next/link";
import {
  countChapterDocs,
  docHref,
  formatDate,
  getDocuments,
  getNavigation,
  type DocumentListItem,
  type NavChapter,
} from "@/lib/api";

export const metadata: Metadata = {
  title: "教程目录",
  description: "按学习章节整理的无人机从 0 到 1 教程与实践笔记。",
};

type SearchParamsRecord = Record<string, string | string[] | undefined>;
const CONTENT_TABS = [
  { type: "workflow", label: "最终流程" },
  { type: "process", label: "实践笔记" },
] as const;
type TutorialType = (typeof CONTENT_TABS)[number]["type"];

function firstParam(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return val[0] ?? "";
  return val ?? "";
}

function tutorialsHref(type: TutorialType, chapterId?: string): string {
  const params = new URLSearchParams();
  if (type === "process") params.set("type", type);
  if (chapterId) params.set("chapter", chapterId);
  const query = params.toString();
  return query ? `/tutorials?${query}` : "/tutorials";
}

function ChapterDocRows({
  chapter,
  docMetaMap,
  type,
  depth = 0,
}: {
  chapter: NavChapter;
  docMetaMap: Map<string, DocumentListItem>;
  type: TutorialType;
  depth?: number;
}) {
  const docs = (chapter.documents ?? []).filter(
    (doc) => (doc.type ?? "workflow") === type,
  );
  const visibleChildren = (chapter.children ?? []).filter(
    (child) => countChapterDocs(child, type) > 0,
  );

  if (docs.length === 0 && visibleChildren.length === 0) {
    return null;
  }

  return (
    <div>
      {depth > 0 ? <h3 className="chapter-sub-title">{chapter.title}</h3> : null}
      {docs.length > 0 ? (
        <ul className="row-list">
          {docs.map((doc) => {
            const meta = docMetaMap.get(doc.slug);
            const dateStr = formatDate(meta?.updated_at || meta?.published_at);
            const tags = Array.isArray(meta?.tags) ? meta.tags : [];
            return (
              <li key={doc.slug} className="row-item">
                <div className="row-head">
                  <Link
                    href={docHref({ slug: doc.slug, type })}
                    className="row-title"
                  >
                    {doc.title}
                  </Link>
                </div>
                {meta?.summary ? <p className="row-summary">{meta.summary}</p> : null}
                {dateStr || tags.length > 0 ? (
                  <div className="row-meta">
                    {dateStr ? <span>更新于 {dateStr}</span> : null}
                    {tags.length > 0 ? (
                      <div className="meta-tags">
                        {tags.slice(0, 5).map((tag) => (
                          <span key={tag} className="meta-tag">
                            #{tag}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {visibleChildren.map((child) => (
        <ChapterDocRows
          key={child.id}
          chapter={child}
          docMetaMap={docMetaMap}
          type={type}
          depth={depth + 1}
        />
      ))}
    </div>
  );
}

export default async function TutorialsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParamsRecord>;
}) {
  const sp = await searchParams;
  const type = firstParam(sp.type) === "process" ? "process" : "workflow";
  const allHref = tutorialsHref(type);
  const [navigation, docsRes] = await Promise.all([
    getNavigation(),
    getDocuments({ type, page: 1, page_size: 100 }),
  ]);

  const chapters = (navigation?.chapters ?? []).filter(
    (ch) => countChapterDocs(ch, type) > 0,
  );

  const requestedChapter = firstParam(sp.chapter).trim();
  const activeChapter = chapters.find((ch) => ch.id === requestedChapter) ?? null;
  const displayedChapters = activeChapter ? [activeChapter] : chapters;

  const docMetaMap = new Map<string, DocumentListItem>();
  for (const item of docsRes?.items ?? []) {
    if (item?.slug) docMetaMap.set(item.slug, item);
  }

  return (
    <div className="container">
      <header className="page-header">
        <h1 className="page-title">教程目录</h1>
        <p className="page-subtitle">
          {navigation?.course?.description?.trim() ||
            "按章节浏览教程与实践笔记。"}
        </p>
      </header>

      <div className="toolbar">
        <nav className="filter-tabs" aria-label="教程内容类型">
          {CONTENT_TABS.map((tab) => (
            <Link
              key={tab.type}
              href={tutorialsHref(tab.type)}
              className={`filter-tab ${tab.type === type ? "filter-tab-active" : ""}`}
              aria-current={tab.type === type ? "page" : undefined}
            >
              {tab.label}
            </Link>
          ))}
        </nav>
      </div>

      {chapters.length === 0 ? (
        <p className="empty-line">{type === "process" ? "暂无已发布的实践笔记。" : "暂无已发布的教程章节。"}</p>
      ) : (
        <div className="docs-layout">
          <aside className="sticky-sidebar docs-sidebar glass" aria-label="章节导航">
            <div className="sidebar-heading">章节导航</div>
            <ul className="chapter-nav-list">
              <li>
                <Link
                  href={allHref}
                  className={`chapter-nav-link ${!activeChapter ? "chapter-nav-link-active" : ""}`}
                  aria-current={!activeChapter ? "page" : undefined}
                >
                  <span>全部章节</span>
                  <span className="chapter-nav-count">{chapters.length}</span>
                </Link>
              </li>
              {chapters.map((chapter, idx) => {
                const num = String(idx + 1).padStart(2, "0");
                const count = countChapterDocs(chapter, type);
                const isActive = activeChapter?.id === chapter.id;
                return (
                  <li key={chapter.id}>
                    <Link
                      href={tutorialsHref(type, chapter.id)}
                      className={`chapter-nav-link ${isActive ? "chapter-nav-link-active" : ""}`}
                      aria-current={isActive ? "page" : undefined}
                    >
                      <span>
                        <span className="chapter-nav-num">{num}</span>
                        {chapter.title}
                      </span>
                      <span className="chapter-nav-count">{count}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </aside>

          <div className="docs-main">
            {displayedChapters.map((chapter) => {
              const chapterIndex = chapters.findIndex((c) => c.id === chapter.id);
              const num = String(chapterIndex + 1).padStart(2, "0");
              const count = countChapterDocs(chapter, type);
              return (
                <section
                  key={chapter.id}
                  id={`chapter-${chapter.id}`}
                  className="chapter-section"
                >
                  <div className="chapter-section-head">
                    <span className="chapter-section-num">{num}</span>
                    <h2 className="chapter-section-title">{chapter.title}</h2>
                    <span className="roadmap-chapter-count">{count} 篇</span>
                    {activeChapter ? (
                      <Link
                        href={allHref}
                        className="section-more"
                        style={{ marginLeft: "auto" }}
                      >
                        查看全部章节
                      </Link>
                    ) : null}
                  </div>
                  <ChapterDocRows chapter={chapter} docMetaMap={docMetaMap} type={type} />
                </section>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
