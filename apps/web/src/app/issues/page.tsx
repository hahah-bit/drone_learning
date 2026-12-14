import type { Metadata } from "next";
import Link from "next/link";
import { Bug, Clock, Cpu, Search } from "lucide-react";
import {
  docHref,
  formatDate,
  getDocuments,
  issueStatusMeta,
} from "@/lib/api";

export const metadata: Metadata = {
  title: "问题与解决",
  description: "无人机搭建、仿真与调试过程中的常见问题、原因分析与验证方案。",
};

const ISSUE_STATUS_OPTIONS = [
  { value: "", label: "全部状态" },
  { value: "open", label: "待处理" },
  { value: "investigating", label: "排查中" },
  { value: "resolved", label: "已解决" },
] as const;

type SearchParamsRecord = Record<string, string | string[] | undefined>;

function firstParam(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return val[0] ?? "";
  return val ?? "";
}

export default async function IssuesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParamsRecord>;
}) {
  const sp = await searchParams;
  const q = firstParam(sp.q).trim();
  const rawStatus = firstParam(sp.status).trim();
  const status = ["open", "investigating", "resolved"].includes(rawStatus) ? rawStatus : "";
  const pageRaw = Number.parseInt(firstParam(sp.page), 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const pageSize = 20;

  const data = await getDocuments({
    type: "issue",
    q: q || undefined,
    status: status || undefined,
    issue_status: status || undefined,
    page,
    page_size: pageSize,
  });

  const rawItems = data?.items ?? [];
  const items = status
    ? rawItems.filter((item) => !item.issue_status || item.issue_status === status)
    : rawItems;
  const total = typeof data?.total === "number" ? data.total : items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const buildPageHref = (nextPage: number) => {
    const qs = new URLSearchParams();
    if (q) qs.set("q", q);
    if (status) qs.set("status", status);
    if (nextPage > 1) qs.set("page", String(nextPage));
    const s = qs.toString();
    return s ? `/issues?${s}` : "/issues";
  };

  return (
    <div className="container">
      <header className="page-header">
        <h1 className="page-title">问题与解决</h1>
        <p className="page-subtitle">
          记录硬件组装、飞控配置、仿真与实飞过程中遇到的典型故障现象、环境条件、排查过程与已验证的解决方案。
        </p>
      </header>

      <form action="/issues" method="get" className="card filter-bar">
        <div className="filter-field">
          <label htmlFor="issues-q" className="filter-label">
            关键词
          </label>
          <input
            id="issues-q"
            type="search"
            name="q"
            defaultValue={q}
            className="input"
            placeholder="搜索报错信息、模块名或关键词..."
          />
        </div>

        <div className="filter-field filter-field-sm">
          <label htmlFor="issues-status" className="filter-label">
            解决状态
          </label>
          <select id="issues-status" name="status" defaultValue={status} className="input">
            {ISSUE_STATUS_OPTIONS.map((opt) => (
              <option key={opt.value || "all"} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="filter-actions">
          <button type="submit" className="btn btn-primary">
            <Search size={14} aria-hidden="true" />
            <span>筛选</span>
          </button>
          {q || status ? (
            <Link href="/issues" className="btn">
              重置
            </Link>
          ) : null}
        </div>
      </form>

      {items.length === 0 ? (
        <div className="card empty-state">
          <div
            className="entry-card-icon"
            style={{ margin: "0 auto 14px" }}
            aria-hidden="true"
          >
            <Bug size={20} />
          </div>
          <h2 className="empty-state-title">
            {q || status ? "未找到符合条件的问题记录" : "暂无已发布的问题记录"}
          </h2>
          <p className="empty-state-desc">
            {q || status
              ? "尝试更换关键词或切换解决状态后再筛选。"
              : "管理员发布「问题与解决」文档后，条目会在这里显示。"}
          </p>
          {q || status ? (
            <Link href="/issues" className="btn">
              查看全部问题
            </Link>
          ) : null}
        </div>
      ) : (
        <>
          <p className="muted small" style={{ marginTop: 0, marginBottom: "14px" }}>
            共 {total} 条记录
          </p>
          <div className="doc-list">
            {items.map((doc) => {
              const st = issueStatusMeta(doc.issue_status);
              const dateStr = formatDate(doc.updated_at || doc.published_at);
              const tags = Array.isArray(doc.tags) ? doc.tags : [];

              return (
                <article key={doc.slug} className="card doc-row">
                  <div className="doc-row-top">
                    <Link
                      href={docHref({ slug: doc.slug, type: "issue" })}
                      className="doc-row-title"
                    >
                      {doc.title || doc.slug}
                    </Link>
                    <span className={`badge badge-${st.tone}`}>{st.label}</span>
                  </div>

                  {doc.summary ? <p className="doc-row-summary">{doc.summary}</p> : null}

                  <div className="doc-row-meta">
                    {dateStr ? (
                      <span className="meta-inline">
                        <Clock size={13} aria-hidden="true" />
                        <span>更新于 {dateStr}</span>
                      </span>
                    ) : null}
                    {doc.environment ? (
                      <span className="meta-inline">
                        <Cpu size={13} aria-hidden="true" />
                        <span>{doc.environment}</span>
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

          {totalPages > 1 ? (
            <nav className="pagination" aria-label="分页导航">
              {page > 1 ? (
                <Link href={buildPageHref(page - 1)} className="btn">
                  上一页
                </Link>
              ) : null}
              <span className="muted small">
                第 {page} / {totalPages} 页
              </span>
              {page < totalPages ? (
                <Link href={buildPageHref(page + 1)} className="btn">
                  下一页
                </Link>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}
