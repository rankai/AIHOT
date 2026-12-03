import type { ContentPresentation } from "@aihot/contracts/site";
import { MediaThumbs } from "./parts";
import { VideoPlayer } from "./VideoPlayer";
import { VideoPoster } from "./VideoPoster";

/** Shared media rendering for the public feed and private columns. */
export function ContentMedia({ content, title, originalUrl }: {
  content: ContentPresentation;
  title: string;
  originalUrl: string;
}) {
  if (content.kind === "unknown") return null;
  if (content.kind === "video") {
    const video = content.video ?? { poster: null, playbackUrl: null };
    return (
      <div className="relative z-10 mt-2.5 w-full max-w-[400px]">
        {video.playbackUrl ? <VideoPlayer video={video} playbackUrl={video.playbackUrl} title={title} originalUrl={originalUrl} /> : (
          <a href={originalUrl} target="_blank" rel="noopener noreferrer" aria-label={`去原站观看视频：${title}`} className="block rounded-control">
            <VideoPoster key={video.poster ?? "placeholder"} video={video} />
          </a>
        )}
      </div>
    );
  }
  const images = content.kind === "text" ? content.images.slice(0, 1) : content.images;
  return images.length > 0 ? <MediaThumbs media={images} wrap className="mt-2.5" /> : null;
}
