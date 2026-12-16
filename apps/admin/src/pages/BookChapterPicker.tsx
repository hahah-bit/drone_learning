import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "@drone/api-client";

export interface Book {
  id: string;
  slug: string;
  name: string;
  tags: string[];
  description: string;
  visible: boolean;
  sort_order: number;
  version: number;
  chapter_count: number;
  template: "standard" | "hardware";
  hardware_count: number;
}

export interface Chapter {
  id: string;
  course_id: string;
  title: string;
  parent_id: string | null;
  visible: boolean;
  sort_order: number;
  updated_at: string;
}

// Only the shelf can create template books. Document and chapter pickers use the standard books.
export function useLibrary({ includeTemplates = false } = {}) {
  const books = useQuery({
    queryKey: ["admin", "books"],
    queryFn: () => api<{ items: Book[] }>("/api/v1/admin/books"),
    refetchOnWindowFocus: true,
  });
  const chapters = useQuery({
    queryKey: ["admin", "chapters"],
    queryFn: () => api<{ items: Chapter[] }>("/api/v1/admin/chapters"),
    refetchOnWindowFocus: true,
  });
  const all = books.data?.items ?? [];
  return {
    books: includeTemplates ? all : all.filter(book => book.template !== "hardware"),
    chapters: chapters.data?.items ?? [],
    loading: books.isPending || chapters.isPending,
    error: books.error || chapters.error,
    retry: () => Promise.all([books.refetch(), chapters.refetch()]),
  };
}

/** Use only public revisions when an editor selects a page for readers. */
export function usePublishedPages() {
  return useQuery({
    queryKey: ["admin", "homepage-options"],
    queryFn: async () => {
      type Page = { title: string; slug: string; type: "workflow" | "process" | "issue" };
      type Section = { documents: Page[]; children: Section[] };
      const nav = await api<{ courses: { chapters: Section[] }[] }>("/api/v1/public/navigation");
      function collect(section: Section): Page[] {
        return section.documents.concat(section.children.flatMap(collect));
      }
      return nav.courses.flatMap(book => book.chapters.flatMap(collect));
    },
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

interface ChapterEntry extends Chapter {
  ancestors: string[];
  path: string;
  hiddenParent: boolean;
}

export function bookTree(chapters: Chapter[], bookId: string): ChapterEntry[] {
  // Keep the server's sibling order and disambiguate duplicate names by their full path.
  const children = new Map<string | null, Chapter[]>();
  for (const node of chapters) {
    if (node.course_id !== bookId) continue;
    const siblings = children.get(node.parent_id) ?? [];
    siblings.push(node);
    children.set(node.parent_id, siblings);
  }
  const rows: ChapterEntry[] = [];
  function visit(parent: ChapterEntry | null) {
    for (const child of children.get(parent?.id ?? null) ?? []) {
      const row = {
        ...child,
        ancestors: parent ? [...parent.ancestors, parent.id] : [],
        path: parent ? parent.path + " / " + child.title : child.title,
        hiddenParent: !!parent && (parent.hiddenParent || !parent.visible),
      };
      rows.push(row);
      visit(row);
    }
  }
  visit(null);
  return rows;
}

export function BookChapterPicker({
  id, value, onChange, initialBook = "", disabled = false,
}: {
  id: string;
  value: string;
  onChange: (chapterId: string) => void;
  initialBook?: string;
  disabled?: boolean;
}) {
  const { books, chapters, loading, error, retry } = useLibrary();
  const [selection, setSelection] = useState(initialBook);
  const selected = chapters.find(c => c.id === value);
  const bookId = selected?.course_id ?? selection;
  const tree = bookTree(chapters, bookId);

  if (error) {
    return <button className="btn" type="button" onClick={() => void retry()}>书架加载失败，点击重试</button>;
  }
  return (
    <>
      <div className="form-group">
        <label className="form-label" htmlFor={id + "-book"}>所属书籍</label>
        <select className="input" id={id + "-book"} disabled={disabled || loading} value={bookId}
          onChange={event => {
            setSelection(event.target.value);
            if (value) onChange("");
          }}>
          <option value="">{loading ? "读取中…" : "暂不指定"}</option>
          {books.map(book => (
            <option key={book.id} value={book.id}>{book.name}{!book.visible && "（已隐藏）"}</option>
          ))}
        </select>
        {!loading && !books.length && <Link to="/chapters" className="form-hint" target="_blank">前往书架新建书籍 ↗</Link>}
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor={id + "-chapter"}>所属章节（发布前必填）</label>
        <select className="input" id={id + "-chapter"} value={value} disabled={disabled || loading || !bookId}
          onChange={event => {
            setSelection(bookId);
            onChange(event.target.value);
          }}>
          <option value="">{!bookId ? "请先选择书籍" : tree.length ? "请选择章节" : "本书暂无章节"}</option>
          {tree.map(ch => (
            <option key={ch.id} value={ch.id}>{ch.path}{(!ch.visible || ch.hiddenParent) && "（已隐藏）"}</option>
          ))}
        </select>
        {bookId && !loading && !tree.length && (
          <Link to={"/chapters?book=" + bookId} className="form-hint" target="_blank">为这本书添加章节 ↗</Link>
        )}
      </div>
    </>
  );
}
