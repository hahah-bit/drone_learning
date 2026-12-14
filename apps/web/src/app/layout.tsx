import type { Metadata } from "next";
import Link from "next/link";
import { Compass, Search } from "lucide-react";
import "@drone/ui/styles.css";
import "./globals.css";
import { getSettings } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const settings = await getSettings();
  const siteName = settings?.site_name?.trim() || "无人机从 0 到 1";
  const description =
    settings?.site_description?.trim() ||
    "系统记录无人机从零搭建、仿真调试、问题排查与外部精选资源的中文实践教程。";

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
  const settings = await getSettings();
  const siteName = settings?.site_name?.trim() || "无人机从 0 到 1";

  return (
    <html lang="zh-CN">
      <body>
        <header className="site-header glass">
          <div className="site-header-inner">
            <Link href="/" className="site-brand">
              <span className="site-brand-icon" aria-hidden="true">
                <Compass size={18} />
              </span>
              <span>{siteName}</span>
            </Link>

            <nav className="site-nav" aria-label="主导航">
              <Link href="/tutorials" className="site-nav-link">
                教程
              </Link>
              <Link href="/issues" className="site-nav-link">
                问题
              </Link>
              <Link href="/resources" className="site-nav-link">
                资源
              </Link>
            </nav>

            <div className="site-header-actions">
              <form action="/search" method="get" className="header-search" role="search">
                <input
                  type="search"
                  name="q"
                  className="header-search-input"
                  placeholder="搜索教程、问题或资源"
                  aria-label="站内搜索"
                />
                <button type="submit" className="header-search-btn" aria-label="搜索">
                  <Search size={14} />
                </button>
              </form>

              <a href="/admin/" className="header-admin-link">
                管理端
              </a>
            </div>
          </div>
        </header>

        <main className="site-main">{children}</main>

        <footer className="site-footer">
          <div className="site-footer-inner">
            <span>{siteName}</span>
            <div className="footer-links">
              <Link href="/tutorials">教程</Link>
              <Link href="/issues">问题</Link>
              <Link href="/resources">资源</Link>
              <Link href="/search">搜索</Link>
              <a href="/admin/">管理端</a>
            </div>
          </div>
        </footer>
      </body>
    </html>
  );
}
