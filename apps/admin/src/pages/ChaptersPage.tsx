import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Save, Trash2, Eye, EyeOff, Pencil, X } from "lucide-react";
import { api, apiJson, ApiError } from "@drone/api-client";
import {
  ExpandableField,
  PageHeader,
  AlertBanner,
  LoadingState,
  ErrorState,
  EmptyState,
  StatusBadge,
} from "../components";
import { extractItems, formatDateTime, getErrorMessage } from "../lib/utils";

export function ChaptersPage() {
  const queryClient = useQueryClient();

  const [newTitle, setNewTitle] = useState("");
  const [newSortOrder, setNewSortOrder] = useState<string>("0");
  const [newParentId, setNewParentId] = useState("");
  const [newVisible, setNewVisible] = useState(true);
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editSortOrder, setEditSortOrder] = useState<string>("0");
  const [editVisible, setEditVisible] = useState(true);
  const [editParentId, setEditParentId] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [banner, setBanner] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const chaptersQuery = useQuery<any>({
    queryKey: ["admin", "chapters"],
    queryFn: () => api("/api/v1/admin/chapters"),
  });

  const chapters = extractItems<any>(chaptersQuery.data);
  const chapterMap = new Map(chapters.map((c: any) => [c.id, c.title]));

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!newTitle.trim()) {
      setBanner({ kind: "error", text: "请输入章节标题" });
      return;
    }
    setCreating(true);
    setBanner(null);
    try {
      await apiJson("/api/v1/admin/chapters", "POST", {
        title: newTitle.trim(),
        sort_order: Number(newSortOrder) || 0,
        visible: newVisible,
        parent_id: newParentId || null,
      });
      setNewTitle("");
      setNewSortOrder("0");
      setNewParentId("");
      setNewVisible(true);
      await queryClient.invalidateQueries({ queryKey: ["admin", "chapters"] });
      setBanner({ kind: "success", text: "章节创建成功" });
    } catch (err) {
      setBanner({ kind: "error", text: getErrorMessage(err, "创建章节失败") });
    } finally {
      setCreating(false);
    }
  }

  function startEdit(ch: any) {
    setEditingId(ch.id);
    setEditTitle(ch.title || "");
    setEditSortOrder(String(ch.sort_order ?? 0));
    setEditVisible(ch.visible !== false);
    setEditParentId(ch.parent_id || "");
    setBanner(null);
  }

  async function handleSaveEdit(ch: any) {
    if (!editTitle.trim()) {
      setBanner({ kind: "error", text: "章节标题不能为空" });
      return;
    }
    setSavingId(ch.id);
    setBanner(null);
    try {
      await apiJson(`/api/v1/admin/chapters/${ch.id}`, "PATCH", {
        title: editTitle.trim(),
        sort_order: Number(editSortOrder) || 0,
        visible: editVisible,
        parent_id: editParentId || null,
      });
      setEditingId(null);
      await queryClient.invalidateQueries({ queryKey: ["admin", "chapters"] });
      setBanner({ kind: "success", text: "章节修改已立即生效" });
    } catch (err) {
      setBanner({ kind: "error", text: getErrorMessage(err, "保存章节失败") });
    } finally {
      setSavingId(null);
    }
  }

  async function handleToggleVisible(ch: any) {
    setSavingId(ch.id);
    setBanner(null);
    try {
      await apiJson(`/api/v1/admin/chapters/${ch.id}`, "PATCH", {
        visible: !ch.visible,
      });
      await queryClient.invalidateQueries({ queryKey: ["admin", "chapters"] });
      setBanner({
        kind: "success",
        text: ch.visible ? `已隐藏章节「${ch.title}」` : `已显示章节「${ch.title}」`,
      });
    } catch (err) {
      setBanner({ kind: "error", text: getErrorMessage(err, "更新可见性失败") });
    } finally {
      setSavingId(null);
    }
  }

  async function handleDelete(ch: any) {
    if (!window.confirm(`确认删除章节「${ch.title}」？非空章节需要先迁移文章和子章节。`)) {
      return;
    }
    setDeletingId(ch.id);
    setBanner(null);
    try {
      await api(`/api/v1/admin/chapters/${ch.id}`, { method: "DELETE" });
      await queryClient.invalidateQueries({ queryKey: ["admin", "chapters"] });
      setBanner({ kind: "success", text: `已删除章节「${ch.title}」` });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const extra = err.details ? `（详情：${JSON.stringify(err.details)}）` : "";
        setBanner({
          kind: "error",
          text: `无法删除章节「${ch.title}」：${err.message || "章节非空或存在子章节"}${extra}`,
        });
      } else {
        setBanner({ kind: "error", text: getErrorMessage(err, "删除章节失败") });
      }
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div>
      <PageHeader
        title="章节目录"
        subtitle="创建、重命名、调整排序或隐藏章节；目录修改保存后立即生效"
      />

      {banner && (
        <AlertBanner
          kind={banner.kind}
          message={banner.text}
          onClose={() => setBanner(null)}
        />
      )}

      {/* 新建章节表单 */}
      <div className="panel" style={{ marginBottom: 16 }}>
        <h2 style={{ margin: "0 0 12px", fontSize: 15 }}>新增章节</h2>
        <form onSubmit={handleCreate}>
          <div className="form-row-3">
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label" htmlFor="ch-title">
                章节名称 *
              </label>
              <ExpandableField
                id="ch-title"
                className="input"
                maxLength={150}
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                disabled={creating}
                placeholder="例如：第 1 章 飞控与硬件准备"
              />
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label" htmlFor="ch-parent">
                父章节（可选，最多三级）
              </label>
              <select
                id="ch-parent"
                className="input"
                value={newParentId}
                onChange={(e) => setNewParentId(e.target.value)}
                disabled={creating}
              >
                <option value="">顶级章节</option>
                {chapters.map((c: any) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label" htmlFor="ch-sort">
                排序值 (sort_order，越小越靠前)
              </label>
              <input
                id="ch-sort"
                className="input"
                type="number"
                value={newSortOrder}
                onChange={(e) => setNewSortOrder(e.target.value)}
                disabled={creating}
              />
            </div>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginTop: 12,
              flexWrap: "wrap",
              gap: 10,
            }}
          >
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 14 }}>
              <input
                type="checkbox"
                checked={newVisible}
                onChange={(e) => setNewVisible(e.target.checked)}
                disabled={creating}
              />
              公开可见
            </label>
            <button type="submit" className="btn btn-primary btn-sm" disabled={creating}>
              <Plus size={14} />
              {creating ? "创建中..." : "创建章节"}
            </button>
          </div>
        </form>
      </div>

      {/* 章节列表 */}
      <div className="panel">
        {chaptersQuery.isLoading ? (
          <LoadingState />
        ) : chaptersQuery.isError ? (
          <ErrorState
            message={getErrorMessage(chaptersQuery.error, "加载章节列表失败")}
            onRetry={() => chaptersQuery.refetch()}
          />
        ) : chapters.length === 0 ? (
          <EmptyState title="暂无章节" description="使用上方表单创建第一个教程章节" />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 90 }}>排序</th>
                  <th>章节标题</th>
                  <th>父章节</th>
                  <th style={{ width: 100 }}>可见性</th>
                  <th>更新时间</th>
                  <th style={{ width: 220 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {chapters.map((ch: any) => {
                  const isEditing = editingId === ch.id;
                  return (
                    <tr key={ch.id}>
                      <td>
                        {isEditing ? (
                          <input
                            className="input"
                            type="number"
                            style={{ width: 76, padding: "5px 8px" }}
                            value={editSortOrder}
                            onChange={(e) => setEditSortOrder(e.target.value)}
                          />
                        ) : (
                          <span>{ch.sort_order ?? 0}</span>
                        )}
                      </td>
                      <td>
                        {isEditing ? (
                          <ExpandableField
                            aria-label="章节名称" className="input"
                            style={{ padding: "5px 8px" }}
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                          />
                        ) : (
                          <strong>{ch.title}</strong>
                        )}
                      </td>
                      <td className="small muted">
                        {isEditing ? (
                          <select
                            className="input"
                            style={{ padding: "5px 8px" }}
                            value={editParentId}
                            onChange={(e) => setEditParentId(e.target.value)}
                          >
                            <option value="">顶级章节</option>
                            {chapters
                              .filter((other: any) => other.id !== ch.id)
                              .map((other: any) => (
                                <option key={other.id} value={other.id}>
                                  {other.title}
                                </option>
                              ))}
                          </select>
                        ) : ch.parent_id ? (
                          chapterMap.get(ch.parent_id) || ch.parent_id
                        ) : (
                          "-"
                        )}
                      </td>
                      <td>
                        {isEditing ? (
                          <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 13 }}>
                            <input
                              type="checkbox"
                              checked={editVisible}
                              onChange={(e) => setEditVisible(e.target.checked)}
                            />
                            可见
                          </label>
                        ) : (
                          <StatusBadge tone={ch.visible !== false ? "ok" : "warn"}>
                            {ch.visible !== false ? "显示" : "隐藏"}
                          </StatusBadge>
                        )}
                      </td>
                      <td className="small muted">{formatDateTime(ch.updated_at)}</td>
                      <td>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          {isEditing ? (
                            <>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={savingId === ch.id}
                                onClick={() => handleSaveEdit(ch)}
                              >
                                <Save size={13} /> 保存
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => setEditingId(null)}
                              >
                                <X size={13} /> 取消
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => startEdit(ch)}
                              >
                                <Pencil size={13} /> 编辑
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm"
                                disabled={savingId === ch.id}
                                onClick={() => handleToggleVisible(ch)}
                              >
                                {ch.visible !== false ? <EyeOff size={13} /> : <Eye size={13} />}
                                {ch.visible !== false ? "隐藏" : "显示"}
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                disabled={deletingId === ch.id}
                                onClick={() => handleDelete(ch)}
                              >
                                <Trash2 size={13} /> 删除
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
