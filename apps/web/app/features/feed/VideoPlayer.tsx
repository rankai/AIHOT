import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useLocation } from "react-router";
import type { VideoPreview } from "@aihot/contracts/site";
import { IconClose } from "../../components/icons";
import { VideoPoster } from "./VideoPoster";

interface VideoPlayerProps {
  video: VideoPreview;
  title: string;
  originalUrl: string;
  playbackUrl: string;
}

type PlayMode = "inline" | "expanded";

let stopActivePlayer: (() => void) | null = null;

function releaseVideo(video: HTMLVideoElement | null) {
  if (!video?.hasAttribute("src")) return;
  video.pause();
  video.removeAttribute("src");
  video.load();
}

export function VideoPlayer(props: VideoPlayerProps) {
  const location = useLocation();
  // Filters and pagination can leave the same card mounted across navigation.
  return <VideoPlayback key={`${location.key}:${props.playbackUrl}`} {...props} />;
}

function VideoPlayback({ video, title, originalUrl, playbackUrl }: VideoPlayerProps) {
  const [mode, setMode] = useState<PlayMode | null>(null);
  const active = mode !== null;
  const [failed, setFailed] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  const playButton = useRef<HTMLButtonElement>(null);
  const originalLink = useRef<HTMLAnchorElement>(null);
  const resumeAt = useRef(0);
  const restoreFocus = useRef(false);

  const saveAndRelease = useCallback(() => {
    const current = player.current;
    if (current?.hasAttribute("src")) {
      resumeAt.current = current.ended ? 0 : current.currentTime;
      releaseVideo(current);
    }
  }, []);

  const stop = useCallback(() => {
    saveAndRelease();
    if (stopActivePlayer === stop) stopActivePlayer = null;
    setMode(null);
  }, [saveAndRelease]);

  const attachPlayer = useCallback((node: HTMLVideoElement | null) => {
    if (!node) return;
    player.current = node;
    return () => {
      releaseVideo(node);
      if (player.current === node) player.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (!active) return;
    const hide = () => { if (document.hidden) stop(); };
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([entry]) => {
      if (entry && !entry.isIntersecting) stop();
    });
    if (stage.current) observer?.observe(stage.current);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", stop);
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", stop);
    };
  }, [active, stop]);

  useLayoutEffect(() => () => {
    if (stopActivePlayer === stop) stopActivePlayer = null;
  }, [stop]);

  useLayoutEffect(() => {
    const modal = dialog.current;
    if (mode !== "expanded" || !modal) return;
    const root = document.documentElement;
    const overflow = root.style.overflow;
    modal.showModal();
    root.style.overflow = "hidden";
    return () => {
      modal.close();
      root.style.overflow = overflow;
    };
  }, [mode]);

  useLayoutEffect(() => {
    if (mode || !restoreFocus.current) return;
    restoreFocus.current = false;
    (failed ? originalLink.current : playButton.current)?.focus({ preventScroll: true });
  }, [mode, failed]);

  function fail(node: HTMLVideoElement) {
    if (player.current !== node || !node.hasAttribute("src")) return;
    restoreFocus.current = true;
    setFailed(true);
    stop();
  }

  function start(nextMode: PlayMode) {
    if (document.hidden) return;
    if (stopActivePlayer && stopActivePlayer !== stop) stopActivePlayer();
    const playNow = nextMode === "inline" || player.current?.paused === false;
    saveAndRelease();
    stopActivePlayer = stop;
    // Keep play() in the trusted click, including on mobile browsers.
    flushSync(() => setMode(nextMode));
    const node = player.current;
    if (!node) return;
    node.src = playbackUrl;
    if (resumeAt.current > 0) node.currentTime = resumeAt.current;
    if (playNow) void node.play().catch((error: DOMException) => {
      if (error.name === "NotSupportedError") fail(node);
    });
  }

  function close() {
    restoreFocus.current = true;
    stop();
  }

  const playback = (
    <video ref={attachPlayer} aria-label={title} controls controlsList="nodownload nofullscreen" disablePictureInPicture playsInline preload="metadata"
      onError={event => fail(event.currentTarget)}
      className={mode === "expanded" ? "max-h-[calc(100dvh-6rem)] w-full bg-black object-contain" : "aspect-video w-full rounded-control bg-black object-contain"} />
  );

  return (
    <>
      <div ref={stage} className="relative">
        {mode === "inline" ? <>
          {playback}
          <button type="button" onClick={() => start("expanded")} className="absolute right-2 top-2 min-h-10 rounded-control bg-black/70 px-3 text-xs text-white hover:bg-black/90">
            放大播放
          </button>
        </> : <>
          <VideoPoster key={video.poster ?? "placeholder"} video={video} playbackAvailable={!failed} />
          {!mode && !failed && (
            <button ref={playButton} type="button" aria-label={`播放视频：${title}`} onClick={() => start("inline")}
              className="absolute inset-0 grid w-full place-items-center rounded-control focus-visible:outline-2 focus-visible:outline-accent">
              <span className="grid size-12 place-items-center rounded-full bg-black/65 text-white hover:bg-black/85">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" className="ml-0.5" aria-hidden="true"><path d="M7 4v16l13-8z" /></svg>
              </span>
            </button>
          )}
        </>}
      </div>
      {failed && <p role="status" className="mt-2 text-xs text-ink-3">
        视频暂时无法播放。<a ref={originalLink} href={originalUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">去原站观看 ↗</a>
      </p>}
      {mode === "expanded" && (
        <dialog ref={dialog} aria-label={`视频：${title}`} onCancel={event => { event.preventDefault(); close(); }}
          onClick={event => { if (event.target === event.currentTarget) close(); }}
          className="m-auto w-11/12 max-w-5xl overflow-hidden rounded-control bg-black text-white backdrop:bg-black/85">
          <div className="flex items-center justify-between gap-3 p-2 pl-4">
            <p className="truncate text-sm">{title}</p>
            <button type="button" autoFocus aria-label="关闭视频" onClick={close} className="grid size-11 shrink-0 place-items-center rounded-full bg-white/10 hover:bg-white/20">
              <IconClose size={18} />
            </button>
          </div>
          {playback}
        </dialog>
      )}
    </>
  );
}
