import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, BookOpen } from "lucide-react";
import { docTypeLabel } from "@drone/ui";
import { countChapterDocs, docHref, getNavigation, type NavChapter } from "@/lib/api";

export const metadata: Metadata = {
  title: "教程目录",
  description: "按学习章节整理的无人机从 0 到 1 最终流程教程目录。",
};

function ChapterTreeSection({ chapter, depth = 0 }: { chapter: NavChapter; depth?: number }) {
  const workflowDocs = (chapter.documents ?? []).filter(
    (doc) => !doc.type || doc.type === "workflow",
  );
  const visibleChildren = (chapter.children ?? []).filter(
    (child) => countChapterDocs(child, "workflow") > 0,
  );

  if (workflowDocs.length === 0 && visibleChildren.length === 0) {
    return null;
  }

  const totalCount = countChapterDocs(chapter, "workflow");

  if (depth === 0) {
    return (
      <section className="card chapter-group">
        <div className="chapter-heading">
          <span>{chapter.title}</span>
          <span className="tag-muted">{totalCount} 篇流程</span>
        </div>

        {workflowDocs.length > 0 ? (
          <ul className="chapter-doc-list">
            {workflowDocs.map((doc) => (
              <li key={doc.slug} className="chapter-doc-item">
                <Link href={docHref({ slug: doc.slug, type: "workflow" })}>
                  <span>{doc.title}</span>
                  <span className="meta-inline muted small">
                    <span>{docTypeLabel(doc.type || "workflow")}</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}

        {visibleChildren.length > 0 ? (
          <div className="chapter-children">
            {visibleChildren.map((child) => (
              <ChapterTreeSection key={child.id} chapter={child} depth={depth + 1} />
            ))}
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <div>
      <h3 className="chapter-sub-heading">{chapter.title}</h3>
      {workflowDocs.length > 0 ? (
        <ul className="chapter-doc-list">
          {workflowDocs.map((doc) => (
            <li key={doc.slug} className="chapter-doc-item">
              <Link href={docHref({ slug: doc.slug, type: "workflow" })}>
                <span>{doc.title}</span>
                <span className="meta-inline muted small">
                  <span>{docTypeLabel(doc.type || "workflow")}</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {visibleChildren.length > 0 ? (
        <div className="chapter-children">
          {visibleChildren.map((child) => (
            <ChapterTreeSection key={child.id} chapter={child} depth={depth + 1} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default async function TutorialsPage() {
  const navigation = await getNavigation();
  const chapters = (navigation?.chapters ?? []).filter(
    (ch) => countChapterDocs(ch, "workflow") > 0,
  );

  return (
    <div className="container">
      <header className="page-header">
        <h1 className="page-title">教程目录</h1>
        <p className="page-subtitle">
          {navigation?.course?.description?.trim() ||
            "按章节顺序排列的「最终流程」教程。阅读文章时可通过关联链接查看对应的详细过程与问题排查记录。"}
        </p>
      </header>

      {chapters.length === 0 ? (
        <div className="card empty-state">
          <div
            className="entry-card-icon"
            style={{ margin: "0 auto 14px" }}
            aria-hidden="true"
          >
            <BookOpen size={20} />
          </div>
          <h2 className="empty-state-title">暂无已发布的教程章节</h2>
          <p className="empty-state-desc">
            目前还没有公开可见的最终流程教程，或后端服务暂未就绪。你可以稍后刷新，或先浏览问题记录与外部资源。
          </p>
          <div className="hero-actions" style={{ justifyContent: "center" }}>
            <Link href="/issues" className="btn">
              查看问题列表
            </Link>
            <Link href="/resources" className="btn">
              浏览外部资源
            </Link>
          </div>
        </div>
      ) : (
        <div>
          {chapters.map((chapter) => (
            <ChapterTreeSection key={chapter.id} chapter={chapter} />
          ))}
        </div>
      )}
    </div>
  );
}
