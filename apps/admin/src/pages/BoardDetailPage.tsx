import React, { useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, ArrowRight, BellRing, CalendarDays, Check, CheckCheck, CircleCheck, CircleDashed,
  CircleDot, Clock3, GripVertical, Palette, Pencil, Plus, RefreshCw, ScanEye, Trash2, UserRound,
} from "lucide-react";
import { api, apiJson, ApiError, type TaskItem } from "@drone/api-client";
import { BOARD_STATUSES, type BoardStatus, boardStatusLabel } from "@drone/ui";
import { renderMarkdown } from "@drone/content-renderer";
import { ExpandableField, AlertBanner, ErrorState, LoadingState, Modal, PageHeader } from "../components";
import { type AuthUser } from "../auth";
import { formatDateTime, getErrorMessage } from "../lib/utils";
import { BoardMemberPicker, useBoardInbox } from "./BoardInbox";

const statusIcons = {
  todo: CircleDashed, pending_approval: Clock3, in_progress: CircleDot, done: CircleCheck, pending_verification: ScanEye,
};

const priorities = [
  { id: "urgent", label: "紧急" },
  { id: "high", label: "高" },
  { id: "normal", label: "普通" },
  { id: "low", label: "低" },
] as const;
type PaletteMap = Record<TaskItem["priority"], string>;

interface Board {
  id: string;
  name: string;
  version: number;
  priority_colors: PaletteMap;
}

interface Task extends TaskItem {
  status: BoardStatus;
}

interface BoardDetail extends Board {
  tasks_by_status: Record<BoardStatus, Task[]>;
}

type TaskFields = Pick<Task, "title" | "priority" | "body_md" | "assignee_id" | "due_date" | "start_date" | "require_ack">;
type Feedback = { kind: "success" | "error"; text: string };
type Operation = (action: () => Promise<unknown>, message: string) => Promise<void>;

function TaskDates({ task }: { task: Task }) {
  const { start_date: start, due_date: due } = task;
  if (!start && !due) return null;
  const text = start && due ? `${start} 至 ${due}` : start ? `${start} 开始` : `${due} 截止`;
  return (
    <span className={task.overdue ? "text-danger" : ""}>
      <CalendarDays size={13} /> {text}{task.overdue && " · 逾期"}
    </span>
  );
}

function PriorityPicker({ task, colors, busy, change }: {
  task: Task;
  colors: PaletteMap;
  busy: boolean;
  change: (task: Task, priority: Task["priority"]) => void;
}) {
  return (
    <label className="tb-priority" style={{ "--priority-color": colors[task.priority] } as React.CSSProperties}>
      <i />
      <select disabled={busy} value={task.priority} title="修改优先级"
        aria-label={`修改任务「${task.title}」优先级`}
        onChange={event => change(task, event.target.value as Task["priority"])}>
        {priorities.map(({ id, label }) => (
          <option key={id} value={id} style={{ "--priority-color": colors[id] } as React.CSSProperties}>{label}</option>
        ))}
      </select>
    </label>
  );
}

