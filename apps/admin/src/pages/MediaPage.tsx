import React, { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload, Trash2, Copy, ExternalLink, FileText, Film, Image as ImageIcon } from "lucide-react";
import { api, ApiError, getCsrfToken } from "@drone/api-client";
import {
  PageHeader,
  AlertBanner,
  LoadingState,
  ErrorState,
  EmptyState,
  StatusBadge,
  Pagination,
} from "../components";
import {
  assetStatusLabel,
  extractItems,
  extractTotal,
  formatBytes,
  formatDateTime,
  getErrorMessage,
} from "../lib/utils";

const PAGE_SIZE = 20;

function uploadAssetWithProgress(
  file: File,
  onProgress: (pct: number) => void,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/v1/admin/assets", true);
    const csrf = getCsrfToken();
    if (csrf) {
      xhr.setRequestHeader("X-CSRF-Token", csrf);
    }
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
      }
    };
    xhr.onload = () => {
      let data: any = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = xhr.responseText;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve(data);
      } else {
        reject(
          new ApiError(
            xhr.status,
            data?.code ? data : { code: "UPLOAD_ERROR", message: String(data?.message || data || `HTTP ${xhr.status}`) },
          ),
        );
      }
    };
    xhr.onerror = () => reject(new Error("网络错误，上传失败"));
    const fd = new FormData();
    fd.append("file", file);
    xhr.send(fd);
  });
}

