import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createHash,randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import type { Page } from 'playwright';
import { RedApplicationAgent } from '../server/red-application-agent.ts';
import { redactRedReply, interpretRedReply, explainRedReply, type RedChatContext } from '../server/red-clarification.ts';
import type { RedUploadOption } from '../server/red-upload-options.ts';

const env={MODEL_BASE_URL:'https://model.example.test/v1',MODEL_NAME:'fixture-model',MODEL_API_KEY:'fixture-key'};
const base:RedChatContext={kind:'preview',previewConfirmable:false,handoff:'attached',choices:[]};
const pos='123',url='https://job.xiaohongshu.com/campus/position/'+pos;
const fileName='TEST-PRIVATE.PDF',bytes=Buffer.from('%PDF-1.7\nprivate-offline-fixture');
function fixture(t:TestContext, uploaded=false) {
  const dir=mkdtempSync(join(tmpdir(),'red-reply-'));
  const id=randomUUID(),time=new Date().toISOString();
  const option:RedUploadOption={id:randomUUID(),control:'file',labels:['主简历'],requirement:'required',region:'before_contact',acceptsPdf:true,formats:['pdf'],multiple:false};
  const settings={env:()=>env,dataDir:dir,origins:[]};
  const db=new DatabaseSync(join(dir,'red-application.sqlite'));
  db.exec('CREATE TABLE runs(id TEXT PRIMARY KEY,pos TEXT NOT NULL,data TEXT NOT NULL)');
  const digest=createHash('sha256').update(fileName).update('\0').update(bytes).digest('hex');
  db.prepare('INSERT INTO runs VALUES(?,?,?)').run(id,pos,JSON.stringify({id,positionId:pos,url,digest,expectedTitle:'私人测试岗位',status:'paused',submitStarted:false,
    events:[{at:time,actor:'用户',action:'test'}],message:'test',...(uploaded?{uploadStep:'attached',uploadOption:option}:{})}));
  db.close();
  const live={token:null as string|null,href:url+'/apply'},actions:string[]=[];
  const page={url:()=>live.href,isClosed:()=>false} as Page;
  const a=new RedApplicationAgent(settings,{open:async()=>({page,latest:()=>page,close:async()=>{}}),chooseUpload:async()=>({action:'ask_user',reason:'unclear',question:'请选择上传栏。'}),wait:async()=>{},
    verify:async()=>true,restore:async()=>null,previewSnapshot:async()=>live.token,observe:async()=>({state:'need_upload',evidence:''}),
    bindPreview:async()=>{actions.push('bind');return null;},upload:async()=>{actions.push('upload');},act:async(_p,_pos,action)=>{actions.push(action);},
    discover:async()=>[option,{...option,id:randomUUID(),labels:['作品或其他附件']}]});
  t.after(()=>a.shutdown());
  a.resume({id,fileName,pdfBase64:bytes.toString('base64')});
  return {a,id,actions,live,dir};
}
async function pause(a:RedApplicationAgent) {
  for(let i=0;i<100;i++){if(a.view()?.question){await delay(1);return a.view()!.question!;}await delay(2);}
  assert.fail('no pending clarification');
}
const mockResult=(topic:string,candidateNumber:number|null=null,followUp='')=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({topic,candidateNumber,followUp})}}]}));

test('typed reply reaches the provider with the redacted question only and keeps local choices explicit',async t=>{
  const {a,id,actions}=fixture(t);const q=await pause(a);
  let data:Record<string,any>={};
  t.mock.method(globalThis,'fetch',async(_url:unknown,init:RequestInit)=>{
    data=JSON.parse(JSON.parse(String(init.body)).messages.at(-1).content).data;
    return mockResult('upload_field',1,'这两个区域的标题一样吗？');
  });
  const input={id,questionId:q.id,text:'第一个是主简历，第二个是作品。'+fileName+' test@example.test，13912345678'};
  const result=await a.reply(input);
  assert.deepEqual(Object.keys(data).sort(),['context','text']);
  assert.doesNotMatch(JSON.stringify(data),/TEST-PRIVATE|example\.test|13912345678|私人测试岗位|job\.xiaohongshu|private-offline-fixture/);
  assert.deepEqual(data.context.choices.map((c:{selectable:boolean})=>c.selectable),[true,false]);
  assert.doesNotMatch(JSON.stringify(data),new RegExp(q.id+'|'+id+'|'+q.options[0].id));
  assert.equal(result.conversation![0].text,data.text);
  assert.match(result.conversation![1].text,/第 1 个文件入口/);
  assert.match(result.conversation![1].text,/这两个区域的标题一样吗/);
  assert.deepEqual(result.question,q);assert.equal(result.status,'paused');assert.deepEqual(actions,[]);
  await assert.rejects(a.reply({...input,text:'   '}));await assert.rejects(a.reply({...input,text:'x'.repeat(601)}));
  await assert.rejects(a.reply({...input,questionId:randomUUID()}),/问题已变化/);
});

