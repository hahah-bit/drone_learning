import Link from "next/link";
import { ArrowUpRight, BookOpen, ChevronRight, CircleCheck, CircleDot } from "lucide-react";
import { FlightDeck } from "@/components/FlightDeck";
import {
  chapterDocs, docHref, formatDate, getDocument, getDocuments, getNavigation, getSettings, issueStatusMeta,
} from "@/lib/api";

export default async function HomePage() {
  const [nav, latest, issues, settings] = await Promise.all([
    getNavigation(), getDocuments({ page_size: 6 }), getDocuments({ type: "issue", page_size: 4 }), getSettings(),
  ]);
  const all = nav?.chapters?.flatMap(ch => chapterDocs(ch)) ?? [];
  const featured = all.find(doc => doc.type === "workflow" && doc.slug === settings?.featured_tutorial);
  const pin = settings?.featured_issue && all.some(doc => doc.type === "issue" && doc.slug === settings.featured_issue)
    ? await getDocument(settings.featured_issue) : null;
  const issueList = pin ? [pin, ...(issues?.items ?? []).filter(item => item.slug !== pin.slug)].slice(0,4) : issues?.items;
  const lessons = (nav?.chapters ?? []).flatMap(chapter => {
    const first = chapterDocs(chapter, "workflow")[0];
    return first ? [{ chapter: chapter.title, title: first.title, href: docHref(first),
      summary: first.summary || "", minutes: first.reading_minutes }] : [];
  });
  const updates = (latest?.items ?? []).map(item => ({ title: item.title, href: docHref(item) }));
  return (
    <FlightDeck name={settings?.site_name || "无人机从 0 到 1"} description={settings?.site_description || nav?.course?.description || ""}
      startHref={featured && docHref(featured)} lessons={lessons} updates={settings?.show_updates === false ? [] : updates}>
      <div className="home-panels">
        <section className="paper-panel reveal">
          <header><h2>学习路线</h2><Link href="/tutorials">全部教程 <ArrowUpRight size={14} /></Link></header>
          {lessons.length === 0 && <p className="empty-line">暂无已发布的教程。</p>}
          {lessons.map((lesson, index) => (
            <Link key={lesson.href} className="route-line" href={lesson.href}>
              <span className="route-index">{String(index+1).padStart(2, "0")}</span>
              <div><strong>{lesson.chapter}</strong><small>{lesson.title}</small></div>
              {lesson.minutes && <span className="duration"><BookOpen size={13} /> {lesson.minutes} 分钟</span>}
              <ChevronRight size={15} />
            </Link>
          ))}
        </section>
        {settings?.show_issues !== false && <section className="paper-panel reveal">
          <header><h2>近期问题</h2><Link href="/issues">查看全部 <ArrowUpRight size={14} /></Link></header>
          {!issues?.total && <p className="empty-line">暂无已发布的问题。</p>}
          {issueList?.map(doc => {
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
      </div>
    </FlightDeck>
  );
}
