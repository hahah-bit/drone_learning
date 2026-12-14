import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { docTypeLabel } from "@drone/ui";
import {
  countChapterDocs,
  docHref,
  formatDate,
  getDocuments,
  getNavigation,
  getSettings,
  type NavChapter,
  type NavDocumentItem,
} from "@/lib/api";

function collectChapterDocs(chapter: NavChapter): NavDocumentItem[] {
  const result: NavDocumentItem[] = [];
  const walk = (node: NavChapter) => {
    for (const doc of node.documents ?? []) {
      result.push(doc);
    }
    for (const child of node.children ?? []) {
      walk(child);
    }
  };
  walk(chapter);
  return result;
}

function findFirstTutorialHref(chapters: NavChapter[]): string | null {
  for (const chapter of chapters) {
    const docs = collectChapterDocs(chapter);
    const workflow = docs.find((d) => !d.type || d.type === "workflow");
    if (workflow) return docHref({ slug: workflow.slug, type: "workflow" });
  }
  return null;
}

export default async function HomePage() {
  const [navigation, latestDocsRes, settings] = await Promise.all([
    getNavigation(),
    getDocuments({ type: "workflow", page: 1, page_size: 6 }),
    getSettings(),
  ]);

  const siteName =
    settings?.site_name?.trim() || navigation?.course?.name?.trim() || "无人机从 0 到 1";
  const siteDescription =
    settings?.site_description?.trim() ||
    navigation?.course?.description?.trim() ||
    "从零开始认识无人机、完成硬件组装、飞控配置、仿真调试与安全首飞的工程实践教程。";

  const latestDocs = latestDocsRes?.items ?? [];
  const chapters = (navigation?.chapters ?? []).filter((ch) => countChapterDocs(ch) > 0);
  const startHref = findFirstTutorialHref(chapters) || "/tutorials";

  return (
    <div className="container">
      <section className="home-hero">
        <h1 className="home-title">{siteName}</h1>
        <p className="home-desc">{siteDescription}</p>
        <div className="home-actions">
          <Link href={startHref} className="btn btn-primary">
            <span>开始阅读</span>
            <ArrowRight size={15} aria-hidden="true" />
          </Link>
          <div className="text-link-group">
            <Link href="/issues" className="text-link">
              问题记录
            </Link>
            <Link href="/resources" className="text-link">
              外部资源
            </Link>
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="roadmap-heading">
        <div className="section-head">
          <h2 id="roadmap-heading" className="section-title">
            学习路线
          </h2>
          <Link href="/tutorials" className="section-more">
            全部章节 →
          </Link>
        </div>

        {chapters.length === 0 ? (
          <p className="empty-line">暂无已发布的课程章节。</p>
        ) : (
          <ol className="roadmap-list">
            {chapters.map((chapter, idx) => {
              const num = String(idx + 1).padStart(2, "0");
              const docs = collectChapterDocs(chapter);
              return (
                <li key={chapter.id} className="roadmap-chapter">
                  <span className="roadmap-index" aria-hidden="true">
                    {num}
                  </span>
                  <div className="roadmap-body">
                    <div className="roadmap-chapter-head">
                      <Link
                        href={`/tutorials?chapter=${encodeURIComponent(chapter.id)}`}
                        className="roadmap-chapter-title"
                      >
                        {chapter.title}
                      </Link>
                      <span className="roadmap-chapter-count">{docs.length} 篇</span>
                    </div>
                    {docs.length > 0 ? (
                      <ul className="roadmap-docs">
                        {docs.map((doc) => (
                          <li key={doc.slug}>
                            <Link href={docHref(doc)} className="roadmap-doc-link">
                              <span>{doc.title}</span>
                              {doc.type && doc.type !== "workflow" ? (
                                <span className="roadmap-doc-type">
                                  · {docTypeLabel(doc.type)}
                                </span>
                              ) : null}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section className="section" aria-labelledby="latest-heading">
        <div className="section-head">
          <h2 id="latest-heading" className="section-title">
            最新教程
          </h2>
          <Link href="/tutorials" className="section-more">
            查看全部 →
          </Link>
        </div>

        {latestDocs.length === 0 ? (
          <p className="empty-line">暂无已发布的教程。</p>
        ) : (
          <ul className="row-list">
            {latestDocs.map((doc) => {
              const dateStr = formatDate(doc.updated_at || doc.published_at);
              const tags = Array.isArray(doc.tags) ? doc.tags : [];
              return (
                <li key={doc.slug} className="row-item">
                  <div className="row-head">
                    <Link href={docHref(doc)} className="row-title">
                      {doc.title || doc.slug}
                    </Link>
                  </div>
                  {doc.summary ? <p className="row-summary">{doc.summary}</p> : null}
                  <div className="row-meta">
                    {dateStr ? <span>{dateStr}</span> : null}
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
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
