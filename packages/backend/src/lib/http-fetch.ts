import { createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
// Outbound HTTP for collectors, the image proxy and the paid APIs: SSRF guard, routing, limits.
import net from "node:net";
import { addAbortListener } from "node:events";
import { Agent, ProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";
import { config } from "../config.ts";
import { assertPublicUrl, guardedLookup } from "./url.ts";
import { SITE } from "@aihot/industry/site";

/**
 * Where a request leaves the host. "egress" (collection, bodies, images and leaderboard data) goes
 * through the egress proxy when EGRESS_PROXY_URL is set (for example a rule-based proxy that connects
 * .cn and .local names and Chinese or private addresses directly and sends the rest abroad); the names
 * and address literals such a proxy would connect directly are connected here instead, so the
 * connect-time address check still applies. "direct" is for paid APIs called straight (SocialData,
 * Dajiala) and the site's own addresses.
 */
export type EgressRoute = "egress" | "direct";

let proxyAgent: ProxyAgent | null = null;
let directAgent: Agent | null = null;

function proxied(url: URL, route: EgressRoute): boolean {
  if (route !== "egress" || !config.egressProxyUrl) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return net.isIP(host) === 0 && !host.endsWith(".cn") && !host.endsWith(".local");
}

function dispatcherFor(viaProxy: boolean): Dispatcher | undefined {
  if (viaProxy) {
    proxyAgent ??= new ProxyAgent(config.egressProxyUrl!);
    return proxyAgent;
  }
  if (config.allowPrivateNetworkFetch) return undefined;
  // Direct connections resolve through the guarded lookup: the address actually dialled is checked.
  directAgent ??= new Agent({ connect: { lookup: guardedLookup as never } });
  return directAgent;
}

export interface GuardedFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Blob | import("undici").FormData;
  timeoutMs?: number;
  maxBytes?: number;
  /** Follow redirects manually; zero returns the original response without following. */
  maxRedirects?: number;
  /** "egress" by default; see EgressRoute. */
  route?: EgressRoute;
}

export interface GuardedResponse {
  status: number;
  url: string;
  headers: Headers;
  body: Buffer;
  transferredBytes?: number;
  text(): string;
}
export class DownloadError extends Error {
  readonly reason:"too_large"|"unavailable";
  readonly transferredBytes:number;
  constructor(reason:"too_large"|"unavailable", transferredBytes:number, message:string) { super(message); this.reason=reason; this.transferredBytes=transferredBytes; }
}

/** How the collectors introduce themselves: the site's own crawler name and address (industry/site.ts). */
export const DEFAULT_UA = `Mozilla/5.0 (compatible; ${SITE.crawlerName}/1.0; +${config.siteUrl}/about)`;

export async function guardedFetch(input: string, opts: GuardedFetchOptions = {}): Promise<GuardedResponse> {
  return request(input,opts);
}

/** Streaming binary download with the same URL/DNS/redirect guard, never supplier credentials. */
export async function guardedDownload(input:string,file:string,opts:Pick<GuardedFetchOptions,"timeoutMs"|"maxBytes">={}) {
  const response=await request(input,{...opts,route:"egress"},file);
  return {status:response.status,url:response.url,headers:response.headers,transferredBytes:response.transferredBytes??0};
}
async function openResponse(input:string,opts:GuardedFetchOptions,externalSignal?:AbortSignal) {
  // One budget includes DNS, every redirect and the body. Restarting it at each hop allowed a
  // nominal 20 s image request to occupy the API for minutes.
  const deadline = AbortSignal.timeout(opts.timeoutMs ?? 20_000);
  const signal = externalSignal ? AbortSignal.any([deadline,externalSignal]) : deadline;
  const route = opts.route ?? "egress";
  const check = (target: string) => withinDeadline(
    assertPublicUrl(target, config.allowPrivateNetworkFetch, proxied(new URL(target), route)), signal,
  );
  let url = await check(input);
  const maxRedirects = opts.maxRedirects ?? 5;
  for (let hop = 0; ; hop++) {
    if (url.username || url.password) throw new Error('Credential URLs are not supported');
    const res = await undiciFetch(url, {
      method: opts.method ?? "GET",
      headers: { "user-agent": DEFAULT_UA, "accept-language": "zh-CN,zh;q=0.9,en;q=0.8", ...(opts.headers ?? {}) },
      body: opts.body as never,
      redirect: "manual",
      dispatcher: dispatcherFor(proxied(url, route)),
      signal,
    });
    if (maxRedirects !== 0 && res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      // Release the connection even when the next URL is refused or the redirect limit is reached.
      await res.body?.cancel();
      if (hop >= maxRedirects) throw new Error(`Too many redirects for ${input}`);
      url = await check(new URL(res.headers.get("location")!, url).toString());
      continue;
    }
    return {res,url,signal};
  }
}
async function request(input:string,opts:GuardedFetchOptions,file?:string):Promise<GuardedResponse> {
  const {res,url,signal}=await openResponse(input,opts);
  const maxBytes=opts.maxBytes??8*1024*1024;
  if(file) {
    if(res.status!==200 || !res.body){await res.body?.cancel();throw new Error(`Image download HTTP ${res.status}`);}
    const declared=res.headers.get("content-length");
    // A size header can reject early, never grant permission to exceed the streaming cap.
    if(declared && /^\d+$/.test(declared) && Number(declared)>maxBytes){await res.body.cancel();throw new DownloadError("too_large",0,"Downloaded image exceeds local size limit");}
    let bytes=0;
    try {
      await pipeline(Readable.fromWeb(res.body as never),new Transform({transform(chunk:Buffer,_encoding,done){bytes+=chunk.length;if(bytes>maxBytes)return done(new DownloadError("too_large",bytes,"Downloaded image exceeds local size limit"));done(null,chunk);}}),createWriteStream(file,{flags:"wx",mode:0o600}),{signal});
    } catch(error) {
      if(error instanceof DownloadError || ["ENOSPC","EACCES","EROFS","EEXIST"].includes((error as NodeJS.ErrnoException)?.code??""))throw error;
      throw new DownloadError("unavailable",bytes,"Media download was incomplete or unavailable");
    }
    return {status:res.status,url:url.toString(),headers:res.headers as unknown as Headers,body:Buffer.alloc(0),transferredBytes:bytes,text:()=>""};
  }
  const chunks: Buffer[] = [];
  let size = 0;
  if (res.body) {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new Error(`Response too large from ${url.hostname}`);
      chunks.push(Buffer.from(chunk));
    }
  }
  const body = Buffer.concat(chunks);
  return {
    status: res.status,
    url: url.toString(),
    headers: res.headers as unknown as Headers,
    body,
    text: () => decodeBody(body, res.headers.get("content-type")),
  };
}

