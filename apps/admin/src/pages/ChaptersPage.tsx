import { lazy, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowLeft, ArrowUpRight, BookOpen, ChevronRight, Eye, EyeOff, FilePlus2,
  Cpu, FolderOpen, ListTree, Pencil, Plus, Search, Trash2,
} from "lucide-react";
import { api, apiJson, ApiError } from "@drone/api-client";
import { AlertBanner, EmptyState, ErrorState, ExpandableField, LoadingState, Modal, PageHeader, StatusBadge } from "../components";
import { formatDateTime, getErrorMessage } from "../lib/utils";
import { bookTree, type Book, type Chapter, useLibrary } from "./BookChapterPicker";
import "./library.css";

const HardwareBook = lazy(() => import("./HardwareBook"));
type Editor = { kind: "book"; target?: Book } | { kind: "chapter"; target?: Chapter; parent?: string };
const booksUrl = "/api/v1/admin/books";
const chaptersUrl = "/api/v1/admin/chapters";

function parseTopics(input: string) {
  return [...new Set(input.split(/[,，]/).map(item => item.trim()).filter(Boolean))];
}

function BookFields({ book, topics, topic }: { book?: Book; topics: string[]; topic: string }) {
  const [tags, setTags] = useState(book ? book.tags.join("，") : topic);
  const chosen = parseTopics(tags);
  return (
    <>
      {!book && <div className="form-group">
        <span className="form-label">书籍模板</span>
        <div role="radiogroup" aria-label="书籍模板" className="library-templates">
          <label>
            <input name="template" type="radio" value="standard" defaultChecked />
            <BookOpen size={20} /><strong>章节书</strong>
            <small>按章节编写教程、笔记和问题</small>
          </label>
          <label>
            <input name="template" type="radio" value="hardware" />
            <Cpu size={20} /><strong>硬件图鉴</strong>
            <small>自定义模板，支持模型和部件标注</small>
          </label>
        </div>
        <small className="form-hint">创建后无法更换模板。</small>
      </div>}
      <label className="form-group">
        <span className="form-label">书名 *</span>
        <ExpandableField id="book-name" name="name" required maxLength={150} defaultValue={book?.name}
          placeholder="例如，认识无人机" />
      </label>
      <label className="form-group">
        <span className="form-label">简介</span>
        <ExpandableField name="description" rows={2} maxLength={500} defaultValue={book?.description}
          placeholder="简单介绍这本书的内容和适合的读者" />
      </label>
      <div className="form-group">
        <label className="form-label" htmlFor="book-tags">主题标签</label>
        <ExpandableField id="book-tags" name="tags" placeholder="从 0 到 1 无人机，硬件入门"
          value={tags} onChange={event => setTags(event.target.value)} />
        <small className="form-hint">用逗号分隔，最多 10 个。一本书可以同时属于多个主题。</small>
        {topics.length > 0 && (
          <div className="library-topics" role="group" aria-label="已有主题">
            {topics.map(tag => {
              const active = chosen.includes(tag);
              return <button type="button" key={tag} aria-pressed={active}
                disabled={!active && chosen.length >= 10}
                onClick={() => setTags((active ? chosen.filter(t => t !== tag) : [...chosen, tag]).join("，"))}>
                {tag}
              </button>;
            })}
          </div>
        )}
      </div>
    </>
  );
}

function ChapterFields({ book, books, chapters, editor }: {
  book: Book;
  books: Book[];
  chapters: Chapter[];
  editor: Extract<Editor, { kind: "chapter" }>;
}) {
  const current = editor.target;
  const [destination, setDestination] = useState(book.id);
  const [parentId, setParentId] = useState(current?.parent_id ?? editor.parent ?? "");
  const tree = bookTree(chapters, destination);
  const source = destination === book.id ? tree : bookTree(chapters, book.id);
  // The entire subtree needs to fit within the destination's three levels.
  const height = current ? source.reduce((depth, node) => {
    const index = node.ancestors.indexOf(current.id);
    return index < 0 ? depth : Math.max(depth, node.ancestors.length - index + 1);
  }, 1) : 1;
  const choices = tree.filter(ch => ch.id !== current?.id && !ch.ancestors.includes(current?.id ?? "")
    && ch.ancestors.length + 1 + height <= 3);

  return (
    <>
      <label className="form-group">
        <span className="form-label">章节名称 *</span>
        <ExpandableField name="title" id="ch-title" required maxLength={150} defaultValue={current?.title}
          placeholder="输入章节名称" />
      </label>
      <div className="form-row">
        <label className="form-group">
          <span className="form-label">所属书籍</span>
          <select className="input" name="book" id="ch-book" value={destination}
            onChange={event => { setDestination(event.target.value); setParentId(""); }}>
            {books.map(item => <option key={item.id} value={item.id}>{item.name}{!item.visible && "（已隐藏）"}</option>)}
          </select>
        </label>
        <label className="form-group">
          <span className="form-label">父章节（最多三级）</span>
          <select className="input" name="parent" id="ch-parent" value={parentId}
            onChange={event => setParentId(event.target.value)}>
            <option value="">顶级章节</option>
            {choices.map(ch => <option key={ch.id} value={ch.id}>{ch.path}</option>)}
          </select>
        </label>
      </div>
      {current && destination !== book.id && (
        <AlertBanner kind="warning" message="保存后将连同子章节和文档一起移动，读者看到的目录也会更新。" />
      )}
    </>
  );
}

