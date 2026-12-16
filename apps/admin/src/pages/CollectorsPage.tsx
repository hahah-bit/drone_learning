import React, { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Play, Save, RefreshCw, Upload } from "lucide-react";
import { api, apiJson } from "@drone/api-client";
import {
  ExpandableField,
  PageHeader,
  AlertBanner,
  LoadingState,
  ErrorState,
  EmptyState,
  StatusBadge,
} from "../components";
import {
  collectorHealthLabel,
  collectorHealthTone,
  extractItems,
  formatDateTime,
  getErrorMessage,
  runStatusLabel,
  runStatusTone,
  safeUuid,
} from "../lib/utils";

interface CollectorDraft {
  enabled: boolean;
  configText: string;
  jsonError: string | null;
}

export function CollectorsPage() {
  const queryClient = useQueryClient();
  const htFileInputRef = useRef<HTMLInputElement | null>(null);

  const [drafts, setDrafts] = useState<Record<string, CollectorDraft>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [triggeringId, setTriggeringId] = useState<string | null>(null);
  const [importingHt, setImportingHt] = useState(false);
  const [banner, setBanner] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  const collectorsQuery = useQuery<any>({
    queryKey: ["admin", "collectors"],
    queryFn: () => api("/api/v1/admin/collectors"),
  });

  const runsQuery = useQuery<any>({
    queryKey: ["admin", "collection-runs"],
    queryFn: () => api("/api/v1/admin/collection-runs?page=1&page_size=30"),
  });

  const collectors = extractItems<any>(collectorsQuery.data);
  const runs = extractItems<any>(runsQuery.data);
  const collectorMap = new Map(collectors.map((c: any) => [c.id, c.adapter]));

  useEffect(() => {
    if (collectors.length === 0) return;
    setDrafts((prev) => {
      const next = { ...prev };
      for (const c of collectors) {
        if (!next[c.id]) {
          next[c.id] = {
            enabled: Boolean(c.enabled),
            configText: JSON.stringify(c.config ?? {}, null, 2),
            jsonError: null,
          };
        }
      }
      return next;
    });
  }, [collectors]);

  function updateConfigText(id: string, value: string) {
    let jsonError: string | null = null;
    try {
      const parsed = JSON.parse(value);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        jsonError = "配置必须是 JSON 对象 ({ ... })";
      }
    } catch (e: any) {
      jsonError = `JSON 语法错误：${e?.message || "无效格式"}`;
    }
    setDrafts((prev) => ({
      ...prev,
      [id]: {
        enabled: prev[id]?.enabled ?? true,
        configText: value,
        jsonError,
      },
    }));
  }

  function updateEnabled(id: string, enabled: boolean) {
    setDrafts((prev) => ({
      ...prev,
      [id]: {
        enabled,
        configText: prev[id]?.configText ?? "{}",
        jsonError: prev[id]?.jsonError ?? null,
      },
    }));
  }

  async function handleSaveCollector(collector: any) {
    const d = drafts[collector.id];
    if (!d) return;
    let parsedConfig: Record<string, any>;
    try {
      parsedConfig = JSON.parse(d.configText);
      if (parsedConfig === null || typeof parsedConfig !== "object" || Array.isArray(parsedConfig)) {
        setBanner({ kind: "error", text: `${collector.adapter} 配置必须是 JSON 对象` });
        return;
      }
    } catch (e: any) {
      setBanner({ kind: "error", text: `${collector.adapter} JSON 校验失败：${e?.message}` });
      return;
    }

    setSavingId(collector.id);
    setBanner(null);
    try {
      const updated = await apiJson<any>(`/api/v1/admin/collectors/${collector.id}`, "PATCH", {
        enabled: d.enabled,
        config: parsedConfig,
      });
      setDrafts((prev) => ({
        ...prev,
        [collector.id]: {
          enabled: Boolean(updated?.enabled ?? d.enabled),
          configText: JSON.stringify(updated?.config ?? parsedConfig, null, 2),
          jsonError: null,
        },
      }));
      await queryClient.invalidateQueries({ queryKey: ["admin", "collectors"] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "overview"] });
      setBanner({ kind: "success", text: `已保存 ${collector.adapter} 采集配置` });
    } catch (err) {
      setBanner({
        kind: "error",
        text: `保存 ${collector.adapter} 配置失败：${getErrorMessage(err)}`,
      });
    } finally {
      setSavingId(null);
    }
  }

  async function handleTriggerRun(collector: any) {
    if (triggeringId) return;
    setTriggeringId(collector.id);
    setBanner(null);
    try {
      const res = await apiJson<any>(
        `/api/v1/admin/collectors/${collector.id}/runs`,
        "POST",
        undefined,
        { "Idempotency-Key": safeUuid() },
      );
      await queryClient.invalidateQueries({ queryKey: ["admin", "collection-runs"] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "collectors"] });
      setBanner({
        kind: "success",
        text: `已触发 ${collector.adapter} 采集任务（运行 ID：${res?.id || res?.run_id || "已入队"}，状态：${runStatusLabel(res?.status)}）`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: `触发 ${collector.adapter} 采集失败：${getErrorMessage(err)}`,
      });
    } finally {
      setTriggeringId(null);
    }
  }

  async function handleHackerTubeImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImportingHt(true);
    setBanner(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await api<any>("/api/v1/admin/collectors/hackertube/import", {
        method: "POST",
        body: fd,
      });
      await queryClient.invalidateQueries({ queryKey: ["admin", "collection-runs"] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "collectors"] });
      setBanner({
        kind: "success",
        text: `HackerTube 快照导入完成：扫描 ${res?.scanned_count ?? 0}，命中 ${res?.matched_count ?? 0}，新增 ${res?.created_count ?? 0}`,
      });
    } catch (err) {
      setBanner({ kind: "error", text: getErrorMessage(err, "HackerTube 快照导入失败") });
    } finally {
      setImportingHt(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="外部资源采集"
        subtitle="管理 GitHub、PMLR、OpenReview、HackerTube 来源配置、健康状态与采集运行记录"
        actions={
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              collectorsQuery.refetch();
              runsQuery.refetch();
            }}
          >
            <RefreshCw size={14} /> 刷新状态
          </button>
        }
      />

      {banner && (
        <AlertBanner
          kind={banner.kind}
          message={banner.text}
          onClose={() => setBanner(null)}
        />
      )}

      {/* 来源卡片 */}
      {collectorsQuery.isLoading ? (
        <div className="panel">
          <LoadingState text="正在加载采集来源..." />
        </div>
      ) : collectorsQuery.isError ? (
        <div className="panel">
          <ErrorState
            message={getErrorMessage(collectorsQuery.error, "加载采集来源失败")}
            onRetry={() => collectorsQuery.refetch()}
          />
        </div>
      ) : collectors.length === 0 ? (
        <div className="panel">
          <EmptyState title="暂无采集来源配置" />
        </div>
      ) : (
        <div className="grid-2" style={{ marginBottom: 18 }}>
          {collectors.map((c: any) => {
            const d = drafts[c.id] ?? {
              enabled: Boolean(c.enabled),
              configText: JSON.stringify(c.config ?? {}, null, 2),
              jsonError: null,
            };
            const isSaving = savingId === c.id;
            const isTriggering = triggeringId === c.id;

            return (
              <div className="panel" key={c.id} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <strong style={{ fontSize: 16 }}>{c.adapter}</strong>
                    <StatusBadge tone={collectorHealthTone(c.health)}>
                      {collectorHealthLabel(c.health)}
                    </StatusBadge>
                  </div>

                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13.5, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={d.enabled}
                      onChange={(e) => updateEnabled(c.id, e.target.checked)}
                      disabled={isSaving}
                    />
                    启用自动采集
                  </label>
                </div>

                <div className="small muted" style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  <div>最后成功：{formatDateTime(c.last_success_at)}</div>
                  {c.next_run_at && <div>下次计划：{formatDateTime(c.next_run_at)}</div>}
                  {c.retry_after_at && <div>限流恢复：{formatDateTime(c.retry_after_at)}</div>}
                </div>

                {(c.last_error_code || c.last_error_message) && (
                  <div
                    className="small text-danger"
                    style={{
                      background: "#FEF2F2",
                      border: "1px solid #FECACA",
                      borderRadius: 8,
                      padding: "6px 10px",
                    }}
                  >
                    最近错误：{c.last_error_code ? `[${c.last_error_code}] ` : ""}
                    {c.last_error_message || ""}
                  </div>
                )}

                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label" htmlFor={`cfg-${c.id}`}>
                    来源配置 (JSON)
                  </label>
                  <ExpandableField
                    id={`cfg-${c.id}`}
                    className="input code-textarea"
                    rows={7}
                    value={d.configText}
                    onChange={(e) => updateConfigText(c.id, e.target.value)}
                    disabled={isSaving}
                  />
                  {d.jsonError && <span className="small text-danger">{d.jsonError}</span>}
                </div>

                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={isSaving || Boolean(d.jsonError)}
                    onClick={() => handleSaveCollector(c)}
                  >
                    <Save size={13} />
                    {isSaving ? "保存中..." : "保存配置"}
                  </button>

                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isTriggering}
                    onClick={() => handleTriggerRun(c)}
                  >
                    <Play size={13} />
                    {isTriggering ? "触发中..." : "立即采集"}
                  </button>

                  {c.adapter === "hackertube" && (
                    <>
                      <input
                        ref={htFileInputRef}
                        type="file"
                        accept=".jsonl,.json,.txt"
                        style={{ display: "none" }}
                        onChange={handleHackerTubeImport}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={importingHt}
                        onClick={() => htFileInputRef.current?.click()}
                      >
                        <Upload size={13} />
                        {importingHt ? "导入中..." : "导入 JSONL 快照"}
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 运行记录表格 */}
      <div className="panel">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 12,
          }}
        >
          <h2 style={{ margin: 0, fontSize: 16 }}>最近采集运行记录</h2>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => runsQuery.refetch()}
            disabled={runsQuery.isFetching}
          >
            <RefreshCw size={13} /> 刷新记录
          </button>
        </div>

        {runsQuery.isLoading ? (
          <LoadingState text="正在加载运行记录..." />
        ) : runsQuery.isError ? (
          <ErrorState
            message={getErrorMessage(runsQuery.error, "加载运行记录失败")}
            onRetry={() => runsQuery.refetch()}
          />
        ) : runs.length === 0 ? (
          <EmptyState title="暂无采集运行记录" description="点击上方来源卡片中的「立即采集」创建运行记录" />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>来源</th>
                  <th>状态</th>
                  <th>结果</th>
                  <th>扫描 / 命中</th>
                  <th>新增 / 更新 / 跳过</th>
                  <th>开始 / 结束时间</th>
                  <th>错误信息</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run: any) => (
                  <tr key={run.id}>
                    <td>
                      <strong>{run.adapter || collectorMap.get(run.config_id) || run.config_id}</strong>
                    </td>
                    <td>
                      <StatusBadge tone={runStatusTone(run.status)}>
                        {runStatusLabel(run.status)}
                      </StatusBadge>
                    </td>
                    <td className="small muted">{run.outcome || "-"}</td>
                    <td className="small">
                      {run.scanned_count ?? 0} / {run.matched_count ?? 0}
                    </td>
                    <td className="small">
                      +{run.created_count ?? 0} / ~{run.updated_count ?? 0} / -{run.skipped_count ?? 0}
                    </td>
                    <td className="small muted">
                      <div>起：{formatDateTime(run.started_at || run.created_at)}</div>
                      <div>止：{formatDateTime(run.finished_at)}</div>
                    </td>
                    <td className="small">
                      {run.error_code || run.error_message ? (
                        <span className="text-danger">
                          {run.error_code ? `[${run.error_code}] ` : ""}
                          {run.error_message || ""}
                        </span>
                      ) : (
                        <span className="muted">-</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
