import type { Metadata } from "next";
import { ArticleView, buildArticleMetadata } from "@/components/ArticleView";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  return buildArticleMetadata(slug, "问题与解决");
}

export default async function IssueArticlePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return (
    <ArticleView
      slug={slug}
      sectionHref="/issues"
      sectionLabel="问题与解决"
    />
  );
}
