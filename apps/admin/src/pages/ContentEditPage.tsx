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
import { DocType } from "@drone/ui";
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
  IssueAnswerDialog,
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
  adminDocTypeLabel,
} from "../lib/utils";

type SaveState = "clean" | "dirty" | "saving" | "saved" | "error" | "conflict";

interface DocumentDraft {
  title: string;
  summary: string;
  body_md: string;
  chapter_id: string | null;
  tags: string[];
  cover_asset_id: string | null;
  issue_status: string | null;
  environment: string | null;
  updated_at: string;
  updated_by: string | null;
  content_hash: string;
}

interface DocumentDetail {
  type: DocType;
  slug: string;
  status: "draft" | "published" | "offline";
  version: number;
  first_published_at: string | null;
  published_revision_id: string | null;
  has_unpublished_changes: boolean;
  deleted_at: string | null;
  updated_at: string;
  updated_by: string | null;
  draft: DocumentDraft;
}

type DraftSaveResponse = Pick<DocumentDetail, "version" | "updated_at" | "updated_by" | "has_unpublished_changes"> & {
  content_hash: string;
};

function clearSaveTimer(timer: { current: number | null }) {
  if (timer.current === null) return;
  window.clearTimeout(timer.current);
  timer.current = null;
}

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

function docToForm(doc: DocumentDetail): LocalDraftPayload {
  const d = doc.draft;
  return {
    title: d.title,
    slug: doc.slug,
    chapter_id: d.chapter_id ?? "",
    summary: d.summary ?? "",
    tagsText: d.tags.join(", "),
    body_md: d.body_md ?? "",
    cover_asset_id: d.cover_asset_id ?? "",
    issue_status: d.issue_status ?? "",
    environment: d.environment ?? "",
  };
}

export function ContentEditPage() {
  const { id = "" } = useParams<{ id: string }>();
  return <DocumentEditor key={id} id={id} />;
}

