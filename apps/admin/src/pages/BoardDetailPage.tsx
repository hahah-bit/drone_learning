import React, { useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Plus,
  RefreshCw,
  Calendar,
  User as UserIcon,
  TriangleAlert,
  Pencil,
  Trash2,
} from "lucide-react";
import { api, apiJson } from "@drone/api-client";
import { BOARD_STATUSES, BoardStatus } from "@drone/ui";
import {
  PageHeader,
  AlertBanner,
  LoadingState,
  ErrorState,
  StatusBadge,
  Modal,
} from "../components";
import { extractItems, getErrorMessage, isTaskOverdue } from "../lib/utils";

interface TaskFormState {
  title: string;
  body_md: string;
  assignee_id: string;
  start_date: string;
  due_date: string;
  status: BoardStatus;
}

function emptyTaskForm(defaultStatus: BoardStatus = "todo"): TaskFormState {
  return {
    title: "",
    body_md: "",
    assignee_id: "",
    start_date: "",
    due_date: "",
    status: defaultStatus,
  };
}

function extractTasksByStatus(board: any): Record<string, any[]> {
  const result: Record<string, any[]> = {};
  for (const st of BOARD_STATUSES) result[st.value] = [];

  if (board?.tasks_by_status && typeof board.tasks_by_status === "object") {
    for (const st of BOARD_STATUSES) {
      const list = board.tasks_by_status[st.value];
      if (Array.isArray(list)) {
        result[st.value] = [...list].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
      }
    }
    return result;
  }

  if (Array.isArray(board?.columns)) {
    for (const col of board.columns) {
      if (col?.status && Array.isArray(col.tasks)) {
        result[col.status] = [...col.tasks].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
      }
    }
    return result;
  }

  if (Array.isArray(board?.tasks)) {
    for (const t of board.tasks) {
      if (result[t.status]) result[t.status].push(t);
    }
    for (const st of BOARD_STATUSES) {
      result[st.value].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    }
  }

  return result;
}

function applyOptimisticMove(
  board: any,
  taskId: string,
  targetStatus: BoardStatus,
  beforeTaskId?: string,
): any {
  const byStatus = extractTasksByStatus(board);
  let moved: any = null;
  for (const st of BOARD_STATUSES) {
    const idx = byStatus[st.value].findIndex((t) => t.id === taskId);
    if (idx >= 0) {
      [moved] = byStatus[st.value].splice(idx, 1);
      break;
    }
  }
  if (!moved) return board;

  const updatedTask = {
    ...moved,
    status: targetStatus,
    overdue: isTaskOverdue(moved.due_date, targetStatus),
  };

  const dest = byStatus[targetStatus] ?? [];
  if (beforeTaskId) {
    const insertAt = dest.findIndex((t) => t.id === beforeTaskId);
    if (insertAt >= 0) dest.splice(insertAt, 0, updatedTask);
    else dest.push(updatedTask);
  } else {
    dest.push(updatedTask);
  }
  byStatus[targetStatus] = dest;

  return {
    ...board,
    tasks_by_status: byStatus,
    columns: BOARD_STATUSES.map((st) => ({
      status: st.value,
      label: st.label,
      tasks: byStatus[st.value],
    })),
  };
}

