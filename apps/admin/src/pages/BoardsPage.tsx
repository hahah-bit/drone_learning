import React, { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Kanban, Pencil, Check, X } from "lucide-react";
import { api, apiJson } from "@drone/api-client";
import {
  ExpandableField,
  PageHeader,
  AlertBanner,
  LoadingState,
  ErrorState,
  EmptyState,
  Modal,
} from "../components";
import { extractItems, formatDateTime, getErrorMessage } from "../lib/utils";

export function BoardsPage() {
  const queryClient = useQueryClient();

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [banner, setBanner] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const boardsQuery = useQuery<any>({
    queryKey: ["admin", "boards"],
    queryFn: () => api("/api/v1/admin/boards"),
  });

  const boards = extractItems<any>(boardsQuery.data);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) {
      setCreateErr("请输入看板名称");
      return;
    }
    setCreating(true);
    setCreateErr(null);
    try {
      await apiJson("/api/v1/admin/boards", "POST", { name: newName.trim() });
      await queryClient.invalidateQueries({ queryKey: ["admin", "boards"] });
      setNewName("");
      setCreateOpen(false);
      setBanner({ kind: "success", text: "看板已创建" });
    } catch (err) {
      setCreateErr(getErrorMessage(err, "创建看板失败"));
    } finally {
      setCreating(false);
    }
  }

  async function handleRename(boardId: string) {
    if (!renameValue.trim()) return;
    setRenaming(true);
    setBanner(null);
    try {
      await apiJson(`/api/v1/admin/boards/${boardId}`, "PATCH", { name: renameValue.trim() });
      setRenamingId(null);
      await queryClient.invalidateQueries({ queryKey: ["admin", "boards"] });
      setBanner({ kind: "success", text: "看板名称已更新" });
    } catch (err) {
      setBanner({ kind: "error", text: getErrorMessage(err, "重命名失败") });
    } finally {
      setRenaming(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="项目看板"
        subtitle="选择项目查看任务、调整优先级或确认团队目标。"
        actions={
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              setCreateErr(null);
              setCreateOpen(true);
            }}
          >
            <Plus size={14} /> 新建看板
          </button>
        }
      />

      {banner && (
        <AlertBanner
          kind={banner.kind}
          message={banner.text}
          onClose={() => setBanner(null)}
        />
      )}

      {boardsQuery.isLoading ? (
        <div className="panel">
          <LoadingState />
        </div>
      ) : boardsQuery.isError ? (
        <div className="panel">
          <ErrorState
            message={getErrorMessage(boardsQuery.error, "加载看板列表失败")}
            onRetry={() => boardsQuery.refetch()}
          />
        </div>
      ) : boards.length === 0 ? (
        <div className="panel">
          <EmptyState title="暂无项目看板" description="点击右上角「新建看板」创建项目看板" />
        </div>
      ) : (
        <div className="grid-auto tb-boards">
          {boards.map((board: any) => (
            <div className="panel" key={board.id} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                {renamingId === board.id ? (
                  <div style={{ display: "flex", gap: 6, flex: 1 }}>
                    <ExpandableField
                      aria-label="看板名称" className="input"
                      style={{ padding: "5px 8px" }}
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      disabled={renaming}
                    />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={renaming}
                      onClick={() => handleRename(board.id)}
                      aria-label="确认重命名"
                    >
                      <Check size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setRenamingId(null)}
                      aria-label="取消重命名"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ) : (
                  <>
                    <Link
                      to={`/boards/${board.id}`}
                      style={{
                        fontWeight: 700,
                        fontSize: 16,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 8,
                        color: "var(--text)",
                      }}
                    >
                      <Kanban size={18} style={{ color: "var(--accent)" }} />
                      {board.name}
                    </Link>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setRenamingId(board.id);
                        setRenameValue(board.name);
                      }}
                      title="重命名看板"
                    >
                      <Pencil size={14} />
                    </button>
                  </>
                )}
              </div>

              <div className="small muted">
                更新于 {formatDateTime(board.updated_at)}
              </div>

              <div style={{ marginTop: "auto", paddingTop: 6 }}>
                <Link to={`/boards/${board.id}`} className="btn btn-primary btn-sm">
                  进入看板
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal open={createOpen} title="新建看板" onClose={() => !creating && setCreateOpen(false)}>
        {createErr && <AlertBanner kind="error" message={createErr} />}
        <form onSubmit={handleCreate}>
          <div className="form-group">
            <label className="form-label" htmlFor="board-name">
              看板名称 *
            </label>
            <ExpandableField
              id="board-name"
              className="input"
              maxLength={150}
              required
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              disabled={creating}
              placeholder="例如：无人机项目 / 飞控调试专项"
            />
          </div>
          <div className="modal-footer">
            <button
              type="button"
              className="btn"
              disabled={creating}
              onClick={() => setCreateOpen(false)}
            >
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={creating}>
              {creating ? "创建中..." : "创建"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