test('preview text triggers only a fresh observation; even a misclassified denial cannot confirm, upload or submit',async t=>{
  const {a,id,live,actions}=fixture(t,true);const q=await pause(a);
  assert.deepEqual(q.options.map(x=>x.id),['check-preview']);
  t.mock.method(globalThis,'fetch',async()=>mockResult('opened_preview'));
  live.token='first-proof';
  const v=await a.reply({id,questionId:q.id,text:'预览打开了，但我没投，我也不能确认是我的文件'});
  assert.ok(v.question?.options.some(x=>x.id==='confirmed-preview'));assert.notEqual(v.question?.id,q.id);
  assert.equal(v.status,'paused');assert.deepEqual(actions,[]);
  await assert.rejects(a.reply({id,questionId:q.id,text:'是'}),/问题已变化/);
  live.href=url; // navigation away from the exact form invalidates the transient preview evidence
  const away=await a.reply({id,questionId:v.question!.id,text:'已打开'});
  assert.deepEqual(away.question?.options.map(x=>x.id),['check-preview']);assert.deepEqual(actions,[]);
});

test('late reply can neither revive an ended task nor land in its history',async t=>{
  const {a,id,actions}=fixture(t);const q=await pause(a);
  let release!:()=>void;
  t.mock.method(globalThis,'fetch',async()=>{await new Promise<void>(ok=>{release=ok;});return mockResult('detail');});
  const pending=a.reply({id,questionId:q.id,text:'看到岗位介绍'});
  await assert.rejects(a.reply({id,questionId:q.id,text:'重复发送'}),/正在回复/);
  await a.end(id);release();await assert.rejects(pending,/问题已变化/);
  assert.equal(a.view()?.status,'ended');assert.equal(a.view()?.conversation,undefined);assert.deepEqual(actions,[]);
});

test('model outage returns concrete guidance and keeps at most eight exchanges per task after reopening',async t=>{
  const {a,id,dir}=fixture(t,true);const q=await pause(a);
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:503}));
  for(const [text,advice] of [
    ['看到了岗位介绍',/打开本次申请表/],['找不到预览入口',/不用重新上传/],['我没投',/没有执行最终提交/],['我不明白',/正在等你核对/]
  ] as const){const v=await a.reply({id,questionId:q.id,text});assert.match(v.conversation!.at(-1)!.text,advice);assert.match(v.conversation!.at(-1)!.text,/模型暂不可用/);}
  for(let i=0;i<7;i++)await a.reply({id,questionId:q.id,text:'我看到文件名了 '+i});
  assert.equal(a.view()!.conversation?.length,16);
  await a.shutdown();const reopened=new RedApplicationAgent({env:()=>({}),dataDir:dir,origins:[]});t.after(()=>reopened.shutdown());
  assert.equal(reopened.view()?.conversation?.length,16);assert.equal(reopened.view()?.needsFile,true);
});

test('redaction handles common private details and an unknown provider result can only explain',async t=>{
  const text=redactRedReply('我在 https://example.invalid/secret 看到 C:\\home\\private.pdf，邮箱 xx@foo.com ，身份证号12345，密码abc');
  assert.doesNotMatch(text,/example\.invalid|private\.pdf|xx@|12345|abc/);
  t.mock.method(globalThis,'fetch',async()=>mockResult('submit'));
  const result=await interpretRedReply(env,'我不明白',base);
  assert.equal(result.fromModel,false);assert.match(explainRedReply(result,base),/正在等你核对/);
});

test('after restart a stable text-only question accepts changes of intent without requiring or authorizing a file',async t=>{
  const {a,id,dir,actions}=fixture(t,true);const old=await pause(a);await a.shutdown();
  const reopened=new RedApplicationAgent({env:()=>env,dataDir:dir,origins:[]});t.after(()=>reopened.shutdown());
  const before=reopened.view()!;const chat=before.question!;
  assert.equal(chat.kind,'conversation');assert.deepEqual(chat.options,[]);assert.equal(reopened.view()?.question?.id,chat.id);
  assert.equal(before.needsFile,true);assert.equal(before.canContinue,true);assert.equal(before.fileName,undefined);
  assert.throws(()=>reopened.answer({id,questionId:chat.id,optionId:'confirmed-preview'}));
  assert.throws(()=>reopened.resume({id}),/最初授权的 PDF/);
  await assert.rejects(reopened.reply({id,questionId:old.id,text:'换简历'}),/问题已变化/);
  t.mock.method(globalThis,'fetch',async(_url:unknown,init:RequestInit)=>{
    const data=JSON.parse(JSON.parse(String(init.body)).messages.at(-1).content).data;
    assert.equal(data.context.kind,'conversation');assert.equal(data.context.needsOriginalPdf,true);
    return mockResult('replace_resume');
  });
  const after=await reopened.reply({id,questionId:chat.id,text:'我想换职航生成的 V7 简历投这个岗位'});
  assert.match(after.conversation!.at(-1)!.text,/更换本次投递简历/);assert.equal(after.status,'paused');assert.equal(after.needsFile,true);
  assert.equal(after.question?.id,chat.id);assert.equal(after.canContinue,true);assert.deepEqual(actions,[]);
});
