import type { Metadata } from "next";
import Link from "next/link";
import { CircleCheck, CircleDot, CircleDashed } from "lucide-react";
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
  { value: "", label: "全部" },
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
  const chapter = firstParam(sp.chapter).trim();
  const q = firstParam(sp.q).trim();
  const rawStatus = firstParam(sp.status).trim();
  const status = ["open", "investigating", "resolved"].includes(rawStatus) ? rawStatus : "";
  const pageRaw = Number.parseInt(firstParam(sp.page), 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const pageSize = 20;

  const data = await getDocuments({
    type: "issue",
    chapter_id: chapter || undefined,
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

  const buildHref = (overrides: { q?: string; status?: string; page?: number }) => {
    const nextQ = overrides.q !== undefined ? overrides.q : q;
    const nextStatus = overrides.status !== undefined ? overrides.status : status;
    const nextPage = overrides.page !== undefined ? overrides.page : 1;
    const qs = new URLSearchParams();
    if (chapter) qs.set("chapter", chapter);
    if (nextQ) qs.set("q", nextQ);
    if (nextStatus) qs.set("status", nextStatus);
    if (nextPage > 1) qs.set("page", String(nextPage));
    const s = qs.toString();
    return s ? `/issues?${s}` : "/issues";
  };

  return (
    <div className="container">
      <header className="page-header">
        <h1 className="page-title">问题与解决</h1>
        <p className="page-subtitle">
          记录搭建、配置与调试中的真实故障现象、排查过程与已验证的解决方式。
        </p>
      </header>

      <div className="toolbar">
        <nav className="filter-tabs" aria-label="问题状态筛选">
          {ISSUE_STATUS_OPTIONS.map((opt) => {
            const active = status === opt.value;
            return (
              <Link
                key={opt.value || "all"}
                href={buildHref({ status: opt.value, page: 1 })}
                className={`filter-tab ${active ? "filter-tab-active" : ""}`}
                aria-current={active ? "page" : undefined}
              >
                {opt.label}
              </Link>
            );
          })}
        </nav>

        <form action="/issues" method="get" className="filter-form">
          {chapter && <input type="hidden" name="chapter" value={chapter} />}
          {status ? <input type="hidden" name="status" value={status} /> : null}
          <input
            type="search"
            name="q"
            defaultValue={q}
            className="filter-input"
            placeholder="搜索报错或关键词..."
            aria-label="搜索问题关键词"
          />
          <button type="submit" className="btn">
            筛选
          </button>
          {q || status || chapter ? (
            <Link href="/issues" className="filter-reset">
              重置
            </Link>
          ) : null}
        </form>
      </div>

      {items.length === 0 ? (
        <p className="empty-line">
          {q || status ? "未找到符合条件的问题记录。" : "暂无已发布的问题记录。"}
          {q || status ? (
            <>
              {" "}
              <Link href="/issues">查看全部</Link>
            </>
          ) : null}
        </p>
      ) : (
        <>
          <p className="result-count">共 {total} 条记录</p>
          <ul className="row-list issue-board">
            {items.map((doc) => {
              const st = issueStatusMeta(doc.issue_status);
              const Icon = st.tone === "resolved" ? CircleCheck : st.tone === "investigating" ? CircleDashed : CircleDot;
              const dateStr = formatDate(doc.updated_at || doc.published_at);
              const tags = Array.isArray(doc.tags) ? doc.tags : [];

              return (
                <li key={doc.slug} className="row-item">
                  <Icon size={19} className={"ticket-symbol tone-" + st.tone} />
                  <div className="row-title-wrap">
                    <span className={`badge badge-${st.tone}`}>{st.label}</span>
                    <Link
                      href={docHref({ slug: doc.slug, type: "issue" })}
                      className="row-title"
                    >
                      {doc.title || doc.slug}
                    </Link>
                  </div>

                  {doc.environment && <p className="row-summary">{doc.environment}</p>}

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

          {totalPages > 1 ? (
            <nav className="pagination" aria-label="分页导航">
              {page > 1 ? (
                <Link href={buildHref({ page: page - 1 })} className="btn">
                  上一页
                </Link>
              ) : null}
              <span className="muted small">
                第 {page} / {totalPages} 页
              </span>
              {page < totalPages ? (
                <Link href={buildHref({ page: page + 1 })} className="btn">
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
