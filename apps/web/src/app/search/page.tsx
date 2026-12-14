import type { Metadata } from "next";
import Link from "next/link";
import { Clock, Search } from "lucide-react";
import { docTypeLabel } from "@drone/ui";
import { docHref, formatDate, issueStatusMeta, search } from "@/lib/api";
import { ResourceCard } from "@/components/ResourceCard";

export const metadata: Metadata = {
  title: "站内搜索",
  description: "搜索站内已发布的无人机教程、问题与解决记录以及已入库的外部资源。",
};

type SearchParamsRecord = Record<string, string | string[] | undefined>;

function firstParam(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return val[0] ?? "";
  return val ?? "";
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<SearchParamsRecord>;
}) {
  const sp = await searchParams;
  const q = firstParam(sp.q).trim();
  const result = q ? await search(q) : null;
  const documents = result?.documents ?? [];
  const resources = result?.resources ?? [];
  const hasAny = documents.length > 0 || resources.length > 0;

  return (
    <div className="container">
      <header className="page-header">
        <h1 className="page-title">站内搜索</h1>
        <p className="page-subtitle">
          仅检索站内已发布的教程、问题记录与已收录的外部资源，不实时访问外部站点。
        </p>
      </header>

      <form action="/search" method="get" className="card filter-bar">
        <div className="filter-field">
          <label htmlFor="search-q" className="filter-label">
            搜索关键词
          </label>
          <input
            id="search-q"
            type="search"
            name="q"
            defaultValue={q}
            className="input"
            placeholder="输入飞控、仿真、报错或论文/项目关键词..."
          />
        </div>
        <div className="filter-actions">
          <button type="submit" className="btn btn-primary">
            <Search size={14} aria-hidden="true" />
            <span>搜索</span>
          </button>
          {q ? (
            <Link href="/search" className="btn">
              清空
            </Link>
          ) : null}
        </div>
      </form>

      {!q ? (
        <div className="card empty-state">
          <h2 className="empty-state-title">输入关键词开始搜索</h2>
          <p className="empty-state-desc">
            支持按标题、摘要、标签或资源关键词查找已发布的最终流程、详细过程、问题记录和外部资源。
          </p>
        </div>
      ) : !hasAny ? (
        <div className="card empty-state">
          <h2 className="empty-state-title">未找到与「{q}」相关的内容</h2>
          <p className="empty-state-desc">
            请尝试缩短关键词、换用英文缩写（如 PX4、UAV、MAVLink），或直接浏览教程目录与外部资源。
          </p>
          <div className="hero-actions" style={{ justifyContent: "center" }}>
            <Link href="/tutorials" className="btn">
              浏览教程目录
            </Link>
            <Link href="/issues" className="btn">
              查看问题列表
            </Link>
            <Link href="/resources" className="btn">
              查看外部资源
            </Link>
          </div>
        </div>
      ) : (
        <>
          <p className="muted small" style={{ marginTop: 0, marginBottom: "18px" }}>
            关键词「{q}」共找到 {documents.length} 篇文档、{resources.length} 条外部资源
          </p>

          <section className="section" style={{ marginTop: "8px" }}>
            <div className="section-head">
              <h2 className="section-title">文档（{documents.length}）</h2>
            </div>

            {documents.length === 0 ? (
              <div className="card empty-state" style={{ padding: "24px" }}>
                <p className="muted small" style={{ margin: 0 }}>
                  没有匹配的站内文档。
                </p>
              </div>
            ) : (
              <div className="doc-list">
                {documents.map((doc) => {
                  const dateStr = formatDate(doc.updated_at || doc.published_at);
                  const tags = Array.isArray(doc.tags) ? doc.tags : [];
                  const issueSt = doc.type === "issue" ? issueStatusMeta(doc.issue_status) : null;
                  return (
                    <article key={doc.slug} className="card doc-row">
                      <div className="doc-row-top">
                        <Link href={docHref(doc)} className="doc-row-title">
                          {doc.title || doc.slug}
                        </Link>
                        <div className="tag-list">
                          <span className="tag">{docTypeLabel(doc.type || "workflow")}</span>
                          {issueSt ? (
                            <span className={`badge badge-${issueSt.tone}`}>{issueSt.label}</span>
                          ) : null}
                        </div>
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
              <h2 className="section-title">外部资源（{resources.length}）</h2>
            </div>

            {resources.length === 0 ? (
              <div className="card empty-state" style={{ padding: "24px" }}>
                <p className="muted small" style={{ margin: 0 }}>
                  没有匹配的外部资源。
                </p>
              </div>
            ) : (
              <div className="grid-2">
                {resources.map((res) => (
                  <ResourceCard key={res.id} resource={res} />
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
