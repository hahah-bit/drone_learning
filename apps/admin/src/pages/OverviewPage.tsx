import React from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  FileText,
  FolderTree,
  Image,
  Kanban,
  Radar,
  Globe,
  RefreshCw,
  ArrowRight,
  TriangleAlert,
} from "lucide-react";
import { api } from "@drone/api-client";
import { BOARD_STATUSES, docTypeLabel } from "@drone/ui";
import {
  PageHeader,
  LoadingState,
  ErrorState,
  EmptyState,
  StatusBadge,
} from "../components";
import {
  collectorHealthLabel,
  collectorHealthTone,
  docStatusLabel,
  docStatusTone,
  formatDateTime,
  getErrorMessage,
} from "../lib/utils";

export function OverviewPage() {
  const overviewQuery = useQuery<any>({
    queryKey: ["admin", "overview"],
    queryFn: () => api("/api/v1/admin/overview"),
  });

  const data = overviewQuery.data;
  const taskCounts: Record<string, number> =
    data?.task_counts ?? data?.tasks_by_status ?? data?.tasks ?? {};
  const overdueCount: number = typeof taskCounts.overdue === "number" ? taskCounts.overdue : 0;
  const recentDocs: any[] = Array.isArray(data?.recent_documents)
    ? data.recent_documents
    : Array.isArray(data?.documents)
      ? data.documents
      : [];
  const collectors: any[] = Array.isArray(data?.collectors)
    ? data.collectors
    : Array.isArray(data?.collector_health)
      ? data.collector_health
      : [];

  return (
    <div>
      <PageHeader
        title="工作台概览"
        subtitle="查看项目任务进度、近期修改文档及外部资源采集健康状态"
        actions={
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => overviewQuery.refetch()}
            disabled={overviewQuery.isFetching}
          >
            <RefreshCw size={14} />
            {overviewQuery.isFetching ? "刷新中..." : "刷新"}
          </button>
        }
      />

      {/* 快捷入口 */}
      <div className="panel" style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10 }}>快捷入口</div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Link to="/content" className="btn btn-primary btn-sm">
            <FileText size={14} /> 内容管理 / 新建文档
          </Link>
          <Link to="/boards" className="btn btn-sm">
            <Kanban size={14} /> 项目看板
          </Link>
          <Link to="/media" className="btn btn-sm">
            <Image size={14} /> 媒体上传
          </Link>
          <Link to="/chapters" className="btn btn-sm">
            <FolderTree size={14} /> 章节目录
          </Link>
          <Link to="/resources" className="btn btn-sm">
            <Globe size={14} /> 资源管理
          </Link>
          <Link to="/collectors" className="btn btn-sm">
            <Radar size={14} /> 采集管理
          </Link>
        </div>
      </div>

      {overviewQuery.isLoading ? (
        <div className="panel">
          <LoadingState text="正在加载概览数据..." />
        </div>
      ) : overviewQuery.isError ? (
        <div className="panel">
          <ErrorState
            message={getErrorMessage(overviewQuery.error, "加载概览数据失败")}
            onRetry={() => overviewQuery.refetch()}
          />
        </div>
      ) : (
        <>
          {/* 任务状态计数 */}
          <div style={{ marginBottom: 16 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: 10,
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              <h2 style={{ margin: 0, fontSize: 16 }}>任务状态统计</h2>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                {overdueCount > 0 && (
                  <StatusBadge tone="danger">
                    <TriangleAlert size={12} /> 逾期 {overdueCount} 项
                  </StatusBadge>
                )}
                <Link to="/boards" className="small" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  进入看板 <ArrowRight size={13} />
                </Link>
              </div>
            </div>
            <div className="grid-5">
              {BOARD_STATUSES.map((st) => (
                <div className="stat-card" key={st.value}>
                  <div className="stat-label">{st.label}</div>
                  <div className="stat-value">{Number(taskCounts[st.value] ?? 0)}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid-2">
            {/* 近期文档 */}
            <div className="panel">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: 12,
                }}
              >
                <h2 style={{ margin: 0, fontSize: 16 }}>近期修改文档</h2>
                <Link to="/content" className="small">
                  全部内容
                </Link>
              </div>
              {recentDocs.length === 0 ? (
                <EmptyState title="暂无文档" description="前往内容管理创建第一篇无人机教程" />
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {recentDocs.map((doc: any) => (
                    <div
                      key={doc.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        paddingBottom: 10,
                        borderBottom: "1px solid var(--border)",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <Link
                          to={`/content/${doc.id}`}
                          style={{
                            fontWeight: 600,
                            display: "block",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {doc.title || "(无标题)"}
                        </Link>
                        <div className="small muted" style={{ marginTop: 3 }}>
                          {docTypeLabel(doc.type)} · 更新于 {formatDateTime(doc.updated_at)}
                        </div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                        <StatusBadge tone={docStatusTone(doc.status)}>
                          {docStatusLabel(doc.status)}
                        </StatusBadge>
                        {doc.has_unpublished_changes && (
                          <StatusBadge tone="accent">未发布改动</StatusBadge>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 采集健康 */}
            <div className="panel">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: 12,
                }}
              >
                <h2 style={{ margin: 0, fontSize: 16 }}>采集来源健康</h2>
                <Link to="/collectors" className="small">
                  管理采集
                </Link>
              </div>
              {collectors.length === 0 ? (
                <EmptyState title="暂无采集来源" description="尚未配置外部资源采集器" />
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {collectors.map((c: any) => (
                    <div
                      key={c.id || c.adapter}
                      style={{
                        paddingBottom: 10,
                        borderBottom: "1px solid var(--border)",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <strong style={{ fontSize: 14 }}>{c.adapter}</strong>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <StatusBadge tone={c.enabled ? "accent" : "neutral"}>
                            {c.enabled ? "已启用" : "已停用"}
                          </StatusBadge>
                          <StatusBadge tone={collectorHealthTone(c.health)}>
                            {collectorHealthLabel(c.health)}
                          </StatusBadge>
                        </div>
                      </div>
                      <div className="small muted" style={{ marginTop: 4 }}>
                        最后成功：{formatDateTime(c.last_success_at)}
                      </div>
                      {(c.last_error_code || c.last_error_message) && (
                        <div className="small text-danger" style={{ marginTop: 3 }}>
                          最近错误：{c.last_error_code ? `[${c.last_error_code}] ` : ""}
                          {c.last_error_message || ""}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
