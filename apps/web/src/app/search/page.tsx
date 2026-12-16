import type { Metadata } from "next";
import Link from "next/link";
import { bookHref, docHref, docTypeLabel, formatDate, getNavigation, issueStatusMeta, search, type NavChapter } from "@/lib/api";
import { ResourceCard } from "@/components/ResourceCard";

export const metadata: Metadata = {
  title: "站内搜索",
  description: "搜索站内已发布的书籍、教程、笔记、问题与外部资源。",
};

type SearchParamsRecord = Record<string, string | string[] | undefined>;

function firstParam(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return val[0] ?? "";
  return val ?? "";
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<SearchParamsRecord>;
}) {
  const sp = await searchParams;
  const q = firstParam(sp.q).trim();
  const [result, nav] = q ? await Promise.all([search(q), getNavigation()]) : [null, null];
  const keyword = q.toLowerCase();
  function chapterMatches(ch: NavChapter): boolean {
    return ch.title.toLowerCase().includes(keyword) || !!ch.children?.some(chapterMatches);
  }
  const books = nav?.books.filter(book =>
    [book.name, book.description, ...book.tags].some(field => field.toLowerCase().includes(keyword))
    || book.chapters.some(chapterMatches)) ?? [];
  const documents = result?.documents ?? [];
  const resources = result?.resources ?? [];
  const hasAny = books.length > 0 || documents.length > 0 || resources.length > 0;

  return (
    <div className="container">
      <header className="page-header">
        <h1 className="page-title">站内搜索</h1>
        <p className="page-subtitle">
          按书名、主题或关键词查找书籍、章节、文章与资源。
        </p>
      </header>

      <div className="toolbar">
        <form action="/search" method="get" className="filter-form" style={{ flex: 1 }}>
          <input
            type="search"
            name="q"
            defaultValue={q}
            className="filter-input"
            style={{ width: "320px" }}
            placeholder="输入书名、主题或关键词"
            aria-label="搜索关键词"
          />
          <button type="submit" className="btn btn-primary">
            搜索
          </button>
          {q ? (
            <Link href="/search" className="filter-reset">
              清空
            </Link>
          ) : null}
        </form>
      </div>

      {!q ? (
        <p className="empty-line">输入关键词开始搜索。</p>
      ) : !hasAny ? (
        <p className="empty-line">
          未找到与「{q}」相关的内容，可尝试更换关键词或浏览{" "}
          <Link href="/tutorials">教程目录</Link> 与 <Link href="/resources">外部资源</Link>。
        </p>
      ) : (
        <>
          <p className="result-count">
            「{q}」共找到 {books.length} 本书、{documents.length} 篇文档、{resources.length} 条资源
          </p>

          {!!books.length && <section className="section">
            <div className="section-head"><h2 className="section-title">书籍（{books.length}）</h2></div>
            <ul className="row-list">
              {books.map(book => <li className="row-item" key={book.id}>
                <Link href={bookHref(book)} className="row-title">{book.name}</Link>
                <p className="row-summary">{book.tags.join(" · ")}</p>
              </li>)}
            </ul>
          </section>}
          <section className="section" style={{ marginTop: "28px" }}>
            <div className="section-head">
              <h2 className="section-title">文档（{documents.length}）</h2>
            </div>

            {documents.length === 0 ? (
              <p className="empty-line">没有匹配的站内文档。</p>
            ) : (
              <ul className="row-list">
                {documents.map((doc) => {
                  const dateStr = formatDate(doc.updated_at || doc.published_at);
                  const tags = Array.isArray(doc.tags) ? doc.tags : [];
                  const issueSt = doc.type === "issue" ? issueStatusMeta(doc.issue_status) : null;
                  return (
                    <li key={doc.slug} className="row-item">
                      <div className="row-title-wrap">
                        <span className="pill-label">
                          {docTypeLabel(doc.type || "workflow")}
                        </span>
                        {issueSt ? (
                          <span className={`badge badge-${issueSt.tone}`}>
                            {issueSt.label}
                          </span>
                        ) : null}
                        <Link href={docHref(doc)} className="row-title">
                          {doc.title || doc.slug}
                        </Link>
                      </div>
                      {doc.summary ? <p className="row-summary">{doc.summary}</p> : null}
                      <div className="row-meta">
                        {dateStr ? <span>{dateStr}</span> : null}
                        {tags.length > 0 ? (
                          <div className="meta-tags">
                            {tags.slice(0, 5).map((tag) => (
                              <span key={tag} className="meta-tag">
                                #{tag}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="section">
            <div className="section-head">
              <h2 className="section-title">外部资源（{resources.length}）</h2>
            </div>

            {resources.length === 0 ? (
              <p className="empty-line">没有匹配的外部资源。</p>
            ) : (
              <div className="row-list">
                {resources.map((res) => (
                  <ResourceCard key={res.id} resource={res} />
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
