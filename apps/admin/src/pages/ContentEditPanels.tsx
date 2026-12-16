import React, { useState } from "react";
import { RefreshCw, RotateCcw, Copy, ImagePlus, FileCode, MessageSquarePlus } from "lucide-react";
import { ExpandableField, AlertBanner, EmptyState, ErrorState, LoadingState, Modal, StatusBadge } from "../components";
import { LocalDraftPayload, LocalDraftRecord } from "../lib/draftDb";
import { formatDateTime, getErrorMessage } from "../lib/utils";

const TEMPLATES: Record<string, string> = {
  workflow: `## 前置条件\n- 硬件/系统要求：\n\n## 操作步骤\n1. \n2. \n\n## 验收标准\n- 验证结果：\n`,
  process: `## 日期与目标\n- 日期：\n\n## 尝试过程\n1. \n\n## 结果与证据\n- \n`,
  issue: `## 现象\n\n## 环境\n- 硬件/系统/版本：\n\n## 排查过程\n\n## 根因\n`,
};

export function IssueAnswerDialog({
  disabled,
  onAppend,
}: {
  disabled: boolean;
  onAppend: (answer: string, markResolved: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState("");
  const [markResolved, setMarkResolved] = useState(false);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  function close() {
    if (reading) return;
    setOpen(false);
    setAnswer("");
    setMarkResolved(false);
    setFileError(null);
  }

  async function readAnswerFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setFileError(null);
    if (!/\.(md|markdown)$/i.test(file.name) || file.size > 2 * 1024 * 1024) {
      setFileError("请选择 2 MiB 以内的 Markdown 文件（.md 或 .markdown）");
      return;
    }
    setReading(true);
    try {
      const contents = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()).trim();
      if (!contents) {
        setFileError("所选文件没有正文");
        return;
      }
      setAnswer((previous) => previous.trimEnd() ? `${previous.trimEnd()}\n\n${contents}` : contents);
    } catch {
      setFileError("无法读取 Markdown，请检查文件是否为 UTF-8 编码");
    } finally {
      setReading(false);
    }
  }

  return (
    <>
      <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => setOpen(true)}>
        <MessageSquarePlus size={14} /> 追加解决回答
      </button>
      <Modal open={open} title="追加解决回答" onClose={close}>
        <form onSubmit={(event) => {
          event.preventDefault();
          if (disabled || reading || !answer.trim()) return;
          onAppend(answer.trim(), markResolved);
          close();
        }}>
          {fileError && <AlertBanner kind="error" message={fileError} />}
          <div className="form-group">
            <label className="form-label" htmlFor="issue-answer">解决回答（Markdown）</label>
            <ExpandableField
              id="issue-answer"
              className="input"
              rows={7}
              autoFocus
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              placeholder="填写解决步骤和验证结果"
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="issue-answer-file">或导入 Markdown 回答（可选）</label>
            <input id="issue-answer-file" className="input" type="file" accept=".md,.markdown" disabled={reading} onChange={readAnswerFile} />
          </div>
          <label>
            <input type="checkbox" checked={markResolved} onChange={(event) => setMarkResolved(event.target.checked)} /> 将问题标记为已解决
          </label>
          <p className="small muted">回答会追加到当前问题正文，发布后可在原问题页面查看。</p>
          <div className="modal-footer">
            <button type="button" className="btn" disabled={reading} onClick={close}>取消</button>
            <button type="submit" className="btn btn-primary" disabled={disabled || reading || !answer.trim()}>追加到草稿</button>
          </div>
        </form>
      </Modal>
    </>
  );
}

