import assert from 'node:assert/strict';
import {test} from 'node:test';
import {collectedDouyin,collectedXiaohongshu,collectedWechat,sourcePublicationTime} from '../packages/backend/src/content/collected-work.ts';

test('source times require known units and explicit timezone',()=>{
 for(const raw of [1700000000,'2026-12-01 12:00:00','2026-12-01T12:00:00','invalid']) assert.equal(sourcePublicationTime(raw),null);
 assert.equal(sourcePublicationTime('2026-12-01T12:00:00+08:00')?.toISOString(),'2026-12-01T04:00:00.000Z');
});
test('Douyin separates covers and images from confirmed video without inventing playback',()=>{
 const input={provider:'redfox',operationId:'QEQLCKD6',url:'https://www.douyin.com/video/123',title:'<b>title</b>',record:{content:'caption',coverUrl:'https://img.example/cover',imageUrlList:['https://img.example/body','javascript:bad'],videoUrl:'https://unverified.example/video',publishTime:'2026-12-01 12:00:00'}};
 const work=collectedDouyin({...input,hasVideo:true});
 assert.equal(work.title,'title');assert.equal(work.publishedAt,null);assert.equal(work.bodyText,'caption');assert.equal(work.excerpt,null);
 assert.deepEqual(work.media,[{kind:'image',url:'https://img.example/cover',role:'cover'},{kind:'image',url:'https://img.example/body',role:'content'},{kind:'video',confirmed:true}]);
 assert.equal(collectedDouyin({...input,record:{coverUrl:'https://img.example/cover'},hasVideo:false}).contentKind,'unknown');
 assert.throws(()=>collectedDouyin({...input,url:'https://v.douyin.com/short',hasVideo:true}));
});
test('Xiaohongshu preserves unknown time and unproven video URL',()=>{
 const work=collectedXiaohongshu({provider:'agentkey',operationId:'KR1LPTBF',url:'https://www.xiaohongshu.com/discovery/item/note-1',title:'note',record:{description:'source body',workType:'video',coverUrl:'https://u:p@img.example/a',video_info:{url:'https://unverified.example/play'},create_time:1700000000}});
 assert.equal(work.bodyText,'source body');assert.equal(work.publishedAt,null);assert.deepEqual(work.media,[{kind:'video',confirmed:true}]);
});
test('WeChat source summary stays separate and unsafe body/links are sanitized',()=>{
 const work=collectedWechat({provider:'redfox',operationId:'1LDQ7E1C',url:'https://mp.weixin.qq.com/s/example',title:'Article',record:{summary:'Source summary',content:'<script>alert(1)</script><p>Body</p><video src="https://cdn.example/play"></video>',coverUrl:'https://cdn.example/cover',imageUrls:['https://cdn.example/image','data:image/png;bad'],publishTime:'2026-12-01T12:00:00Z'}});
 assert.equal(work.excerpt,'Source summary');assert.equal(work.bodyText,'Body');assert.doesNotMatch(work.bodyHtml!,/script|alert/);assert.equal(work.contentKind,'text');
 assert.deepEqual(work.media,[{kind:'image',url:'https://cdn.example/cover',role:'cover'},{kind:'image',url:'https://cdn.example/image',role:'content'},{kind:'video',confirmed:true}]);
});

test('same image in cover and body has one stable content role; explicit WeChat offset remains accepted',()=>{
 const work=collectedWechat({provider:'redfox',operationId:'8IQD0BJC',url:'https://mp.weixin.qq.com/s/example',title:'title',record:{coverUrl:'https://img.example/same',imageUrls:['https://img.example/same'],publishTime:'2026-12-01 12:00:00+08:00'}});
 assert.deepEqual(work.media,[{kind:'image',url:'https://img.example/same',role:'content'}]);
 assert.equal(work.publishedAt?.toISOString(),'2026-12-01T04:00:00.000Z');
});

test('received signed originals are preserved separately from canonical material identity',()=>{
 const url='https://www.xiaohongshu.com/discovery/item/note-1?xsec_token=synthetic&xsec_source=test';
 const work=collectedXiaohongshu({provider:'agentkey',operationId:'KR1LPTBF',url,title:'note',record:{workType:'normal'}});
 assert.equal(work.url,url);assert.equal(work.identityKey,'xiaohongshu:noteId:note-1');
});
