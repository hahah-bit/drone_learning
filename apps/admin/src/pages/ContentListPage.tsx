import React, { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Upload, Search, Pencil, RotateCcw } from "lucide-react";
import { api, apiJson } from "@drone/api-client";
import { DOC_TYPES } from "@drone/ui";
import { BookChapterPicker, bookTree, useLibrary } from "./BookChapterPicker";
import {
  ExpandableField,
  PageHeader,
  LoadingState,
  ErrorState,
  EmptyState,
  StatusBadge,
  AlertBanner,
  Modal,
  Pagination,
} from "../components";
import {
  adminDocTypeLabel,
  docStatusLabel,
  docStatusTone,
  extractItems,
  extractTotal,
  formatDateTime,
  getErrorMessage,
} from "../lib/utils";

const PAGE_SIZE = 20;

interface MarkdownImportResult {
  document_id: string;
  title: string;
  warnings: string[];
}

export function ContentListPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const typeFilter = searchParams.get("type") || "";
  const statusFilter = searchParams.get("status") || "";
  const qFilter = searchParams.get("q") || "";
  const bookFilter = searchParams.get("book") || "";
  const chapterFilter = searchParams.get("chapter") || "";
  const includeDeleted = searchParams.get("include_deleted") === "true";
  const page = Math.max(1, Number(searchParams.get("page") || "1") || 1);

  const [searchInput, setSearchInput] = useState(qFilter);
  React.useEffect(() => setSearchInput(qFilter), [qFilter]);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  // 新建文档弹窗
  const [createOpen, setCreateOpen] = useState(false);
  React.useEffect(() => {
    if (searchParams.get("new") !== "1") return;
    setNewChapterId(chapterFilter);
    setCreateErr(null);
    setCreateOpen(true);
    const params = new URLSearchParams(searchParams);
    params.delete("new");
    setSearchParams(params, { replace: true });
  }, [searchParams, setSearchParams, chapterFilter]);
  const [newType, setNewType] = useState<string>("workflow");
  const [newTitle, setNewTitle] = useState("");
  const [newChapterId, setNewChapterId] = useState("");
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);

  // 导入 MD/ZIP 弹窗
  const [importOpen, setImportOpen] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importType, setImportType] = useState<string>("workflow");
  const [importChapterId, setImportChapterId] = useState<string>("");
  const [importing, setImporting] = useState(false);
  const [importErr, setImportErr] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<MarkdownImportResult | null>(null);

  const { books, chapters } = useLibrary();
  const bookMap = new Map(books.map(book => [book.id, book.name]));
  const chapterMap = new Map(chapters.map(ch => [ch.id, ch]));
  const bookChapters = bookTree(chapters, bookFilter);
  const navigation = { state: { filters: searchParams.toString() } };

  function chapterLocation(chapterId: string | null) {
    const chapter = chapterId && chapterMap.get(chapterId);
    if (!chapter) return "未分配";
    return (
      <>
        <Link to={"/chapters?book=" + chapter.course_id}>{bookMap.get(chapter.course_id)}</Link>
        <div>{chapter.title}</div>
      </>
    );
  }

  const docsQuery = useQuery<any>({
    queryKey: ["admin", "documents", { type: typeFilter, status: statusFilter, q: qFilter, bookFilter, chapterFilter, includeDeleted, page }],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (typeFilter) qs.set("type", typeFilter);
      if (statusFilter) qs.set("status", statusFilter);
      if (qFilter) qs.set("q", qFilter);
      if (bookFilter) qs.set("course_id", bookFilter);
      if (chapterFilter) qs.set("chapter_id", chapterFilter);
      if (includeDeleted) qs.set("include_deleted", "true");
      qs.set("page", String(page));
      qs.set("page_size", String(PAGE_SIZE));
      return api(`/api/v1/admin/documents?${qs.toString()}`);
    },
  });

  const items = extractItems<any>(docsQuery.data);
  const total = extractTotal(docsQuery.data, items.length);

  function updateFilter(patch: Record<string, string | null>) {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(patch)) {
      if (!v) next.delete(k);
      else next.set(k, v);
    }
    if (!("page" in patch)) next.delete("page");
    setSearchParams(next);
  }

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    updateFilter({ q: searchInput.trim() || null });
  }

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!newTitle.trim()) {
      setCreateErr("请输入文档标题");
      return;
    }
    setCreating(true);
    setCreateErr(null);
    try {
      const created = await apiJson<any>("/api/v1/admin/documents", "POST", {
        type: newType,
        title: newTitle.trim(),
        chapter_id: newChapterId || null,
        ...(newType === "issue" ? { issue_status: "open" } : {}),
      });
      await queryClient.invalidateQueries({ queryKey: ["admin", "documents"] });
      setCreateOpen(false);
      setNewTitle("");
      navigate(`/content/${created.id}`, navigation);
    } catch (err) {
      setCreateErr(getErrorMessage(err, "新建文档失败"));
    } finally {
      setCreating(false);
    }
  }

  async function handleImportSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!importFile) {
      setImportErr("请选择要导入的 .md 或 .zip 文件");
      return;
    }
    setImporting(true);
    setImportErr(null);
    setImportResult(null);
    try {
      const fd = new FormData();
      fd.append("file", importFile);
      if (importType) fd.append("type", importType);
      if (importChapterId) fd.append("chapter_id", importChapterId);
      const res = await api<MarkdownImportResult>("/api/v1/admin/imports/markdown", {
        method: "POST",
        body: fd,
      });
      setImportResult(res);
      await queryClient.invalidateQueries({ queryKey: ["admin", "documents"] });
    } catch (err) {
      setImportErr(getErrorMessage(err, "导入失败，请检查文件格式与内容"));
    } finally {
      setImporting(false);
    }
  }

  async function handleUndelete(doc: any) {
    setNotice(null);
    try {
      await apiJson(`/api/v1/admin/documents/${doc.id}/undelete`, "POST");
      setNotice({ kind: "success", text: `已恢复「${doc.title}」为下架状态` });
      await queryClient.invalidateQueries({ queryKey: ["admin", "documents"] });
    } catch (err) {
      setNotice({ kind: "error", text: getErrorMessage(err, "恢复删除失败") });
    }
  }

  return (
    <div>
      <PageHeader
        title="内容管理"
        subtitle="管理教程、问题和笔记。解决回答可以追加到已有问题。"
        actions={
          <>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setImportErr(null);
                setImportResult(null);
                setImportFile(null);
                setImportChapterId(chapterFilter);
                setImportType(DOC_TYPES.find(({ value }) => value === typeFilter)?.value ?? "workflow");
                setImportOpen(true);
              }}
            >
              <Upload size={14} /> 导入 MD / ZIP
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                setCreateErr(null);
                setNewChapterId(chapterFilter);
                setNewType(DOC_TYPES.find(({ value }) => value === typeFilter)?.value ?? "workflow");
                setCreateOpen(true);
              }}
            >
              <Plus size={14} /> 新建文档
            </button>
          </>
        }
      />

      {notice && (
        <AlertBanner
          kind={notice.kind}
          message={notice.text}
          onClose={() => setNotice(null)}
        />
      )}

      <div className="panel">
        <form className="filter-bar" onSubmit={handleSearchSubmit}>
          <select className="input library-filter" aria-label="按书籍筛选" value={bookFilter}
            onChange={event => updateFilter({ book: event.target.value, chapter: null })}>
            <option value="">全部书籍</option>
            {books.map(book => <option key={book.id} value={book.id}>{book.name}</option>)}
          </select>
          {bookFilter && (
            <select className="input library-filter" aria-label="按章节筛选" value={chapterFilter}
              onChange={event => updateFilter({ chapter: event.target.value })}>
              <option value="">全书章节</option>
              {bookChapters.map(ch => <option key={ch.id} value={ch.id}>{ch.path}</option>)}
            </select>
          )}
          <select
            className="input"
            aria-label="按类型筛选"
            value={typeFilter}
            onChange={(e) => updateFilter({ type: e.target.value || null })}
          >
            <option value="">全部类型</option>
            {DOC_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {adminDocTypeLabel(t.value)}
              </option>
            ))}
          </select>

          <select
            className="input"
            aria-label="按状态筛选"
            value={statusFilter}
            onChange={(e) => updateFilter({ status: e.target.value || null })}
          >
            <option value="">全部状态</option>
            <option value="draft">草稿</option>
            <option value="published">已发布</option>
            <option value="offline">已下架</option>
          </select>

          <input
            className="input filter-search"
            type="search"
            placeholder="搜索标题、slug 或摘要关键词..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />

          <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 13.5, whiteSpace: "nowrap" }}>
            <input
              type="checkbox"
              checked={includeDeleted}
              onChange={(e) => updateFilter({ include_deleted: e.target.checked ? "true" : null })}
            />
            含已删除
          </label>

          <button type="submit" className="btn btn-sm">
            <Search size={14} /> 筛选
          </button>

          {(typeFilter || statusFilter || qFilter || bookFilter || chapterFilter || includeDeleted) && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setSearchInput("");
                setSearchParams({});
              }}
            >
              清空筛选
            </button>
          )}
        </form>

        {docsQuery.isLoading ? (
          <LoadingState />
        ) : docsQuery.isError ? (
          <ErrorState
            message={getErrorMessage(docsQuery.error, "加载文档列表失败")}
            onRetry={() => docsQuery.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState
            title="暂无符合条件的文档"
            description="点击右上角「新建文档」或「导入 MD / ZIP」开始编写内容"
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>标题</th>
                    <th>类型</th>
                    <th>书籍 / 章节</th>
                    <th>状态</th>
                    <th>更新时间</th>
                    <th style={{ width: 140 }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((doc: any) => (
                    <tr key={doc.id}>
                      <td>
                        <Link to={`/content/${doc.id}`} {...navigation} style={{ fontWeight: 600 }}>
                          {doc.title || "(无标题)"}
                        </Link>
                        <div className="small muted">{doc.slug}</div>
                      </td>
                      <td>
                        <StatusBadge tone="neutral">{adminDocTypeLabel(doc.type)}</StatusBadge>
                      </td>
                      <td className="small muted">{chapterLocation(doc.chapter_id)}</td>
                      <td>
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          <StatusBadge tone={docStatusTone(doc.status)}>
                            {docStatusLabel(doc.status)}
                          </StatusBadge>
                          {doc.has_unpublished_changes && (
                            <StatusBadge tone="accent">未发布修改</StatusBadge>
                          )}
                          {doc.deleted_at && <StatusBadge tone="danger">已删除</StatusBadge>}
                        </div>
                      </td>
                      <td className="small muted">{formatDateTime(doc.updated_at)}</td>
                      <td>
                        <div style={{ display: "flex", gap: 6 }}>
                          <Link to={`/content/${doc.id}`} {...navigation} className="btn btn-sm">
                            <Pencil size={13} /> 编辑
                          </Link>
                          {doc.deleted_at && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => handleUndelete(doc)}
                            >
                              <RotateCcw size={13} /> 恢复
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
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

      {/* 新建文档弹窗 */}
      <Modal open={createOpen} title="新建文档" onClose={() => !creating && setCreateOpen(false)}>
        {createErr && <AlertBanner kind="error" message={createErr} />}
        <form onSubmit={handleCreateSubmit}>
          <div className="form-group">
            <label className="form-label" htmlFor="new-doc-type">
              内容类型（创建后不可更改）
            </label>
            <select
              id="new-doc-type"
              className="input"
              value={newType}
              onChange={(e) => setNewType(e.target.value)}
              disabled={creating}
            >
              {DOC_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {adminDocTypeLabel(t.value)}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="new-doc-title">
              标题 *
            </label>
            <ExpandableField
              id="new-doc-title"
              className="input"
              maxLength={150}
              required
              autoFocus
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              disabled={creating}
              placeholder="例如：PX4 Gazebo 仿真环境搭建"
            />
          </div>

          <div className="form-row">
            <BookChapterPicker id="new-doc" value={newChapterId} onChange={setNewChapterId}
              initialBook={bookFilter} disabled={creating} />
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
              {creating ? "创建中..." : "创建并编辑"}
            </button>
          </div>
        </form>
      </Modal>

      {/* 导入 MD/ZIP 弹窗 */}
      <Modal
        open={importOpen}
        title="导入 Markdown / ZIP 资料包"
        onClose={() => !importing && setImportOpen(false)}
      >
        {importErr && <AlertBanner kind="error" message={importErr} />}
        {importResult && (
          <AlertBanner kind="success" message="导入完成，已生成草稿。">
            <div className="small" style={{ marginTop: 6 }}>
              <div>文档标题：{importResult.title}</div>
              {importResult.warnings.length > 0 && (
                <div style={{ marginTop: 6 }}>
                  <strong>导入提醒</strong>
                  <ul style={{ margin: "4px 0 0 18px", padding: 0 }}>
                    {importResult.warnings.map((warning, index) => (
                      <li key={`${index}-${warning}`}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}
              <div style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    setImportOpen(false);
                    navigate(`/content/${importResult.document_id}`, navigation);
                  }}
                >
                  前往编辑该草稿
                </button>
              </div>
            </div>
          </AlertBanner>
        )}

        <form onSubmit={handleImportSubmit}>
          <div className="form-group">
            <label className="form-label" htmlFor="import-file">
              选择 Markdown 文件或含图片资源的 ZIP 资料包
            </label>
            <input
              id="import-file"
              className="input"
              type="file"
              accept=".md,.markdown,.zip"
              disabled={importing}
              onChange={(e) => setImportFile(e.target.files?.[0] ?? null)}
            />
            <span className="form-hint">
              ZIP 限制：压缩包最大 50 MiB，单主 Markdown 文件及相对媒体，不下载外部图片。
            </span>
          </div>

          <div className="form-row-3">
            <div className="form-group">
              <label className="form-label" htmlFor="import-type">
                文档类型
              </label>
              <select
                id="import-type"
                className="input"
                value={importType}
                onChange={(e) => setImportType(e.target.value)}
                disabled={importing}
              >
                {DOC_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                  {adminDocTypeLabel(t.value)}
                  </option>
                ))}
              </select>
            </div>
            <BookChapterPicker id="import" value={importChapterId} onChange={setImportChapterId}
              initialBook={bookFilter} disabled={importing} />
          </div>

          <div className="modal-footer">
            <button
              type="button"
              className="btn"
              disabled={importing}
              onClick={() => setImportOpen(false)}
            >
              关闭
            </button>
            <button type="submit" className="btn btn-primary" disabled={importing || !importFile}>
              <Upload size={14} />
              {importing ? "正在导入..." : "开始导入"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