function DocumentEditor({ id }: { id: string }) {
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
  const docTypeRef = useRef<DocType>("workflow");
  const editSeqRef = useRef<number>(0);
  const savedSeqRef = useRef<number>(0);
  const savingInFlightRef = useRef<Promise<number | null> | null>(null);
  const conflictRef = useRef<boolean>(false);
  const debounceTimerRef = useRef<number | null>(null);
  const initialServerDocRef = useRef<DocumentDetail | null>(null);
  const recoveryAllowedRef = useRef(true);
  const actionInProgressRef = useRef(false);
  const publishIdempRef = useRef<{ version: number; key: string } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const docQuery = useQuery<DocumentDetail>({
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

  // 文档 ID 变化时重新挂载编辑器，让旧文档的保存请求保留自己的状态。
  useEffect(() => {
    if (!doc || initialServerDocRef.current) return;
    initialServerDocRef.current = doc;
    const initialForm = docToForm(doc);
    setForm(initialForm);
    latestFormRef.current = initialForm;
    versionRef.current = doc.version;
    serverSlugRef.current = doc.slug;
  }, [doc]);

  const hasDocument = Boolean(doc);
  useEffect(() => {
    const serverDoc = initialServerDocRef.current;
    if (!hasDocument || !serverDoc || !user?.id) return;

    let cancelled = false;
    void getLocalDraft(user.id, id).then((local) => {
      if (cancelled || !recoveryAllowedRef.current || !local) return;
      const initialForm = docToForm(serverDoc);
      const differs = (Object.keys(initialForm) as Array<keyof LocalDraftPayload>).some(
        (key) => (local.draft[key] ?? "") !== initialForm[key],
      );
      if (differs) setRecoveryCandidate(local);
    });
    return () => { cancelled = true; };
  }, [hasDocument, id, user?.id]);

  useEffect(() => () => clearSaveTimer(debounceTimerRef), []);

  // 执行单次 PATCH，若期间有新输入则继续串行提交，不误标 saved
  const flushSave = useCallback(async (): Promise<number | null> => {
    clearSaveTimer(debounceTimerRef);

    if (conflictRef.current) return null;
    if (savingInFlightRef.current) return savingInFlightRef.current;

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

        const draftPayload = {
          title: snap.title.trim(),
          summary: snap.summary,
          body_md: snap.body_md,
          chapter_id: snap.chapter_id || null,
          tags: parseTagsInput(snap.tagsText),
          cover_asset_id: snap.cover_asset_id?.trim() || null,
          environment: snap.environment || null,
          ...(docTypeRef.current === "issue" ? { issue_status: snap.issue_status || null } : {}),
        };
        const slug = snap.slug.trim().toLowerCase() || serverSlugRef.current;
        const slugChanged = canEditSlugRef.current && slug !== serverSlugRef.current;

        setSaveState("saving");
        setSaveError(null);
        setConflictInfo(null);

        try {
          const res = await apiJson<DraftSaveResponse>(`/api/v1/admin/documents/${id}`, "PATCH", {
            expected_version: expectedVersion,
            draft: slugChanged ? { ...draftPayload, slug } : draftPayload,
          });
          versionRef.current = res.version;
          if (slugChanged) serverSlugRef.current = slug;
          savedSeqRef.current = sentSeq;
          publishIdempRef.current = null;

          // 重开编辑器时可立即读到已保存的正文，当前正在输入的表单独立保留。
          queryClient.setQueryData<DocumentDetail>(["admin", "document", id], (prev) =>
            prev
              ? {
                  ...prev,
                  version: res.version,
                  slug: slugChanged ? slug : prev.slug,
                  updated_at: res.updated_at,
                  updated_by: res.updated_by,
                  has_unpublished_changes: res.has_unpublished_changes,
                  draft: {
                    ...prev.draft,
                    ...draftPayload,
                    content_hash: res.content_hash,
                    updated_at: res.updated_at,
                    updated_by: res.updated_by,
                  },
                }
              : undefined,
          );
          void queryClient.invalidateQueries({ queryKey: ["admin", "documents"], refetchType: "none" });

          if (editSeqRef.current === sentSeq) {
            if (snap.slug !== serverSlugRef.current) {
              const normalized = { ...snap, slug: serverSlugRef.current };
              latestFormRef.current = normalized;
              setForm(normalized);
            }
            setSaveState("saved");
            if (user?.id) {
              void deleteLocalDraft(user.id, id);
            }
            return res.version;
          } else {
            // 保存期间继续输入：不误标 saved，继续下一轮串行提交
            setSaveState("dirty");
          }
        } catch (err) {
          if (err instanceof ApiError && err.code === "VERSION_CONFLICT") {
            conflictRef.current = true;
            setSaveState("conflict");
            setConflictInfo({
              message: err.message || "内容已被另一位管理员修改，请保留本地输入并刷新版本",
              details: err.details,
            });
          } else {
            setSaveState("error");
            setSaveError(err instanceof ApiError && err.code === "SLUG_CONFLICT"
              ? "该 Slug 已被使用，请修改后重试"
              : getErrorMessage(err, "自动保存失败，本地输入已保留"));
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

  const updateDraft = useCallback(
    (changes: Partial<LocalDraftPayload>) => {
      const next = { ...latestFormRef.current, ...changes };
      latestFormRef.current = next;
      editSeqRef.current += 1;
      publishIdempRef.current = null;
      recoveryAllowedRef.current = false;
      setRecoveryCandidate(null);
      setForm(next);

      if (user?.id) {
        void saveLocalDraft({
          key: draftKey(user.id, id),
          userId: user.id,
          docId: id,
          baseVersion: versionRef.current,
          updatedAt: Date.now(),
          draft: next,
        });
      }

      setSaveState((prev) => (prev === "saving" || prev === "conflict" ? prev : "dirty"));
      setSaveError(null);

      clearSaveTimer(debounceTimerRef);
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        if (!conflictRef.current) {
          void flushSave();
        }
      }, 1000);
    },
    [flushSave, id, user?.id],
  );

  function updateField<K extends keyof LocalDraftPayload>(field: K, value: LocalDraftPayload[K]) {
    updateDraft({ [field]: value });
  }

  function handleAppendAnswer(answer: string, markResolved: boolean) {
    const currentBody = latestFormRef.current.body_md;
    const section = `## 解决回答\n\n${answer}\n`;
    updateDraft({
      body_md: currentBody.trim() ? `${currentBody}\n\n${section}` : section,
      ...(markResolved ? { issue_status: "resolved" } : {}),
    });
  }

  // 手动保存：先串行保存最新 draft，再 POST checkpoint
  const handleManualSave = useCallback(async () => {
    if (actionInProgressRef.current || !doc || doc.deleted_at || uploadingImg || conflictRef.current) return;
    actionInProgressRef.current = true;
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
      if (err instanceof ApiError && err.code === "VERSION_CONFLICT") {
        conflictRef.current = true;
        setSaveState("conflict");
        setConflictInfo({ message: err.message, details: err.details });
      } else {
        setActionBanner({ kind: "error", text: getErrorMessage(err, "手动保存快照失败") });
      }
    } finally {
      actionInProgressRef.current = false;
      setManualSaving(false);
    }
  }, [doc, flushSave, id, queryClient, uploadingImg]);

  // Ctrl+S / Cmd+S 快捷键手动保存
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && !(e.target instanceof Element && e.target.closest('[role="dialog"]'))) {
        e.preventDefault();
        void handleManualSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleManualSave]);

  // 发布：先保存最新草稿，带 Idempotency-Key 防重复
  async function handlePublish() {
    if (actionInProgressRef.current || uploadingImg) return;
    if (!latestFormRef.current.chapter_id) {
      setActionBanner({ kind: "error", text: "请先选择所属章节，再发布文档" });
      return;
    }
    actionInProgressRef.current = true;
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
      if (err instanceof ApiError && err.code === "VERSION_CONFLICT") {
        conflictRef.current = true;
        setSaveState("conflict");
        setConflictInfo({ message: err.message, details: err.details });
      } else {
        setActionBanner({ kind: "error", text: getErrorMessage(err, "发布失败，请检查章节与引用后重试") });
      }
    } finally {
      actionInProgressRef.current = false;
      setPublishing(false);
    }
  }

  // 下架
  async function handleUnpublish() {
    if (actionInProgressRef.current || uploadingImg) return;
    if (!window.confirm("确认下架该文档？下架后公开页面和搜索将立即不可见。")) return;
    actionInProgressRef.current = true;
    setUnpublishing(true);
    setActionBanner(null);
    try {
      clearSaveTimer(debounceTimerRef);
      await savingInFlightRef.current;
      const res = await apiJson<any>(`/api/v1/admin/documents/${id}/unpublish`, "POST", {
        expected_version: versionRef.current,
      });
      if (res?.version) versionRef.current = Number(res.version);
      await queryClient.invalidateQueries({ queryKey: ["admin", "document", id] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "documents"] });
      setActionBanner({ kind: "success", text: "文档已下架" });
    } catch (err) {
      if (err instanceof ApiError && err.code === "VERSION_CONFLICT") {
        conflictRef.current = true;
        setSaveState("conflict");
        setConflictInfo({ message: err.message, details: err.details });
      } else {
        setActionBanner({ kind: "error", text: getErrorMessage(err, "下架失败") });
      }
    } finally {
      actionInProgressRef.current = false;
      setUnpublishing(false);
      if (!conflictRef.current && editSeqRef.current > savedSeqRef.current) void flushSave();
    }
  }

  // 恢复历史版本到草稿
  async function handleRestoreRevision(rev: any) {
    if (actionInProgressRef.current || uploadingImg) return;
    if (!window.confirm(`确认将历史快照 #${rev.revision_no} 恢复为当前草稿？恢复后需重新发布才会影响线上内容。`)) {
      return;
    }
    actionInProgressRef.current = true;
    setRestoringId(rev.id);
    setActionBanner(null);
    try {
      clearSaveTimer(debounceTimerRef);
      await savingInFlightRef.current;
      const fresh = await apiJson<DocumentDetail>(`/api/v1/admin/documents/${id}/restore`, "POST", {
        revision_id: rev.id,
        expected_version: versionRef.current,
      });
      await loadServerDraft(fresh);
      await queryClient.invalidateQueries({ queryKey: ["admin", "document", id, "revisions"] });
      setActionBanner({
        kind: "success",
        text: `已将快照 #${rev.revision_no} 恢复为草稿，重新发布后生效`,
      });
    } catch (err) {
      setActionBanner({ kind: "error", text: getErrorMessage(err, "恢复历史版本失败") });
    } finally {
      actionInProgressRef.current = false;
      setRestoringId(null);
    }
  }

  // 软删除 / 恢复删除
  async function handleToggleDelete() {
    if (!doc || actionInProgressRef.current || uploadingImg) return;
    const isDeleted = Boolean(doc.deleted_at);
    if (!isDeleted && !window.confirm("确认软删除该文档？删除后将停止公开，可随时恢复为下架状态。")) {
      return;
    }
    actionInProgressRef.current = true;
    setTogglingDelete(true);
    setActionBanner(null);
    try {
      if (isDeleted) {
        const res = await apiJson<any>(`/api/v1/admin/documents/${id}/undelete`, "POST");
        if (res?.version) versionRef.current = Number(res.version);
        setActionBanner({ kind: "success", text: "已恢复为下架状态" });
      } else {
        clearSaveTimer(debounceTimerRef);
        await savingInFlightRef.current;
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
      actionInProgressRef.current = false;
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

  async function loadServerDraft(fresh: DocumentDetail) {
    const nextForm = docToForm(fresh);
    setForm(nextForm);
    latestFormRef.current = nextForm;
    versionRef.current = fresh.version;
    serverSlugRef.current = fresh.slug;
    editSeqRef.current = 0;
    savedSeqRef.current = 0;
    conflictRef.current = false;
    recoveryAllowedRef.current = false;
    publishIdempRef.current = null;
    setRecoveryCandidate(null);
    setSaveState("clean");
    setSaveError(null);
    setConflictInfo(null);
    if (user?.id) await deleteLocalDraft(user.id, id);
    queryClient.setQueryData(["admin", "document", id], fresh);
  }

  async function handleReloadServer() {
    setActionBanner(null);
    try {
      const fresh = await api<DocumentDetail>(`/api/v1/admin/documents/${id}`);
      await loadServerDraft(fresh);
      setActionBanner({ kind: "info", text: `已加载服务器最新版本 v${versionRef.current}` });
    } catch (err) {
      setActionBanner({ kind: "error", text: getErrorMessage(err, "加载服务器版本失败") });
    }
  }

  // 恢复或丢弃 IndexedDB 本地副本
  function handleApplyLocalRecovery() {
    if (!recoveryCandidate) return;
    if (recoveryCandidate.baseVersion < versionRef.current && !window.confirm("服务器已有更新。确认使用本地副本替换当前草稿？")) return;
    updateDraft(recoveryCandidate.draft);
    setActionBanner({ kind: "info", text: "已恢复本地草稿，正在自动保存" });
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
  const busy = manualSaving || publishing || unpublishing || Boolean(restoringId) || togglingDelete;

  return (
    <div>
      {/* 顶部工具栏 */}
      <div className="panel editor-toolbar">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Link to="/content" className="btn btn-sm">
            <ArrowLeft size={14} /> 返回列表
          </Link>
          <StatusBadge tone="neutral">{adminDocTypeLabel(doc.type)}</StatusBadge>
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
            disabled={busy || uploadingImg || saveState === "conflict" || Boolean(doc.deleted_at)}
            onClick={() => handleManualSave()}
            title="保存草稿并生成历史快照 (Ctrl+S)"
          >
            <Save size={14} />
            {manualSaving ? "保存中..." : "手动保存"}
          </button>

          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || uploadingImg || saveState === "conflict" || Boolean(doc.deleted_at)}
            onClick={() => handlePublish()}
          >
            <Send size={14} />
            {publishing ? "发布中..." : "发布"}
          </button>

          {doc.type === "issue" && (
            <IssueAnswerDialog
              disabled={busy || uploadingImg || saveState === "conflict" || Boolean(doc.deleted_at)}
              onAppend={handleAppendAnswer}
            />
          )}

          {doc.status === "published" && !doc.deleted_at && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || uploadingImg}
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
            disabled={busy || uploadingImg}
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

      <fieldset disabled={busy || Boolean(doc.deleted_at)} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <DocumentMetaForm
          doc={doc}
          form={form}
          chapters={chapters}
          canEditSlug={canEditSlug}
          onFieldChange={updateField}
        />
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
      </fieldset>

      {/* 历史版本面板 */}
      {showRevisions && (
        <DocumentRevisionsPanel
          doc={doc}
          revisions={revisions}
          isLoading={revisionsQuery.isLoading}
          isError={revisionsQuery.isError}
          error={revisionsQuery.error}
          restoringId={restoringId}
          disabled={busy || uploadingImg || Boolean(doc.deleted_at)}
          onRefetch={() => revisionsQuery.refetch()}
          onRestore={handleRestoreRevision}
        />
      )}
    </div>
  );
}