export function ChaptersPage() {
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const { books, chapters, loading, error, retry } = useLibrary({ includeTemplates: true });
  const cache = useQueryClient();
  const bookId = params.get("book");
  const topic = params.get("topic") || "";
  const book = books.find(item => item.id === bookId);
  const tree = book ? bookTree(chapters, book.id) : [];
  const topics = [...new Set(books.flatMap(item => item.tags))];
  const needle = query.trim().toLocaleLowerCase();
  const results = books.filter(item => (!topic || item.tags.includes(topic)) &&
    [item.name, item.description, ...item.tags].some(s => s.toLocaleLowerCase().includes(needle)));

  function route(id?: string, tag = topic) {
    const next = new URLSearchParams();
    if (id) next.set("book", id);
    if (tag) next.set("topic", tag);
    return "/chapters" + (next.size ? "?" + next : "");
  }

  function open(next: Editor | null) {
    if (saving) return;
    setEditor(next);
    setFeedback(null);
  }

  async function update(action: () => Promise<void>) {
    if (saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      await action();
      setEditor(null);
      await Promise.all(["books", "chapters", "documents", "sag2", "overview"].map(name =>
        cache.invalidateQueries({ queryKey: ["admin", name] })));
    } catch (err) {
      const notEmpty = err instanceof ApiError && ["CHAPTER_NOT_EMPTY", "BOOK_NOT_EMPTY"].includes(err.code);
      setFeedback({ kind: "error", text: notEmpty ? "请先清空下属的章节、文档或硬件，再删除此项。" : getErrorMessage(err, "目录更新失败，请刷新后重试") });
      if (err instanceof ApiError && err.status === 409) await retry();
    } finally {
      setSaving(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor) return;
    const form = new FormData(event.currentTarget);
    const shared = { sort_order: Number(form.get("sort")), visible: form.has("visible") };
    const method = editor.target ? "PATCH" : "POST";
    if (editor.kind === "book") {
      const name = String(form.get("name")).trim();
      const tags = parseTopics(String(form.get("tags")));
      if (!name) return setFeedback({ kind: "error", text: "请填写书名" });
      if (tags.length > 10 || tags.some(tag => [...tag].length > 30)) {
        return setFeedback({ kind: "error", text: "最多可添加 10 个标签，每个标签不超过 30 字。" });
      }
      const target = editor.target;
      void update(async () => {
        const saved = await apiJson<Book>(target ? booksUrl + "/" + target.id : booksUrl, method, {
          ...shared, name, tags, description: String(form.get("description")).trim(), expected_version: target?.version,
          template: target ? undefined : form.get("template"),
        });
        if (!target) {
          setQuery("");
          setParams({ book: saved.id });
        } else if (topic && target.tags.includes(topic) && !tags.includes(topic)) {
          setParams(bookId ? { book: bookId } : {}, { replace: true });
        }
        setFeedback({ kind: "success", text: target ? "书籍已更新" :
          saved.template === "hardware" ? "图鉴已创建，发布第一款硬件后就能在书架看到它。" : "书籍已创建，可以添加第一个章节了。" });
      });
    } else {
      const title = String(form.get("title")).trim();
      const destination = String(form.get("book"));
      if (!title) return setFeedback({ kind: "error", text: "请填写章节名称" });
      void update(async () => {
        const endpoint = editor.target ? chaptersUrl + "/" + editor.target.id : chaptersUrl;
        await apiJson(endpoint, method, {
          ...shared, title, parent_id: form.get("parent") || null, course_id: destination,
        });
        if (destination !== bookId) setParams({ book: destination });
        setFeedback({ kind: "success", text: editor.target ? "章节已更新" : "章节已创建" });
      });
    }
  }

  function deleteItem(item: Book | Chapter) {
    const isBook = "name" in item;
    const title = isBook ? item.name : item.title;
    if (!window.confirm("确认删除「" + title + "」？只能删除空书或空章节。")) return;
    void update(async () => {
      await api((isBook ? booksUrl : chaptersUrl) + "/" + item.id, { method: "DELETE" });
      if (isBook) setParams({}, { replace: true });
      setFeedback({ kind: "success", text: "已删除「" + title + "」" });
    });
  }

  if (loading) return <LoadingState text="正在读取书架…" />;
  if (error) return <ErrorState message="无法读取书架" onRetry={retry} />;
  if (bookId && !book) {
    if (saving) return <LoadingState text="正在更新书架…" />;
    return <EmptyState title="找不到这本书" action={<Link className="btn" to="/chapters">返回书架</Link>} />;
  }
  const banner = feedback && <AlertBanner kind={feedback.kind} message={feedback.text} onClose={() => setFeedback(null)} />;
  const publicRoot = import.meta.env.DEV ? location.protocol + "//" + location.hostname + ":3000" : "";
  const modalTitle = editor?.kind === "book"
    ? (editor.target ? "编辑书籍" : "新建书籍") : (editor?.target ? "编辑章节" : "新增章节");
  const editedBook = editor?.kind === "book" ? editor.target : undefined;
  const hardware = book?.template === "hardware";
  if (book && hardware && params.get("hardware")) {
    return <div className="library"><HardwareBook key={book.id} book={book} /></div>;
  }

  return (
    <div className="library">
      {book ? (
        <>
          <Link className="library-back" to={route()} onClick={() => open(null)}><ArrowLeft size={15} /> 返回书架</Link>
          <PageHeader title={book.name} subtitle={book.description || undefined} actions={
            <>
              {book.visible && !hardware && <a className="btn btn-sm" target="_blank" rel="noreferrer"
                href={publicRoot + "/tutorials?book=" + encodeURIComponent(book.slug)}>展示页 <ArrowUpRight size={14} /></a>}
              <button type="button" className="btn btn-sm" disabled={saving} onClick={() => open({ kind: "book", target: book })}>
                <Pencil size={14} /> 编辑书籍
              </button>
              {hardware ? <Link className="btn btn-primary btn-sm" to={route(book.id) + "&hardware=new"} onClick={() => open(null)}>
                <Plus size={14} /> 新增硬件
              </Link> : <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={() => open({ kind: "chapter" })}>
                <Plus size={14} /> 新增章节
              </button>}
            </>
          } />
          {!editor && banner}
          <div className="library-topics">
            {!book.visible && <StatusBadge tone="warn">整本已隐藏</StatusBadge>}
            {book.tags.map(tag => <Link key={tag} to={route(undefined, tag)} onClick={() => setQuery("")}>{tag}</Link>)}
          </div>
          {hardware ? <HardwareBook key={book.id} book={book} /> : <section className="panel library-index">
            <header>
              <h2><ListTree size={18} /> 章节目录 <span>{tree.length}</span></h2>
              <Link to={"/content?book=" + book.id}>全书内容 <ChevronRight size={15} /></Link>
            </header>
            {!tree.length && <EmptyState title="还没有章节" description="创建章节后，可在其中撰写教程、笔记和问题。"
              action={<button type="button" className="btn btn-sm" onClick={() => open({ kind: "chapter" })}>
                <Plus size={14} /> 创建第一章
              </button>} />}
            {tree.map(ch => {
              const list = "/content?book=" + book.id + "&chapter=" + ch.id;
              return (
                <div key={ch.id} className="library-entry">
                  <div className="library-entry-title" style={{ paddingLeft: ch.ancestors.length * 18 }}>
                    <FolderOpen size={18} />
                    <div>
                      <Link to={list}>{ch.title}</Link>
                      <small>排序 {ch.sort_order} · {formatDateTime(ch.updated_at)} 更新</small>
                    </div>
                    {(!ch.visible || ch.hiddenParent) && (
                      <StatusBadge tone="warn">{!ch.visible ? "已隐藏" : "上级隐藏"}</StatusBadge>
                    )}
                  </div>
                  <div className="library-actions">
                    <Link to={list + "&new=1"} className="btn btn-sm"><FilePlus2 size={14} /> 写文档</Link>
                    {ch.ancestors.length < 2 && (
                      <button type="button" className="btn btn-sm btn-ghost" disabled={saving}
                        onClick={() => open({ kind: "chapter", parent: ch.id })} title="新增子章节" aria-label={"为「" + ch.title + "」新增子章节"}>
                        <Plus size={16} />
                      </button>
                    )}
                    <button type="button" className="btn btn-sm btn-ghost" disabled={saving} aria-label={"编辑章节「" + ch.title + "」"}
                      title="编辑或移动章节" onClick={() => open({ kind: "chapter", target: ch })}>
                      <Pencil size={15} />
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" disabled={saving}
                      title={ch.visible ? "隐藏" : "显示"} aria-label={(ch.visible ? "隐藏" : "显示") + "章节「" + ch.title + "」"}
                      onClick={() => void update(async () => {
                        await apiJson(chaptersUrl + "/" + ch.id, "PATCH", { visible: !ch.visible });
                      })}>
                      {ch.visible ? <Eye size={16} /> : <EyeOff size={16} />}
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" title="删除章节" disabled={saving}
                      aria-label={"删除章节「" + ch.title + "」"} onClick={() => deleteItem(ch)}><Trash2 size={15} /></button>
                  </div>
                </div>
              );
            })}
          </section>}
        </>
      ) : (
        <>
          <PageHeader title="学习书架" subtitle={books.length + " 本书 · " + topics.length + " 个主题 · " + chapters.length + " 个章节"}
            actions={<button className="btn btn-primary" type="button" disabled={saving} onClick={() => open({ kind: "book" })}>
              <Plus size={16} /> 新建书籍
            </button>} />
          {!editor && banner}
          <div className="library-filter-bar">
            <div className="library-topics" role="group" aria-label="按主题筛选">
              <button type="button" aria-pressed={!topic} onClick={() => setParams({})}>全部主题</button>
              {topics.map(tag => <button type="button" key={tag} aria-pressed={topic === tag}
                onClick={() => setParams(topic === tag ? {} : { topic: tag })}>{tag}</button>)}
            </div>
            <label className="library-search"><Search size={16} />
              <input type="search" value={query} aria-label="搜索书籍" placeholder="搜索书名、主题或简介"
                onChange={event => setQuery(event.target.value)} />
            </label>
          </div>
          {!results.length && <EmptyState title={books.length ? "没有找到匹配的书籍" : "书架还没有书籍"}
            action={books.length > 0 && <button type="button" className="btn btn-sm" onClick={() => {
              setQuery("");
              setParams({});
            }}>清空筛选</button>} />}
          <div className="library-grid">
            {results.map(item => (
              <article key={item.id} className="panel library-card">
                <Link to={route(item.id)} className="library-cover" onClick={() => open(null)}>
                  <span className="library-spine" aria-hidden>{item.template === "hardware"
                    ? <Cpu size={20} strokeWidth={1.45} /> : <BookOpen size={20} strokeWidth={1.45} />}</span>
                  <div>
                    <h2>{item.name}</h2>
                    <small>{item.template === "hardware" ? "硬件图鉴 · " + item.hardware_count + " 款" :
                      item.chapter_count + " 个章节"} · {item.visible ? "公开" : "已隐藏"}</small>
                  </div>
                </Link>
                {item.description && <p>{item.description}</p>}
                <div className="library-topics">
                  {item.tags.map(tag => <button type="button" key={tag} aria-pressed={topic === tag}
                    onClick={() => setParams(topic === tag ? {} : { topic: tag })}>{tag}</button>)}
                </div>
                <footer>
                  <Link to={route(item.id)} onClick={() => open(null)}>
                    {item.template === "hardware" ? "管理硬件" : "章节目录"} <ChevronRight size={15} />
                  </Link>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => open({ kind: "book", target: item })}
                    aria-label={"编辑书籍「" + item.name + "」"}><Pencil size={14} /> 编辑</button>
                </footer>
              </article>
            ))}
          </div>
        </>
      )}
      {editor && (
        <Modal open title={modalTitle} onClose={() => open(null)} maxWidth={610}>
          {banner}
          <form onSubmit={save}>
            <fieldset className="library-fields" disabled={saving}>
              {editor.kind === "book" ? (
                <BookFields book={editor.target} topics={topics} topic={topic} />
              ) : book && <ChapterFields book={book} books={books.filter(b => b.template !== "hardware")} chapters={chapters} editor={editor} />}
              <div className="form-row">
                <label className="form-group">
                  <span className="form-label">排序值（越小越靠前）</span>
                  <input className="input" type="number" name="sort" defaultValue={editor.target?.sort_order ?? 0}
                    min={-2147483648} max={2147483647} />
                </label>
                <label className="library-visible">
                  <input type="checkbox" name="visible" defaultChecked={editor.target?.visible ?? true} />
                  {editor.kind === "book" ? "在展示端公开这本书" : "公开章节"}
                </label>
              </div>
              <div className="modal-footer">
                {editedBook && (
                  <button type="button" className="btn btn-danger btn-sm" disabled={editedBook.chapter_count > 0 || editedBook.hardware_count > 0}
                    title={editedBook.hardware_count ? "请先删除图鉴中的硬件" : editedBook.chapter_count ? "请先移走全部章节" : "删除空书"}
                    onClick={() => deleteItem(editedBook)}><Trash2 size={14} /> 删除书籍</button>
                )}
                <button type="button" className="btn" onClick={() => open(null)}>取消</button>
                <button type="submit" className="btn btn-primary">
                  {saving ? "保存中…" : editor.target ? "保存修改" : editor.kind === "book" ? "创建书籍" : "创建章节"}
                </button>
              </div>
            </fieldset>
          </form>
        </Modal>
      )}
    </div>
  );
}
