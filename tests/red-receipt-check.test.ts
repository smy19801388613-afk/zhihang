import assert from 'node:assert/strict';
import {after,before,test,type TestContext} from 'node:test';
import {chromium,type Browser} from 'playwright';
import {executablePaths} from '../server/browser.ts';
import {inspectRedReceipt} from '../server/red-receipt-check.ts';
import {existingOnDetail,observeRed,readOnlyApplyReceipt} from '../server/red-application-browser.ts';
import {detail,apply,position,title} from './fixtures/red-application.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch({headless:true,executablePath:executablePaths()[0]});});
after(async()=>{await browser?.close();});
const records='https://job.xiaohongshu.com/campus/my/applications';
const entry='<nav><a href="'+records+'">我的投递</a></nav>';
const other='/campus/position/998877';
const row=(name:string,status:string,link='')=>'<article><h3>'+(link?'<a href="'+link+'">'+name+'</a>':name)+'</h3><span>'+status+'</span></article>';
async function fixture(t:TestContext,content:string,history=''){
  const ctx=await browser.newContext({serviceWorkers:'block'});t.after(()=>ctx.close());
  const urls:{url:string;method:string}[]=[];
  await ctx.route('**/*',async r=>{
    const url=r.request().url();urls.push({url,method:r.request().method()});
    const body=url===detail?content:url===records?history:url===apply?'<textarea>未保存的测试草稿</textarea>':'<p>不支持的页面</p>';
    await r.fulfill({contentType:'text/html;charset=utf-8',body});
  });
  const original=await ctx.newPage();await original.goto(apply);
  return {urls,check:async()=>{
    const result=await inspectRedReceipt(original,position,detail,title);
    assert.equal(await original.locator('textarea').inputValue(),'未保存的测试草稿');
    assert.equal(original.url(),apply);assert.equal(ctx.pages().length,1);
    assert.ok(urls.every(v=>v.method==='GET'&&[apply,detail,records].includes(v.url)),JSON.stringify(urls));
    return result;
  }};
}
test('detail receipt is associated with the authorised job and leaves the original application untouched',async t=>{
  const f=await fixture(t,'<article><h1>'+title+'</h1><button disabled>已投递</button></article>');
  assert.deepEqual(await f.check(),{confirmed:true,source:'detail',message:'本岗位官网详情已显示「已投递」。'});
});
test('hydrated compound button on the authorised detail beats a first-render records menu; the button is never clicked',async t=>{
  const f=await fixture(t,entry+'<article><h1>'+title+'</h1><button id="cta" onclick="location.href=\'/submit\'">投递简历</button></article><script>setTimeout(()=>cta.innerHTML="<span>已投递，</span><span>查看进展</span>",650)</script>');
  const r=await f.check();assert.equal(r.confirmed,true);assert.equal(r.source,'detail');
  assert.match(r.message,/已投递，查看进展/);assert.ok(!f.urls.some(v=>v.url===records));
});
test('read-only verification reuses the exact live 23087 detail or progress tab, including the intern/non-intern URL variants',async t=>{
  const ctx=await browser.newContext({serviceWorkers:'block'});t.after(()=>ctx.close());
  const id='23087',title='产品实习生 （AI产品方向）',base='https://job.xiaohongshu.com/campus';
  const detail=base+'/intern/position/'+id,apply=base+'/position/'+id+'/apply';
  const urls:string[]=[];
  await ctx.route('**/*',async r=>{urls.push(r.request().url());await r.fulfill({contentType:'text/html;charset=utf-8',body:'<main></main>'});});
  const page=await ctx.newPage();await page.goto(detail);
  const card=(t:string,button:string)=>'<article><h1>'+t+'</h1>'+button+'</article>';
  const positive='<button><span>已投递，查看进展</span></button>';
  await page.setContent(card(title,positive));assert.equal((await inspectRedReceipt(page,id,detail,title)).source,'detail');
  for(const html of [card(title,'<button>没有投过</button>'),card(title,positive+'<b>未投递</b>'),card('另一产品实习生',positive),
    card(title,'<button>投递简历</button>')+'<aside>'+card(title,positive)+'</aside>']){
    await page.setContent(html);assert.equal(await existingOnDetail(page,id,title),false,html);
  }
  await page.goto(apply);
  const pageHtml=(href:string,name:string,state:string,edit='')=>'<nav><a href="'+href+'">'+name+'</a></nav><main><b>'+state+'</b><button>查看简历附件</button><h3>完善投递信息</h3>'+edit+'</main>';
  for(const [html,expected] of [
    [pageHtml(detail,title,'投递成功'),true],
    [pageHtml(detail,title,'投递成功','<button>提交</button>'),false],
    [pageHtml(detail,title,'未投递'),false],[pageHtml(detail,title,'没有投过'),false],
    [pageHtml(detail.replace(id,'23086'),title,'投递成功'),false],[pageHtml(detail,'别的产品实习生','投递成功'),false],
    ['<aside>'+pageHtml(detail,title,'投递成功')+'</aside>',false],
  ] as const){
    await page.setContent(html);assert.equal(await readOnlyApplyReceipt(page,id,title),expected);
    if(expected){
      assert.equal((await inspectRedReceipt(page,id,detail,title)).source,'progress');
      assert.equal((await observeRed(page,id,'test.pdf',{agentMode:true,expectedTitle:title})).state,'submitted');
    }
  }
  assert.deepEqual(urls,[detail,apply]);assert.equal(ctx.pages().length,1);
});
test('personal menu reveals real record URL; exact title and visible row status confirm a receipt on a closed job',async t=>{
  const menu='<header><button type="button" aria-label="用户菜单" onclick="document.getElementById(\'history\').hidden=false">头像</button><div hidden id="history">'+entry+'</div></header>';
  const f=await fixture(t,menu+row(title,'岗位已关闭'),'<h1>投递记录</h1>'+row('另一个岗位','面试中',other)+row(title,'简历筛选中'));
  const r=await f.check();assert.equal(r.confirmed,true);assert.equal(r.source,'records');assert.equal(r.closed,true);
  assert.match(r.message,/简历筛选中/);
});
test('record with the exact job link proves the application even when its title is abbreviated',async t=>{
  const f=await fixture(t,entry+row(title,'投递简历'),'<h1>我的投递</h1>'+row('简称','面试已安排',detail));
  assert.equal((await f.check()).confirmed,true);
});
test('wrong job, hidden state, recommendation, an unsubmitted draft and an empty progress step cannot confirm',async t=>{
  const f=await fixture(t,entry+row(title,'投递简历')+'<aside>'+row('相似岗位','岗位已关闭',other)+row('相似岗位','已投递',other)+'</aside>',
    row(title,'简历筛选中',other)+row(title,'草稿',detail)+row('其他','面试中',other)+'<article><h3>'+title+'</h3><span>简历筛选</span><span hidden>已投递</span></article>');
  const r=await f.check();assert.equal(r.confirmed,false);assert.equal(r.closed,undefined);
});
test('closed posting alone is not a receipt; POST and offsite record destinations are never followed',async t=>{
  const f=await fixture(t,row(title,'停止招聘')+'<nav><a href="https://example.invalid/x">我的投递</a></nav><script>fetch("/submit",{method:"POST"}).catch(()=>{});</script>');
  const r=await f.check();assert.equal(r.confirmed,false);assert.equal(r.closed,true);
});
test('login requirement stays unconfirmed',async t=>{
  const f=await fixture(t,entry+row(title,'投递简历'),'<h1>请先登录</h1>');
  const r=await f.check();assert.equal(r.confirmed,false);assert.match(r.message,/登录/);
});