export function MediaPage() {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [page, setPage] = useState(1);
  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [uploadFileName, setUploadFileName] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  const assetsQuery = useQuery<any>({
    queryKey: ["admin", "assets", { page }],
    queryFn: () => api(`/api/v1/admin/assets?page=${page}&page_size=${PAGE_SIZE}`),
  });

  const items = extractItems<any>(assetsQuery.data);
  const total = extractTotal(assetsQuery.data, items.length);

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setUploading(true);
    setUploadPct(0);
    setUploadFileName(file.name);
    setBanner(null);

    try {
      const res = await uploadAssetWithProgress(file, (pct) => setUploadPct(pct));
      await queryClient.invalidateQueries({ queryKey: ["admin", "assets"] });
      setBanner({
        kind: "success",
        text: `上传成功：${res?.original_name || file.name}（引用：asset://${res?.id || ""}）`,
      });
    } catch (err) {
      setBanner({ kind: "error", text: getErrorMessage(err, "媒体上传失败") });
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(asset: any) {
    if (!window.confirm(`确认删除媒体「${asset.original_name}」？若被草稿或历史版本引用将拒绝删除。`)) {
      return;
    }
    setDeletingId(asset.id);
    setBanner(null);
    try {
      await api(`/api/v1/admin/assets/${asset.id}`, { method: "DELETE" });
      await queryClient.invalidateQueries({ queryKey: ["admin", "assets"] });
      setBanner({ kind: "success", text: `已删除「${asset.original_name}」` });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const refs = err.details?.references;
        let refText = "";
        if (Array.isArray(refs) && refs.length > 0) {
          refText = `；引用位置：${refs
            .map((r: any) =>
              typeof r === "string"
                ? r
                : `${r.document_title || r.document_id || "文档"}(${r.scope || "ref"})`,
            )
            .join("、")}`;
        } else if (err.details && Object.keys(err.details).length > 0) {
          refText = `（${JSON.stringify(err.details)}）`;
        }
        setBanner({
          kind: "error",
          text: `无法删除「${asset.original_name}」：${err.message || "该文件正在被引用"}${refText}`,
        });
      } else {
        setBanner({ kind: "error", text: getErrorMessage(err, "删除媒体失败") });
      }
    } finally {
      setDeletingId(null);
    }
  }

  async function copyRef(id: string) {
    const ref = `asset://${id}`;
    try {
      await navigator.clipboard.writeText(ref);
      setBanner({ kind: "info", text: `已复制引用：${ref}` });
    } catch {
      setBanner({ kind: "info", text: `引用地址：${ref}` });
    }
  }

  return (
    <div>
      <PageHeader
        title="媒体与原创附件"
        subtitle="支持图片 (JPEG/PNG/WebP ≤10MiB)、原创视频附件 (MP4/WebM ≤100MiB)、文档 (PDF/TXT ≤20MiB)"
        actions={
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,application/pdf,text/plain"
              style={{ display: "none" }}
              onChange={handleFileChange}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={14} />
              {uploading ? `上传中 ${uploadPct}%` : "上传文件"}
            </button>
          </>
        }
      />

      {uploading && (
        <div className="panel" style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 6 }}>
            <span>正在上传：{uploadFileName}</span>
            <span>{uploadPct}%</span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${uploadPct}%` }} />
          </div>
        </div>
      )}

      {banner && (
        <AlertBanner
          kind={banner.kind}
          message={banner.text}
          onClose={() => setBanner(null)}
        />
      )}

      <div className="panel">
        {assetsQuery.isLoading ? (
          <LoadingState />
        ) : assetsQuery.isError ? (
          <ErrorState
            message={getErrorMessage(assetsQuery.error, "加载媒体列表失败")}
            onRetry={() => assetsQuery.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState
            title="暂无媒体文件"
            description="点击右上角「上传文件」添加图片、原创视频或文档附件"
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 84 }}>预览</th>
                    <th>文件名称</th>
                    <th>类型</th>
                    <th>大小</th>
                    <th>状态</th>
                    <th>引用数</th>
                    <th>上传时间</th>
                    <th style={{ width: 200 }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((asset: any) => {
                    const isImg = typeof asset.mime_type === "string" && asset.mime_type.startsWith("image/");
                    const isVideo = typeof asset.mime_type === "string" && asset.mime_type.startsWith("video/");
                    const refCount = Number(
                      asset.reference_count ?? asset.references_count ?? asset.ref_count ?? 0,
                    );
                    const fileUrl = `/api/v1/admin/assets/${asset.id}`;

                    return (
                      <tr key={asset.id}>
                        <td>
                          {isImg ? (
                            <a href={fileUrl} target="_blank" rel="noopener noreferrer" title="查看原图">
                              <img
                                className="media-thumb"
                                src={fileUrl}
                                alt={asset.original_name || "图片"}
                                loading="lazy"
                              />
                            </a>
                          ) : (
                            <div
                              className="media-thumb"
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                color: "var(--muted)",
                              }}
                            >
                              {isVideo ? <Film size={20} /> : isImg ? <ImageIcon size={20} /> : <FileText size={20} />}
                            </div>
                          )}
                        </td>
                        <td>
                          <div style={{ fontWeight: 600, wordBreak: "break-all" }}>
                            {asset.original_name || asset.id}
                          </div>
                          <div className="small muted" style={{ fontFamily: "monospace" }}>
                            asset://{asset.id}
                          </div>
                        </td>
                        <td className="small muted">{asset.mime_type || "-"}</td>
                        <td className="small">{formatBytes(asset.size_bytes)}</td>
                        <td>
                          <StatusBadge
                            tone={
                              asset.status === "ready"
                                ? "ok"
                                : asset.status === "failed"
                                  ? "danger"
                                  : "neutral"
                            }
                          >
                            {assetStatusLabel(asset.status)}
                          </StatusBadge>
                        </td>
                        <td>
                          <StatusBadge tone={refCount > 0 ? "accent" : "neutral"}>
                            {refCount} 处引用
                          </StatusBadge>
                        </td>
                        <td className="small muted">{formatDateTime(asset.created_at)}</td>
                        <td>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => copyRef(asset.id)}
                            >
                              <Copy size={13} /> 复制引用
                            </button>
                            <a
                              href={fileUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn-sm"
                            >
                              <ExternalLink size={13} /> {isImg ? "原图" : "下载"}
                            </a>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              disabled={deletingId === asset.id}
                              onClick={() => handleDelete(asset)}
                            >
                              <Trash2 size={13} /> 删除
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination
              page={page}
              pageSize={PAGE_SIZE}
              total={total}
              onChange={(nextPage) => setPage(nextPage)}
            />
          </>
        )}
      </div>
    </div>
  );
}
