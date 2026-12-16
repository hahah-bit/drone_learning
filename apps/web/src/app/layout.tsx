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
    icons: { icon: "data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 32 32%22%3E%3Crect width=%2232%22 height=%2232%22 rx=%229%22 fill=%22%2326292d%22/%3E%3Cpath stroke=%22white%22 stroke-width=%222.5%22 d=%22M8 7v18m6-18v18%22/%3E%3Cpath stroke=%22%23d4fb55%22 stroke-width=%223%22 d=%22M19 7l5 18%22/%3E%3C/svg%3E" },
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
