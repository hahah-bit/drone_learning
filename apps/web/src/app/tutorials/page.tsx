import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, ChevronRight, CircleDot, Clock3, NotepadText } from "lucide-react";
import { bookDocs, bookHref, chapterDocs, chapterPath, docHref, getHardware, getNavigation, shelfHref, type Book, type NavChapter, type NavDocumentItem } from "@/lib/api";
import { BookCover } from "@/components/BookCover";
import { HardwareShelf } from "./HardwareShelf";


type SearchParams = Record<string, string | string[] | undefined>;

function first(value?: string | string[]) {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function LessonCard({ doc }: { doc: NavDocumentItem }) {
  const Icon = doc.type === "process" ? NotepadText : BookOpen;
  return (
    <Link href={docHref(doc)} className="lesson-card">
      {doc.cover_asset_id && <img src={"/api/v1/public/assets/" + encodeURIComponent(doc.cover_asset_id)} alt="" />}
      <div className="lesson-info">
        <div className="lesson-meta">
          <span><Icon size={16} />{doc.type === "process" ? "实践笔记" : "图文教程"}</span>
          {doc.reading_minutes && <span><Clock3 size={14} />约 {doc.reading_minutes} 分钟</span>}
        </div>
        <h3>{doc.title}</h3>
        {doc.summary && <p>{doc.summary}</p>}
        <div className="lesson-tags">
          {doc.tags?.slice(0, 3).map(tag => <small key={tag}>{tag}</small>)}
          <ArrowUpRight size={17} />
        </div>
      </div>
    </Link>
  );
}

export async function generateMetadata({ searchParams }: { searchParams: Promise<SearchParams> }): Promise<Metadata> {
  const sp = await searchParams;
  const slug = first(sp.book);
  const book = slug && (await getNavigation())?.books.find(item => item.slug === slug);
  return book ? { title: book.name, description: book.description }
    : { title: first(sp.type) === "process" ? "实践笔记" : "教程目录" };
}

const types = [
  { type: "workflow", label: "教程", icon: BookOpen },
  { type: "process", label: "笔记", icon: NotepadText },
  { type: "issue", label: "问题", icon: CircleDot },
];

function Contents({ book, chapters, topic, type, prefix = "", selectedNumber }: {
  book: Book; chapters: NavChapter[]; topic: string; type?: string; prefix?: string; selectedNumber?: string;
}) {
  return chapters.map((chapter, index) => {
    const number = selectedNumber ?? prefix + (index + 1);
    if (!chapterDocs(chapter, type).length) return null;
    return <section className="book-section" key={chapter.id}>
      <h3><Link href={bookHref(book, chapter.id, topic)}>
        <span>{number}</span>{chapter.title}<ChevronRight size={15} />
      </Link></h3>
      {chapter.documents?.filter(doc => !type || doc.type === type).map(doc => {
        const { icon: Icon, label } = types.find(kind => kind.type === doc.type) ?? types[0];
        return <Link href={docHref(doc)} key={doc.slug} className="book-article">
          <div className="entry-meta">
            <Icon size={14} />{label}
            {doc.reading_minutes && <span>约 {doc.reading_minutes} 分钟</span>}
          </div>
          <strong>{doc.title}</strong>
          {doc.summary && <p>{doc.summary}</p>}
          <ArrowUpRight size={17} />
        </Link>;
      })}
      {chapter.children?.length ? <Contents book={book} chapters={chapter.children} prefix={number + "."}
        type={type} topic={topic} /> : null}
    </section>;
  });
}

function BookPage({ book, number, selected, topic, type }: {
  book: Book; number: number; selected: NavChapter[]; topic: string; type: string;
}) {
  const active = selected.at(-1);
  const chapters = active ? [active] : book.chapters;
  const docs = chapters.flatMap(ch => chapterDocs(ch));
  const filters = types.filter(kind => docs.some(doc => kind.type === doc.type));
  const selectedType = filters.find(kind => kind.type === type)?.type;
  const directory = bookHref(book, active?.id, topic);
  const selectedNumber = selected.map((ch, i) =>
    (i ? selected[i - 1].children ?? [] : book.chapters).indexOf(ch) + 1).join(".");
  const start = docs.find(doc => !selectedType || doc.type === selectedType);
  return <div className="container book-page">
    <nav className="book-path" aria-label="阅读位置">
      <Link href={shelfHref(topic)}><ArrowLeft size={15} />返回书架</Link>
      <Link href={bookHref(book, undefined, topic)}>{book.name}</Link>
      {selected.map(ch => <Link href={bookHref(book, ch.id, topic)} key={ch.id}>{ch.title}</Link>)}
    </nav>
    <div className="book-layout">
      <div className="book-summary">
        <BookCover number={number} book={book} />
        <div>
          <h1>{book.name}</h1>
          {book.description && <p>{book.description}</p>}
          {!!book.tags.length && <nav className="topics" aria-label="本书所属主题">
            {book.tags.map(tag => <Link href={shelfHref(tag)} key={tag} aria-current={tag === topic ? "page" : undefined}>{tag}</Link>)}
          </nav>}
          {start && <Link href={docHref(start)} className="btn btn-primary">
            {active ? "阅读本章" : "开始阅读"} <ArrowRight size={15} color="var(--lime)" />
          </Link>}
        </div>
      </div>
      <div className="book-contents">
        <header>
          <h2>{active ? "本章内容" : "全书目录"}</h2>
          {active && <Link href={bookHref(book, undefined, topic)}>全部章节</Link>}
          {filters.length > 1 && <nav className="filter-tabs" aria-label="书内内容类型">
            {[{ type: "", label: "全部" }, ...filters].map(kind => (
              <Link key={kind.type} className="filter-tab" aria-current={(selectedType || "") === kind.type ? "page" : undefined}
                href={kind.type ? directory + "&type=" + kind.type : directory} scroll={false}>{kind.label}</Link>
            ))}
          </nav>}
        </header>
        <Contents book={book} chapters={chapters} topic={topic} type={selectedType} selectedNumber={selectedNumber || undefined} />
      </div>
    </div>
  </div>;
}

export default async function TutorialsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const [sp, navigation] = await Promise.all([searchParams, getNavigation()]);
  if (!navigation) return <p className="empty-line">暂时无法读取书架，请稍后重试。</p>;
  const { books } = navigation;
  const slug = first(sp.book);
  const id = first(sp.chapter);
  const topic = first(sp.topic);
  if (slug || id) {
    const book = books.find(item => slug ? item.slug === slug : chapterPath(item.chapters, id).length);
    const selected = book && id ? chapterPath(book.chapters, id) : [];
    if (!book || (id && !selected.length)) {
      return <p className="empty-line">此书或章节暂未开放。 <Link href="/">返回书架</Link></p>;
    }
    if (book.template === "hardware") {
      const catalog = await getHardware(book.id);
      if (!catalog?.items.length) return <p className="empty-line">暂时无法读取图鉴。 <Link href="/">返回书架</Link></p>;
      const available = new Set(books.flatMap(b => bookDocs(b).map(docHref)));
      function visible({ url }: { url: string }) {
        const path = url.split(/[?#]/)[0];
        return !/^\/(issues|tutorials|process)\/[^/]+$/.test(path) || available.has(path);
      }
      const items = catalog.items.map(item => ({
        ...item, links: item.links.filter(visible),
        parts: item.parts.map(part => ({ ...part, links: part.links.filter(visible) })),
      }));
      return <HardwareShelf key={book.id + ":" + first(sp.hardware)} name={book.name} items={items}
        back={shelfHref(book.tags.includes(topic) ? topic : "")} initial={first(sp.hardware)} />;
    }
    return <BookPage book={book} selected={selected} topic={book.tags.includes(topic) ? topic : ""}
      type={first(sp.type)} number={books.indexOf(book) + 1} />;
  }
  const notes = first(sp.type) === "process";
  const groups = books.map(book => ({ book, docs: bookDocs(book, notes ? "process" : "workflow") }))
    .filter(group => group.docs.length > 0);
  return <div className="container library">
    <header className="page-header">
      <h1 className="page-title">{notes ? "实践笔记" : "教程目录"}</h1>
      <Link href="/" className="btn"><ArrowLeft size={14} />返回书架</Link>
    </header>
    {!groups.length && <p className="empty-line">{notes ? "暂无已发布的实践笔记。" : "暂无已发布的教程。"}</p>}
    {groups.map(({ book, docs }) => (
      <section className="lesson-group" key={book.id}>
        <header className="lesson-heading">
          <h2>{book.name}</h2>
          <Link href={bookHref(book)}>查看全书 <ArrowUpRight size={14} /></Link>
        </header>
        <div className="lesson-grid">
          {docs.map(doc => <LessonCard key={doc.slug} doc={doc} />)}
        </div>
      </section>
    ))}
  </div>;
}
