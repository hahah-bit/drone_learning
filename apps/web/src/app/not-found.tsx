import Link from "next/link";

export default function NotFound() {
  return (
    <div className="container">
      <div className="card empty-state">
        <p className="tag" style={{ marginBottom: "12px" }}>
          404
        </p>
        <h1 className="empty-state-title">未找到该页面或内容</h1>
        <p className="empty-state-desc">
          该文档可能尚未发布、已下架，或访问的地址不存在。你可以返回首页或浏览已发布的教程与资源。
        </p>
        <div className="hero-actions" style={{ justifyContent: "center" }}>
          <Link href="/" className="btn btn-primary">
            返回首页
          </Link>
          <Link href="/tutorials" className="btn">
            浏览教程目录
          </Link>
          <Link href="/issues" className="btn">
            查看问题列表
          </Link>
          <Link href="/resources" className="btn">
            探索外部资源
          </Link>
        </div>
      </div>
    </div>
  );
}
