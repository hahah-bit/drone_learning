import Link from "next/link";
import { ArrowRight, BookOpen, Bug, Clock, Layers } from "lucide-react";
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

function collectChapterPreviewDocs(chapter: NavChapter, limit = 4): NavDocumentItem[] {
  const result: NavDocumentItem[] = [];
  const walk = (node: NavChapter) => {
    for (const doc of node.documents ?? []) {
      if (result.length >= limit) return;
      result.push(doc);
    }
    for (const child of node.children ?? []) {
      if (result.length >= limit) return;
      walk(child);
    }
  };
  walk(chapter);
  return result;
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
    "围绕无人机硬件搭建、飞控与仿真环境配置、自主飞行实践，优先呈现经过验证的最终流程，并沉淀详细调试过程、问题排查记录与外部精选资源。";

  const latestDocs = latestDocsRes?.items ?? [];
  const chapters = (navigation?.chapters ?? []).filter((ch) => countChapterDocs(ch) > 0);

  return (
    <div className="container">
      <section className="hero-card">
        <div className="hero-eyebrow">开源工程实践教程</div>
        <h1 className="hero-title">{siteName}</h1>
        <p className="hero-desc">{siteDescription}</p>
        <div className="hero-actions">
          <Link href="/tutorials" className="btn btn-primary">
            <span>开始阅读教程</span>
            <ArrowRight size={15} aria-hidden="true" />
          </Link>
          <Link href="/issues" className="btn">
            <span>查看常见问题</span>
          </Link>
          <Link href="/resources" className="btn">
            <span>浏览外部资源</span>
          </Link>
        </div>
      </section>

      <section aria-label="核心入口">
        <div className="grid-3">
          <Link href="/tutorials" className="card entry-card">
            <span className="entry-card-icon" aria-hidden="true">
              <BookOpen size={20} />
            </span>
            <h2 className="entry-card-title">教程目录</h2>
            <p className="entry-card-desc">
              按章节组织的最终流程文档，突出前置条件、执行步骤与验收方法，支持随时查阅详细实践过程。
            </p>
            <span className="entry-card-cta">
              <span>进入教程</span>
              <ArrowRight size={14} aria-hidden="true" />
            </span>
          </Link>

          <Link href="/issues" className="card entry-card">
            <span className="entry-card-icon" aria-hidden="true">
              <Bug size={20} />
            </span>
            <h2 className="entry-card-title">问题与解决</h2>
            <p className="entry-card-desc">
              汇总搭建与联调中遇到的真实故障现象、软硬件环境、根因分析与验证方案，按状态快速检索。
            </p>
            <span className="entry-card-cta">
              <span>查阅问题</span>
              <ArrowRight size={14} aria-hidden="true" />
            </span>
          </Link>

          <Link href="/resources" className="card entry-card">
            <span className="entry-card-icon" aria-hidden="true">
              <Layers size={20} />
            </span>
            <h2 className="entry-card-title">外部资源</h2>
            <p className="entry-card-desc">
              定期采集无人机相关的公开视频、顶会论文与 GitHub 开源项目元数据，一键直达原站。
            </p>
            <span className="entry-card-cta">
              <span>浏览资源</span>
              <ArrowRight size={14} aria-hidden="true" />
            </span>
          </Link>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="section-title">最新教程</h2>
          <Link href="/tutorials" className="small">
            查看全部教程 →
          </Link>
        </div>

        {latestDocs.length === 0 ? (
          <div className="card empty-state">
            <h3 className="empty-state-title">暂无已发布的教程</h3>
            <p className="empty-state-desc">
              当管理员发布「最终流程」文档后，最新教程会自动展示在这里。
            </p>
          </div>
        ) : (
          <div className="doc-list">
            {latestDocs.map((doc) => {
              const dateStr = formatDate(doc.updated_at || doc.published_at);
              const tags = Array.isArray(doc.tags) ? doc.tags : [];
              return (
                <article key={doc.slug} className="card doc-row">
                  <div className="doc-row-top">
                    <Link href={docHref(doc)} className="doc-row-title">
                      {doc.title || doc.slug}
                    </Link>
                    <span className="tag">{docTypeLabel(doc.type || "workflow")}</span>
                  </div>
                  {doc.summary ? <p className="doc-row-summary">{doc.summary}</p> : null}
                  <div className="doc-row-meta">
                    {dateStr ? (
                      <span className="meta-inline">
                        <Clock size={13} aria-hidden="true" />
                        <span>更新于 {dateStr}</span>
                      </span>
                    ) : null}
                    {tags.length > 0 ? (
                      <div className="tag-list">
                        {tags.slice(0, 5).map((tag) => (
                          <span key={tag} className="tag-muted">
                            #{tag}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="section-title">章节概览</h2>
          <Link href="/tutorials" className="small">
            完整学习目录 →
          </Link>
        </div>

        {chapters.length === 0 ? (
          <div className="card empty-state">
            <h3 className="empty-state-title">章节目录正在整理中</h3>
            <p className="empty-state-desc">
              暂无公开可见的课程章节。发布章节内的教程后，这里将自动呈现学习路线。
            </p>
          </div>
        ) : (
          <div className="grid-2">
            {chapters.map((chapter) => {
              const totalCount = countChapterDocs(chapter);
              const previewDocs = collectChapterPreviewDocs(chapter, 4);
              return (
                <div key={chapter.id} className="card chapter-group" style={{ marginBottom: 0 }}>
                  <div className="chapter-heading">
                    <span>{chapter.title}</span>
                    <span className="tag-muted">{totalCount} 篇</span>
                  </div>
                  {previewDocs.length > 0 ? (
                    <ul className="chapter-doc-list">
                      {previewDocs.map((doc) => (
                        <li key={doc.slug} className="chapter-doc-item">
                          <Link href={docHref(doc)}>
                            <span>{doc.title}</span>
                            <span className="muted small">
                              {docTypeLabel(doc.type || "workflow")}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