export function DocumentMetaForm({
  doc,
  form,
  chapters,
  canEditSlug,
  onFieldChange,
}: {
  doc: any;
  form: LocalDraftPayload;
  chapters: any[];
  canEditSlug: boolean;
  onFieldChange: <K extends keyof LocalDraftPayload>(field: K, value: LocalDraftPayload[K]) => void;
}) {
  return (
    <div className="panel" style={{ marginBottom: 14 }}>
      <div className="editor-meta-grid">
        <div className="form-group" style={{ marginBottom: 0 }}>
          <label className="form-label" htmlFor="doc-title">
            标题 *
          </label>
          <ExpandableField
            id="doc-title"
            className="input"
            maxLength={150}
            value={form.title}
            onChange={(e) => onFieldChange("title", e.target.value)}
            placeholder="输入文章标题"
          />
        </div>

        <div className="form-group" style={{ marginBottom: 0 }}>
          <label className="form-label" htmlFor="doc-slug">
            Slug {!canEditSlug && <span className="muted">(首次发布后锁定)</span>}
          </label>
          <ExpandableField
            id="doc-slug"
            className="input"
            value={form.slug}
            readOnly={!canEditSlug}
            onChange={(e) => onFieldChange("slug", e.target.value)}
            placeholder="小写字母、数字和连字符"
          />
        </div>

        <div className="form-group" style={{ marginBottom: 0 }}>
          <label className="form-label" htmlFor="doc-chapter">
            所属章节（发布前必填）
          </label>
          <select
            id="doc-chapter"
            className="input"
            value={form.chapter_id}
            onChange={(e) => onFieldChange("chapter_id", e.target.value)}
          >
            <option value="">-- 请选择章节 --</option>
            {chapters.map((c: any) => (
              <option key={c.id} value={c.id}>
                {c.title}
                {c.visible === false ? " (已隐藏)" : ""}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="form-row" style={{ marginTop: 12 }}>
        <div className="form-group" style={{ marginBottom: 0 }}>
          <label className="form-label" htmlFor="doc-summary">
            摘要（最多 500 字）
          </label>
          <ExpandableField
            id="doc-summary"
            className="input"
            maxLength={500}
            value={form.summary}
            onChange={(e) => onFieldChange("summary", e.target.value)}
            placeholder="简短描述本篇教程的核心内容或问题摘要"
          />
        </div>

        <div className="form-group" style={{ marginBottom: 0 }}>
          <label className="form-label" htmlFor="doc-tags">
            标签（逗号分隔，最多 10 个）
          </label>
          <ExpandableField
            id="doc-tags"
            className="input"
            value={form.tagsText}
            onChange={(e) => onFieldChange("tagsText", e.target.value)}
            placeholder="例如：PX4, 飞控, 仿真"
          />
        </div>
      </div>

      <div className="form-row" style={{ marginTop: 12 }}>
        <div className="form-group" style={{ marginBottom: 0 }}>
          <label className="form-label" htmlFor="doc-env">
            适用环境（可选）
          </label>
          <ExpandableField
            id="doc-env"
            className="input"
            value={form.environment || ""}
            onChange={(e) => onFieldChange("environment", e.target.value)}
            placeholder="例如：Ubuntu 24.04 / PX4 v1.15 / Gazebo"
          />
        </div>

        {doc.type === "issue" ? (
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label" htmlFor="doc-issue-status">
              问题状态
            </label>
            <select
              id="doc-issue-status"
              className="input"
              value={form.issue_status || ""}
              onChange={(e) => onFieldChange("issue_status", e.target.value)}
            >
              <option value="">未设置</option>
              <option value="open">待处理 (open)</option>
              <option value="investigating">排查中 (investigating)</option>
              <option value="resolved">已解决 (resolved)</option>
            </select>
          </div>
        ) : (
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label" htmlFor="doc-cover">
              封面 Asset UUID（可选）
            </label>
            <ExpandableField
              id="doc-cover"
              className="input"
              value={form.cover_asset_id || ""}
              onChange={(e) => onFieldChange("cover_asset_id", e.target.value)}
              placeholder="填写已上传图片的 UUID"
            />
          </div>
        )}
      </div>
    </div>
  );
}

export function EditorStatusBanners({
  recoveryCandidate,
  onApplyRecovery,
  onDiscardRecovery,
  isConflict,
  conflictInfo,
  onCopyLocal,
  onReloadServer,
  saveError,
  isSaveError,
  onRetrySave,
  actionBanner,
  onCloseActionBanner,
}: {
  recoveryCandidate: LocalDraftRecord | null;
  onApplyRecovery: () => void;
  onDiscardRecovery: () => void;
  isConflict: boolean;
  conflictInfo: { message: string; details?: Record<string, unknown> } | null;
  onCopyLocal: () => void;
  onReloadServer: () => void;
  saveError: string | null;
  isSaveError: boolean;
  onRetrySave: () => void;
  actionBanner: { kind: "success" | "error" | "info" | "warning"; text: string } | null;
  onCloseActionBanner: () => void;
}) {
  return (
    <>
      {recoveryCandidate && (
        <AlertBanner
          kind="warning"
          message={`检测到本地未提交恢复副本（保存于 ${formatDateTime(new Date(recoveryCandidate.updatedAt).toISOString())}），是否恢复？`}
        >
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={onApplyRecovery}>
              恢复本地副本
            </button>
            <button type="button" className="btn btn-sm" onClick={onDiscardRecovery}>
              丢弃本地副本
            </button>
          </div>
        </AlertBanner>
      )}

      {isConflict && conflictInfo && (
        <AlertBanner kind="error" message={conflictInfo.message}>
          <div className="small" style={{ marginTop: 4 }}>
            本地文本已完整保留，未静默覆盖。
            {conflictInfo.details?.current_version != null && (
              <span> 服务器当前版本：v{String(conflictInfo.details.current_version)}。</span>
            )}
            {conflictInfo.details?.updated_at != null && (
              <span> 更新时间：{formatDateTime(String(conflictInfo.details.updated_at))}。</span>
            )}
            {conflictInfo.details?.updated_by != null && (
              <span> 修改人：{String(conflictInfo.details.updated_by)}。</span>
            )}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-sm" onClick={onCopyLocal}>
              <Copy size={14} /> 复制本地内容
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={onReloadServer}>
              <RefreshCw size={14} /> 加载服务器版本
            </button>
          </div>
        </AlertBanner>
      )}

      {saveError && isSaveError && (
        <AlertBanner kind="error" message={saveError}>
          <div style={{ marginTop: 6 }}>
            <button type="button" className="btn btn-sm" onClick={onRetrySave}>
              重试保存
            </button>
          </div>
        </AlertBanner>
      )}

      {actionBanner && (
        <AlertBanner
          kind={actionBanner.kind}
          message={actionBanner.text}
          onClose={onCloseActionBanner}
        />
      )}
    </>
  );
}

export function DocumentMarkdownSplit({
  docType,
  bodyMd,
  previewHtml,
  previewMode,
  setPreviewMode,
  uploadingImg,
  textareaRef,
  imageInputRef,
  onImageSelected,
  onBodyChange,
}: {
  docType: string;
  bodyMd: string;
  previewHtml: string;
  previewMode: "split" | "edit" | "preview";
  setPreviewMode: (m: "split" | "edit" | "preview") => void;
  uploadingImg: boolean;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  imageInputRef: React.RefObject<HTMLInputElement | null>;
  onImageSelected: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onBodyChange: (next: string) => void;
}) {
  return (
    <div
      className="editor-split"
      style={previewMode !== "split" ? { gridTemplateColumns: "1fr" } : undefined}
    >
      {previewMode !== "preview" && (
        <div className="editor-pane">
          <div className="editor-pane-header">
            <span>Markdown 正文（停止输入 1 秒自动保存）</span>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                style={{ display: "none" }}
                onChange={onImageSelected}
              />
              <button
                type="button"
                className="btn btn-sm"
                disabled={uploadingImg}
                onClick={() => imageInputRef.current?.click()}
              >
                <ImagePlus size={14} />
                {uploadingImg ? "上传中..." : "插入图片"}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const tpl = TEMPLATES[docType] || TEMPLATES.workflow;
                  onBodyChange(bodyMd ? `${bodyMd}\n\n${tpl}` : tpl);
                }}
              >
                <FileCode size={14} /> 插入模板
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setPreviewMode(previewMode === "split" ? "edit" : "split")}
              >
                {previewMode === "split" ? "专注编辑" : "分栏预览"}
              </button>
            </div>
          </div>
          <textarea
            ref={textareaRef}
            className="editor-textarea"
            value={bodyMd}
            onChange={(e) => onBodyChange(e.target.value)}
            placeholder="在此编写 Markdown 正文，支持标题、列表、表格、代码块和 asset:// 图片引用..."
          />
        </div>
      )}

      {previewMode !== "edit" && (
        <div className="editor-pane">
          <div className="editor-pane-header">
            <span>实时预览（已转义原始 HTML，媒体走管理员受控接口）</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setPreviewMode(previewMode === "split" ? "preview" : "split")}
            >
              {previewMode === "split" ? "仅看预览" : "分栏预览"}
            </button>
          </div>
          <div className="editor-preview">
            {bodyMd.trim() ? (
              <div className="prose" dangerouslySetInnerHTML={{ __html: previewHtml }} />
            ) : (
              <div className="muted small">左侧输入 Markdown 后在此实时预览效果</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function DocumentRevisionsPanel({
  doc,
  revisions,
  isLoading,
  isError,
  error,
  restoringId,
  disabled,
  onRefetch,
  onRestore,
}: {
  doc: any;
  revisions: any[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  restoringId: string | null;
  disabled: boolean;
  onRefetch: () => void;
  onRestore: (rev: any) => void;
}) {
  return (
    <div className="panel" style={{ marginTop: 16 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 12,
        }}
      >
        <h2 style={{ margin: 0, fontSize: 16 }}>历史快照</h2>
        <button type="button" className="btn btn-sm" onClick={onRefetch}>
          <RefreshCw size={13} /> 刷新
        </button>
      </div>
      {isLoading ? (
        <LoadingState text="正在加载历史快照..." />
      ) : isError ? (
        <ErrorState
          message={getErrorMessage(error, "加载历史版本失败")}
          onRetry={onRefetch}
        />
      ) : revisions.length === 0 ? (
        <EmptyState
          title="暂无历史快照"
          description="点击「手动保存」或「发布」后将生成不可变历史快照"
        />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>版本序号</th>
                <th>标题</th>
                <th>说明</th>
                <th>创建时间</th>
                <th>状态</th>
                <th style={{ width: 130 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {revisions.map((rev: any) => (
                <tr key={rev.id}>
                  <td>#{rev.revision_no}</td>
                  <td>{rev.title}</td>
                  <td className="small muted">{rev.note || "-"}</td>
                  <td className="small muted">{formatDateTime(rev.created_at)}</td>
                  <td>
                    {rev.is_published || doc.published_revision_id === rev.id ? (
                      <StatusBadge tone="ok">当前发布版本</StatusBadge>
                    ) : (
                      <StatusBadge tone="neutral">历史快照</StatusBadge>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={disabled}
                      onClick={() => onRestore(rev)}
                    >
                      <RotateCcw size={13} />
                      {restoringId === rev.id ? "恢复中..." : "恢复为草稿"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
