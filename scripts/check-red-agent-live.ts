// Opt-in live model check. The browser has no network route to the employer:
// every browser request is intercepted; only two synthetic HTML pages can load.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { RedApplicationAgent } from '../server/red-application-agent.ts';
import { SettingsManager } from '../server/model-settings.ts';
import { executablePaths } from '../server/browser.ts';
import { detail, apply, form, title, pdf } from '../tests/fixtures/red-application.ts';

if (!process.argv.includes('--run')) {
  console.log('此验收会调用已连接的模型。仅使用合成简历和本机测试页面。传入 --run 开始。');
  process.exit(0);
}
const dir = join(process.cwd(),'test-results');
await mkdir(dir,{recursive:true});
const dataDir = await mkdtemp(join(dir,'red-agent-live-'));
const model = new SettingsManager(join(process.cwd(),'data'),process.env);
const browser = await chromium.launch({executablePath:executablePaths()[0],headless:true});
const ctx=await browser.newContext({serviceWorkers:'block'});
const ambiguous=process.argv.includes('--ambiguous');
const clearForm=form().replace('<div><span id="filename">','<div><h2>主简历</h2><span id="filename">');
const ambiguousForm=`<a href="${new URL(detail).pathname}">${title}</a>
  <h1>投递简历</h1><section><label>上传附件<input type="file" accept=".pdf"></label></section>
  <section><label>上传附件<input type="file" accept=".pdf"></label></section>
  <h2>联系信息</h2><button>提交</button>`;
let requests=0;
await ctx.route('**/*', async route=>{
  const url=route.request().url();
  if (route.request().method()!=='GET' || (url!==detail && url!==apply)) return route.abort();
  requests++;
  return route.fulfill({contentType:'text/html;charset=utf-8',body:url===apply?(ambiguous?ambiguousForm:clearForm):`<h1>${title}</h1><button onclick="location.href='${apply}'">投递简历</button>`});
});
const agent=new RedApplicationAgent({env:()=>model.env(),dataDir,origins:[]},{
  open:async (_profile,url)=>{const page=await ctx.newPage();await page.goto(url);return {page,latest:()=>page,close:()=>ctx.close()};}
});
try {
  let run=agent.start({url:detail,expectedTitle:title,fileName:pdf.name,pdfBase64:pdf.buffer.toString('base64'),confirmed:true});
  const start=Date.now();
  while(run.status==='running' && Date.now()-start<240000){
    await new Promise(done=>setTimeout(done,300));run=agent.view()!;
  }
  console.log(JSON.stringify({test:'isolated recruitment page and synthetic file',model:model.env().MODEL_NAME,status:run.status,actions:run.events.map(e=>[e.actor,e.action]),browserRequestsHandledLocally:requests},null,2));
  if(ambiguous){
    assert.equal(run.status,'paused',run.message);
    assert.ok(run.question?.prompt && run.question.options.length>0,'the product asks the user');
    assert.equal(run.canContinue,false);
    assert.ok(!run.events.some(e=>e.actor==='职航浏览器' && e.action.includes('已执行') && /上传|提交/u.test(e.action)));
  } else {
    assert.equal(run.status,'submitted',run.message);
    assert.ok(run.events.some(e=>e.actor==='职航 Agent' && e.action.includes('上传')));
  }
} finally {await agent.shutdown();await browser.close();}
