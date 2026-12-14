export default function Loading() {
  return (
    <div className="container" aria-busy="true" aria-live="polite">
      <div className="card" style={{ padding: "28px 24px" }}>
        <div className="skeleton-line" style={{ width: "36%", height: "24px", marginBottom: "16px" }} />
        <div className="skeleton-line" style={{ width: "82%" }} />
        <div className="skeleton-line" style={{ width: "68%" }} />
        <div className="skeleton-line" style={{ width: "54%", marginBottom: "0" }} />
        <p className="muted small" style={{ marginTop: "18px", marginBottom: 0 }}>
          正在加载内容…
        </p>
      </div>
    </div>
  );
}
