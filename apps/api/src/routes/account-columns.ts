import {z} from 'zod';
import {mediaRouteOptions,sendContentImage,sendContentVideo} from './content-media.ts';
import type {FastifyInstance} from 'fastify';
import {userHandler} from '../user-handler.ts';
import {listColumns,getColumn,createColumn,updateColumn,listAccounts,addAccount,removeAccount,listItems,readItemMedia} from '@aihot/backend/user-columns/store';
export function registerAccountColumns(app:FastifyInstance){
 const base='/api/account/columns';
 const ids=(req:any)=>req.params as {id:string;feedId:string};
 app.get(base,userHandler(async(_req,_reply,u)=>listColumns(u.user.id)));
 app.post(base,{bodyLimit:4096},userHandler(async(req,_reply,u)=>createColumn(u.user.id,req.body)));
 app.get(`${base}/:id`,userHandler(async(req,_reply,u)=>getColumn(u.user.id,ids(req).id)));
 app.patch(`${base}/:id`,{bodyLimit:4096},userHandler(async(req,_reply,u)=>updateColumn(u.user.id,ids(req).id,req.body)));
 app.delete(`${base}/:id`,{bodyLimit:4096},userHandler(async(req,_reply,u)=>updateColumn(u.user.id,ids(req).id,req.body,true)));
 app.get(`${base}/:id/accounts`,userHandler(async(req,_reply,u)=>listAccounts(u.user.id,ids(req).id)));
 app.post(`${base}/:id/accounts`,{bodyLimit:4096},userHandler(async(req,_reply,u)=>addAccount(u.user.id,ids(req).id,req.body)));
 app.delete(`${base}/:id/accounts/:feedId`,{bodyLimit:4096},userHandler(async(req,_reply,u)=>removeAccount(u.user.id,ids(req).id,ids(req).feedId,req.body)));
 app.get(`${base}/:id/items`,userHandler(async(req,_reply,u)=>listItems(u.user.id,ids(req).id,req.query)));
 const readMedia=async(req:any,userId:number)=>{
  const params=z.object({id:z.uuid(),itemId:z.string()}).passthrough().parse(req.params);
  return readItemMedia(userId,params.id,params.itemId);
 };
 app.get(`${base}/:id/items/:itemId/media/:index`,mediaRouteOptions,userHandler(async(req,reply,u)=>sendContentImage(req,reply,await readMedia(req,u.user.id))));
 app.get(`${base}/:id/items/:itemId/video`,mediaRouteOptions,userHandler(async(req,reply,u)=>sendContentVideo(req,reply,await readMedia(req,u.user.id))));
}
