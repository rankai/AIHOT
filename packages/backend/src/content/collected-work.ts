import { z } from 'zod';
import { douyinVideoId, xiaohongshuNoteId, identityKeyForUrl, normalizeUrl, wechatArticleUrl } from '../lib/url.ts';
import { stripTags } from '../lib/text.ts';
import { redfoxXiaohongshuHasVideo } from '../providers/redfox/video-media.ts';
import { confirmedVideoMedia, mediaUrl, videoMediaFromHtml, type MediaItem } from './media.ts';
import { sanitizeBody } from './sanitize.ts';

/** Source facts only. Call after receipt, author and original-work evidence checks. */
export interface CollectedWork {
  platform: 'douyin' | 'xiaohongshu' | 'wechat';
  identityKey: string;
  url: string;
  title: string;
  author: string | null;
  excerpt: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  publishedAt: Date | null;
  contentKind: 'unknown' | 'text' | 'image' | 'video';
  media: MediaItem[];
}
interface WorkInput { url: string; title: string; record: Record<string, unknown> }
const text = (value: unknown): string | null => typeof value === 'string' ? stripTags(value) : null;
/** Never infer an epoch unit or supply a missing timezone. */
export function sourcePublicationTime(value: unknown): Date | null {
  if (typeof value !== 'string' || !z.iso.datetime({offset:true}).safeParse(value).success) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}
function images(values: unknown[], role: 'cover' | 'content'): MediaItem[] {
  return [...new Set(values.map(value => mediaUrl(value)).filter((value): value is string => !!value))]
    .map(url => ({kind:'image', url, role}));
}
function deduplicateMedia(media: MediaItem[]): MediaItem[] {
  const result: MediaItem[] = [];
  for (const item of media) {
    const prior = result.find(m => m.kind === item.kind && m.url === item.url);
    if (!prior) result.push(item);
    else if (item.kind === 'image' && prior.kind === 'image' && item.role === 'content') prior.role = 'content';
  }
  return result;
}
function base(platform: CollectedWork['platform'], input: WorkInput, identityKey: string): CollectedWork {
  const url = normalizeUrl(input.url);
  if (!url) throw new Error('Collected work requires a valid original URL');
  return {platform, identityKey, url:input.url, title:text(input.title) ?? '', author:null,
    excerpt:null, bodyText:null, bodyHtml:null, publishedAt:null, contentKind:'unknown', media:[]};
}
export function collectedDouyin(input: WorkInput & {provider: string; operationId: string; hasVideo: boolean; publishedAt?: unknown}): CollectedWork {
  const id = douyinVideoId(input.url);
  if (!id) throw new Error('Collected Douyin work requires a native original URL');
  const r = input.record, work = base('douyin', input, `douyin:aweme_id:${id}`);
  work.author = text(r.authorName ?? r.accountName ?? r.user_nickname ?? r.userName);
  work.bodyText = text(r.content ?? r.aweme_desc ?? (input.provider === 'agentkey' ? r.desc : undefined));
  work.publishedAt = sourcePublicationTime(input.provider === 'agentkey' ? input.publishedAt : r.publishTime);
  // These two existing Redfox routes explicitly use milliseconds, unlike generic numeric fields.
  if (input.provider === 'redfox' && ['WD6UT8DQ','0ZB9S2FW'].includes(input.operationId) && typeof r.create_time === 'number') {
    const date = new Date(r.create_time); work.publishedAt = Number.isFinite(date.getTime()) ? date : null;
  }
  work.media = [...images([r.coverUrl,r.cover_url], 'cover'), ...images(Array.isArray(r.imageUrlList) ? r.imageUrlList : [], 'content')];
  if (input.hasVideo) { work.contentKind = 'video'; work.media = confirmedVideoMedia(work.media); }
  else if (work.media.some(m => m.kind === 'image' && m.role === 'content')) work.contentKind = 'image';
  work.media = deduplicateMedia(work.media);
  return work;
}
export function collectedXiaohongshu(input: WorkInput & {provider: string; operationId: string}): CollectedWork {
  const id = xiaohongshuNoteId(input.url);
  if (!id) throw new Error('Collected Xiaohongshu work requires a native original URL');
  const r = input.record, work = base('xiaohongshu', input, `xiaohongshu:noteId:${id}`);
  work.author = text(r.authorName ?? r.accountNickname ?? r.authorNickname ?? r.userName);
  work.bodyText = text(r.workDesc ?? r.desc ?? (input.provider === 'agentkey' ? r.description : undefined));
  work.publishedAt = input.provider === 'agentkey' ? null : sourcePublicationTime(r.workPublishTime ?? r.publicTime ?? r.createTime ?? r.gmtCreate);
  work.media = images([r.coverUrl,r.cover,r.thumbnail], 'cover');
  const video = input.provider === 'agentkey' ? r.workType === 'video' : redfoxXiaohongshuHasVideo(input.operationId,r);
  if (video) { work.contentKind = 'video'; work.media = confirmedVideoMedia(work.media); }
  else if (r.workType === 'normal' && (input.provider === 'agentkey' || ['384C6W6B','XN3ULENA','KR1LPTBF'].includes(input.operationId))) work.contentKind = 'image';
  work.media = deduplicateMedia(work.media);
  return work;
}
export function collectedWechat(input: WorkInput & {provider: string; operationId: string}): CollectedWork {
  const address = wechatArticleUrl(input.url);
  if (!address) throw new Error('Collected WeChat work requires a native original URL');
  const identityKey = identityKeyForUrl(address.url);
  if (!identityKey) throw new Error('Collected WeChat work requires a material identity');
  const r = input.record, work = base('wechat', {...input,url:address.url}, identityKey);
  work.author = text(r.authorName ?? r.author);
  work.excerpt = text(r.articleSummary ?? r.summary);
  const body = r.articleContent ?? r.content;
  work.bodyHtml = typeof body === 'string' ? sanitizeBody(body,address.url) : null;
  work.bodyText = work.bodyHtml === null ? null : stripTags(work.bodyHtml);
  const time = r.publishDate ?? r.publishTime ?? r.publicTime;
  // Retain the existing WeChat explicit-offset formats; never add a timezone.
  const date = typeof time === 'string' && /(?:Z|[+-]\d{2}:?\d{2})$/.test(time) ? new Date(time) : null;
  work.publishedAt = date && Number.isFinite(date.getTime()) ? date : null;
  const pics = Array.isArray(r.picList) ? r.picList.flatMap(p => p && typeof p === 'object' ? [(p as Record<string,unknown>).picUrl] : []) : [];
  work.media = [...images([r.coverImageUrl,r.coverUrl], 'cover'), ...images([...(Array.isArray(r.imageUrls) ? r.imageUrls : []),...pics], 'content')];
  const videoUrl = mediaUrl(r.videoLink);
  if (videoUrl) work.media.push({kind:'video',url:videoUrl,poster:mediaUrl(r.coverImageUrl) ?? null});
  const confirmed = input.provider === 'agentkey' ? r._content_type === 'video' : input.operationId === 'I3CIBRI2' && !!videoUrl;
  if (confirmed) work.media = confirmedVideoMedia(work.media);
  if (typeof body === 'string') work.media.push(...videoMediaFromHtml(body,address.url));
  // An article containing an embedded video remains an article, not a native video post.
  work.contentKind = confirmed ? 'video' : work.bodyText ? 'text' : 'unknown';
  work.media = deduplicateMedia(work.media);
  return work;
}
