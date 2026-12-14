import type { Metadata } from "next";
import { ArticleView, buildArticleMetadata } from "@/components/ArticleView";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  return buildArticleMetadata(slug, "教程目录");
}

export default async function TutorialArticlePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return (
    <ArticleView
      slug={slug}
      sectionHref="/tutorials"
      sectionLabel="教程目录"
    />
  );
}
