import type { Metadata } from "next";
import { ArticleView, buildArticleMetadata } from "@/components/ArticleView";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  return buildArticleMetadata(slug, "详细过程");
}

export default async function ProcessArticlePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return (
    <ArticleView
      slug={slug}
      sectionHref="/tutorials?type=process"
      sectionLabel="实践笔记"
    />
  );
}
