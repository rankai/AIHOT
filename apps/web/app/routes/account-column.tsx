import {columnPlatformNames,columnRecipeNames} from '../features/user-columns/labels';
import {Link,useLoaderData,type LoaderFunctionArgs,useNavigate} from 'react-router';
import type {AccountMe} from '@aihot/contracts/account';
import type {UserColumn,ColumnAccount,ColumnItem,ColumnItems} from '@aihot/contracts/user-columns';
import {accountGet} from '../lib/account.server';
import {ACCOUNT_HEADERS} from '../features/account/data';
import {buttonClass} from '../components/ui/Controls';
import {PrivateColumnsBoundary} from '../features/user-columns/private-boundary';
import { ContentMedia } from '../features/feed/ContentMedia';
export async function loader({request,params}:LoaderFunctionArgs){const me=await accountGet<AccountMe>(request,'/api/account/me'),base=`/api/account/columns/${params.id}`,query=new URL(request.url).search;const [column,accounts,page]=await Promise.all([accountGet<UserColumn>(request,base),accountGet<ColumnAccount[]>(request,base+'/accounts'),accountGet<ColumnItems>(request,base+'/items'+query)]);return {me,column,accounts,page,accountId:new URL(request.url).searchParams.get('accountId')??''};}
export const headers=()=>ACCOUNT_HEADERS;
export const meta=()=>[{title:'阅读我的栏目'},{name:'robots',content:'noindex, nofollow'}];

function ColumnReadingItem({ item, platform }: { item: ColumnItem; platform: UserColumn['platform'] }) {
  return (
    <li className="py-5">
      <a className="break-words text-lg font-semibold leading-relaxed text-ink hover:text-accent" href={item.originalUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{item.title}</a>
      {item.excerpt && <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-2">{item.excerpt}</p>}
      <ContentMedia content={item.content} title={item.title} originalUrl={item.originalUrl} />
      <div className="mt-3 flex flex-wrap gap-4 text-xs text-ink-4">
        <span className="min-w-0 break-all">{item.accountLabel} · {platform === 'douyin' ? '抖音视频' : columnPlatformNames[platform]}</span>
        {item.publishedAt ? <time dateTime={item.publishedAt}>{new Date(item.publishedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}</time> : <span>发布时间未知</span>}
        <a href={item.originalUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className="text-accent">阅读原文 ↗</a>
      </div>
    </li>
  );
}

export default function Column(){const d=useLoaderData<typeof loader>(),navigate=useNavigate();return <PrivateColumnsBoundary me={d.me} unmountWhenHidden><div className="mx-auto max-w-[760px] pb-8 pt-5 lg:pt-1"><Link className="text-sm text-ink-3 hover:text-accent" to="/account/columns">← 我的栏目</Link><header className="my-5 flex items-start justify-between gap-4"><div className="min-w-0"><h1 className="break-words text-[24px] font-semibold text-ink">{d.column.name}</h1><p className="mt-2 text-xs text-ink-3">仅自己可见 · {columnPlatformNames[d.column.platform]} · {d.accounts.length} 个账号</p></div><Link className={`${buttonClass()} shrink-0 whitespace-nowrap`} to={`/account/columns/${d.column.id}/manage`}>管理账号</Link></header><label className="mb-5 block text-sm text-ink-3">筛选账号<select aria-label="筛选账号" className="mt-2 block w-full rounded-control border border-line bg-card p-3 text-ink" value={d.accountId} onChange={e=>navigate(`/account/columns/${d.column.id}${e.target.value?'?accountId='+e.target.value:''}`)}><option value="">全部账号</option>{d.accounts.map(a=><option key={a.id} value={a.id}>{a.locator} · {columnRecipeNames[a.operationId]}</option>)}</select></label>
 <p className="mb-5 text-sm text-ink-3">每日更新，供应商数据可能延迟一天。展示近期收录的{d.column.platform==='douyin'?'视频':'内容'}摘要，可能不完整；不提供全文或下载。</p>
 {!d.page.items.length?<section className="card space-y-3 p-6"><h2 className="font-semibold text-ink">{!d.accounts.length?'还没有关注账号':d.accounts.some(a=>a.status==='unavailable')?'更新暂不可用':d.accounts.some(a=>a.status==='updating'||a.status==='waiting')?'已保存，等待更新':(d.column.platform==='douyin'?'近期暂无合格视频':'近期暂无内容')}</h2><p className="text-sm text-ink-3">{!d.accounts.length?'添加账号后，这里会合并显示它们的内容摘要。':'可稍后回来查看。刷新页面不会发起额外采集。'}</p><Link className={`${buttonClass()} shrink-0 whitespace-nowrap`} to={`/account/columns/${d.column.id}/manage`}>管理账号</Link></section>:<ul className="divide-y divide-line">{d.page.items.map(item=><ColumnReadingItem key={item.id} item={item} platform={d.column.platform} />)}</ul>}
 {d.page.nextCursor&&<Link className={buttonClass()} to={`?${new URLSearchParams({...(d.accountId?{accountId:d.accountId}:{}),cursor:d.page.nextCursor})}`}>下一页</Link>}</div></PrivateColumnsBoundary>;}