function TaskEditor({
  status, initial, members, busy, submit, cancel,
}: {
  status: BoardStatus;
  initial: Task | null;
  members: AuthUser[];
  busy: boolean;
  submit: (payload: TaskFields, status: BoardStatus) => void;
  cancel: () => void;
}) {
  const [error, setError] = useState("");
  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const title = String(data.get("title")).trim();
    const start = String(data.get("start_date"));
    const due = String(data.get("due_date"));
    if (!title) return setError("请填写任务标题");
    if (due && start && due < start) return setError("截止日期不能早于开始日期");
    setError("");
    submit({
      title,
      body_md: String(data.get("body_md")),
      assignee_id: String(data.get("assignee_id")) || null,
      start_date: start || null,
      due_date: due || null,
      require_ack: data.has("require_ack"),
      priority: data.get("priority") as TaskItem["priority"],
    }, (data.get("status") as BoardStatus) ?? status);
  }

  return (
    <form onSubmit={save}>
      {error && <AlertBanner kind="error" message={error} />}
      <fieldset className="tb-fields" disabled={busy}>
        <label className="form-group">
          <span className="form-label">任务标题</span>
          <ExpandableField id="task-title" className="input" name="title" autoFocus required maxLength={200}
            placeholder="简明描述任务目标" defaultValue={initial?.title} />
        </label>
        <label className="form-group">
          <span className="form-label">目标与验收标准</span>
          <ExpandableField id="task-body" className="input" name="body_md" rows={4}
            defaultValue={initial?.body_md ?? ""} placeholder="可使用 Markdown 记录任务细节和参考链接" />
        </label>
        <div className={initial ? "form-row" : "form-row-3"}>
          <label className="form-group">
            <span className="form-label">负责人</span>
            <select id="task-assignee" name="assignee_id" className="input" defaultValue={initial?.assignee_id ?? ""}>
              <option value="">未指派</option>
              {initial?.assignee_id && !members.some((m) => m.id === initial.assignee_id) && (
                <option value={initial.assignee_id}>原负责人</option>
              )}
              {members.map((m) => <option key={m.id} value={m.id}>{m.username}</option>)}
            </select>
          </label>
          <label className="form-group">
            <span className="form-label">优先级</span>
            <select id="task-priority" name="priority" className="input" defaultValue={initial?.priority ?? "normal"}>
              {priorities.map((p) => <option value={p.id} key={p.id}>{p.label}</option>)}
            </select>
          </label>
          {!initial && (
            <label className="form-group">
              <span className="form-label">初始状态</span>
              <select id="task-status" name="status" className="input" defaultValue={status}>
                {BOARD_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </label>
          )}
        </div>
        <div className="form-row">
          <label className="form-group">
            <span className="form-label">开始日期</span>
            <input id="task-start" type="date" name="start_date" className="input" defaultValue={initial?.start_date ?? ""} />
          </label>
          <label className="form-group">
            <span className="form-label">截止日期</span>
            <input id="task-due" type="date" name="due_date" className="input" defaultValue={initial?.due_date ?? ""} />
          </label>
        </div>
        <div className="modal-footer">
          <div>
            <label className="tb-require-ack">
              <input type="checkbox" name="require_ack" defaultChecked={initial?.require_ack ?? true} />
              通知全体管理员并要求逐人确认
            </label>
            {initial?.require_ack && <p className="form-hint">更改标题或目标后，所有成员需要重新确认。</p>}
          </div>
          <div className="tb-row">
            <button type="button" className="btn" onClick={cancel}>取消</button>
            <button type="submit" className="btn btn-primary">
              {busy ? "保存中…" : initial ? "保存修改" : "创建任务"}
            </button>
          </div>
        </div>
      </fieldset>
    </form>
  );
}

function PaletteEditor({ board, busy, run }: { board: Board; busy: boolean; run: Operation }) {
  const [colors, setColors] = useState(board.priority_colors);
  const distinct = new Set(Object.values(colors)).size === priorities.length;
  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      if (!distinct) return;
      void run(() => apiJson(`/api/v1/admin/boards/${board.id}/priority-colors`, "PUT", {
        expected_board_version: board.version, colors,
      }), "已更新本看板的优先级配色");
    }}>
      <div className="tb-swatches">
        {priorities.map((p) => (
          <label key={p.id}>
            <input type="color" disabled={busy} aria-label={`${p.label}优先级颜色`}
              value={colors[p.id]}
              onChange={(e) => setColors({ ...colors, [p.id]: e.target.value })} />
            {p.label}
            <small>{colors[p.id]}</small>
          </label>
        ))}
      </div>
      {!distinct && <AlertBanner kind="warning" message="请为各优先级选择不同颜色" />}
      <div className="modal-footer">
        <button type="submit" className="btn btn-primary" disabled={busy || !distinct}>保存配色</button>
      </div>
    </form>
  );
}

function ReadReceipts({ task, busy, run }: { task: Task; busy: boolean; run: Operation }) {
  const inbox = useBoardInbox();
  if (!task.require_ack) return null;
  if (!inbox.data) return <p className="small muted">{inbox.isError ? "暂时无法读取成员" : "正在读取成员…"}</p>;
  const { members, member_id } = inbox.data;
  const pending = members.filter((member) => !task.acknowledged_by.includes(member.id));
  const acknowledged = members.filter((member) => task.acknowledged_by.includes(member.id));

  return (
    <section className="tb-receipts">
      <div className="tb-row">
        <strong>全员知情 · {acknowledged.length}/{members.length}</strong>
        {member_id && !task.acknowledged_by.includes(member_id) && (
          <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => {
            void run(() => apiJson(`/api/v1/admin/tasks/${task.id}/acknowledge`, "POST", {
              expected_version: task.version, member_id,
            }), "已确认知情");
          }}><CheckCheck size={15} /> 我已知情</button>
        )}
      </div>
      {pending.length > 0 && <p><BellRing size={14} /> 待确认　{pending.map((m) => m.username).join("、")}</p>}
      {acknowledged.length > 0 && <p><Check size={14} /> 已知情　{acknowledged.map((m) => m.username).join("、")}</p>}
      {!member_id && <BoardMemberPicker />}
    </section>
  );
}

