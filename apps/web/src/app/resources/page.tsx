import type { Metadata } from "next";
import Link from "next/link";
import { getResources } from "@/lib/api";
import { ResourceCard } from "@/components/ResourceCard";

export const metadata: Metadata = {
  title: "外部资源",
  description: "自动采集的无人机相关公开视频、论文与 GitHub 项目元数据索引，点击直接前往原站。",
};

const RESOURCE_TYPES = [
  { value: "", label: "全部" },
  { value: "video", label: "视频" },
  { value: "paper", label: "论文" },
  { value: "project", label: "开源项目" },
] as const;

const SORT_OPTIONS = [
  { value: "", label: "默认排序" },
  { value: "stars", label: "按 Stars" },
  { value: "year", label: "按年份" },
  { value: "latest", label: "最新收录" },
] as const;

type SearchParamsRecord = Record<string, string | string[] | undefined>;

function firstParam(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return val[0] ?? "";
  return val ?? "";
}

export default async function ResourcesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParamsRecord>;
}) {
  const sp = await searchParams;
  const rawType = firstParam(sp.type).trim();
  const type = ["video", "paper", "project"].includes(rawType) ? rawType : "";
  const q = firstParam(sp.q).trim();
  const sort = firstParam(sp.sort).trim();
  const pageRaw = Number.parseInt(firstParam(sp.page), 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const pageSize = 24;

  const data = await getResources({
    type: type || undefined,
    q: q || undefined,
    sort: sort || undefined,
    page,
    page_size: pageSize,
  });

  const items = data?.items ?? [];
  const total = typeof data?.total === "number" ? data.total : items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const buildHref = (overrides: { type?: string; q?: string; sort?: string; page?: number }) => {
    const nextType = overrides.type !== undefined ? overrides.type : type;
    const nextQ = overrides.q !== undefined ? overrides.q : q;
    const nextSort = overrides.sort !== undefined ? overrides.sort : sort;
    const nextPage = overrides.page !== undefined ? overrides.page : 1;
    const qs = new URLSearchParams();
    if (nextType) qs.set("type", nextType);
    if (nextQ) qs.set("q", nextQ);
    if (nextSort) qs.set("sort", nextSort);
    if (nextPage > 1) qs.set("page", String(nextPage));
    const s = qs.toString();
    return s ? `/resources?${s}` : "/resources";
  };

  return (
    <div className="container">
      <header className="page-header">
        <h1 className="page-title">外部资源</h1>
        <p className="page-subtitle">
          无人机相关的公开视频、论文与 GitHub 开源项目索引，点击直接跳转原站。
        </p>
      </header>

      <div className="toolbar">
        <nav className="filter-tabs" aria-label="资源分类">
          {RESOURCE_TYPES.map((tab) => {
            const active = type === tab.value;
            return (
              <Link
                key={tab.value || "all"}
                href={buildHref({ type: tab.value, page: 1 })}
                className={`filter-tab ${active ? "filter-tab-active" : ""}`}
                aria-current={active ? "page" : undefined}
              >
                {tab.label}
              </Link>
            );
          })}
        </nav>

        <form action="/resources" method="get" className="filter-form">
          {type ? <input type="hidden" name="type" value={type} /> : null}
          <input
            type="search"
            name="q"
            defaultValue={q}
            className="filter-input"
            placeholder="搜索 PX4、MAVLink、SLAM..."
            aria-label="搜索资源关键词"
          />
          <select
            name="sort"
            defaultValue={sort}
            className="filter-select"
            aria-label="排序方式"
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value || "default"} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <button type="submit" className="btn">
            筛选
          </button>
          {type || q || sort ? (
            <Link href="/resources" className="filter-reset">
              重置
            </Link>
          ) : null}
        </form>
      </div>

      {items.length === 0 ? (
        <p className="empty-line">
          {type || q ? "没有找到匹配的外部资源。" : "暂无已收录的外部资源。"}
          {type || q || sort ? (
            <>
              {" "}
              <Link href="/resources">查看全部</Link>
            </>
          ) : null}
        </p>
      ) : (
        <>
          <p className="result-count">共 {total} 条资源</p>
          <div className="row-list">
            {items.map((item) => (
              <ResourceCard key={item.id} resource={item} />
            ))}
          </div>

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
