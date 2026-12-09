import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import type { RedUploadOption } from '../server/red-upload-options.ts';
import type { Page } from 'playwright';
import { RedApplicationAgent } from '../server/red-application-agent.ts';
import type { RedAction, RedObservation } from '../server/red-application-browser.ts';

const pdf=Buffer.from('%PDF-1.7\nPrivate sample for an offline assertion');
const body={url:'https://job.xiaohongshu.com/campus/position/123?campaign=test',confirmed:true as const,fileName:'private-resume.pdf',pdfBase64:pdf.toString('base64'),expectedTitle:'测试运营岗位'};
function fixture(t:TestContext,dataDir=mkdtempSync(join(tmpdir(),'red-application-'))) {
  const state={value:'detail' as RedObservation['state'], evidence:'', verified:true, active:true, failSubmit:false};
  const calls:RedAction[]=[];
  const uploads:RedUploadOption[]=[{id:'a2a890be-1ce8-4c6f-b57c-b52c872abbf6',control:'file',labels:['主简历'],region:'before_contact',requirement:'required',acceptsPdf:true,formats:['pdf'],multiple:false}];
  const upload=async (_p:Page,_pos:string,selected:string,file:{name:string;buffer:Buffer})=>{
    assert.ok(uploads.some(o=>o.id===selected));assert.equal(file.name,body.fileName);assert.deepEqual(file.buffer,pdf);
    calls.push('upload_pdf');state.value='parse_prompt';
  };
  const page={isClosed:()=>!state.active,url:()=>body.url.split('?')[0]} as Page;
  const credentials={MODEL_NAME:'fixture-model', MODEL_BASE_URL:'https://model.example.test/v1', MODEL_API_KEY:'fixture-key'};
  const settings={origins:[],env:()=>credentials,dataDir};
  const deps={discover:async()=>uploads,upload,
    open:async()=>{state.active=true;return {page,latest:()=>page,close:async()=>{state.active=false;}};},
    verify:async()=>state.verified,
    readTitle:async()=>'公开职位示例',
    observe:async()=>({state:state.value,evidence:state.evidence}),
    act:async(_p:Page,_pos:string,action:RedAction,file:{name:string;buffer:Buffer})=>{
      assert.equal(file.name,body.fileName);assert.deepEqual(file.buffer,pdf);
      calls.push(action);
      if(action==='submit'&&state.failSubmit)throw new Error('remote acknowledgement lost');
      state.value=({open_apply:'need_upload',upload_pdf:'parse_prompt',keep_form:'ready',submit:'submitted'} as const)[action];
    },
    wait:async(_ms:number)=>{}
  };
  const modelInputs:string[]=[];
  const http=t.mock.method(globalThis,'fetch',async(_url:unknown,init:RequestInit)=>{
    const sent=String(init.body);
    modelInputs.push(sent);
    const data=JSON.parse(JSON.parse(sent).messages.at(-1).content).data;
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(data.candidates?{action:'select',candidateId:data.candidates[0].id,reason:'resume_label'}:{action:data.allowed[0]})}}]}));
  });
  return {state,calls,settings,deps,modelInputs,http,uploads};
}
async function settled(agent:RedApplicationAgent) {
  for(let i=0;i<300;i++){
    const view=agent.view();
    if(view?.status!=='running')return view!;
    await delay(5);
  }
  assert.fail('test operator did not reach a stable state');
}
test('each browser action is chosen by the configured model; sends no PDF, field values, or filename to the model',async t=>{
  const f=fixture(t),agent=new RedApplicationAgent(f.settings,f.deps);t.after(()=>agent.shutdown());
  const initial=agent.start(body);assert.equal(initial.status,'running');assert.throws(()=>agent.start(body));
  const v=await settled(agent);
  assert.equal(v.status,'submitted');
  assert.deepEqual(f.calls,['open_apply','upload_pdf','keep_form','submit']);
  assert.equal(f.modelInputs.length,4);
  assert.doesNotMatch(f.modelInputs.join(''),/private-resume|Private sample|JVBERi/);
  assert.equal(v.events.filter(e=>e.actor==='职航 Agent').length,4);
  assert.equal(v.events.at(-1)?.actor,'官网');
  assert.throws(()=>agent.start(body),/记录/);
  const sqlite=readFileSync(join(f.settings.dataDir,'red-application.sqlite')).toString();
  assert.doesNotMatch(sqlite,/private-resume|Private sample|JVBERi/);
});
test('an existing application prevents uploads or resubmission and never credits this resume version',async t=>{
  const f=fixture(t),agent=new RedApplicationAgent(f.settings,f.deps);t.after(()=>agent.shutdown());
  f.state.value='already_applied';f.state.verified=false;
  agent.start(body);const v=await settled(agent);
  assert.equal(v.status,'submitted');assert.equal(v.existingApplication,true);assert.match(v.message,/本次未重新提交/);
  assert.deepEqual(f.calls,[]);assert.equal(f.modelInputs.length,0);assert.throws(()=>agent.start(body),/记录/);
});
test('the authorized detail shell can hydrate to an existing application without opening the form',async t=>{
  const f=fixture(t),wait=f.deps.wait;let reads=0;
  f.deps.wait=async ms=>{await wait(ms);if(++reads===1){f.state.value='already_applied';f.state.verified=false;}};
  const agent=new RedApplicationAgent(f.settings,f.deps);t.after(()=>agent.shutdown());agent.start(body);
  const v=await settled(agent);assert.equal(v.existingApplication,true);assert.deepEqual(f.calls,[]);
});
test('seeing only an existing-application button after a click cannot verify delivery of this PDF',async t=>{
  const f=fixture(t);const base=f.deps.act;
  f.deps.act=async(...args:Parameters<typeof base>)=>{await base(...args);if(args[2]==='submit')f.state.value='already_applied';};
  const agent=new RedApplicationAgent(f.settings,f.deps);t.after(()=>agent.shutdown());
  agent.start(body);const v=await settled(agent);
  assert.equal(v.status,'uncertain');assert.equal(v.existingApplication,false);assert.equal(f.calls.filter(c=>c==='submit').length,1);
});
test('a login pause is resumable through a restart with only the original PDF and title',async t=>{
  const f=fixture(t);
  let agent=new RedApplicationAgent(f.settings,f.deps);f.state.value='need_login';f.state.evidence='请在官网登录';
  const r=agent.start(body);
  const waiting=await settled(agent);
  assert.equal(waiting.status,'paused');assert.match(waiting.message,/职航浏览器.+登录.+继续/);
  assert.deepEqual(f.calls,[]);await agent.shutdown();
  agent=new RedApplicationAgent(f.settings,f.deps);t.after(()=>agent.shutdown());
  assert.equal(agent.view()?.needsFile,true);
  assert.throws(()=>agent.resume({id:r.id}),/原|PDF/);
  assert.throws(()=>agent.resume({id:r.id,fileName:body.fileName,pdfBase64:Buffer.from('%PDF-1.0 different').toString('base64')}),/不一致/);
  f.state.value='ready';f.state.evidence='';
  agent.resume({id:r.id,fileName:body.fileName,pdfBase64:body.pdfBase64});
  assert.equal((await settled(agent)).status,'submitted');
  assert.deepEqual(f.calls,['upload_pdf','keep_form','submit']);
});
test('an ambiguous submit can never be reattempted, including after process restart',async t=>{
  const f=fixture(t);f.state.failSubmit=true;
  const first=new RedApplicationAgent(f.settings,f.deps);
  const r=first.start(body);
  assert.equal((await settled(first)).status,'uncertain');
  assert.equal(f.calls.filter(x=>x==='submit').length,1);
  assert.throws(()=>first.reportClosed('wrong-run'),/本次提交/);
  const closed=first.reportClosed(r.id)!;
  assert.equal(closed.closedSource,'user');
  assert.equal(closed.status,'uncertain');
  assert.equal(first.reportClosed(r.id)?.events.length,closed.events.length);
  assert.throws(()=>first.resume({id:r.id}),/不能继续/);
  await first.shutdown();
  const next=new RedApplicationAgent(f.settings,f.deps);t.after(()=>next.shutdown());
  assert.equal(next.view()?.status,'uncertain');
  assert.equal(next.view()?.closedSource,'user');
  assert.throws(()=>next.start(body),/记录/);
});
test('unavailable model pauses; changed title/official page during model decision also blocks every click',async t=>{
  const f=fixture(t);f.http.mock.mockImplementation(async()=>new Response('offline',{status:503}));
  const a=new RedApplicationAgent(f.settings,f.deps);t.after(()=>a.shutdown());
  const r=a.start(body);
  let v=await settled(a);assert.equal(v.status,'paused');assert.match(v.message,/模型/);assert.deepEqual(f.calls,[]);
  f.http.mock.mockImplementation(async()=>{
    f.state.verified=false;
    return new Response(JSON.stringify({choices:[{message:{content:'{"action":"open_apply"}'}}]}));
  });
  a.resume({id:r.id});
  v=await settled(a);assert.equal(v.status,'paused');assert.match(v.message,/公开职位示例/);assert.deepEqual(f.calls,[]);
  // A pre-existing receipt without its authorized job title also cannot turn green.
  f.state.value='submitted';a.resume({id:r.id});
  v=await settled(a);assert.equal(v.status,'paused');assert.match(v.message,/岗位/);
});
test('foreign origin, non-PDF, arbitrary filepath and unconfirmed starts never open a browser',async t=>{
  const f=fixture(t),a=new RedApplicationAgent(f.settings,f.deps);t.after(()=>a.shutdown());
  for(const input of [{...body,url:'https://job.xiaohongshu.com.example/campus/position/123'},{...body,url:'https://user@job.xiaohongshu.com/campus/position/123'},
    {...body,fileName:'../../private.pdf'},{...body,pdfBase64:'bm90cGRm'},{...body,confirmed:false as true}]){
    assert.throws(()=>a.start(input));
  }
  assert.equal(a.view(),null);
});


