import { useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Bell, CheckCheck, UserRoundPlus } from "lucide-react";
import { api, apiJson } from "@drone/api-client";
import { useAuth, type AuthUser } from "../auth";
import { AlertBanner, ErrorState, LoadingState, Modal } from "../components";
import { getErrorMessage } from "../lib/utils";
import "./board.css";

interface Inbox {
  members: AuthUser[];
  member_id: string | null;
  pending: { task_id: string; board_id: string; board_name: string; title: string }[];
}

const memberKey = "drone-board-member";
const memberChanged = "drone-board-member-changed";

function subscribeMember(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(memberChanged, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(memberChanged, listener);
  };
}

function selectMember(id: string) {
  window.localStorage.setItem(memberKey, id);
  window.dispatchEvent(new Event(memberChanged));
}

export function useBoardInbox() {
  const { mode, user } = useAuth();
  const localMember = useSyncExternalStore(subscribeMember, () => window.localStorage.getItem(memberKey));
  const memberId = mode === "gateway" ? localMember : user?.id;
  const suffix = memberId ? `?member_id=${encodeURIComponent(memberId)}` : "";
  return useQuery({
    queryKey: ["admin", "board-inbox", memberId],
    queryFn: () => api<Inbox>(`/api/v1/admin/board-inbox${suffix}`),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    enabled: Boolean(user),
  });
}

export function BoardMemberPicker() {
  const { mode } = useAuth();
  const queryClient = useQueryClient();
  const inbox = useBoardInbox();
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  if (mode !== "gateway" || !inbox.data) return null;

  async function register(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim() || adding) return;
    setAdding(true);
    setError("");
    try {
      const member = await apiJson<AuthUser>("/api/v1/admin/board-members", "POST", { username: name.trim() });
      setName("");
      selectMember(member.id);
      await queryClient.invalidateQueries({ queryKey: ["admin", "board-inbox"] });
    } catch (err) {
      setError(getErrorMessage(err, "登记成员失败"));
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="tb-identity">
      <label htmlFor="tb-member" className="form-label">我的看板身份</label>
      <div className="tb-identity-controls">
        <select
          id="tb-member"
          className="input"
          value={inbox.data.member_id ?? ""}
          onChange={(event) => {
            setError("");
            selectMember(event.target.value);
          }}
        >
          <option value="">选择我的名字</option>
          {inbox.data.members.map((member) => <option key={member.id} value={member.id}>{member.username}</option>)}
        </select>
        <form onSubmit={register}>
          <input
            type="text"
            className="input"
            aria-label="新成员姓名"
            placeholder="新成员姓名"
            value={name}
            maxLength={64}
            onChange={(event) => setName(event.target.value)}
          />
          <button type="submit" className="btn btn-sm" disabled={!name.trim() || adding}>
            <UserRoundPlus size={14} /> 登记
          </button>
        </form>
      </div>
      <p className="small muted">免密模式由本人选择姓名。本浏览器会记住选择，知情记录按姓名分别保存。</p>
      {error && <AlertBanner kind="error" message={error} />}
    </div>
  );
}

export function BoardInbox() {
  const inbox = useBoardInbox();
  const [open, setOpen] = useState(false);
  const pending = inbox.data?.pending ?? [];
  const selected = inbox.data?.members.find((member) => member.id === inbox.data?.member_id);
  const label = selected ? `${selected.username} · ${pending.length} 项待知情` : "选择看板身份，查看待知情任务";
  return (
    <>
      <button
        className="btn btn-sm tb-bell"
        type="button"
        aria-label={inbox.isError ? "重试读取任务通知" : label}
        title={label}
        onClick={() => {
          setOpen(true);
          void inbox.refetch();
        }}
      >
        <Bell size={16} />
        <span className="tb-identity-label">{selected?.username ?? "看板身份"}</span>
        {inbox.isError ? <b>!</b> : pending.length > 0 && <b aria-live="polite">{pending.length}</b>}
      </button>
      {open && createPortal(
        <Modal open title="任务知情通知" onClose={() => setOpen(false)}>
          {inbox.isPending && <LoadingState />}
          {inbox.isError && <ErrorState message="读取任务通知失败" onRetry={() => inbox.refetch()} />}
          <BoardMemberPicker />
          {inbox.data && (
            <>
              <div className="tb-inbox-heading">
                {selected ? `${selected.username} 待确认` : "需要全员知情的任务"} · {pending.length}
              </div>
              {pending.length === 0 && (
                <div className="tb-no-notices"><CheckCheck size={19} /> 当前没有待确认的任务</div>
              )}
              {pending.map((notice) => (
                <Link
                  className="tb-notice"
                  to={`/boards/${notice.board_id}?task=${notice.task_id}`}
                  key={notice.task_id}
                  onClick={() => setOpen(false)}
                >
                  <span><small>{notice.board_name}</small>{notice.title}</span>
                  <ArrowUpRight size={16} />
                </Link>
              ))}
            </>
          )}
        </Modal>,
        document.body,
      )}
    </>
  );
}
