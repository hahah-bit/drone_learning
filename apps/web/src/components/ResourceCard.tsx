import { Calendar, Code2, ExternalLink, FileText, GitBranch, Globe, Star, Video } from "lucide-react";
import {
  type PublicResource,
  resourceActionLabel,
  resourceSourceLabel,
  resourceTypeLabel,
  safeExternalUrl,
  truncateText,
} from "@/lib/api";

function ResourceTypeIcon({ type }: { type?: string }) {
  if (type === "video") return <Video size={14} aria-hidden="true" />;
  if (type === "paper") return <FileText size={14} aria-hidden="true" />;
  if (type === "project") return <GitBranch size={14} aria-hidden="true" />;
  return <Globe size={14} aria-hidden="true" />;
}

export function ResourceCard({ resource }: { resource: PublicResource }) {
  const targetUrl = safeExternalUrl(resource.url || resource.canonical_url);
  const year = resource.year ?? resource.published_year;
  const sourceName = resourceSourceLabel(resource.source);
  const desc = truncateText(resource.description, 160);
  const tags = Array.isArray(resource.tags) ? resource.tags.filter(Boolean).slice(0, 5) : [];
  const authors = Array.isArray(resource.authors) ? resource.authors.filter(Boolean) : [];
  const authorText =
    authors.length > 3 ? `${authors.slice(0, 3).join(", ")} 等` : authors.join(", ");

  return (
    <article className="card resource-card">
      <div className="resource-card-head">
        <span className="resource-type-pill">
          <ResourceTypeIcon type={resource.type} />
          <span>{resourceTypeLabel(resource.type)}</span>
        </span>
        <span className="tag-muted">{sourceName}</span>
      </div>

      <h3 className="resource-title">{resource.title || "未命名资源"}</h3>

      <p className="resource-desc">{desc || "暂无来源简介，可点击下方按钮前往原站查看详情。"}</p>

      <div className="resource-facts">
        {year ? (
          <span className="meta-inline">
            <Calendar size={13} aria-hidden="true" />
            <span>{year}</span>
          </span>
        ) : null}
        {typeof resource.stars === "number" ? (
          <span className="meta-inline">
            <Star size={13} aria-hidden="true" />
            <span>{resource.stars.toLocaleString("en-US")}</span>
          </span>
        ) : null}
        {resource.language ? (
          <span className="meta-inline">
            <Code2 size={13} aria-hidden="true" />
            <span>{resource.language}</span>
          </span>
        ) : null}
        {resource.venue ? <span>会议：{resource.venue}</span> : null}
        {resource.channel ? <span>频道：{resource.channel}</span> : null}
      </div>

      {authorText ? (
        <p className="muted small" style={{ margin: 0 }}>
          作者：{truncateText(authorText, 100)}
        </p>
      ) : null}

      {tags.length > 0 ? (
        <div className="tag-list">
          {tags.map((tag) => (
            <span key={tag} className="tag-muted">
              #{tag}
            </span>
          ))}
        </div>
      ) : null}

      <div className="resource-card-foot">
        <span className="resource-source-note">数据来源：{sourceName}</span>
        {targetUrl ? (
          <a
            href={targetUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-primary"
          >
            <span>{resourceActionLabel(resource.type)}</span>
            <ExternalLink size={14} aria-hidden="true" />
          </a>
        ) : (
          <span className="btn" aria-disabled="true">
            暂无有效外链
          </span>
        )}
      </div>
    </article>
  );
}
