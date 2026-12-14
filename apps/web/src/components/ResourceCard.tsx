import { ExternalLink, FileText, GitBranch, Globe, Star, Video } from "lucide-react";
import {
  type PublicResource,
  resourceActionLabel,
  resourceSourceLabel,
  resourceTypeLabel,
  safeExternalUrl,
  truncateText,
} from "@/lib/api";

function ResourceTypeIcon({ type }: { type?: string }) {
  if (type === "video") return <Video size={12} aria-hidden="true" />;
  if (type === "paper") return <FileText size={12} aria-hidden="true" />;
  if (type === "project") return <GitBranch size={12} aria-hidden="true" />;
  return <Globe size={12} aria-hidden="true" />;
}

export function ResourceCard({ resource }: { resource: PublicResource }) {
  const targetUrl = safeExternalUrl(resource.url || resource.canonical_url);
  const year = resource.year ?? resource.published_year;
  const sourceName = resourceSourceLabel(resource.source);
  const desc = truncateText(resource.description, 220);

  return (
    <article className="resource-row">
      <div className="resource-row-main">
        <div className="row-title-wrap">
          <span className="pill-label">
            <ResourceTypeIcon type={resource.type} />
            <span>{resourceTypeLabel(resource.type)}</span>
          </span>
          {targetUrl ? (
            <a
              href={targetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="row-title"
            >
              {resource.title || "未命名资源"}
            </a>
          ) : (
            <span className="row-title">{resource.title || "未命名资源"}</span>
          )}
        </div>

        {desc ? <p className="row-summary">{desc}</p> : null}

        <div className="row-meta">
          <span>{sourceName}</span>
          {resource.channel ? <span>频道：{resource.channel}</span> : null}
          {resource.venue ? <span>{resource.venue}</span> : null}
          {typeof resource.stars === "number" ? (
            <span className="meta-inline">
              <Star size={12} aria-hidden="true" />
              <span>{resource.stars.toLocaleString("en-US")}</span>
            </span>
          ) : null}
          {year ? <span>{year}</span> : null}
          {resource.language ? <span>{resource.language}</span> : null}
        </div>
      </div>

      {targetUrl ? (
        <div className="resource-row-action">
          <a
            href={targetUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="resource-jump-btn"
          >
            <span>{resourceActionLabel(resource.type)}</span>
            <ExternalLink size={13} aria-hidden="true" />
          </a>
        </div>
      ) : null}
    </article>
  );
}
