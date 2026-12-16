import type { Metadata } from "next";
import { Workspace } from "@/components/Workspace";
import "@drone/ui/styles.css";
import "./globals.css";
import { getSettings, getNavigation } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const settings = await getSettings();
  const siteName = settings?.site_name?.trim() || "学习书架";
  const description =
    settings?.site_description?.trim() ||
    "按主题浏览书籍、教程与实践记录。";

  return {
    title: {
      default: siteName,
      template: `%s | ${siteName}`,
    },
    description,
  };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [settings, navigation] = await Promise.all([getSettings(), getNavigation()]);
  const siteName = settings?.site_name?.trim() || "学习书架";
  const adminUrl = process.env.ADMIN_URL || (process.env.NODE_ENV === "development" ? "http://127.0.0.1:5173/admin/" : "/admin/");
  return (
    <html lang="zh-CN">
      <body>
        <Workspace name={siteName} topics={[...new Set(navigation?.books.flatMap(book => book.tags))]} adminUrl={adminUrl}>
          {children}
        </Workspace>
      </body>
    </html>
  );
}