test('unresolved upload emits a single-use question; never uploads on continue or stale answers',async t=>{
  const f=fixture(t);f.state.value='need_upload';
  f.uploads.push({...f.uploads[0],id:'bbede60e-2187-4034-bcd5-7f4aabc7ef26',labels:['作品或其他附件']});
  const a=new RedApplicationAgent(f.settings,{...f.deps,chooseUpload:async()=>({action:'ask_user',reason:'unclear',question:'请确认主简历入口。'})});t.after(()=>a.shutdown());
  const first=a.start(body);let v=await settled(a);
  assert.equal(v.status,'paused');assert.equal(v.canContinue,false);assert.equal(v.canEnd,true);assert.deepEqual(f.calls,[]);
  const q=v.question!;assert.equal(q.options.length,2);assert.throws(()=>a.resume({id:first.id}));
  assert.throws(()=>a.answer({id:first.id,questionId:q.id,optionId:f.uploads[1].id}));
  const changed={...f.uploads[0],id:'c5969ef5-e829-426d-ab42-d320e8783b20'};f.uploads[0]=changed;
  a.answer({id:first.id,questionId:q.id,optionId:q.options[0].id});
  v=await settled(a);assert.deepEqual(f.calls,[]);assert.notEqual(v.question?.id,q.id);assert.match(v.message,/控件已变化/);
  assert.throws(()=>a.answer({id:first.id,questionId:q.id,optionId:q.options[0].id}));
  a.answer({id:first.id,questionId:v.question!.id,optionId:changed.id});v=await settled(a);
  assert.equal(v.status,'submitted');assert.deepEqual(f.calls,['upload_pdf','keep_form','submit']);
  assert.throws(()=>a.answer({id:first.id,questionId:q.id,optionId:changed.id}));
});
test('empty controls and all-portfolio pages ask for an adjustment and never upload',async t=>{
  const f=fixture(t);f.uploads.splice(0);f.state.value='need_upload';
  const a=new RedApplicationAgent(f.settings,f.deps);t.after(()=>a.shutdown());const run=a.start(body);
  let v=await settled(a);assert.deepEqual(v.question?.options.map(o=>o.id),['rescan']);assert.deepEqual(f.calls,[]);
  f.uploads.push({id:'bbede60e-2187-4034-bcd5-7f4aabc7ef26',control:'file',labels:['作品或其他附件'],region:'after_contact',requirement:'optional',acceptsPdf:true,formats:['pdf'],multiple:true});
  a.answer({id:run.id,questionId:v.question!.id,optionId:'rescan'});v=await settled(a);
  assert.match(v.message,/作品/);assert.deepEqual(v.question?.options.map(o=>o.id),['rescan']);assert.deepEqual(f.calls,[]);
});
test('legacy uploaded attachment restores read-only at the same apply URL; explicit preview is document-bound and still respects required fields',async t=>{
  const f=fixture(t);
  let token='old-preview',nameChecked=false,complete=false;
  const opened:string[]=[];
  const canonical=body.url.split('?')[0]+'/apply';
  const managed={isClosed:()=>false,url:()=>canonical} as Page;
  const mock={
    ...f.deps,
    open:async (_profile:string,url:string)=>{opened.push(url);return {page:managed,latest:()=>managed,close:async()=>{}};},
    restore:async()=>null,previewSnapshot:async()=>token,
    bindPreview:async(_p:Page,_pos:string,_name:string,_opt:RedUploadOption,proof:string)=>{assert.equal(proof,token);nameChecked=true;return 'ownership-id';},
    observe:async()=>({state:(f.state.value==='submitted'?'submitted':!nameChecked?'need_upload':complete?'ready':'need_user') as RedObservation['state'],evidence:nameChecked&&!complete?'请补齐官网学校名称。':'需核对已有附件'}),
    chooseUpload:async()=>({action:'select' as const,candidateId:f.uploads[0].id,reason:'resume_label' as const}),
  };
  const a=new RedApplicationAgent(f.settings,{...f.deps,observe:async()=>({state:'need_login',evidence:''})});
  const r=a.start(body);await settled(a);await a.shutdown();
  const db=new DatabaseSync(join(f.settings.dataDir,'red-application.sqlite'));
  const record=JSON.parse(String(db.prepare('SELECT data FROM runs WHERE id=?').get(r.id)!.data));
  record.events.push({actor:'职航浏览器',at:new Date().toISOString(),action:'已执行：上传授权的原始 PDF'},{actor:'职航浏览器',at:new Date().toISOString(),action:'已执行：保留官网已填信息，仅使用附件'});
  db.prepare('UPDATE runs SET data=? WHERE id=?').run(JSON.stringify(record),r.id);db.close();
  const b=new RedApplicationAgent(f.settings,mock);t.after(()=>b.shutdown());
  b.resume({id:r.id,fileName:body.fileName,pdfBase64:body.pdfBase64});
  let v=await settled(b);assert.equal(opened[0],canonical);
  assert.ok(v.question?.prompt.includes(body.fileName));assert.deepEqual(f.calls,[]);assert.ok(!v.message.includes(body.fileName));
  token='new-document';
  b.answer({id:r.id,questionId:v.question!.id,optionId:'confirmed-preview'});v=await settled(b);
  assert.equal(nameChecked,false);assert.match(v.question!.prompt,/变化/);
  b.answer({id:r.id,questionId:v.question!.id,optionId:'check-preview'});v=await settled(b);assert.equal(nameChecked,false);
  b.answer({id:r.id,questionId:v.question!.id,optionId:'confirmed-preview'});v=await settled(b);
  assert.deepEqual(f.calls,[]);assert.equal(v.question?.kind,'conversation');assert.deepEqual(v.question.options,[]);assert.equal(v.canContinue,true);assert.match(v.message,/学校/);
  complete=true;b.resume({id:r.id});v=await settled(b);assert.deepEqual(f.calls,['submit']);assert.equal(v.status,'submitted');
});