export function BoardDetailPage() {
  const { id = "" } = useParams<{ id: string }>();
  return <BoardWorkspace key={id} id={id} />;
}

function BoardWorkspace({ id }: { id: string }) {
  const client = useQueryClient();
  const [search, setSearch] = useSearchParams();
  const [editor, setEditor] = useState<{ initial: Task | null; status: BoardStatus } | null>(null);
  const [paletteBoard, setPaletteBoard] = useState<Board | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [busy, setBusy] = useState(false);
  const mutating = useRef(false);
  const [dragging, setDragging] = useState<Task | null>(null);
  const [hover, setHover] = useState("");
  const inbox = useBoardInbox();
  const members = inbox.data?.members ?? [];
  const boardQuery = useQuery({
    queryKey: ["admin", "board", id],
    queryFn: () => api<BoardDetail>(`/api/v1/admin/boards/${id}`),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
  const boardsQuery = useQuery({
    queryKey: ["admin", "boards"],
    queryFn: () => api<{ items: Board[] }>("/api/v1/admin/boards"),
    refetchOnWindowFocus: true,
  });

  if (boardQuery.isPending) return <LoadingState text="正在打开看板…" />;
  if (!boardQuery.data) return <ErrorState message="无法打开看板" onRetry={() => boardQuery.refetch()} />;
  const board = boardQuery.data;
  const boards = boardsQuery.data?.items ?? [board];
  const taskId = search.get("task");
  const current = Object.values(board.tasks_by_status).flat().find((task) => task.id === taskId);
  const userName = (userId?: string | null) => members.find((m) => m.id === userId)?.username;
  const modalOpen = Boolean(taskId || editor || paletteBoard);

  function closeModal() {
    setEditor(null);
    setPaletteBoard(null);
    if (taskId) setSearch({}, { replace: true });
  }

  async function refresh() {
    await Promise.all(["board", "boards", "board-inbox", "overview"].map((key) =>
      client.invalidateQueries({ queryKey: ["admin", key] }),
    ));
  }

  async function run(action: () => Promise<unknown>, message: string, keepOpen = false) {
    if (mutating.current) return;
    mutating.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      await action();
      if (!keepOpen) closeModal();
      if (message) setFeedback({ kind: "success", text: message });
      await refresh();
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        await refresh();
      }
      setFeedback({ kind: "error", text: getErrorMessage(error, "操作失败，请重试") });
    } finally {
      mutating.current = false;
      setBusy(false);
    }
  }

  function changePriority(task: Task, priority: Task["priority"]) {
    if (task.priority === priority) return;
    void run(async () => {
      const updated = await apiJson<Task>(`/api/v1/admin/tasks/${task.id}`, "PATCH", {
        priority, expected_version: task.version,
      });
      client.setQueryData<BoardDetail>(["admin", "board", id], previous => previous && ({
        ...previous,
        tasks_by_status: {
          ...previous.tasks_by_status,
          [task.status]: previous.tasks_by_status[task.status].map(item =>
            item.id === task.id && item.version < updated.version ? updated : item),
        },
      }));
    }, "", true);
  }

  function move(task: Task, destination: Board, status: BoardStatus, before?: string, after?: string) {
    if (before === task.id || after === task.id) return;
    const sameBoard = board.id === destination.id;
    if (sameBoard && status === task.status && !before && !after) {
      const column = board.tasks_by_status[status];
      if (column.at(-1)?.id === task.id) return;
    }
    void run(() => apiJson(`/api/v1/admin/tasks/${task.id}/move`, "POST", {
      expected_version: task.version,
      expected_board_version: board.version,
      target_board_id: destination.id,
      expected_target_board_version: sameBoard ? board.version : destination.version,
      target_status: status,
      before_task_id: before,
      after_task_id: after,
    }), `任务已移动至「${destination.name}」的${boardStatusLabel(status)}列`);
  }

  function submit(fields: TaskFields, status: BoardStatus) {
    if (editor?.initial) {
      const original = editor.initial;
      void run(() => apiJson(`/api/v1/admin/tasks/${original.id}`, "PATCH", {
        ...fields, expected_version: original.version,
      }), "任务已更新");
    } else {
      void run(() => apiJson(`/api/v1/admin/boards/${id}/tasks`, "POST", {
        ...fields, status, expected_board_version: board.version,
      }), "任务已创建");
    }
  }

  function remove(task: Task) {
    if (!window.confirm(`确认删除任务「${task.title}」？`)) return;
    const query = new URLSearchParams({
      expected_version: String(task.version), expected_board_version: String(board.version),
    });
    void run(() => api(`/api/v1/admin/tasks/${task.id}?${query}`, { method: "DELETE" }), "任务已删除");
  }

  function startTask(status: BoardStatus) {
    setFeedback(null);
    setEditor({ initial: null, status });
  }

  function dragEnd() {
    setDragging(null);
    setHover("");
  }

  function dropTarget(zone: string, onDrop: (task: Task, event: React.DragEvent) => void) {
    return {
      onDragOver: (event: React.DragEvent) => {
        if (!dragging || busy) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        setHover(zone);
      },
      onDragLeave: (event: React.DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setHover((previous) => previous === zone ? "" : previous);
        }
      },
      onDrop: (event: React.DragEvent) => {
        event.preventDefault();
        event.stopPropagation();
        if (dragging && !busy) onDrop(dragging, event);
        dragEnd();
      },
    };
  }

  const banner = feedback && <AlertBanner kind={feedback.kind} message={feedback.text} onClose={() => setFeedback(null)} />;
  const modalTitle = paletteBoard ? "优先级配色" : editor ? (editor.initial ? "编辑任务" : "新建任务") : "任务详情";
  function dismiss() {
    if (busy) return;
    closeModal();
    setFeedback(null);
  }

  return (
    <div className="tb-board">
      <PageHeader
        title={board.name}
        subtitle="拖动任务到状态列或其他看板，点击卡片查看目标和知情进度。"
        actions={
          <>
            <Link to="/boards" className="btn btn-sm"><ArrowLeft size={14} /> 全部看板</Link>
            <button className="btn btn-sm" title="刷新看板" aria-label="刷新看板" disabled={busy}
              onClick={() => void refresh()}><RefreshCw size={14} /></button>
            <button className="btn btn-sm" disabled={busy} onClick={() => {
              setFeedback(null);
              setPaletteBoard(board);
            }}><Palette size={14} /> 配色</button>
            <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => startTask("todo")}>
              <Plus size={14} /> 新建任务
            </button>
          </>
        }
      />
      {boardsQuery.isError && <AlertBanner kind="warning" message="读取其他看板失败，请刷新后重试" />}
      {boardQuery.isError && <AlertBanner kind="warning" message="同步失败，当前内容可能已过期" />}
      {!modalOpen && banner}
      {boards.length > 1 && (
        <nav className="tb-tabs" aria-label="切换看板或放置任务">
          {boards.map((item) => (
            <Link key={item.id} to={`/boards/${item.id}`}
              aria-current={item.id === id ? "page" : undefined}
              className={hover === item.id ? "tb-over" : ""}
              {...dropTarget(item.id, (task) => {
                if (item.id !== id) move(task, item, task.status);
              })}>
              {item.name}
              {dragging && item.id !== id && <ArrowRight size={14} />}
            </Link>
          ))}
        </nav>
      )}
      <div className="tb-track">
        {BOARD_STATUSES.map((column) => {
          const tasks = board.tasks_by_status[column.value];
          const Icon = statusIcons[column.value];
          return (
            <section key={column.value} aria-label={column.label}
              className={`tb-column ${hover === column.value ? "tb-over" : ""}`}
              {...dropTarget(column.value, (task) => move(task, board, column.value))}>
              <div className="tb-row tb-column-head">
                <h2><Icon className={`tb-stage-${column.value}`} size={16} />{column.label}<small>{tasks.length}</small></h2>
                <button type="button" className="btn btn-sm btn-ghost" aria-label={`在${column.label}中新建任务`}
                  disabled={busy} onClick={() => startTask(column.value)}>
                  <Plus size={16} />
                </button>
              </div>
              {tasks.map((task) => {
                const owner = userName(task.assignee_id);
                const acknowledged = members.filter((m) => task.acknowledged_by.includes(m.id)).length;
                const waiting = task.require_ack && inbox.data?.member_id && !task.acknowledged_by.includes(inbox.data.member_id);
                return (
                  <article key={task.id}
                    className={`tb-card ${hover === task.id ? "tb-over" : ""} ${dragging?.id === task.id ? "tb-dragging" : ""}`}
                    draggable={!busy}
                    onDragStart={(event) => {
                      event.dataTransfer.setData("text/plain", task.id);
                      event.dataTransfer.effectAllowed = "move";
                      setDragging(task);
                    }}
                    onDragEnd={dragEnd}
                    {...dropTarget(task.id, (moving, event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      const before = event.clientY < rect.top + rect.height / 2;
                      move(moving, board, column.value, before ? task.id : undefined, before ? undefined : task.id);
                    })}>
                    <div className="tb-row">
                      <PriorityPicker task={task} colors={board.priority_colors} busy={busy} change={changePriority} />
                      <GripVertical size={16} className="muted" />
                    </div>
                    <button type="button" className="tb-open" disabled={busy} aria-label={`查看任务 ${task.title}`}
                      onClick={() => {
                        setFeedback(null);
                        setSearch({ task: task.id }, { replace: true });
                      }}>
                      <strong>{task.title}</strong>
                      {owner && <span><UserRound size={13} /> {owner}</span>}
                      <TaskDates task={task} />
                      {task.require_ack && (
                        <span className={waiting ? "tb-pending" : ""}><BellRing size={13} />
                          {waiting ? "待我确认" : "已知情"} · {members.length ? `${acknowledged}/${members.length}` : "待登记成员"}
                        </span>
                      )}
                    </button>
                    <select className="tb-status" aria-label={`修改任务「${task.title}」状态`} value={task.status}
                      disabled={busy} onChange={(e) => move(task, board, e.target.value as BoardStatus)}>
                      {BOARD_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                    </select>
                  </article>
                );
              })}
              {!tasks.length && (
                <button type="button" className="tb-blank" disabled={busy} onClick={() => startTask(column.value)}>
                  <Plus size={14} /> 添加任务
                </button>
              )}
            </section>
          );
        })}
      </div>
      <Modal title={modalTitle} open={modalOpen} onClose={dismiss} maxWidth={editor ? 740 : undefined}>
        {banner}
        {paletteBoard ? (
          <PaletteEditor board={paletteBoard} busy={busy} run={run} />
        ) : editor ? (
          <TaskEditor {...editor} members={members} submit={submit} cancel={dismiss} busy={busy} />
        ) : current ? (
          <div className="tb-detail">
            <div className="tb-row">
              <PriorityPicker task={current} colors={board.priority_colors} busy={busy} change={changePriority} />
              <span className="muted small">{boardStatusLabel(current.status)} · {formatDateTime(current.updated_at)} 更新</span>
            </div>
            <h2>{current.title}</h2>
            <div className="tb-detail-meta">
              <span><UserRound size={14} /> {userName(current.assignee_id) ?? "未指派"}</span>
              <TaskDates task={current} />
            </div>
            {current.body_md && <div className="prose tb-body" dangerouslySetInnerHTML={{
              __html: renderMarkdown(current.body_md, "/api/v1/admin/assets"),
            }} />}
            <ReadReceipts task={current} busy={busy} run={run} />
            <form className="tb-move" key={current.id + current.status} onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const destination = boards.find((b) => b.id === form.get("board"));
              if (destination) move(current, destination, form.get("status") as BoardStatus);
            }}>
              <select className="input" name="board" aria-label="目标看板" defaultValue={board.id} disabled={busy}>
                {boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
              <select className="input" name="status" aria-label="目标状态" defaultValue={current.status} disabled={busy}>
                {BOARD_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
              <button type="submit" className="btn btn-sm" disabled={busy}>移动 <ArrowRight size={14} /></button>
            </form>
            <div className="tb-row">
              <button className="btn btn-sm tb-remove" disabled={busy} onClick={() => remove(current)}>
                <Trash2 size={14} /> 删除任务
              </button>
              <button className="btn btn-primary" disabled={busy} onClick={() => {
                setEditor({ initial: current, status: current.status });
                setFeedback(null);
              }}><Pencil size={14} /> 编辑任务</button>
            </div>
          </div>
        ) : <p className="muted">此任务已移动或删除。请从任务知情通知中查看最新位置。</p>}
      </Modal>
    </div>
  );
}
