import React, { useLayoutEffect, useRef, useState } from "react";
import TextareaAutosize, { type TextareaAutosizeProps } from "react-textarea-autosize";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X, RefreshCw } from "lucide-react";

export type Tone = "neutral" | "accent" | "ok" | "warn" | "danger";

// One-row fields wrap visually while retaining the submission rules of a text input.
export function ExpandableField({
  rows = 1, className = "input", onChange, onFocus, onBlur, onKeyDown, ...props
}: Omit<TextareaAutosizeProps, "minRows" | "maxRows">) {
  const [focused, setFocused] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const single = rows === 1;
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field || props.inputMode !== "url") return;
    const url = field.value.trim();
    const valid = !url || (/^https?:\/\//i.test(url) && URL.canParse(url));
    field.setCustomValidity(valid ? "" : "请填写完整的 HTTP 或 HTTPS 网址");
  }, [props.inputMode, props.value]);
  return (
    <TextareaAutosize
      {...props}
      ref={fieldRef}
      className={`${className} expanding-field`}
      rows={rows}
      minRows={focused ? rows + (single ? 1 : 2) : rows}
      maxRows={focused ? 16 : rows}
      aria-multiline={!single}
      onFocus={event => {
        setFocused(true);
        onFocus?.(event);
      }}
      onBlur={event => {
        setFocused(false);
        if (single) event.currentTarget.scrollTo(0, 0);
        onBlur?.(event);
      }}
      onChange={event => {
        const field = event.currentTarget;
        if (single && field.value.includes("\n")) {
          const caret = field.value.slice(0, field.selectionStart).replace(/\n/g, "").length;
          field.value = field.value.replace(/\n/g, "");
          field.setSelectionRange(caret, caret);
        }
        onChange?.(event);
      }}
      onKeyDown={event => {
        onKeyDown?.(event);
        if (!single || event.defaultPrevented || event.key !== "Enter" ||
          event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        event.preventDefault();
        const { form } = event.currentTarget;
        if (!form || props.readOnly) event.currentTarget.blur();
        else form.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
      }}
    />
  );
}

export function StatusBadge({
  tone = "neutral",
  children,
}: {
  tone?: Tone;
  children: React.ReactNode;
}) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function AlertBanner({
  kind = "info",
  message,
  onClose,
  children,
}: {
  kind?: "info" | "success" | "warning" | "error";
  message?: string;
  onClose?: () => void;
  children?: React.ReactNode;
}) {
  const Icon =
    kind === "success"
      ? CircleCheck
      : kind === "warning"
        ? TriangleAlert
        : kind === "error"
          ? CircleAlert
          : Info;

  return (
    <div className={`alert alert-${kind}`} role={kind === "error" ? "alert" : "status"}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 8, flex: 1 }}>
        <Icon size={17} style={{ flexShrink: 0, marginTop: 2 }} />
        <div style={{ flex: 1 }}>
          {message && <div>{message}</div>}
          {children}
        </div>
      </div>
      {onClose && (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={onClose}
          aria-label="关闭提示"
          style={{ padding: 2 }}
        >
          <X size={16} />
        </button>
      )}
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="page-header">
      <div>
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

export function LoadingState({ text = "正在加载数据..." }: { text?: string }) {
  return <div className="state-box">{text}</div>;
}

export function EmptyState({
  title = "暂无数据",
  description,
  action,
}: {
  title?: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="state-box">
      <div style={{ fontWeight: 600, color: "var(--text)", marginBottom: 4 }}>{title}</div>
      {description && <div className="small muted">{description}</div>}
      {action && <div style={{ marginTop: 12 }}>{action}</div>}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="state-box">
      <div className="text-danger" style={{ marginBottom: 8 }}>
        {message}
      </div>
      {onRetry && (
        <button type="button" className="btn btn-sm" onClick={onRetry}>
          <RefreshCw size={14} /> 重新加载
        </button>
      )}
    </div>
  );
}

export function Modal({
  open,
  title,
  onClose,
  children,
  maxWidth = 560,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidth?: number;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    // The browser's top layer is independent of animated and scrollable ancestors.
    element.showModal();
    element.querySelector<HTMLElement>('form input:not([type]), form input[type="text"], form textarea')
      ?.focus({ preventScroll: true });
    return () => element.close();
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialog}
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-box" style={{ maxWidth }}>
        <div className="modal-header">
          <h2 className="modal-title">{title}</h2>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭弹窗">
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  onChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  onChange: (nextPage: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize && page <= 1) return null;

  return (
    <div className="pagination">
      <span>
        共 {total} 条 · 第 {page} / {totalPages} 页
      </span>
      <div style={{ display: "flex", gap: 6 }}>
        <button
          type="button"
          className="btn btn-sm"
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
        >
          上一页
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={page >= totalPages}
          onClick={() => onChange(page + 1)}
        >
          下一页
        </button>
      </div>
    </div>
  );
}
