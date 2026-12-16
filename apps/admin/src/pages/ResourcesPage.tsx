import React, { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, ExternalLink, Eye, EyeOff, Pencil, Star } from "lucide-react";
import { api, apiJson } from "@drone/api-client";
import {
  ExpandableField,
  PageHeader,
  AlertBanner,
  LoadingState,
  ErrorState,
  EmptyState,
  StatusBadge,
  Modal,
  Pagination,
} from "../components";
import {
  extractItems,
  extractTotal,
  formatDateTime,
  getErrorMessage,
  resourceTypeLabel,
} from "../lib/utils";

const PAGE_SIZE = 20;

export function ResourcesPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const typeFilter = searchParams.get("type") || "";
  const qFilter = searchParams.get("q") || "";
  const hiddenFilter = searchParams.get("hidden") || "";
  const page = Math.max(1, Number(searchParams.get("page") || "1") || 1);

  const [searchInput, setSearchInput] = useState(qFilter);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  // 编辑人工覆盖弹窗
  const [editing, setEditing] = useState<any | null>(null);
  const [adminTitle, setAdminTitle] = useState("");
  const [adminDesc, setAdminDesc] = useState("");
  const [adminHidden, setAdminHidden] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalErr, setModalErr] = useState<string | null>(null);

  const resourcesQuery = useQuery<any>({
    queryKey: ["admin", "resources", { type: typeFilter, q: qFilter, hidden: hiddenFilter, page }],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (typeFilter) qs.set("type", typeFilter);
      if (qFilter) qs.set("q", qFilter);
      if (hiddenFilter) qs.set("hidden", hiddenFilter);
      qs.set("page", String(page));
      qs.set("page_size", String(PAGE_SIZE));
      return api(`/api/v1/admin/resources?${qs.toString()}`);
    },
  });

  const items = extractItems<any>(resourcesQuery.data);
  const total = extractTotal(resourcesQuery.data, items.length);

  function updateFilter(patch: Record<string, string | null>) {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(patch)) {
      if (!v) next.delete(k);
      else next.set(k, v);
    }
    if (!("page" in patch)) next.delete("page");
    setSearchParams(next);
  }

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    updateFilter({ q: searchInput.trim() || null });
  }

  async function handleQuickToggleHidden(res: any) {
    setTogglingId(res.id);
    setBanner(null);
    const nextHidden = !res.admin_hidden;
    try {
      await apiJson(`/api/v1/admin/resources/${res.id}`, "PATCH", {
        admin_hidden: nextHidden,
      });
      await queryClient.invalidateQueries({ queryKey: ["admin", "resources"] });
      setBanner({
        kind: "success",
        text: nextHidden ? "已隐藏该资源（公开页不再展示）" : "已恢复公开显示",
      });
    } catch (err) {
      setBanner({ kind: "error", text: getErrorMessage(err, "更新隐藏状态失败") });
    } finally {
      setTogglingId(null);
    }
  }

  function openEditModal(res: any) {
    setEditing(res);
    setAdminTitle(res.admin_title ?? "");
    setAdminDesc(res.admin_description ?? "");
    setAdminHidden(Boolean(res.admin_hidden));
    setModalErr(null);
  }

  async function handleSaveOverride(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    setModalErr(null);
    try {
      await apiJson(`/api/v1/admin/resources/${editing.id}`, "PATCH", {
        admin_hidden: adminHidden,
        admin_title: adminTitle.trim() ? adminTitle.trim() : null,
        admin_description: adminDesc.trim() ? adminDesc.trim() : null,
      });
      setEditing(null);
      await queryClient.invalidateQueries({ queryKey: ["admin", "resources"] });
      setBanner({ kind: "success", text: "资源人工覆盖已保存（后续采集不会覆盖）" });
    } catch (err) {
      setModalErr(getErrorMessage(err, "保存失败"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="外部资源管理"
        subtitle="查看自动采集的视频、论文和 GitHub 项目元数据，可隐藏误收录或设置人工标题/简介覆盖"
      />

      {banner && (
        <AlertBanner
          kind={banner.kind}
          message={banner.text}
          onClose={() => setBanner(null)}
        />
      )}

      <div className="panel">
        <form className="filter-bar" onSubmit={handleSearch}>
          <select
            className="input"
            aria-label="按资源类型筛选"
            value={typeFilter}
            onChange={(e) => updateFilter({ type: e.target.value || null })}
          >
            <option value="">全部类型</option>
            <option value="video">视频 (video)</option>
            <option value="paper">论文 (paper)</option>
            <option value="project">GitHub 项目 (project)</option>
          </select>

          <select
            className="input"
            aria-label="按显示状态筛选"
            value={hiddenFilter}
            onChange={(e) => updateFilter({ hidden: e.target.value || null })}
          >
            <option value="">全部状态</option>
            <option value="false">公开可见</option>
            <option value="true">已隐藏</option>
          </select>

          <input
            className="input filter-search"
            type="search"
            placeholder="搜索标题、简介、关键词..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />

          <button type="submit" className="btn btn-sm">
            <Search size={14} /> 筛选
          </button>

          {(typeFilter || qFilter || hiddenFilter) && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setSearchInput("");
                setSearchParams({});
              }}
            >
              清空
            </button>
          )}
        </form>

        {resourcesQuery.isLoading ? (
          <LoadingState />
        ) : resourcesQuery.isError ? (
          <ErrorState
            message={getErrorMessage(resourcesQuery.error, "加载资源列表失败")}
            onRetry={() => resourcesQuery.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState
            title="暂无符合条件的外部资源"
            description="可在「采集管理」页面配置并执行采集任务"
          />
        ) : (
          <>
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {items.map((r: any) => {
                const displayTitle = r.admin_title || r.title;
                const displayDesc = r.admin_description ?? r.description ?? "";
                const linkUrl = r.canonical_url || r.url || "";
                const year = r.published_year ?? r.year;
                const matchedTerms: string[] = Array.isArray(r.matched_terms) ? r.matched_terms : [];
                const matchReasons: string[] = Array.isArray(r.match_reasons) ? r.match_reasons : [];
                const sources: string[] = Array.isArray(r.sources)
                  ? r.sources.map((s: any) => (typeof s === "string" ? s : s?.source)).filter(Boolean)
                  : r.source
                    ? [r.source]
                    : [];

                return (
                  <div
                    key={r.id}
                    style={{
                      border: "1px solid var(--border)",
                      borderRadius: 12,
                      padding: 14,
                      background: r.admin_hidden ? "#F8FAFC" : "#FFFFFF",
                      opacity: r.admin_hidden ? 0.8 : 1,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        justifyContent: "space-between",
                        gap: 12,
                        flexWrap: "wrap",
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 240 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
                          <StatusBadge tone="accent">{resourceTypeLabel(r.type)}</StatusBadge>
                          {sources.map((src) => (
                            <StatusBadge key={src} tone="neutral">
                              {src}
                            </StatusBadge>
                          ))}
                          {r.admin_hidden ? (
                            <StatusBadge tone="warn">已隐藏</StatusBadge>
                          ) : (
                            <StatusBadge tone="ok">公开可见</StatusBadge>
                          )}
                          {(r.admin_title || r.admin_description) && (
                            <StatusBadge tone="accent">人工覆盖</StatusBadge>
                          )}
                        </div>

                        <div style={{ fontWeight: 700, fontSize: 15.5, marginBottom: 4 }}>
                          {linkUrl ? (
                            <a href={linkUrl} target="_blank" rel="noopener noreferrer">
                              {displayTitle} <ExternalLink size={13} style={{ verticalAlign: "middle" }} />
                            </a>
                          ) : (
                            displayTitle
                          )}
                        </div>

                        {r.admin_title && r.title && r.admin_title !== r.title && (
                          <div className="small muted" style={{ marginBottom: 4 }}>
                            原始标题：{r.title}
                          </div>
                        )}

                        {displayDesc && (
                          <p className="small" style={{ margin: "4px 0 8px", color: "var(--muted)", lineHeight: 1.55 }}>
                            {displayDesc}
                          </p>
                        )}

                        <div
                          className="small muted"
                          style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}
                        >
                          {typeof r.stars === "number" && (
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                              <Star size={12} /> {r.stars}
                            </span>
                          )}
                          {r.language && <span>语言：{r.language}</span>}
                          {r.venue && <span>会议：{r.venue}</span>}
                          {year && <span>年份：{year}</span>}
                          {r.channel && <span>频道：{r.channel}</span>}
                          <span>收录：{formatDateTime(r.first_collected_at || r.first_seen_at)}</span>
                        </div>

                        {(matchedTerms.length > 0 || matchReasons.length > 0) && (
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                              flexWrap: "wrap",
                              marginTop: 8,
                            }}
                          >
                            <span className="small muted">命中关键词：</span>
                            {matchedTerms.map((term) => (
                              <span key={term} className="tag">
                                {term}
                              </span>
                            ))}
                            {matchReasons.length > 0 && (
                              <span className="small muted">（{matchReasons.join("；")}）</span>
                            )}
                          </div>
                        )}
                      </div>

                      <div style={{ display: "flex", gap: 6, flexShrink: 0, flexWrap: "wrap" }}>
                        {linkUrl && (
                          <a
                            href={linkUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn btn-sm"
                          >
                            <ExternalLink size={13} /> 来源外链
                          </a>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => openEditModal(r)}
                        >
                          <Pencil size={13} /> 改标题/简介
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${r.admin_hidden ? "" : "btn-danger"}`}
                          disabled={togglingId === r.id}
                          onClick={() => handleQuickToggleHidden(r)}
                        >
                          {r.admin_hidden ? <Eye size={13} /> : <EyeOff size={13} />}
                          {r.admin_hidden ? "恢复显示" : "隐藏"}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <Pagination
              page={page}
              pageSize={PAGE_SIZE}
              total={total}
              onChange={(nextPage) => updateFilter({ page: String(nextPage) })}
            />
          </>
        )}
      </div>

      {/* 人工覆盖弹窗 */}
      <Modal
        open={Boolean(editing)}
        title="编辑资源人工覆盖"
        onClose={() => !saving && setEditing(null)}
      >
        {modalErr && <AlertBanner kind="error" message={modalErr} />}
        {editing && (
          <form onSubmit={handleSaveOverride}>
            <div className="form-group">
              <div className="small muted">原始标题：{editing.title}</div>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="res-admin-title">
                人工标题覆盖（留空则使用来源原标题）
              </label>
              <ExpandableField
                id="res-admin-title"
                className="input"
                maxLength={500}
                value={adminTitle}
                onChange={(e) => setAdminTitle(e.target.value)}
                disabled={saving}
                placeholder="可选：填写更清晰的中文或规范标题"
              />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="res-admin-desc">
                人工简介覆盖（留空则使用来源原简介）
              </label>
              <ExpandableField
                id="res-admin-desc"
                className="input"
                rows={4}
                value={adminDesc}
                onChange={(e) => setAdminDesc(e.target.value)}
                disabled={saving}
                placeholder="可选：填写简洁准确的中文简介"
              />
            </div>

            <div className="form-group">
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 14 }}>
                <input
                  type="checkbox"
                  checked={adminHidden}
                  onChange={(e) => setAdminHidden(e.target.checked)}
                  disabled={saving}
                />
                隐藏该资源（不在展示端公开显示）
              </label>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                disabled={saving}
                onClick={() => setEditing(null)}
              >
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? "保存中..." : "保存覆盖"}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
