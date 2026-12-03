// Small building blocks shared by feed items, detail pages and lists.
import { useState } from "react";
import type { FeedItemSummary, MediaView } from "@aihot/contracts/site";
import { IconBookmark } from "../../components/icons";
import { SourceAvatar } from "../../components/ui/SourceAvatar";
import { Lightbox } from "../../components/ui/Lightbox";
import { toggleStar, useIsStarred } from "../../lib/local-state";

/** "IT之家（RSS）" or, for X, avatar + display name + @handle. */
export function SourceLine({ item, avatarSize = 16, className = "" }: { item: Pick<FeedItemSummary, "source" | "x" | "channel">; avatarSize?: number; className?: string }) {
  if (item.channel === "x" && item.x) {
    return (
      <span className={`flex min-w-0 items-center gap-1.5 ${className}`}>
        <SourceAvatar name={item.x.authorName} avatarUrl={item.x.avatarUrl} avatarSrcSet={item.x.avatarSrcSet} size={avatarSize} />
        <span className="truncate text-ink-3">{item.x.authorName}</span>
        <span className="hidden shrink-0 text-ink-4 min-[400px]:inline">@{item.x.handle}</span>
      </span>
    );
  }
  return <span className={`min-w-0 truncate ${className}`}>{item.source.name}</span>;
}

function Thumbnail({ media, single, wrap }: { media: MediaView; single: boolean; wrap: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="grid h-[112px] min-w-24 place-items-center px-2 text-center text-xs text-ink-4">图片暂不可用</span>;
  const singleWidth = media.width && media.height ? Math.min(240, Math.ceil(112 * media.width / media.height)) : 240;
  return <img src={media.poster ?? media.url} srcSet={media.srcSet} sizes={wrap ? (single ? "240px" : "(min-width: 640px) 112px, 45vw") : (single ? `${singleWidth}px` : "112px")}
    width={media.width ?? undefined} height={media.height ?? undefined} alt={media.alt ?? ""} loading="lazy" decoding="async"
    ref={wrap ? image => { if (image?.complete && image.naturalWidth === 0) setFailed(true); } : undefined}
    onError={wrap ? () => setFailed(true) : undefined}
    className={`h-[112px] object-cover ${wrap ? "w-full" : single ? "w-auto max-w-[240px]" : "w-[112px]"}`} />;
}

/** Up to four thumbnails in the list. The viewer can open every image. Legacy video thumbnails are stills. */
export function MediaThumbs({ media, className = "", wrap = false }: { media: MediaView[]; className?: string; wrap?: boolean }) {
  const [index, setIndex] = useState<number | null>(null);
  const images = media.filter((m) => m.kind === "image").map((m) => ({ src: m.fullUrl ?? m.url, alt: m.alt }));
  const shown = media.slice(0, 4);
  if (shown.length === 0) return null;
  const single = shown.length === 1;
  const layout = wrap ? (single ? "w-full max-w-[240px]" : "grid max-w-[466px] grid-cols-2 gap-1.5 min-[480px]:grid-cols-4") : "flex gap-1.5 overflow-hidden";
  return (
    <>
      <div className={`${layout} ${className}`}>
        {shown.map((m, position) => {
          const Wrapper = m.kind === "image" ? "button" : "span";
          const imageIndex = shown.slice(0, position).filter(entry => entry.kind === "image").length;
          const extra = wrap && position === shown.length - 1 ? images.length - shown.length : 0;
          return (
            <Wrapper key={`${m.url}:${position}`} {...(m.kind === "image" ? {
              type: "button" as const,
              "aria-label": `查看图片${wrap && images.length > 1 ? ` ${imageIndex + 1} / ${images.length}` : ""}${m.alt ? `：${m.alt}` : ""}`,
              onClick: (event: React.MouseEvent<HTMLElement>) => {
                event.preventDefault();
                event.stopPropagation();
                if (wrap) event.currentTarget.focus({ preventScroll: true });
                setIndex(imageIndex);
              },
            } : {})} className={`relative ${m.kind === "image" ? "z-10 cursor-zoom-in" : ""} shrink-0 overflow-hidden rounded-control border border-line-soft bg-bg-sunk ${wrap ? "w-full" : single ? "max-w-[240px]" : "w-[112px]"}`}>
              <Thumbnail key={m.poster ?? m.url} media={m} single={single} wrap={wrap} />
              {m.kind === "video" && (
                <span className="absolute inset-0 grid place-items-center" aria-hidden="true">
                  <span className="grid size-8 place-items-center rounded-full bg-black/55 text-white">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" className="ml-px">
                      <path d="M7 4.5v15a1 1 0 001.5.87l13-7.5a1 1 0 000-1.74l-13-7.5A1 1 0 007 4.5z" />
                    </svg>
                  </span>
                </span>
              )}
              {extra > 0 && <span aria-hidden="true" className="absolute inset-0 grid place-items-center bg-black/45 text-sm text-white">+{extra}</span>}
            </Wrapper>
          );
        })}
      </div>
      <Lightbox images={images} index={index} onIndex={setIndex} onClose={() => setIndex(null)} />
    </>
  );
}

/** Bookmark toggle kept in this browser (收藏). */
export function StarButton({ item, size = 26, className = "" }: { item: Pick<FeedItemSummary, "id" | "title" | "summary" | "source" | "publishedAt" | "score" | "selected">; size?: number; className?: string }) {
  const starred = useIsStarred(item.id);
  const [pulse, setPulse] = useState(0);
  const on = starred;
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on ? "取消收藏" : "收藏"}
      title={on ? "取消收藏" : "收藏"}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const added = toggleStar({
          id: item.id, title: item.title, summary: item.summary, sourceName: item.source.name,
          publishedAt: item.publishedAt, score: item.score, aiSelected: item.selected,
        });
        if (added) setPulse((p) => p + 1);
      }}
      style={{ width: size, height: size }}
      className={`relative z-10 inline-flex shrink-0 items-center justify-center rounded-control transition-colors duration-150 ${on ? "text-accent" : "text-ink-4 hover:bg-bg-sunk hover:text-ink-2"} ${className}`}
    >
      <span key={pulse} className={`flex ${pulse ? "anim-bump" : ""}`}>
        <IconBookmark size={Math.round(size * 0.6)} filled={on} />
      </span>
    </button>
  );
}
