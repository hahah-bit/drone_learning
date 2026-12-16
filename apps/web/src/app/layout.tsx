import type { Metadata } from "next";
import { Workspace } from "@/components/Workspace";
import "@drone/ui/styles.css";
import "./globals.css";
import { getSettings, getNavigation } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const settings = await getSettings();
  const siteName = settings?.site_name?.trim() || "无人机从 0 到 1";
  const description =
    settings?.site_description?.trim() ||
    "系统记录无人机从零搭建、仿真调试、问题排查与外部精选资源的中文实践教程。";

  return {
    icons: { icon: "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A//www.w3.org/2000/svg%22%20viewBox%3D%220%200%2032%2032%22%3E%3Crect%20width%3D%2232%22%20height%3D%2232%22%20rx%3D%2210%22%20fill%3D%22%23242529%22/%3E%3Cg%20stroke%3D%22%23f6f7f8%22%20stroke-width%3D%222%22%20fill%3D%22none%22%3E%3Cpath%20d%3D%22M10%2010L22%2022M22%2010L10%2022%22/%3E%3Ccircle%20cx%3D%2210%22%20cy%3D%2210%22%20r%3D%224%22/%3E%3Ccircle%20cx%3D%2222%22%20cy%3D%2210%22%20r%3D%224%22/%3E%3Ccircle%20cx%3D%2210%22%20cy%3D%2222%22%20r%3D%224%22/%3E%3Ccircle%20cx%3D%2222%22%20cy%3D%2222%22%20r%3D%224%22/%3E%3C/g%3E%3Ccircle%20fill%3D%22%23ddff41%22%20cx%3D%2216%22%20cy%3D%2216%22%20r%3D%223%22/%3E%3C/svg%3E" },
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
  const siteName = settings?.site_name?.trim() || "无人机从 0 到 1";
  const adminUrl = process.env.ADMIN_URL || (process.env.NODE_ENV === "development" ? "http://127.0.0.1:5173/admin/" : "/admin/");
  return (
    <html lang="zh-CN">
      <body>
        <Workspace name={siteName} chapters={navigation?.chapters ?? []} adminUrl={adminUrl}>
          {children}
        </Workspace>
      </body>
    </html>
  );
}
