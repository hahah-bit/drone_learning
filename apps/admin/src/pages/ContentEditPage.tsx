import React, { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Save,
  Send,
  EyeOff,
  History,
  Trash2,
  RotateCcw,
  Download,
} from "lucide-react";
import { api, apiJson, ApiError } from "@drone/api-client";
import { docTypeLabel } from "@drone/ui";
import { renderMarkdown } from "@drone/content-renderer";
import { useAuth } from "../auth";
import {
  LoadingState,
  ErrorState,
  StatusBadge,
} from "../components";
import {
  DocumentMarkdownSplit,
  DocumentMetaForm,
  DocumentRevisionsPanel,
  EditorStatusBanners,
} from "./ContentEditPanels";
import {
  deleteLocalDraft,
  draftKey,
  getLocalDraft,
  LocalDraftPayload,
  LocalDraftRecord,
  saveLocalDraft,
} from "../lib/draftDb";
import {
  docStatusLabel,
  docStatusTone,
  extractItems,
  getErrorMessage,
  parseTagsInput,
  safeUuid,
} from "../lib/utils";

type SaveState = "clean" | "dirty" | "saving" | "saved" | "error" | "conflict";

function saveStateMeta(state: SaveState): { label: string; tone: "neutral" | "accent" | "ok" | "warn" | "danger" } {
  switch (state) {
    case "clean":
      return { label: "已同步", tone: "neutral" };
    case "dirty":
      return { label: "有未保存修改", tone: "warn" };
    case "saving":
      return { label: "正在保存草稿...", tone: "accent" };
    case "saved":
      return { label: "草稿已保存", tone: "ok" };
    case "error":
      return { label: "保存失败", tone: "danger" };
    case "conflict":
      return { label: "版本冲突 (409)", tone: "danger" };
  }
}

function docToForm(doc: any): LocalDraftPayload {
  const d = doc?.draft ?? doc ?? {};
  const tagsArr = Array.isArray(d.tags) ? d.tags : [];
  return {
    title: d.title ?? "",
    slug: doc?.slug ?? "",
    chapter_id: d.chapter_id ?? "",
    summary: d.summary ?? "",
    tagsText: tagsArr.join(", "),
    body_md: d.body_md ?? "",
    cover_asset_id: d.cover_asset_id ?? "",
    issue_status: d.issue_status ?? "",
    environment: d.environment ?? "",
  };
}