export function BoardDetailPage() {
  const { id = "" } = useParams<{ id: string }>();
  const queryClient = useQueryClient();

  const [banner, setBanner] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [movingIds, setMovingIds] = useState<Record<string, boolean>>({});
  const movingRef = useRef<Set<string>>(new Set());

  // 任务新建/编辑弹窗
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<any | null>(null);
  const [taskForm, setTaskForm] = useState<TaskFormState>(emptyTaskForm());
  const [modalErr, setModalErr] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const boardQuery = useQuery<any>({
    queryKey: ["admin", "board", id],
    queryFn: () => api(`/api/v1/admin/boards/${id}`),
    enabled: Boolean(id),
  });

  // 容错读取管理员列表（若接口不存在则返回空数组，不阻断页面）
  const usersQuery = useQuery<any[]>({
    queryKey: ["admin", "users"],
    queryFn: async () => {
      try {
        const res = await api<any>("/api/v1/admin/users");
        return extractItems<any>(res);
      } catch {
        return [];
      }
    },
    staleTime: 300_000,
    retry: false,
  });

  const board = boardQuery.data;
  const users = usersQuery.data ?? [];
  const userMap = useMemo(
    () => new Map(users.map((u: any) => [String(u.id), u.username || u.name || u.id])),
    [users],
  );

  const tasksByStatus = useMemo(() => extractTasksByStatus(board), [board]);

  function findTaskById(taskId: string): any | null {
    for (const st of BOARD_STATUSES) {
      const found = tasksByStatus[st.value]?.find((t) => t.id === taskId);
      if (found) return found;
    }
    return null;
  }

  // 移动任务（拖拽和下拉共用，串行防重复 + 乐观更新 + 失败回滚并刷新）
  async function handleMoveTask(
    task: any,
    targetStatus: BoardStatus,
    beforeTaskId?: string,
  ) {
    if (!board || !task) return;
    if (task.status === targetStatus && !beforeTaskId) return;
    if (beforeTaskId === task.id) return;
    if (movingRef.current.has(task.id)) return;

    movingRef.current.add(task.id);
    setMovingIds((prev) => ({ ...prev, [task.id]: true }));
    setBanner(null);

    const prevBoard = queryClient.getQueryData<any>(["admin", "board", id]);
    const expectedBoardVersion = Number(prevBoard?.version ?? board.version ?? 1);

    // 乐观更新界面
    queryClient.setQueryData(["admin", "board", id], (cur: any) =>
      cur ? applyOptimisticMove(cur, task.id, targetStatus, beforeTaskId) : cur,
    );

    try {
      const payload: Record<string, any> = {
        expected_version: Number(task.version),
        expected_board_version: expectedBoardVersion,
        target_status: targetStatus,
      };
      if (beforeTaskId) {
        payload.before_task_id = beforeTaskId;
      }

      const res = await apiJson<any>(`/api/v1/admin/tasks/${task.id}/move`, "POST", payload);
      if (res?.board_version) {
        queryClient.setQueryData(["admin", "board", id], (cur: any) =>
          cur ? { ...cur, version: res.board_version } : cur,
        );
      }
      await queryClient.invalidateQueries({ queryKey: ["admin", "board", id] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "overview"] });
    } catch (err) {
      // 失败或 409：立即回滚本地乐观状态并刷新服务器最新状态
      if (prevBoard) {
        queryClient.setQueryData(["admin", "board", id], prevBoard);
      }
      setBanner({
        kind: "error",
        text: `移动任务失败，已回滚并刷新：${getErrorMessage(err)}`,
      });
      await queryClient.invalidateQueries({ queryKey: ["admin", "board", id] });
    } finally {
      movingRef.current.delete(task.id);
      setMovingIds((prev) => {
        const next = { ...prev };
        delete next[task.id];
        return next;
      });
    }
  }

  function openCreateModal(defaultStatus: BoardStatus = "todo") {
    setEditingTask(null);
    setTaskForm(emptyTaskForm(defaultStatus));
    setModalErr(null);
    setModalOpen(true);
  }

  function openEditModal(task: any) {
    setEditingTask(task);
    setTaskForm({
      title: task.title || "",
      body_md: task.body_md || "",
      assignee_id: task.assignee_id || "",
      start_date: task.start_date ? String(task.start_date).slice(0, 10) : "",
      due_date: task.due_date ? String(task.due_date).slice(0, 10) : "",
      status: (task.status as BoardStatus) || "todo",
    });
    setModalErr(null);
    setModalOpen(true);
  }

  async function handleSaveTask(e: React.FormEvent) {
    e.preventDefault();
    if (!taskForm.title.trim()) {
      setModalErr("请输入任务标题");
      return;
    }
    if (taskForm.start_date && taskForm.due_date && taskForm.due_date < taskForm.start_date) {
      setModalErr("截止日期不能早于开始日期");
      return;
    }
    setSubmitting(true);
    setModalErr(null);

    try {
      if (editingTask) {
        // 规格 8.3 & TaskUpdateRequest(extra=forbid)：PATCH 不传 status/sort_order/board_id
        await apiJson(`/api/v1/admin/tasks/${editingTask.id}`, "PATCH", {
          expected_version: Number(editingTask.version),
          title: taskForm.title.trim(),
          body_md: taskForm.body_md,
          assignee_id: taskForm.assignee_id.trim() || null,
          start_date: taskForm.start_date || null,
          due_date: taskForm.due_date || null,
        });
        setBanner({ kind: "success", text: "任务已更新" });
      } else {
        await apiJson(`/api/v1/admin/boards/${id}/tasks`, "POST", {
          title: taskForm.title.trim(),
          body_md: taskForm.body_md,
          assignee_id: taskForm.assignee_id.trim() || null,
          start_date: taskForm.start_date || null,
          due_date: taskForm.due_date || null,
          status: taskForm.status,
          expected_board_version: board?.version ? Number(board.version) : undefined,
        });
        setBanner({ kind: "success", text: "任务已创建" });
      }
      setModalOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["admin", "board", id] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "overview"] });
    } catch (err) {
      setModalErr(getErrorMessage(err, editingTask ? "更新任务失败" : "创建任务失败"));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteTask() {
    if (!editingTask || deleting) return;
    if (!window.confirm(`确认删除任务「${editingTask.title}」？`)) return;
    setDeleting(true);
    setModalErr(null);
    try {
      const qs = new URLSearchParams();
      if (editingTask.version) qs.set("expected_version", String(editingTask.version));
      if (board?.version) qs.set("expected_board_version", String(board.version));
      await api(`/api/v1/admin/tasks/${editingTask.id}?${qs.toString()}`, {
        method: "DELETE",
      });
      setModalOpen(false);
      setBanner({ kind: "success", text: `已删除任务「${editingTask.title}」` });
      await queryClient.invalidateQueries({ queryKey: ["admin", "board", id] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "overview"] });
    } catch (err) {
      setModalErr(getErrorMessage(err, "删除任务失败"));
    } finally {
      setDeleting(false);
    }
  }

  if (boardQuery.isLoading) {
    return (
      <div className="panel">
        <LoadingState text="正在加载看板..." />
      </div>
    );
  }

  if (boardQuery.isError || !board) {
    return (
      <div className="panel">
        <ErrorState
          message={getErrorMessage(boardQuery.error, "加载看板详情失败")}
          onRetry={() => boardQuery.refetch()}
        />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title={board.name}
        subtitle={`看板版本 v${board.version ?? 1} · 支持卡片拖拽到目标列或使用下拉菜单修改状态`}
        actions={
          <>
            <Link to="/boards" className="btn btn-sm">
              <ArrowLeft size={14} /> 全部看板
            </Link>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => boardQuery.refetch()}
              disabled={boardQuery.isFetching}
            >
              <RefreshCw size={14} /> 刷新
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => openCreateModal("todo")}
            >
              <Plus size={14} /> 新建任务
            </button>
          </>
        }
      />

      {banner && (
        <AlertBanner
          kind={banner.kind}
          message={banner.text}
          onClose={() => setBanner(null)}
        />
      )}

      {/* 五列看板（严格按 BOARD_STATUSES 顺序） */}
      <div className="kanban-scroll">
        <div className="kanban-grid">
          {BOARD_STATUSES.map((col) => {
            const colTasks = tasksByStatus[col.value] ?? [];
            const isOver = dragOverCol === col.value;
            return (
              <div
                key={col.value}
                className={`kanban-col ${isOver ? "drag-over" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (dragOverCol !== col.value) setDragOverCol(col.value);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDragOverCol((cur) => (cur === col.value ? null : cur));
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverCol(null);
                  const droppedId = e.dataTransfer.getData("text/plain") || draggingTaskId;
                  setDraggingTaskId(null);
                  if (!droppedId) return;
                  const task = findTaskById(droppedId);
                  if (task) {
                    void handleMoveTask(task, col.value);
                  }
                }}
              >
                <div className="kanban-col-header">
                  <span>
                    {col.label} <span className="muted small">({colTasks.length})</span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ padding: "2px 6px" }}
                    title={`在「${col.label}」新建任务`}
                    onClick={() => openCreateModal(col.value)}
                  >
                    <Plus size={14} />
                  </button>
                </div>

                {colTasks.length === 0 ? (
                  <div className="small muted" style={{ textAlign: "center", padding: "22px 8px" }}>
                    暂无任务，可拖拽至此
                  </div>
                ) : (
                  colTasks.map((task: any) => {
                    const overdue = isTaskOverdue(task.due_date, task.status, task.overdue);
                    const isMoving = Boolean(movingIds[task.id]);
                    const assigneeLabel =
                      task.assignee_name ||
                      (task.assignee_id ? userMap.get(String(task.assignee_id)) || task.assignee_id : "");

                    return (
                      <div
                        key={task.id}
                        className={`task-card ${overdue ? "overdue" : ""} ${isMoving ? "moving" : ""}`}
                        draggable={!isMoving}
                        onDragStart={(e) => {
                          setDraggingTaskId(task.id);
                          e.dataTransfer.setData("text/plain", task.id);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onDragEnd={() => {
                          setDraggingTaskId(null);
                          setDragOverCol(null);
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setDragOverCol(null);
                          const droppedId = e.dataTransfer.getData("text/plain") || draggingTaskId;
                          setDraggingTaskId(null);
                          if (!droppedId || droppedId === task.id) return;
                          const dragged = findTaskById(droppedId);
                          if (dragged) {
                            void handleMoveTask(dragged, col.value, task.id);
                          }
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "flex-start",
                            justifyContent: "space-between",
                            gap: 6,
                          }}
                        >
                          <div className="task-title">{task.title}</div>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ padding: 2, flexShrink: 0 }}
                            onClick={() => openEditModal(task)}
                            aria-label={`编辑任务 ${task.title}`}
                          >
                            <Pencil size={14} />
                          </button>
                        </div>

                        <div className="task-meta">
                          {assigneeLabel && (
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                              <UserIcon size={12} /> {assigneeLabel}
                            </span>
                          )}
                          {(task.start_date || task.due_date) && (
                            <span
                              className={overdue ? "text-danger" : ""}
                              style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
                            >
                              <Calendar size={12} />
                              {task.start_date ? `${String(task.start_date).slice(0, 10)} ~ ` : "截止 "}
                              {task.due_date ? String(task.due_date).slice(0, 10) : "未设"}
                            </span>
                          )}
                        </div>

                        {overdue && (
                          <div style={{ marginBottom: 8 }}>
                            <StatusBadge tone="danger">
                              <TriangleAlert size={11} /> 已逾期
                            </StatusBadge>
                          </div>
                        )}

                        <select
                          className="input"
                          aria-label={`修改任务「${task.title}」状态`}
                          style={{ padding: "5px 8px", fontSize: 12.5 }}
                          value={task.status}
                          disabled={isMoving}
                          onChange={(e) => {
                            const nextStatus = e.target.value as BoardStatus;
                            void handleMoveTask(task, nextStatus);
                          }}
                        >
                          {BOARD_STATUSES.map((st) => (
                            <option key={st.value} value={st.value}>
                              {st.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  })
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 新建 / 编辑任务弹窗 */}
      <Modal
        open={modalOpen}
        title={editingTask ? "编辑任务" : "新建任务"}
        onClose={() => !submitting && !deleting && setModalOpen(false)}
      >
        {modalErr && <AlertBanner kind="error" message={modalErr} />}
        <form onSubmit={handleSaveTask}>
          <div className="form-group">
            <label className="form-label" htmlFor="task-title">
              任务标题 *
            </label>
            <input
              id="task-title"
              className="input"
              maxLength={200}
              required
              autoFocus
              value={taskForm.title}
              onChange={(e) => setTaskForm((p) => ({ ...p, title: e.target.value }))}
              disabled={submitting}
              placeholder="简明描述任务目标"
            />
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="task-body">
              任务说明（可选，支持 Markdown）
            </label>
            <textarea
              id="task-body"
              className="input"
              rows={4}
              value={taskForm.body_md}
              onChange={(e) => setTaskForm((p) => ({ ...p, body_md: e.target.value }))}
              disabled={submitting}
              placeholder="补充任务细节、验收点或相关链接..."
            />
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label" htmlFor="task-assignee">
                负责人（可选）
              </label>
              {users.length > 0 ? (
                <select
                  id="task-assignee"
                  className="input"
                  value={taskForm.assignee_id}
                  onChange={(e) => setTaskForm((p) => ({ ...p, assignee_id: e.target.value }))}
                  disabled={submitting}
                >
                  <option value="">未指派</option>
                  {users.map((u: any) => (
                    <option key={u.id} value={u.id}>
                      {u.username || u.name || u.id}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="task-assignee"
                  className="input"
                  value={taskForm.assignee_id}
                  onChange={(e) => setTaskForm((p) => ({ ...p, assignee_id: e.target.value }))}
                  disabled={submitting}
                  placeholder="留空或填写负责人 ID"
                />
              )}
            </div>

            {!editingTask && (
              <div className="form-group">
                <label className="form-label" htmlFor="task-status">
                  初始状态
                </label>
                <select
                  id="task-status"
                  className="input"
                  value={taskForm.status}
                  onChange={(e) =>
                    setTaskForm((p) => ({ ...p, status: e.target.value as BoardStatus }))
                  }
                  disabled={submitting}
                >
                  {BOARD_STATUSES.map((st) => (
                    <option key={st.value} value={st.value}>
                      {st.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label" htmlFor="task-start">
                开始日期（可选）
              </label>
              <input
                id="task-start"
                className="input"
                type="date"
                value={taskForm.start_date}
                onChange={(e) => setTaskForm((p) => ({ ...p, start_date: e.target.value }))}
                disabled={submitting}
              />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="task-due">
                截止日期（可选，Asia/Shanghai 自然日）
              </label>
              <input
                id="task-due"
                className="input"
                type="date"
                value={taskForm.due_date}
                onChange={(e) => setTaskForm((p) => ({ ...p, due_date: e.target.value }))}
                disabled={submitting}
              />
            </div>
          </div>

          <div className="modal-footer" style={{ justifyContent: "space-between" }}>
            <div>
              {editingTask && (
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={deleting || submitting}
                  onClick={() => handleDeleteTask()}
                >
                  <Trash2 size={14} />
                  {deleting ? "删除中..." : "删除任务"}
                </button>
              )}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className="btn"
                disabled={submitting || deleting}
                onClick={() => setModalOpen(false)}
              >
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting || deleting}>
                {submitting ? "保存中..." : editingTask ? "保存修改" : "创建任务"}
              </button>
            </div>
          </div>
        </form>
      </Modal>
    </div>
  );
}
