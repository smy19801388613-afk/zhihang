import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { Store } from '../server/store.ts';
import type { RedApplicationView } from '../server/red-application-agent.ts';

const server = await createServer({ server: { host: '127.0.0.1', port: 0, watch: null, hmr: false } });
await server.listen();
const origin = new URL(server.resolvedUrls!.local[0]).origin;
const browser = await chromium.launch({ headless: true, executablePath: [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', chromium.executablePath(),
].find(existsSync) });
try {
  const workspace = new Store(':memory:').read();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const file = { name: '模拟简历.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nfixture\n%%EOF') };
  const url = 'https://job.xiaohongshu.com/campus/position/12345';
  type View = RedApplicationView & {conversation?:{role:'assistant'|'user';text:string}[]};
  let run: View | null = null;
  const prompt = '你能在申请表里展开主简历的预览入口吗？';
  const userText = '打开后是岗位介绍，没有看到预览入口。';
  const agentText = '请点击「打开本次申请表」，查看联系方式前的简历区。';
  const formNotice = '模拟官网要求验证，请在职航专用窗口完成后返回。';
  let lastReplyFailed = false, focusCount = 0, replyCount = 0;
  let starts = 0, continues = 0, answers = 0;
  const fixture: RedApplicationView = {
    id: 'fixture-run', positionId: '12345', url, fileName: file.name, expectedTitle: '模拟运营实习生',
    status: 'paused' as const, message: '请在职航浏览器完成登录。', needsFile: false, canContinue: true, canEnd: true,
    events: [{ at: new Date().toISOString(), action: '打开官网申请表', actor: '职航 Agent' }],
  };
  await page.route('**/*', async route => {
    const request = route.request();
    const target = new URL(request.url());
    if (target.origin !== origin) return route.abort();
    if (!target.pathname.startsWith('/api/')) return route.continue();
    let result: unknown = {};
    switch (target.pathname) {
      case '/api/state': result = workspace; break;
      case '/api/status': result = { mode: 'demo', browserAvailable: false }; break;
      case '/api/real-applications': result = { runs: [] }; break;
      case '/api/web-assistant': result = null; break;
      case '/api/red-application': result = run; break;
      case '/api/red-application/start':
        starts++;
        assert.deepEqual(request.postDataJSON(), { url, fileName: file.name, pdfBase64: file.buffer.toString('base64'), confirmed: true });
        run = fixture;
        return route.abort('connectionreset'); // Server accepted the request before the response was lost.
      case '/api/red-application/continue':
        continues++;
        if(run?.question?.id==='restart') {
          assert.deepEqual(request.postDataJSON(),{id:fixture.id,fileName:file.name,pdfBase64:file.buffer.toString('base64')});
        } else assert.deepEqual(request.postDataJSON(), { id: fixture.id });
        run = {...fixture, canContinue:false, message:'等待你的回答', question:{
          id:'preview', prompt,
          options:[{id:'check-preview',label:'官网页面已调整，重新核对'}]
        }};
        result=run; break;
      case '/api/red-application/focus':
        focusCount++;
        assert.deepEqual(request.postDataJSON(), {id:fixture.id});
        result = {...run, formNotice}; break;
      case '/api/red-application/reply':
        replyCount++;
        if(run?.question?.id==='restart') {
          assert.deepEqual(request.postDataJSON(),{id:fixture.id,questionId:'restart',text:'应该选哪个文件？'});
          run={...run,conversation:[{role:'user',text:'应该选哪个文件？'},{role:'assistant',text:'请重新选择原来授权的简历文件。'}]};
          result=run;break;
        }
        assert.deepEqual(request.postDataJSON(),{id:fixture.id,questionId:'preview',text:userText});
        if (!lastReplyFailed) {
          lastReplyFailed=true;
          return route.fulfill({status:503,json:{error:'模拟连接暂时不可用。'}});
        }
        run={...run!,conversation:[{role:'user',text:userText},{role:'assistant',text:agentText}]};
        result=run; break;
      case '/api/red-application/answer':
        answers++;
        if (run?.question?.id === 'preview') {
          assert.deepEqual(request.postDataJSON(),{id:fixture.id,questionId:'preview',optionId:'check-preview'});
          run={...run,question:{id:'question-a',prompt:'哪个上传栏是这份岗位申请的主简历？',
            options:[{id:'opt-a',label:'联系信息前的附件栏'},{id:'rescan',label:'重新识别页面'}]}};
          result=run; break;
        }
        assert.deepEqual(request.postDataJSON(),{id:fixture.id,questionId:'question-a',optionId:'opt-a'});
        run = { ...fixture, status: 'uncertain', canContinue: false, canEnd: false, message: '官网尚未显示成功回执。' };
        result = run;
    }
    return route.fulfill({ json: result });
  });
  await page.goto(origin + '/?view=applications');
  const panel = page.getByRole('region', { name: '小红书官网投递' });
  const start = panel.getByRole('button', { name: '授权职航 Agent 投递此岗位' });
  const link = panel.getByLabel('小红书官网岗位链接');
  assert.equal(await start.isDisabled(), true);
  await link.fill('https://sometest.invalid/campus/position/12345');
  await panel.getByLabel('投递使用的简历').selectOption('local');
  await panel.getByLabel('本地 PDF 简历').setInputFiles(file);
  assert.equal(await start.isDisabled(), true);
  await link.fill(url + '?source=fixture#top');
  await start.click();
  await panel.getByText('请在职航浏览器完成登录。').waitFor();
  assert.equal(await start.count(), 0);
  await panel.getByText(/职航 Agent 操作记录/).click();
  await panel.getByText('打开官网申请表', { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 780 });
  const overflow = await panel.evaluate(el => el.scrollWidth > el.clientWidth);
  assert.equal(overflow, false);
  await page.reload();
  await panel.getByRole('button', { name: '让职航 Agent 继续' }).click();
  await panel.getByText(prompt).waitFor();
  assert.equal(await panel.getByRole('button',{name:'让职航 Agent 继续'}).count(),0);
  await page.goto(origin+'/?view=profile');
  await page.getByRole('button',{name:'查看问题'}).click();
  const reply=panel.getByRole('textbox',{name:'回复职航 Agent'});
  const send=panel.getByRole('button',{name:'发送回复'});
  await reply.waitFor();
  assert.equal(await send.isDisabled(),true);
  assert.equal(await panel.getByRole('radio').count(),0);
  assert.equal(await panel.getByRole('link',{name:fixture.expectedTitle}).count(),0);
  await reply.fill('   ');
  assert.equal(await send.isDisabled(),true);
  await reply.fill(userText);
  await panel.getByRole('button',{name:'打开本次申请表'}).click();
  await panel.getByText(formNotice).waitFor();
  // Await an actual scheduled poll in the mounted production panel.
  await page.waitForResponse(r=>new URL(r.url()).pathname==='/api/red-application' && r.request().method()==='GET');
  assert.equal(await reply.inputValue(), userText);
  assert.equal(await send.isEnabled(),true);
  assert.equal(await panel.getByText(formNotice).isVisible(),true);
  await send.click();
  await panel.getByText('模拟连接暂时不可用。').waitFor();
  assert.equal(await reply.inputValue(),userText);
  await send.click();
  const conversation=panel.getByRole('log',{name:'与职航 Agent 的对话'});
  await conversation.getByText(userText).waitFor();
  await conversation.getByText(agentText).waitFor();
  assert.equal(await reply.inputValue(),'');
  assert.equal(await send.isDisabled(),true);
  assert.equal(answers,0);
  assert.equal(await panel.evaluate(el=>el.scrollWidth>el.clientWidth),false);
  await page.setViewportSize({width:1280,height:850});
  mkdirSync('test-results',{recursive:true});
  await panel.screenshot({path:'test-results/red-application-reply-desktop.png',animations:'disabled'});
  await panel.getByRole('button',{name:'官网页面已调整，重新核对'}).click();
  await panel.getByText('哪个上传栏是这份岗位申请的主简历？').waitFor();
  await conversation.getByText(userText).waitFor();
  const option=panel.getByRole('radio',{name:'联系信息前的附件栏'});
  const dimensions=await option.evaluate(el=>{
    const radio=el.getBoundingClientRect(), text=el.nextElementSibling!.getBoundingClientRect();
    return {width:radio.width,height:radio.height,gap:text.left-radio.right};
  });
  assert.ok(dimensions.width>=14 && dimensions.width<=20 && dimensions.height<=20 && dimensions.height>=14,JSON.stringify(dimensions));
  assert.ok(dimensions.gap>=4 && dimensions.gap<=12,JSON.stringify(dimensions));
  await option.check();
  assert.equal(answers,1);
  await panel.getByRole('button',{name:'发送选中回答'}).click();
  await panel.getByText('结果待核实', { exact: true }).waitFor();
  assert.equal(await panel.getByText('官网已确认投递', { exact: true }).count(), 0);
  await panel.getByRole('button', { name: '投递其他岗位' }).click();
  await link.fill(url);
  await panel.getByLabel('投递使用的简历').selectOption('local');
  await panel.getByLabel('本地 PDF 简历').setInputFiles(file);
  assert.equal(await start.isDisabled(), true);
  run={...fixture,needsFile:true,question:{id:'restart',options:[],prompt:'任务已暂停，你想了解什么？'}};
  await page.goto(origin+'/?view=applications');
  const resume=panel.getByRole('button',{name:'让职航 Agent 继续'});
  await resume.waitFor();assert.equal(await resume.isDisabled(),true);
  await panel.getByLabel('本地 PDF 简历').setInputFiles(file);
  await reply.fill('应该选哪个文件？');await send.click();
  await conversation.getByText('请重新选择原来授权的简历文件。').waitFor();
  assert.equal(await resume.isEnabled(),true);
  await resume.click();
  await panel.getByText(prompt).waitFor();
  assert.deepEqual([starts,continues,focusCount,replyCount,answers],[1,2,1,3,2]);
  console.log('PASS: local UI verified the application-window action, free replies and retained drafts, visible dialogue, fallback and radio choices, layout, and duplicate prevention.');
} finally {
  await browser.close();
  await server.close();
}