export function ContentEditPage() {
  const { id = "" } = useParams<{ id: string }>();
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [form, setForm] = useState<LocalDraftPayload>({
    title: "",
    slug: "",
    chapter_id: "",
    summary: "",
    tagsText: "",
    body_md: "",
    cover_asset_id: "",
    issue_status: "",
    environment: "",
  });

  const [saveState, setSaveState] = useState<SaveState>("clean");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflictInfo, setConflictInfo] = useState<{
    message: string;
    details?: Record<string, unknown>;
  } | null>(null);
  const [actionBanner, setActionBanner] = useState<{
    kind: "success" | "error" | "info" | "warning";
    text: string;
  } | null>(null);

  const [recoveryCandidate, setRecoveryCandidate] = useState<LocalDraftRecord | null>(null);
  const [showRevisions, setShowRevisions] = useState(false);
  const [previewMode, setPreviewMode] = useState<"split" | "edit" | "preview">("split");

  const [manualSaving, setManualSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [unpublishing, setUnpublishing] = useState(false);
  const [uploadingImg, setUploadingImg] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [togglingDelete, setTogglingDelete] = useState(false);

  // 串行保存与防并发误标 saved 所需 refs
  const latestFormRef = useRef<LocalDraftPayload>(form);
  const versionRef = useRef<number>(1);
  const serverSlugRef = useRef<string>("");
  const canEditSlugRef = useRef<boolean>(true);
  const docTypeRef = useRef<string>("workflow");
  const editSeqRef = useRef<number>(0);
  const savedSeqRef = useRef<number>(0);
  const savingInFlightRef = useRef<Promise<number | null> | null>(null);
  const conflictRef = useRef<boolean>(false);
  const debounceTimerRef = useRef<number | null>(null);
  const initializedDocIdRef = useRef<string | null>(null);
  const publishIdempRef = useRef<{ version: number; key: string } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const docQuery = useQuery<any>({
    queryKey: ["admin", "document", id],
    queryFn: () => api(`/api/v1/admin/documents/${id}`),
    enabled: Boolean(id),
  });

  const chaptersQuery = useQuery<any>({
    queryKey: ["admin", "chapters"],
    queryFn: () => api("/api/v1/admin/chapters"),
  });

  const revisionsQuery = useQuery<any>({
    queryKey: ["admin", "document", id, "revisions"],
    queryFn: () => api(`/api/v1/admin/documents/${id}/revisions`),
    enabled: Boolean(id),
  });

  const doc = docQuery.data;
  const chapters = extractItems<any>(chaptersQuery.data);
  const revisions = extractItems<any>(revisionsQuery.data);

  const canEditSlug = Boolean(
    doc && !doc.first_published_at && !doc.published_revision_id && doc.status === "draft",
  );
  canEditSlugRef.current = canEditSlug;
  if (doc?.type) docTypeRef.current = doc.type;

  // 首次加载或切换文档时填充表单并检查 IndexedDB 恢复副本
  useEffect(() => {
    if (!doc || !id) return;
    if (initializedDocIdRef.current === id) return;
    initializedDocIdRef.current = id;

    const initialForm = docToForm(doc);
    setForm(initialForm);
    latestFormRef.current = initialForm;
    versionRef.current = Number(doc.version ?? 1);
    serverSlugRef.current = doc.slug ?? "";
    editSeqRef.current = 0;
    savedSeqRef.current = 0;
    conflictRef.current = false;
    setSaveState("clean");
    setSaveError(null);
    setConflictInfo(null);

    if (user?.id) {
      getLocalDraft(user.id, id).then((local) => {
        if (!local) return;
        const serverTs = doc.draft?.updated_at
          ? new Date(doc.draft.updated_at).getTime()
          : doc.updated_at
            ? new Date(doc.updated_at).getTime()
            : 0;
        const differs =
          local.draft.title !== initialForm.title ||
          local.draft.body_md !== initialForm.body_md ||
          local.draft.summary !== initialForm.summary ||
          local.draft.tagsText !== initialForm.tagsText ||
          local.draft.chapter_id !== initialForm.chapter_id;
        if (differs && local.updatedAt >= serverTs - 1000) {
          setRecoveryCandidate(local);
        }
      });
    }
  }, [doc, id, user?.id]);

  // 卸载时清理定时器
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  // 执行单次 PATCH，若期间有新输入则继续串行提交，不误标 saved
  const flushSave = useCallback(async (): Promise<number | null> => {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    if (savingInFlightRef.current) {
      await savingInFlightRef.current;
      if (editSeqRef.current === savedSeqRef.current) {
        return versionRef.current;
      }
    }

    if (editSeqRef.current === savedSeqRef.current) {
      return versionRef.current;
    }

    const runLoop = async (): Promise<number | null> => {
      while (editSeqRef.current > savedSeqRef.current) {
        const sentSeq = editSeqRef.current;
        const snap = latestFormRef.current;
        const expectedVersion = versionRef.current;

        if (!snap.title.trim()) {
          setSaveState("error");
          setSaveError("标题不能为空（1 至 150 字符）");
          return null;
        }

        const draftPayload: Record<string, any> = {
          title: snap.title.trim(),
          summary: snap.summary,
          body_md: snap.body_md,
          chapter_id: snap.chapter_id || null,
          tags: parseTagsInput(snap.tagsText),
        };
        if (canEditSlugRef.current && snap.slug.trim() && snap.slug.trim() !== serverSlugRef.current) {
          draftPayload.slug = snap.slug.trim().toLowerCase();
        }
        if (snap.cover_asset_id) {
          draftPayload.cover_asset_id = snap.cover_asset_id.trim();
        }
        if (docTypeRef.current === "issue" && snap.issue_status) {
          draftPayload.issue_status = snap.issue_status;
        }
        if (snap.environment !== undefined && snap.environment !== "") {
          draftPayload.environment = snap.environment;
        }

        setSaveState("saving");
        setSaveError(null);
        setConflictInfo(null);

        try {
          const res = await apiJson<any>(`/api/v1/admin/documents/${id}`, "PATCH", {
            expected_version: expectedVersion,
            draft: draftPayload,
          });
          const nextVersion = Number(res?.version ?? expectedVersion + 1);
          versionRef.current = nextVersion;
          if (draftPayload.slug) {
            serverSlugRef.current = draftPayload.slug;
          }
          savedSeqRef.current = sentSeq;
          publishIdempRef.current = null;

          // 更新 query 缓存中的元信息（不覆盖编辑器正在输入的文本）
          queryClient.setQueryData(["admin", "document", id], (prev: any) =>
            prev
              ? {
                  ...prev,
                  version: nextVersion,
                  slug: draftPayload.slug || prev.slug,
                  updated_at: res?.updated_at ?? prev.updated_at,
                  updated_by: res?.updated_by ?? prev.updated_by,
                  has_unpublished_changes:
                    typeof res?.has_unpublished_changes === "boolean"
                      ? res.has_unpublished_changes
                      : prev.has_unpublished_changes,
                }
              : prev,
          );

          if (editSeqRef.current === sentSeq) {
            setSaveState("saved");
            if (user?.id) {
              deleteLocalDraft(user.id, id);
            }
            return nextVersion;
          } else {
            // 保存期间继续输入：不误标 saved，继续下一轮串行提交
            setSaveState("dirty");
          }
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) {
            conflictRef.current = true;
            setSaveState("conflict");
            setConflictInfo({
              message: err.message || "内容已被另一位管理员修改，请保留本地输入并刷新版本",
              details: err.details,
            });
          } else {
            setSaveState("error");
            setSaveError(getErrorMessage(err, "自动保存失败，本地输入已保留"));
          }
          return null;
        }
      }
      return versionRef.current;
    };

    const promise = runLoop().finally(() => {
      savingInFlightRef.current = null;
    });
    savingInFlightRef.current = promise;
    return promise;
  }, [id, queryClient, user?.id]);

  // 每次字段变动：更新本地表单、写 IndexedDB、重置 1s 自动保存防抖
  const updateField = useCallback(
    <K extends keyof LocalDraftPayload>(field: K, value: LocalDraftPayload[K]) => {
      setForm((prev) => {
        const next = { ...prev, [field]: value };
        latestFormRef.current = next;
        editSeqRef.current += 1;
        publishIdempRef.current = null;

        if (user?.id && id) {
          saveLocalDraft({
            key: draftKey(user.id, id),
            userId: user.id,
            docId: id,
            baseVersion: versionRef.current,
            updatedAt: Date.now(),
            draft: next,
          });
        }
        return next;
      });

      setSaveState((prev) => (prev === "saving" || prev === "conflict" ? prev : "dirty"));
      setSaveError(null);

      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        if (!conflictRef.current) {
          void flushSave();
        }
      }, 1000);
    },
    [flushSave, id, user?.id],
  );

  // 手动保存：先串行保存最新 draft，再 POST checkpoint
  const handleManualSave = useCallback(async () => {
    if (manualSaving) return;
    setManualSaving(true);
    setActionBanner(null);
    try {
      const savedVer = await flushSave();
      if (savedVer == null) {
        setActionBanner({ kind: "error", text: "草稿保存未完成，已取消创建历史快照" });
        return;
      }
      const res = await apiJson<any>(`/api/v1/admin/documents/${id}/checkpoint`, "POST", {
        expected_version: savedVer,
      });
      if (res?.version) {
        versionRef.current = Number(res.version);
      }
      await queryClient.invalidateQueries({ queryKey: ["admin", "document", id, "revisions"] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "document", id] });
      setActionBanner({
        kind: "success",
        text: res?.created === false ? "草稿已保存（内容未变化，未重复生成快照）" : `草稿已保存，并创建历史快照 #${res?.revision_no ?? ""}`,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        conflictRef.current = true;
        setSaveState("conflict");
        setConflictInfo({ message: err.message, details: err.details });
      } else {
        setActionBanner({ kind: "error", text: getErrorMessage(err, "手动保存快照失败") });
      }
    } finally {
      setManualSaving(false);
    }
  }, [flushSave, id, manualSaving, queryClient]);

  // Ctrl+S / Cmd+S 快捷键手动保存
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleManualSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleManualSave]);

  // 发布：先保存最新草稿，带 Idempotency-Key 防重复
  async function handlePublish() {
    if (publishing) return;
    setPublishing(true);
    setActionBanner(null);
    try {
      const savedVer = await flushSave();
      if (savedVer == null) {
        setActionBanner({ kind: "error", text: "草稿尚未成功保存，已中止发布" });
        return;
      }
      let idempKey: string;
      if (publishIdempRef.current && publishIdempRef.current.version === savedVer) {
        idempKey = publishIdempRef.current.key;
      } else {
        idempKey = safeUuid();
        publishIdempRef.current = { version: savedVer, key: idempKey };
      }

      const res = await apiJson<any>(
        `/api/v1/admin/documents/${id}/publish`,
        "POST",
        { expected_version: savedVer },
        { "Idempotency-Key": idempKey },
      );
      publishIdempRef.current = null;
      if (res?.version) {
        versionRef.current = Number(res.version);
      }
      await queryClient.invalidateQueries({ queryKey: ["admin", "document", id] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "document", id, "revisions"] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "documents"] });
      setActionBanner({
        kind: "success",
        text: `发布成功（快照 #${res?.revision_no ?? ""} 已公开）`,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        conflictRef.current = true;
        setSaveState("conflict");
        setConflictInfo({ message: err.message, details: err.details });
      } else {
        setActionBanner({ kind: "error", text: getErrorMessage(err, "发布失败，请检查章节与引用后重试") });
      }
    } finally {
      setPublishing(false);
    }
  }

  // 下架
  async function handleUnpublish() {
    if (unpublishing) return;
    if (!window.confirm("确认下架该文档？下架后公开页面和搜索将立即不可见。")) return;
    setUnpublishing(true);
    setActionBanner(null);
    try {
      const res = await apiJson<any>(`/api/v1/admin/documents/${id}/unpublish`, "POST", {
        expected_version: versionRef.current,
      });
      if (res?.version) versionRef.current = Number(res.version);
      await queryClient.invalidateQueries({ queryKey: ["admin", "document", id] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "documents"] });
      setActionBanner({ kind: "success", text: "文档已下架" });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        conflictRef.current = true;
        setSaveState("conflict");
        setConflictInfo({ message: err.message, details: err.details });
      } else {
        setActionBanner({ kind: "error", text: getErrorMessage(err, "下架失败") });
      }
    } finally {
      setUnpublishing(false);
    }
  }

  // 恢复历史版本到草稿
  async function handleRestoreRevision(rev: any) {
    if (restoringId) return;
    if (!window.confirm(`确认将历史快照 #${rev.revision_no} 恢复为当前草稿？恢复后需重新发布才会影响线上内容。`)) {
      return;
    }
    setRestoringId(rev.id);
    setActionBanner(null);
    try {
      await apiJson(`/api/v1/admin/documents/${id}/restore`, "POST", {
        revision_id: rev.id,
        expected_version: versionRef.current,
      });
      const fresh = await api<any>(`/api/v1/admin/documents/${id}`);
      const nextForm = docToForm(fresh);
      setForm(nextForm);
      latestFormRef.current = nextForm;
      versionRef.current = Number(fresh.version ?? versionRef.current + 1);
      serverSlugRef.current = fresh.slug ?? serverSlugRef.current;
      editSeqRef.current = 0;
      savedSeqRef.current = 0;
      conflictRef.current = false;
      setSaveState("clean");
      setConflictInfo(null);
      if (user?.id) await deleteLocalDraft(user.id, id);
      queryClient.setQueryData(["admin", "document", id], fresh);
      await queryClient.invalidateQueries({ queryKey: ["admin", "document", id, "revisions"] });
      setActionBanner({
        kind: "success",
        text: `已将快照 #${rev.revision_no} 恢复为草稿，重新发布后生效`,
      });
    } catch (err) {
      setActionBanner({ kind: "error", text: getErrorMessage(err, "恢复历史版本失败") });
    } finally {
      setRestoringId(null);
    }
  }

  // 软删除 / 恢复删除
  async function handleToggleDelete() {
    if (!doc || togglingDelete) return;
    const isDeleted = Boolean(doc.deleted_at);
    if (!isDeleted && !window.confirm("确认软删除该文档？删除后将停止公开，可随时恢复为下架状态。")) {
      return;
    }
    setTogglingDelete(true);
    setActionBanner(null);
    try {
      if (isDeleted) {
        const res = await apiJson<any>(`/api/v1/admin/documents/${id}/undelete`, "POST");
        if (res?.version) versionRef.current = Number(res.version);
        setActionBanner({ kind: "success", text: "已恢复为下架状态" });
      } else {
        const res = await api<any>(
          `/api/v1/admin/documents/${id}?expected_version=${versionRef.current}`,
          { method: "DELETE" },
        );
        if (res?.version) versionRef.current = Number(res.version);
        setActionBanner({ kind: "success", text: "文档已软删除" });
      }
      await queryClient.invalidateQueries({ queryKey: ["admin", "document", id] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "documents"] });
    } catch (err) {
      setActionBanner({
        kind: "error",
        text: getErrorMessage(err, isDeleted ? "恢复删除失败" : "删除失败"),
      });
    } finally {
      setTogglingDelete(false);
    }
  }

  // 插入图片：上传到 /api/v1/admin/assets 后把 ![name](asset://uuid) 插入正文
  async function handleImageSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setUploadingImg(true);
    setActionBanner(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const uploaded = await api<any>("/api/v1/admin/assets", {
        method: "POST",
        body: fd,
      });
      const assetId = uploaded?.id;
      if (!assetId) throw new Error("上传响应缺少 asset id");
      const alt = (uploaded?.original_name || file.name || "图片").replace(/[\[\]]/g, "");
      const snippet = `![${alt}](asset://${assetId})`;

      const el = textareaRef.current;
      const curBody = latestFormRef.current.body_md;
      let nextBody: string;
      if (el) {
        const start = el.selectionStart ?? curBody.length;
        const end = el.selectionEnd ?? curBody.length;
        nextBody = curBody.slice(0, start) + snippet + curBody.slice(end);
      } else {
        nextBody = `${curBody}\n${snippet}\n`;
      }
      updateField("body_md", nextBody);
      setActionBanner({ kind: "success", text: `图片已上传并插入引用 asset://${assetId}` });
    } catch (err) {
      setActionBanner({ kind: "error", text: getErrorMessage(err, "图片上传失败") });
    } finally {
      setUploadingImg(false);
    }
  }

  // 导出 ZIP
  async function handleExportZip() {
    if (exporting) return;
    setExporting(true);
    setActionBanner(null);
    try {
      const res = await fetch(`/api/v1/admin/documents/${id}/export`, {
        method: "GET",
        credentials: "same-origin",
      });
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(txt || `导出失败 (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${form.slug || id}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionBanner({ kind: "error", text: getErrorMessage(err, "导出资料包失败") });
    } finally {
      setExporting(false);
    }
  }

  // 冲突操作：复制本地内容
  async function handleCopyLocal() {
    const content = `# ${form.title}\n\n${form.body_md}`;
    try {
      await navigator.clipboard.writeText(content);
      setActionBanner({ kind: "info", text: "已复制本地标题和 Markdown 正文到剪贴板" });
    } catch {
      setActionBanner({ kind: "warning", text: "浏览器限制剪贴板访问，请手动选中正文复制" });
    }
  }

  // 冲突操作：加载服务器版本
  async function handleReloadServer() {
    setActionBanner(null);
    try {
      const fresh = await api<any>(`/api/v1/admin/documents/${id}`);
      const nextForm = docToForm(fresh);
      setForm(nextForm);
      latestFormRef.current = nextForm;
      versionRef.current = Number(fresh.version ?? 1);
      serverSlugRef.current = fresh.slug ?? "";
      editSeqRef.current = 0;
      savedSeqRef.current = 0;
      conflictRef.current = false;
      setSaveState("clean");
      setSaveError(null);
      setConflictInfo(null);
      if (user?.id) await deleteLocalDraft(user.id, id);
      queryClient.setQueryData(["admin", "document", id], fresh);
      setActionBanner({ kind: "info", text: `已加载服务器最新版本 v${versionRef.current}` });
    } catch (err) {
      setActionBanner({ kind: "error", text: getErrorMessage(err, "加载服务器版本失败") });
    }
  }

  // 恢复或丢弃 IndexedDB 本地副本
  async function handleApplyLocalRecovery() {
    if (!recoveryCandidate) return;
    setForm(recoveryCandidate.draft);
    latestFormRef.current = recoveryCandidate.draft;
    editSeqRef.current += 1;
    setSaveState("dirty");
    setRecoveryCandidate(null);
    setActionBanner({ kind: "info", text: "已恢复本地草稿内容，请注意及时保存" });
  }

  async function handleDiscardLocalRecovery() {
    if (user?.id && id) {
      await deleteLocalDraft(user.id, id);
    }
    setRecoveryCandidate(null);
  }

  const previewHtml = useMemo(
    () => renderMarkdown(form.body_md, "/api/v1/admin/assets"),
    [form.body_md],
  );

  if (docQuery.isLoading) {
    return (
      <div className="panel">
        <LoadingState text="正在加载文档..." />
      </div>
    );
  }

  if (docQuery.isError || !doc) {
    return (
      <div className="panel">
        <ErrorState
          message={getErrorMessage(docQuery.error, "加载文档失败")}
          onRetry={() => docQuery.refetch()}
        />
      </div>
    );
  }

  const stateBadge = saveStateMeta(saveState);

  return (
    <div>
      {/* 顶部工具栏 */}
      <div className="panel editor-toolbar">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Link to="/content" className="btn btn-sm">
            <ArrowLeft size={14} /> 返回列表
          </Link>
          <StatusBadge tone="neutral">{docTypeLabel(doc.type)}</StatusBadge>
          <StatusBadge tone={docStatusTone(doc.status)}>{docStatusLabel(doc.status)}</StatusBadge>
          {doc.has_unpublished_changes && <StatusBadge tone="accent">有未发布修改</StatusBadge>}
          {doc.deleted_at && <StatusBadge tone="danger">已软删除</StatusBadge>}
          <StatusBadge tone={stateBadge.tone}>{stateBadge.label}</StatusBadge>
          <span className="small muted">v{versionRef.current}</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={manualSaving || saveState === "conflict"}
            onClick={() => handleManualSave()}
            title="保存草稿并生成历史快照 (Ctrl+S)"
          >
            <Save size={14} />
            {manualSaving ? "保存中..." : "手动保存"}
          </button>

          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={publishing || saveState === "conflict" || Boolean(doc.deleted_at)}
            onClick={() => handlePublish()}
          >
            <Send size={14} />
            {publishing ? "发布中..." : "发布"}
          </button>

          {doc.status === "published" && !doc.deleted_at && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={unpublishing}
              onClick={() => handleUnpublish()}
            >
              <EyeOff size={14} />
              {unpublishing ? "下架中..." : "下架"}
            </button>
          )}

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setShowRevisions((v) => !v)}
          >
            <History size={14} /> 历史版本 ({revisions.length})
          </button>

          <button
            type="button"
            className="btn btn-sm"
            disabled={exporting}
            onClick={() => handleExportZip()}
          >
            <Download size={14} />
            {exporting ? "导出中..." : "导出 ZIP"}
          </button>

          <button
            type="button"
            className={`btn btn-sm ${doc.deleted_at ? "" : "btn-danger"}`}
            disabled={togglingDelete}
            onClick={() => handleToggleDelete()}
          >
            {doc.deleted_at ? <RotateCcw size={14} /> : <Trash2 size={14} />}
            {doc.deleted_at ? "恢复删除" : "删除"}
          </button>
        </div>
      </div>

      <EditorStatusBanners
        recoveryCandidate={recoveryCandidate}
        onApplyRecovery={() => handleApplyLocalRecovery()}
        onDiscardRecovery={() => handleDiscardLocalRecovery()}
        isConflict={saveState === "conflict"}
        conflictInfo={conflictInfo}
        onCopyLocal={() => handleCopyLocal()}
        onReloadServer={() => handleReloadServer()}
        saveError={saveError}
        isSaveError={saveState === "error"}
        onRetrySave={() => flushSave()}
        actionBanner={actionBanner}
        onCloseActionBanner={() => setActionBanner(null)}
      />

      {/* 基本信息表单 */}
      <DocumentMetaForm
        doc={doc}
        form={form}
        chapters={chapters}
        canEditSlug={canEditSlug}
        onFieldChange={updateField}
      />

      {/* Markdown 编辑器 + 实时预览 */}
      <DocumentMarkdownSplit
        docType={doc.type}
        bodyMd={form.body_md}
        previewHtml={previewHtml}
        previewMode={previewMode}
        setPreviewMode={setPreviewMode}
        uploadingImg={uploadingImg}
        textareaRef={textareaRef}
        imageInputRef={imageInputRef}
        onImageSelected={handleImageSelected}
        onBodyChange={(next) => updateField("body_md", next)}
      />

      {/* 历史版本面板 */}
      {showRevisions && (
        <DocumentRevisionsPanel
          doc={doc}
          revisions={revisions}
          isLoading={revisionsQuery.isLoading}
          isError={revisionsQuery.isError}
          error={revisionsQuery.error}
          restoringId={restoringId}
          onRefetch={() => revisionsQuery.refetch()}
          onRestore={handleRestoreRevision}
        />
      )}
    </div>
  );
}
