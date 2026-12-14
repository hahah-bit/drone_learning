export default function Loading() {
  return (
    <div className="container" aria-busy="true" aria-live="polite">
      <div style={{ maxWidth: 680 }}>
        <div className="skeleton-line" style={{ width: "36%", height: "28px", marginBottom: "20px" }} />
        <div className="skeleton-line" style={{ width: "84%" }} />
        <div className="skeleton-line" style={{ width: "68%" }} />
        <div className="skeleton-line" style={{ width: "52%", marginBottom: "0" }} />
      </div>
    </div>
  );
}
