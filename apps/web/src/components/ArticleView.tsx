import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronRight,
  List,
} from "lucide-react";
import { docTypeLabel } from "@drone/ui";
import { extractToc, renderMarkdown, type TocItem } from "@drone/content-renderer";
import {
  countChapterDocs,
  docHref,
  formatDate,
  getDocument,
  getNavigation,
  issueStatusMeta,
  type AdjacentDocumentItem,
  type NavChapter,
  type NavDocumentItem,
} from "@/lib/api";

function flattenNavDocs(chapters: NavChapter[], onlyType?: string): NavDocumentItem[] {
  const result: NavDocumentItem[] = [];
  const walk = (nodes: NavChapter[]) => {
    for (const ch of nodes) {
      for (const doc of ch.documents ?? []) {
        if (!onlyType || !doc.type || doc.type === onlyType) {
          result.push(doc);
        }
      }
      if (ch.children?.length) walk(ch.children);
    }
  };
  walk(chapters);
  return result;
}

function ChapterNavTree({
  chapters,
  currentSlug,
  depth = 0,
}: {
  chapters: NavChapter[];
  currentSlug: string;
  depth?: number;
}) {
  const nonEmpty = chapters.filter((ch) => countChapterDocs(ch) > 0);
  if (nonEmpty.length === 0) return null;

  return (
    <div className={depth > 0 ? "nav-tree-sub" : undefined}>
      {nonEmpty.map((chapter) => {
        const docs = chapter.documents ?? [];
        const children = chapter.children ?? [];
        return (
          <div key={chapter.id}>
            <div className="nav-tree-chapter">{chapter.title}</div>
            {docs.length > 0 ? (
              <ul className="nav-tree-list">
                {docs.map((item) => {
                  const active = item.slug === currentSlug;
                  return (
                    <li key={item.slug}>
                      <Link
                        href={docHref(item)}
                        className={`nav-tree-link ${active ? "nav-tree-link-active" : ""}`}
                        aria-current={active ? "page" : undefined}
                      >
                        {item.title}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {children.length > 0 ? (
              <ChapterNavTree
                chapters={children}
                currentSlug={currentSlug}
                depth={depth + 1}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function TocList({ items }: { items: TocItem[] }) {
  if (items.length === 0) {
    return (
      <p className="muted small" style={{ margin: "0 10px" }}>
        暂无目录
      </p>
    );
  }

  return (
    <ul className="toc-list">
      {items.map((item, idx) => {
        const levelClass =
          item.level >= 4
            ? "toc-level-4"
            : item.level === 3
              ? "toc-level-3"
              : item.level === 2
                ? "toc-level-2"
                : "";
        return (
          <li key={`${item.id}-${idx}`} className={`toc-item ${levelClass}`}>
            <a href={`#${item.id}`}>{item.text}</a>
          </li>
        );
      })}
    </ul>
  );
}

export async function buildArticleMetadata(
  slug: string,
  fallbackSection: string,
): Promise<Metadata> {
  const doc = await getDocument(slug);
  if (!doc) {
    return {
      title: `未找到文档 - ${fallbackSection}`,
      description: "请求的文档不存在或尚未公开发布。",
    };
  }
  const typeText = docTypeLabel(doc.type || "workflow");
  return {
    title: doc.title || slug,
    description: doc.summary?.trim() || `${typeText}：${doc.title || slug}`,
  };
}

export async function ArticleView({
  slug,
  sectionHref,
  sectionLabel,
}: {
  slug: string;
  sectionHref: string;
  sectionLabel: string;
}) {
  const [doc, navigation] = await Promise.all([getDocument(slug), getNavigation()]);

  if (!doc) {
    notFound();
  }

  const expectedType = sectionHref.includes("type=process") ? "process" : sectionHref === "/issues" ? "issue" : "workflow";
  if ((doc.type ?? "workflow") !== expectedType) redirect(docHref(doc));

  const bodyMd = doc.body_md ?? "";
  const html = renderMarkdown(bodyMd);
  const toc = extractToc(bodyMd);
  const chapters = (navigation?.chapters ?? []).filter((ch) => countChapterDocs(ch) > 0);
  const tags = Array.isArray(doc.tags) ? doc.tags.filter(Boolean) : [];
  const related = Array.isArray(doc.related) ? doc.related.filter((r) => r?.slug) : [];
  const updatedStr = formatDate(doc.updated_at || doc.published_at);
  const docType = doc.type || "workflow";
  const issueSt = docType === "issue" ? issueStatusMeta(doc.issue_status) : null;
  const coverUrl = doc.cover_asset_id
    ? `/api/v1/public/assets/${encodeURIComponent(doc.cover_asset_id)}`
    : null;

  let prevDoc: AdjacentDocumentItem | null = doc.prev?.slug ? doc.prev : null;
  let nextDoc: AdjacentDocumentItem | null = doc.next?.slug ? doc.next : null;

  if (!prevDoc && !nextDoc && chapters.length > 0) {
    const seq = flattenNavDocs(chapters, docType);
    const currentIdx = seq.findIndex((item) => item.slug === doc.slug);
    if (currentIdx !== -1) {
      if (currentIdx > 0) prevDoc = seq[currentIdx - 1];
      if (currentIdx < seq.length - 1) nextDoc = seq[currentIdx + 1];
    }
  }

  return (
    <div className="container-article">
      <div className="article-mobile-drawers">
        {chapters.length > 0 ? (
          <details className="glass mobile-drawer drawer-chapter-only">
            <summary>
              <span className="meta-inline">
                <BookOpen size={14} aria-hidden="true" />
                <span>章节导航</span>
              </span>
              <span className="muted small">展开</span>
            </summary>
            <div className="mobile-drawer-body">
              <ChapterNavTree chapters={chapters} currentSlug={doc.slug} />
            </div>
          </details>
        ) : null}

        {toc.length > 0 ? (
          <details className="glass mobile-drawer drawer-toc-only">
            <summary>
              <span className="meta-inline">
                <List size={14} aria-hidden="true" />
                <span>页内目录（{toc.length}）</span>
              </span>
              <span className="muted small">展开</span>
            </summary>
            <div className="mobile-drawer-body">
              <TocList items={toc} />
            </div>
          </details>
        ) : null}
      </div>

      <div className="article-layout">
        <aside className="sticky-sidebar article-chapter-aside glass" aria-label="章节导航">
          <div className="sidebar-heading">章节导航</div>
          {chapters.length > 0 ? (
            <ChapterNavTree chapters={chapters} currentSlug={doc.slug} />
          ) : (
            <p className="muted small" style={{ margin: "0 10px" }}>
              暂无章节
            </p>
          )}
        </aside>

        <article className="article-surface">
          <header className="article-header">
            <nav aria-label="面包屑导航" className="article-breadcrumb">
              <Link href="/">首页</Link>
              <ChevronRight size={13} aria-hidden="true" />
              <Link href={sectionHref}>{sectionLabel}</Link>
            </nav>

            <h1 className="article-title">{doc.title || doc.slug}</h1>

            {doc.summary ? <p className="article-summary">{doc.summary}</p> : null}

            <div className="article-meta">
              <span className="pill-label">{docTypeLabel(docType)}</span>
              {issueSt ? (
                <span className={`badge badge-${issueSt.tone}`}>{issueSt.label}</span>
              ) : null}
              {updatedStr ? <span>更新于 {updatedStr}</span> : null}
              {tags.length > 0 ? (
                <div className="meta-tags">
                  {tags.map((tag) => (
                    <span key={tag} className="meta-tag">
                      #{tag}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            {doc.environment ? (
              <div className="article-env">适用环境：{doc.environment}</div>
            ) : null}
          </header>

          {coverUrl ? (
            <img
              src={coverUrl}
              alt={doc.title || "文章封面"}
              className="article-cover"
            />
          ) : null}

          <div className="article-body">
            {bodyMd.trim() ? (
              <div className="prose" dangerouslySetInnerHTML={{ __html: html }} />
            ) : (
              <p className="muted">本文暂无正文内容。</p>
            )}
          </div>

          {related.length > 0 ? (
            <section className="article-related" aria-label="关联内容">
              <h2 className="article-related-title">关联内容</h2>
              <ul className="related-list">
                {related.map((item) => (
                  <li key={`${item.type || "doc"}-${item.slug}`} className="related-item">
                    <Link href={docHref(item)} className="related-link">
                      <span>{item.title || item.slug}</span>
                      <span className="pill-label">
                        {docTypeLabel(item.type || "workflow")}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {prevDoc || nextDoc ? (
            <nav className="article-pager" aria-label="前后篇导航">
              {prevDoc?.slug ? (
                <Link
                  href={docHref({ slug: prevDoc.slug, type: prevDoc.type || docType })}
                  className="pager-link"
                >
                  <span className="pager-dir">
                    <ArrowLeft size={13} aria-hidden="true" />
                    <span>上一篇</span>
                  </span>
                  <span className="pager-title">{prevDoc.title || prevDoc.slug}</span>
                </Link>
              ) : null}

              {nextDoc?.slug ? (
                <Link
                  href={docHref({ slug: nextDoc.slug, type: nextDoc.type || docType })}
                  className="pager-link pager-link-next"
                >
                  <span className="pager-dir">
                    <span>下一篇</span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </span>
                  <span className="pager-title">{nextDoc.title || nextDoc.slug}</span>
                </Link>
              ) : null}
            </nav>
          ) : null}
        </article>

        <aside className="sticky-sidebar article-toc-aside glass" aria-label="页内目录">
          <div className="sidebar-heading">页内目录</div>
          <TocList items={toc} />
        </aside>
      </div>
    </div>
  );
}
