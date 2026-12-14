import Link from "next/link";

export default function NotFound() {
  return (
    <div className="container">
      <section className="home-hero">
        <p className="muted small" style={{ margin: "0 0 8px" }}>
          404
        </p>
        <h1 className="page-title">页面不存在</h1>
        <p className="page-subtitle" style={{ marginBottom: "24px" }}>
          该文档可能尚未发布或地址有误，你可以回到首页或浏览已发布的教程与资源。
        </p>
        <div className="home-actions">
          <Link href="/" className="btn btn-primary">
            返回首页
          </Link>
          <div className="text-link-group">
            <Link href="/tutorials" className="text-link">
              教程目录
            </Link>
            <Link href="/issues" className="text-link">
              问题记录
            </Link>
            <Link href="/resources" className="text-link">
              外部资源
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
