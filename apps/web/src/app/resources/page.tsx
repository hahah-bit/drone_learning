import type { Metadata } from "next";
import Link from "next/link";
import { FileText, GitBranch, Layers, Search, Video } from "lucide-react";
import { getResources } from "@/lib/api";
import { ResourceCard } from "@/components/ResourceCard";

export const metadata: Metadata = {
  title: "外部资源",
  description: "自动采集的无人机相关公开视频、论文与 GitHub 项目元数据索引，点击直接前往原站。",
};

const RESOURCE_TYPES = [
  { value: "", label: "全部资源" },
  { value: "video", label: "视频" },
  { value: "paper", label: "论文" },
  { value: "project", label: "开源项目" },
] as const;

const SORT_OPTIONS = [
  { value: "", label: "默认相关性" },
  { value: "stars", label: "按 Stars 排序" },
  { value: "year", label: "按年份排序" },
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
          自动采集的无人机相关公开视频、会议论文与 GitHub 开源项目元数据。本站仅保留标题、简介、来源与外链，点击主按钮直接跳转原站。
        </p>
      </header>

      <div className="pill-tabs" role="navigation" aria-label="资源分类">
        {RESOURCE_TYPES.map((tab) => {
          const active = type === tab.value;
          return (
            <Link
              key={tab.value || "all"}
              href={buildHref({ type: tab.value, page: 1 })}
              className={`pill-tab ${active ? "pill-tab-active" : ""}`}
            >
              {tab.value === "video" ? <Video size={14} aria-hidden="true" /> : null}
              {tab.value === "paper" ? <FileText size={14} aria-hidden="true" /> : null}
              {tab.value === "project" ? <GitBranch size={14} aria-hidden="true" /> : null}
              {tab.value === "" ? <Layers size={14} aria-hidden="true" /> : null}
              <span>{tab.label}</span>
            </Link>
          );
        })}
      </div>

      <form action="/resources" method="get" className="card filter-bar">
        {type ? <input type="hidden" name="type" value={type} /> : null}

        <div className="filter-field">
          <label htmlFor="res-q" className="filter-label">
            关键词
          </label>
          <input
            id="res-q"
            type="search"
            name="q"
            defaultValue={q}
            className="input"
            placeholder="例如：PX4、quadrotor、MAVLink、SLAM..."
          />
        </div>

        <div className="filter-field filter-field-sm">
          <label htmlFor="res-sort" className="filter-label">
            排序方式
          </label>
          <select id="res-sort" name="sort" defaultValue={sort} className="input">
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value || "default"} value={opt.value}>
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
          {type || q || sort ? (
            <Link href="/resources" className="btn">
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
            <Layers size={20} />
          </div>
          <h2 className="empty-state-title">
            {type || q ? "没有找到匹配的外部资源" : "暂无已收录的外部资源"}
          </h2>
          <p className="empty-state-desc">
            {type || q
              ? "可尝试清除筛选条件或使用更通用的英文/中文无人机关键词。"
              : "采集任务完成入库后，视频、论文与开源项目卡片会自动呈现在此页面。"}
          </p>
          {type || q || sort ? (
            <Link href="/resources" className="btn">
              查看全部资源
            </Link>
          ) : null}
        </div>
      ) : (
        <>
          <p className="muted small" style={{ marginTop: 0, marginBottom: "14px" }}>
            共 {total} 条可见资源 · 所有条目均标注数据来源并跳转至原站
          </p>
          <div className="grid-2">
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
