import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { executablePaths } from '../server/browser.ts';
import { WebAssistant, recruitmentUrl } from '../server/web-assistant.ts';
import { noteStage,track,progress } from '../server/task-progress.ts';
import type { ResumeVersion } from '../shared/types.ts';

test('recruitment browser only opens trusted official HTTPS addresses',()=>{
  assert.equal(recruitmentUrl('https://job.xiaohongshu.com/campus/position/22917').hostname,'job.xiaohongshu.com');
  for(const url of ['http://job.xiaohongshu.com/','https://job.xiaohongshu.com.example.com','https://localhost','https://me@jobs.bytedance.com','file:///etc/test','https://job.xiaohongshu.com:444/']) assert.throws(()=>recruitmentUrl(url));
});
test('progress belongs to its request, changes on the actual stage and clears after failure',async()=>{
 const id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
 await assert.rejects(track(id,'demo','准备',async()=>{await Promise.resolve();noteStage('已经读到表单');assert.equal(progress(id)?.stage,'已经读到表单');throw new Error('failed');}));assert.equal(progress(id),undefined);
});
test('approved web assistant maps fields via the model, verifies the document and fills only selected inputs', {skip:!executablePaths().length},async t=>{
  const resume={id:'r',version:2,approved:true,stale:false,profile:{name:'测试甲',email:'private@example.test',availability:'2027.01.01 起，每周5天，可持续6个月'}} as ResumeVersion;
  const browser=await chromium.launch({executablePath:executablePaths()[0],headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage(),url='https://job.xiaohongshu.com/campus/position/999';
  await page.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:'<form><label>姓名<input id="name"></label><label>邮箱<input id="email" type="email"></label><label>验证码<input></label><button>提交</button></form>'}));
  let calls=0;
  t.mock.method(globalThis,'fetch',async (_u:unknown,init:RequestInit)=>{
    calls++;const body=String(init.body);assert.doesNotMatch(body,/测试甲|private@example|验证码/);
    const data=JSON.parse(JSON.parse(body).messages.at(-1).content).data;
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({fields:data.fields.map((f:{id:string;label:string})=>({id:f.id,key:f.label==='姓名'?'name':'email'}))})}}]}));
  });
  const agent=new WebAssistant(()=>resume,()=>({MODEL_BASE_URL:'https://model.example/v1',MODEL_NAME:'test',MODEL_API_KEY:'test'}),async()=>{await page.goto(url);return {page,close:()=>page.close()};});
  t.after(()=>agent.close());
  const s=(await agent.start('r',url))!;
  const first=(await agent.inspect(s.id))!.plan!;
  assert.equal(first.mode,'Agent 已规划');assert.equal(first.fields.length,2);assert.equal(calls,1);
  const email=first.fields.find(f=>f.label==='邮箱')!;
  const filled=await agent.fill(s.id,first.id,[email.id]);assert.match(filled!.status,/已填写 1 项/);
  assert.equal(await page.locator('#name').inputValue(),'');assert.equal(await page.locator('#email').inputValue(),resume.profile.email);
  await assert.rejects(agent.fill(s.id,first.id,[email.id]),/重新识别/);
  const next=(await agent.inspect(s.id))!.plan!;
  await page.goto(url+'?different=1');await assert.rejects(agent.fill(s.id,next.id,[next.fields[0].id]),/变化/);
  resume.stale=true;await assert.rejects(agent.inspect(s.id),/有效/);
});
