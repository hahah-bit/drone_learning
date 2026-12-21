import Link from "next/link";
import { ArrowUpRight, ChevronRight, CircleCheck, CircleDot, LayoutGrid, List } from "lucide-react";
import { FlightDeck } from "@/components/FlightDeck";
import { BookCover } from "@/components/BookCover";
import { PcbStudio } from "@/components/PcbStudio";
import {
  bookDocs, bookHref, docHref, formatDate, getDocument, getDocuments,
  getNavigation, getSettings, issueStatusMeta, shelfHref, getHardware,
} from "@/lib/api";

type SearchParams = { topic?: string | string[]; view?: string | string[]; hardware?: string };

export async function generateMetadata({ searchParams }: { searchParams: Promise<SearchParams> }) {
  return (await searchParams).view === "design" ? { title: "在线设计 · PCB" } : {};
}

export default async function HomePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  if (sp.view === "design") {
    const books = (await getNavigation())?.books.filter(b => b.template === "hardware") ?? [];
    const catalogs = await Promise.all(books.map(b => getHardware(b.id)));
    const templates = catalogs.flatMap(c => c?.items ?? []).filter(item => item.visual !== "quadcopter")
      .map(({id, name, specs, parts}) => ({id, name, specs, parts:parts.map(({name, icon, x, y})=>({name,icon,x,y}))}));
    return <PcbStudio templates={templates} initial={templates.find(t => t.id === sp.hardware)?.id ?? ""}/>;
  }
  const [nav, latest, issues, settings] = await Promise.all([
    getNavigation(), getDocuments({ page_size: 6 }),
    getDocuments({ type: "issue", page_size: 3 }), getSettings(),
  ]);
  const books = nav?.books ?? [];
  const topics = [...new Set(books.flatMap(book => book.tags))];
  const requestedTopic = Array.isArray(sp.topic) ? sp.topic[0] : sp.topic;
  const topic = requestedTopic && topics.includes(requestedTopic) ? requestedTopic : "";
  const list = sp.view === "list";
  const shelf = books.map((book, i) => ({ book, number: i + 1, docs: bookDocs(book) }))
    .filter(({ book }) => !topic || book.tags.includes(topic));
  const detailed = shelf.length <= 2;
  const shelfStyle = list ? "shelf-list" : detailed ? "shelf-featured" : "";
  const visible = new Set(shelf.flatMap(({ docs }) => docs.map(doc => doc.slug)));

  const lessons = shelf.flatMap(({ book, docs }) =>
    docs.filter(doc => doc.type === "workflow").map(doc => ({
      book: book.name, title: doc.title, href: docHref(doc), summary: doc.summary || "",
      minutes: doc.reading_minutes, slug: doc.slug, drone: /无人机|四旋翼|drone/i.test([book.name, ...book.tags].join(" ")),
    }))
  );
  const featured = lessons.findIndex(lesson => lesson.slug === settings?.featured_tutorial);
  if (featured > 0) lessons.unshift(...lessons.splice(featured, 1));
  const updates = settings?.show_updates === false ? [] :
    (latest?.items ?? []).filter(item => !topic || visible.has(item.slug))
      .map(item => ({ title: item.title, href: docHref(item) }));
  const pin = settings?.show_issues !== false && settings?.featured_issue
    && shelf.some(({ docs }) => docs.some(doc => doc.type === "issue" && doc.slug === settings.featured_issue))
    ? await getDocument(settings.featured_issue) : null;
  const relevant = (issues?.items ?? []).filter(item => !topic || visible.has(item.slug));
  const issueList = pin ? [pin, ...relevant.filter(item => item.slug !== pin.slug)].slice(0, 3) : relevant;

  return (
    <div className="bookshelf">
      <header className="shelf-heading">
        <div>
          <h1>{topic || "全部书籍"}<span>{shelf.length} 本</span></h1>
          {settings?.site_description && <p>{settings.site_description}</p>}
        </div>
        <div className="view-options" role="group" aria-label="书架布局">
          {([false, true] as const).map(asList => {
            const Icon = asList ? List : LayoutGrid;
            return <Link href={shelfHref(topic, asList)} key={String(asList)} aria-label={asList ? "列表视图" : "封面视图"}
              scroll={false} aria-current={asList === list ? "true" : undefined}><Icon size={17} /></Link>;
          })}
        </div>
      </header>
      {!!topics.length && <nav className="topics" aria-label="按主题选书">
        {["", ...topics].map(tag => <Link key={tag} href={shelfHref(tag, list)} scroll={false}
          aria-current={tag === topic ? "page" : undefined}>{tag || "全部主题"}</Link>)}
      </nav>}

      {!nav ? <p className="empty-line">暂时无法读取书架，请稍后重试。</p>
        : !shelf.length ? <p className="empty-line">书架上还没有已发布的书籍。</p>
        : <section className={"shelf " + shelfStyle} aria-label="书籍" key={"shelf-" + topic}>
          {shelf.map(({ book, number, docs }) => (
            <Link key={book.id} href={bookHref(book, undefined, topic)} className="volume" title={book.name}
              aria-label={`查看《${book.name}》${book.template === "hardware" ? "图鉴" : "目录"}`}>
              <BookCover number={number} book={book} />
              {(list || detailed) && <div className="volume-brief">
                <h2>{book.name}</h2>
                {book.description && <p>{book.description}</p>}
                {!list && shelf.length === 1 && book.chapters.length > 0 && <p className="first-chapter">第 1 章 · {book.chapters[0].title}</p>}
                <div className="meta-tags">{book.tags.map(tag => <span className="meta-tag" key={tag}>{tag}</span>)}</div>
              </div>}
              <div className="volume-stats">
                {book.template === "hardware" ? <span>互动图鉴 · {book.hardware_count} 款</span>
                  : <span>{book.chapters.length} 章 · {docs.length} 篇</span>}
                <ArrowUpRight size={16} />
              </div>
            </Link>
          ))}
        </section>}

      <FlightDeck key={"tour-" + topic} lessons={lessons} updates={updates}>
        {settings?.show_issues !== false && !!issueList?.length && <section className="paper-panel">
          <header><h2>近期问题</h2><Link href="/issues">查看全部 <ChevronRight size={14} /></Link></header>
          {issueList.map(doc => {
            const status = issueStatusMeta(doc.issue_status);
            const Icon = status.tone === "resolved" ? CircleCheck : CircleDot;
            return <Link className="issue-line" key={doc.slug} href={docHref(doc)}>
              <Icon size={17} className={"tone-" + status.tone} />
              <div><strong>{doc.title}</strong><div className="issue-detail">
                <span className={"badge badge-" + status.tone}>{status.label}</span>
                {formatDate(doc.updated_at)}
              </div></div>
            </Link>;
          })}
        </section>}
      </FlightDeck>
    </div>
  );
}
