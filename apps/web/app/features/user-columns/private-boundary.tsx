import {useEffect,useState,type ReactNode} from 'react';
import type {AccountMe} from '@aihot/contracts/account';
import {Button} from '../../components/ui/Controls';
/** Hide during revalidation; preserve drafts only while the same verified identity remains valid. */
export function PrivateColumnsBoundary({me,children,unmountWhenHidden=false}:{me:AccountMe;children:ReactNode;unmountWhenHidden?:boolean}){
 const [state,setState]=useState<'checking'|'ready'|'failed'>('checking');
 const identity=`${me.user.id}:${me.csrf}`;
 const [verifiedIdentity,setVerifiedIdentity]=useState<string|null>(null);
 useEffect(()=>{
  let controller:AbortController|null=null,disposed=false,reloadAfterFailure=false;
  const check=async()=>{
   setState('checking');controller?.abort();controller=new AbortController();const own=controller;
   try{const r=await fetch('/api/account/me',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.any([own.signal,AbortSignal.timeout(15000)])});
    if(own.signal.aborted||disposed)return;
    if(r.status===401){setVerifiedIdentity(null);window.location.replace(`/login?return=${encodeURIComponent(location.pathname+location.search)}`);return;}
    if(!r.ok)throw new Error('unavailable');const current=await r.json() as AccountMe;
    if(own.signal.aborted||disposed)return;
    if(current.user.id!==me.user.id||current.csrf!==me.csrf){setVerifiedIdentity(null);window.location.reload();return;}
    if(reloadAfterFailure){window.location.reload();return;}
    setVerifiedIdentity(identity);setState('ready');
   }catch{if(!own.signal.aborted&&!disposed){reloadAfterFailure=true;setVerifiedIdentity(null);setState('failed');}}
  };
  const hide=()=>{controller?.abort();setState('checking');};
  const visibility=()=>document.visibilityState==='hidden'?hide():void check();
  void check();window.addEventListener('focus',check);window.addEventListener('pageshow',check);window.addEventListener('pagehide',hide);window.addEventListener('account-updated',check);window.addEventListener('account-identity-changed',check);document.addEventListener('visibilitychange',visibility);
  return()=>{disposed=true;controller?.abort();window.removeEventListener('focus',check);window.removeEventListener('pageshow',check);window.removeEventListener('pagehide',hide);window.removeEventListener('account-updated',check);window.removeEventListener('account-identity-changed',check);document.removeEventListener('visibilitychange',visibility);};
 },[me.user.id,me.csrf,identity]);
 const mounted=verifiedIdentity===identity;
 const visible=mounted&&state==='ready';
 return <>
  {!visible&&<section className="mx-auto max-w-[720px] py-8" aria-live="polite"><p className="mb-4 text-ink-3">{state==='failed'?'暂时无法核验登录身份，请重试。':'正在核验登录身份…'}</p>{state==='failed'&&<Button onClick={()=>window.location.reload()}>重新核验</Button>}</section>}
  {mounted&&(!unmountWhenHidden||visible)&&<div key={identity} hidden={!visible} inert={!visible}>{children}</div>}
 </>;
}