test('an interrupted PDF handoff opens the same apply page on restart and does not upload again or confirm an empty control',async t=>{
  const f=fixture(t);
  const canonical=body.url.split('?')[0]+'/apply';
  const page={isClosed:()=>false,url:()=>canonical} as Page;
  let calls=0;
  const deps={...f.deps,open:async()=>({page,latest:()=>page,close:async()=>{}}),restore:async()=>null,previewSnapshot:async()=>null,
    upload:async()=>{calls++;throw Error('file handoff interrupted');}};
  f.state.value='need_upload';
  let a=new RedApplicationAgent(f.settings,deps);const r=a.start(body);await settled(a);
  assert.equal(calls,1);await a.shutdown();
  a=new RedApplicationAgent(f.settings,deps);t.after(()=>a.shutdown());a.resume({id:r.id,fileName:body.fileName,pdfBase64:body.pdfBase64});
  const v=await settled(a);assert.equal(calls,1);assert.deepEqual(v.question?.options.map(o=>o.id),['check-preview']);assert.deepEqual(f.calls,[]);
});

test('confirmed official closure after the reserved click is a terminal rejection and blocks duplicates',async t=>{
  const f=fixture(t);
  const a=new RedApplicationAgent(f.settings,{...f.deps,act:async(...args)=>{
    await f.deps.act(args[0],args[1],args[2],args[3]);if(args[2]==='submit')f.state.value='rejected_closed';
  }});
  t.after(()=>a.shutdown());const run=a.start(body);
  const result=await settled(a);
  assert.equal(result.status,'rejected');assert.equal(result.closedSource,'official');assert.equal(result.events.at(-1)?.actor,'官网');assert.equal(result.canContinue,false);
  assert.equal(f.calls.filter(action=>action==='submit').length,1);assert.throws(()=>a.start(body),/记录/);assert.throws(()=>a.resume({id:run.id}));
});
test('human verification of the specific rejection is labeled separately from an automatic receipt',async t=>{
  const f=fixture(t);f.state.failSubmit=true;const a=new RedApplicationAgent(f.settings,f.deps);t.after(()=>a.shutdown());const run=a.start(body);await settled(a);
  const result=a.reportClosed(run.id,true)!;assert.equal(result.status,'rejected');assert.equal(result.closedSource,'user');assert.equal(result.events.at(-1)?.actor,'用户');assert.throws(()=>a.start(body),/记录/);
});
