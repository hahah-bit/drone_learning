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
  description: "按学习章节整理的无人机从 0 到 1 最终流程教程目录。",
};

type SearchParamsRecord = Record<string, string | string[] | undefined>;

function firstParam(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return val[0] ?? "";
  return val ?? "";
}

function ChapterDocRows({
  chapter,
  docMetaMap,
  depth = 0,
}: {
  chapter: NavChapter;
  docMetaMap: Map<string, DocumentListItem>;
  depth?: number;
}) {
  const workflowDocs = (chapter.documents ?? []).filter(
    (doc) => !doc.type || doc.type === "workflow",
  );
  const visibleChildren = (chapter.children ?? []).filter(
    (child) => countChapterDocs(child, "workflow") > 0,
  );

  if (workflowDocs.length === 0 && visibleChildren.length === 0) {
    return null;
  }

  return (
    <div>
      {depth > 0 ? <h3 className="chapter-sub-title">{chapter.title}</h3> : null}
      {workflowDocs.length > 0 ? (
        <ul className="row-list">
          {workflowDocs.map((doc) => {
            const meta = docMetaMap.get(doc.slug);
            const dateStr = formatDate(meta?.updated_at || meta?.published_at);
            const tags = Array.isArray(meta?.tags) ? meta.tags : [];
            return (
              <li key={doc.slug} className="row-item">
                <div className="row-head">
                  <Link
                    href={docHref({ slug: doc.slug, type: "workflow" })}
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
  const [sp, navigation, docsRes] = await Promise.all([
    searchParams,
    getNavigation(),
    getDocuments({ type: "workflow", page: 1, page_size: 100 }),
  ]);

  const chapters = (navigation?.chapters ?? []).filter(
    (ch) => countChapterDocs(ch, "workflow") > 0,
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
            "按学习顺序整理的最终流程教程，点击章节可快速定位对应内容。"}
        </p>
      </header>

      {chapters.length === 0 ? (
        <p className="empty-line">暂无已发布的教程章节。</p>
      ) : (
        <div className="docs-layout">
          <aside className="sticky-sidebar docs-sidebar glass" aria-label="章节导航">
            <div className="sidebar-heading">章节导航</div>
            <ul className="chapter-nav-list">
              <li>
                <Link
                  href="/tutorials"
                  className={`chapter-nav-link ${!activeChapter ? "chapter-nav-link-active" : ""}`}
                  aria-current={!activeChapter ? "page" : undefined}
                >
                  <span>全部章节</span>
                  <span className="chapter-nav-count">{chapters.length}</span>
                </Link>
              </li>
              {chapters.map((chapter, idx) => {
                const num = String(idx + 1).padStart(2, "0");
                const count = countChapterDocs(chapter, "workflow");
                const isActive = activeChapter?.id === chapter.id;
                return (
                  <li key={chapter.id}>
                    <Link
                      href={`/tutorials?chapter=${encodeURIComponent(chapter.id)}`}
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
              const count = countChapterDocs(chapter, "workflow");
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
                        href="/tutorials"
                        className="section-more"
                        style={{ marginLeft: "auto" }}
                      >
                        查看全部章节
                      </Link>
                    ) : null}
                  </div>
                  <ChapterDocRows chapter={chapter} docMetaMap={docMetaMap} />
                </section>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
