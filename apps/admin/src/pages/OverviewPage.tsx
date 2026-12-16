import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, ChartNoAxesColumn, ChartSpline, Grid2x2, Plus, RefreshCw } from "lucide-react";
import { api } from "@drone/api-client";
import { BOARD_STATUSES } from "@drone/ui";
import { LoadingState, ErrorState, EmptyState, StatusBadge } from "../components";
import {
  collectorHealthLabel, collectorHealthTone, docStatusLabel, docStatusTone, formatDateTime, getErrorMessage,
} from "../lib/utils";

interface Overview {
  activity_start: string;
  daily_revisions: number[];
  document_totals: Record<string, number>;
  task_counts: Record<string, number>;
  recent_documents: { id: string; title: string; status: string; updated_at: string; has_unpublished_changes: boolean }[];
  collectors: { id: string; adapter: string; enabled: boolean; health: string; last_success_at?: string;
    last_error_message?: string; last_error_code?: string }[];
}

const plots = [
  { label: "点阵图", icon: Grid2x2 },
  { label: "折线图", icon: ChartSpline },
  { label: "柱状图", icon: ChartNoAxesColumn },
];

function Activity({ data, days }: { data: Overview; days: number }) {
  const [plot, setPlot] = useState(0);
  const [highlight, setHighlight] = useState<number | null>(null);
  const series = data.daily_revisions.slice(-days);
  const first = new Date(data.activity_start + "T00:00:00Z");
  const dates = series.map((_, i) => {
    const day = new Date(first);
    day.setUTCDate(day.getUTCDate() + data.daily_revisions.length - days + i);
    return (day.getUTCMonth()+1) + "/" + day.getUTCDate();
  });
  const max = Math.max(1, ...series);
  const selected = highlight !== null && highlight < days ? highlight : days-1;
  const points = series.map((n, i) => ((i+.5) / days * 1000) + "," + (190-n/max*168)).join(" ");
  return (
    <section className="panel analytics">
      <div className="analytics-head">
        <h2>内容动态</h2>
        <div className="chart-controls">
          {plots.map(({label, icon: Icon}, i) => <button key={label} aria-label={label} title={label}
            onClick={() => setPlot(i)} aria-pressed={i === plot}><Icon size={15} /></button>)}
        </div>
      </div>
      <div className="analytics-main">
        <div className="totals">
          <strong>{Object.values(data.document_totals).reduce((sum, n) => sum+n, 0)}</strong>
          <span>篇文档</span>
          <dl>
            {["published", "draft", "offline"].map(status => (
              <div key={status}><dt>{docStatusLabel(status)}</dt><dd>{data.document_totals[status] || 0}</dd></div>
            ))}
          </dl>
        </div>
        <div>
          <div className="chart-caption">每日保存快照 <b>{dates[selected]} · {series[selected]} 次</b></div>
          <div className="activity-plot" key={days + "-" + plot} onMouseLeave={() => setHighlight(null)}>
            {plot === 1 && <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
              <polyline fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke" points={points} />
            </svg>}
            {series.map((value, i) => (
              <button key={dates[i]} className={selected === i ? "selected" : ""} onFocus={() => setHighlight(i)}
                onMouseEnter={() => setHighlight(i)} onClick={() => setHighlight(i)}
                aria-label={dates[i] + " 保存 " + value + " 次"}>
                {plot === 0 && <span className="dot-column">
                  {Array.from({ length: 14 }, (_, j) => <i className={j < Math.ceil(14*value/max) ? "filled" : ""} key={j} />)}
                </span>}
                {plot === 1 && <i className="point" style={{ bottom: (5 + value/max*84) + "%" }} />}
                {plot === 2 && <i className="bar" style={{ height: (value/max*84) + "%" }} />}
                {(i % (days/7) === 0) && <small>{dates[i]}</small>}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="task-strip">
        {BOARD_STATUSES.map(({value, label}) => <span key={value}>{label} <b>{data.task_counts[value]}</b></span>)}
        {data.task_counts.overdue > 0 && <b className="text-danger">逾期 {data.task_counts.overdue}</b>}
        <Link to="/boards" className="btn btn-primary btn-sm">进入看板 <ArrowUpRight size={14} /></Link>
      </div>
    </section>
  );
}

export function OverviewPage() {
  const [days, setDays] = useState(28);
  const query = useQuery({
    queryKey: ["admin", "overview"],
    queryFn: () => api<Overview>("/api/v1/admin/overview"),
    staleTime: 0,
  });
  const data = query.data;
  if (query.isError) return <ErrorState message={getErrorMessage(query.error, "加载失败")} onRetry={() => query.refetch()} />;
  if (!data) return <LoadingState />;
  return <div className="overview">
    <div className="page-header">
      <h1 className="page-title">工作台概览</h1>
      <div className="page-actions">
        <div className="chart-controls">
          {[7, 14, 28].map(n => <button key={n} aria-pressed={days === n} onClick={() => setDays(n)}>{n} 天</button>)}
        </div>
        <button className="btn" aria-label="刷新概览" onClick={() => query.refetch()} disabled={query.isFetching}><RefreshCw size={14} /></button>
        <Link to="/content?new=1" className="btn btn-primary"><Plus size={15} />新建文档</Link>
      </div>
    </div>
    <Activity data={data} days={days} />
    <div className="overview-lists">
      <div className="panel">
        <div className="analytics-head"><h2>近期修改</h2><Link to="/content">全部内容 <ArrowUpRight size={14} /></Link></div>
        {!data.recent_documents.length && <EmptyState title="暂无文档" description="点击新建文档开始编写" />}
        {data.recent_documents.map(doc => <Link key={doc.id} to={"/content/" + doc.id} className="overview-item">
          <div><strong>{doc.title}</strong><small>{formatDateTime(doc.updated_at)}</small></div>
          <StatusBadge tone={docStatusTone(doc.status)}>{doc.status === "published" && doc.has_unpublished_changes ? "有待发布改动" : docStatusLabel(doc.status)}</StatusBadge>
        </Link>)}
      </div>
      <div className="panel">
        <div className="analytics-head"><h2>资源采集</h2><Link to="/collectors">采集管理 <ArrowUpRight size={14} /></Link></div>
        {!data.collectors.length && <p className="muted">暂无采集来源</p>}
        {data.collectors.map(c => <div key={c.id} className="overview-item">
          <div><strong>{c.adapter}</strong><small>{c.last_success_at ? formatDateTime(c.last_success_at) : "暂无采集记录"}</small>
            {(c.last_error_message || c.last_error_code) && <small className="text-danger">{c.last_error_message || c.last_error_code}</small>}
          </div>
          <StatusBadge tone={c.enabled ? collectorHealthTone(c.health) : "neutral"}>{c.enabled ? collectorHealthLabel(c.health) : "已停用"}</StatusBadge>
        </div>)}
      </div>
    </div>
  </div>;
}