/** DNS lookup cannot be cancelled, but a timed-out lookup must never continue into a fetch. */
async function withinDeadline<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let subscription: ReturnType<typeof addAbortListener> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => {
      subscription = addAbortListener(signal, () => reject(signal.reason));
    })]);
  } finally {
    subscription?.[Symbol.dispose]();
  }
}

function decodeBody(body: Buffer, contentType: string | null): string {
  const m = /charset=([\w-]+)/i.exec(contentType ?? "");
  let charset = m?.[1]?.toLowerCase() ?? "utf-8";
  if (!m) {
    const head = body.subarray(0, 2048).toString("latin1");
    const meta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head) ?? /encoding=["']([\w-]+)["']/i.exec(head);
    if (meta) charset = meta[1]!.toLowerCase();
  }
  let text: string;
  try {
    text = new TextDecoder(charset === "gb2312" ? "gbk" : charset).decode(body);
  } catch {
    text = body.toString("utf8");
  }
  // A character lost on the way reads as one U+FFFD however many of its bytes were garbled (some
  // feeds send two or three for one character), so text cut to a length keeps the same cut.
  return text.replace(/\uFFFD+/g, "\uFFFD");
}

/** Bounded live media stream using exactly the buffered/download URL, DNS and redirect guards. */
export async function guardedStream(input:string,opts:{method:'GET'|'HEAD';headers?:Record<string,string>;signal?:AbortSignal;maxBytes?:number;timeoutMs?:number}) {
 const controller=new AbortController();
 const signal=opts.signal?AbortSignal.any([opts.signal,controller.signal]):controller.signal;
 const maxBytes=opts.maxBytes??128*1024*1024;
 const {res,signal:deadline}=await openResponse(input,{method:opts.method,headers:opts.headers,maxBytes,timeoutMs:opts.timeoutMs??120_000},signal);
 const cancel=()=>{controller.abort();if(res.body&&!res.body.locked)void res.body.cancel().catch(()=>{});};
 const length=res.headers.get('content-length');
 if(length&&(!/^\d+$/.test(length)||Number(length)>maxBytes)){cancel();throw new DownloadError('too_large',0,'Media exceeds local size limit');}
 if(opts.method==='HEAD'||!res.body)return {status:res.status,headers:res.headers as unknown as Headers,body:null,cancel};
 const body=Readable.from((async function*(){let bytes=0;try{
  for await(const chunk of res.body as unknown as AsyncIterable<Uint8Array>){deadline.throwIfAborted();bytes+=chunk.byteLength;if(bytes>maxBytes)throw new DownloadError('too_large',bytes,'Media exceeds local size limit');yield Buffer.from(chunk);}
 }finally{cancel();}})());
 body.once('close',cancel);
 return {status:res.status,headers:res.headers as unknown as Headers,body,cancel};
}
