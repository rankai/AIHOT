import {columnPlatformNames} from '../features/user-columns/labels';
import {useRef,useState} from 'react';
import {Link,useLoaderData,useNavigate,type LoaderFunctionArgs} from 'react-router';
import type {AccountMe} from '@aihot/contracts/account';
import type {ColumnsPage,UserColumn} from '@aihot/contracts/user-columns';
import {accountGet} from '../lib/account.server';
import {ACCOUNT_HEADERS} from '../features/account/data';
import {accountRequest,accountErrorMessage} from '../features/account/client';
import {AccountField,AccountNotice} from '../features/account/fields';
import {Button,buttonClass} from '../components/ui/Controls';
import {PrivateColumnsBoundary} from '../features/user-columns/private-boundary';
export async function loader({request}:LoaderFunctionArgs){const me=await accountGet<AccountMe>(request,'/api/account/me');const page=await accountGet<ColumnsPage>(request,'/api/account/columns');return {me,page};}
export const headers=()=>ACCOUNT_HEADERS;
export const meta=()=>[{title:'我的栏目'},{name:'robots',content:'noindex, nofollow'}];
export default function Columns(){const data=useLoaderData<typeof loader>();return <PrivateColumnsBoundary me={data.me}><Content key={data.me.user.id+data.me.csrf} {...data}/></PrivateColumnsBoundary>;}
function Content({me,page}:{me:AccountMe;page:ColumnsPage}){
 const navigate=useNavigate(),[name,setName]=useState(''),[platform,setPlatform]=useState<UserColumn['platform']>('douyin'),[creating,setCreating]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState(''),key=useRef<string|null>(null),busy=useRef(false);
 return <div className="mx-auto max-w-[760px] pb-8 pt-5 lg:pt-1"><header className="mb-6 flex items-start justify-between gap-4"><div><h1 className="text-[24px] font-semibold text-ink">我的栏目</h1><p className="mt-2 text-sm text-ink-3">按渠道整理关注的账号，只有你能看到。</p></div><Button variant="primary" disabled={!page.configured} onClick={()=>setCreating(true)}>新建栏目</Button></header>
 {!page.enabled&&<div className="mb-5"><AccountNotice message={page.configured?"更新服务尚未开通。可先整理栏目和账号，暂不会采集或扣会员积分。":"栏目服务尚未配置，请稍后再来。现有内容可继续阅读。"}/></div>}
 {creating&&<form className="card mb-6 space-y-4 p-5" onSubmit={async e=>{e.preventDefault();if(busy.current)return;busy.current=true;setPending(true);setError('');key.current??=crypto.randomUUID();try{const c=await accountRequest<UserColumn>('POST','/api/account/columns',{name,platform,creationKey:key.current},me.csrf);navigate(`/account/columns/${c.id}/manage`);}catch(err){setError(accountErrorMessage(err));}finally{busy.current=false;setPending(false);}}}><h2 className="font-semibold text-ink">新建栏目</h2><label className="block text-sm text-ink-2">渠道<select aria-label="渠道" value={platform} onChange={e=>{setPlatform(e.target.value as UserColumn['platform']);key.current=null;}} className="mt-2 block w-full rounded-control border border-line bg-card p-3">{Object.entries(columnPlatformNames).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><AccountField id="column-name" label="栏目名称" value={name} onChange={e=>{setName(e.target.value);key.current=null;}} required maxLength={20}/>{page.columns.some(c=>c.name===name.trim())&&<AccountNotice message="已有同名栏目，仍可创建；建议使用便于区分的名称。"/>}<p className="text-sm text-ink-3">栏目创建后渠道固定。抖音仅收录视频；其他渠道展示摘要与原文链接。</p>{error&&<AccountNotice error message={error}/>}<div className="flex gap-3"><Button type="submit" variant="primary" disabled={pending||!name.trim()}>{pending?'正在创建…':'创建栏目'}</Button><Button disabled={pending} onClick={()=>setCreating(false)}>取消</Button></div></form>}
 {!page.columns.length&&!creating?<section className="card px-5 py-10"><h2 className="mb-2 font-semibold text-ink">从一个栏目开始</h2><p className="text-sm text-ink-3">例如“行业观察”，再添加你关注的几个账号。</p></section>:<ul className="space-y-3">{page.columns.map(c=><li key={c.id} className="card flex items-center justify-between gap-4 p-5"><div className="min-w-0"><Link className="block break-words text-lg font-semibold text-ink hover:text-accent" to={`/account/columns/${c.id}`}>{c.name}</Link><p className="mt-1 text-sm text-ink-3">{columnPlatformNames[c.platform]} · {c.accountCount} 个账号</p></div><Link className={buttonClass()} to={`/account/columns/${c.id}/manage`}>管理</Link></li>)}</ul>}</div>;
}
