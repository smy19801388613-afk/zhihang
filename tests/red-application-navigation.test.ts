import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { before, after, test, type TestContext } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { executablePaths } from '../server/browser.ts';
import { RedApplicationAgent } from '../server/red-application-agent.ts';
import { presentRedForm, formNotice, loginNotice } from '../server/red-application-navigation.ts';
import { detail, apply, position } from './fixtures/red-application.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch({executablePath:executablePaths()[0],headless:true});});
after(async()=>{await browser?.close();});
async function fixture(t:TestContext, redirect?:string, detailOnForm=false) {
  const ctx=await browser.newContext({serviceWorkers:'block'});t.after(()=>ctx.close());
  const requests:{url:string;method:string}[]=[];
  await ctx.route('**/*',async req=>{
    const url=req.request().url();
    requests.push({url,method:req.request().method()});
    let body='<button onclick="window.wasClicked=true">投递简历</button>';
    if (url===apply&&redirect) return req.fulfill({status:302,headers:{location:redirect}});
    if (url.includes('/login')) body='<h2>请先登录</h2>';
    else if (url.endsWith('/apply')&&!detailOnForm)body='<label>草稿<input type="text"></label><input type="file"><button onclick="window.wasClicked=true">提交</button>';
    return req.fulfill({contentType:'text/html;charset=utf-8',body});
  });
  const tabs=new Set<Page>();
  async function newTab(){const p=await ctx.newPage();tabs.add(p);return p;}
  let current=await newTab();
  async function go(){return presentRedForm(current,tabs,detail,position,newTab,p=>{current=p;});}
  return {newTab,current:()=>current,go,requests,tabs,choose:(p:Page)=>{current=p;}};
}
test('detail opens exactly one application form and subsequent focus preserves the form and draft',async t=>{
  const f=await fixture(t);
  const initial=f.current();await initial.goto(detail);
  assert.equal(await f.go(),formNotice);
  const form=f.current();
  assert.notEqual(form,initial);assert.equal(form.url(),apply);
  await form.getByLabel('草稿').fill('仅在本机的草稿');
  const other=await f.newTab();await other.goto(detail.replace(position,'9999')+'/apply');
  f.choose(initial);
  assert.equal(await f.go(),formNotice);
  assert.equal(f.current(),form);
  assert.equal(await form.getByLabel('草稿').inputValue(),'仅在本机的草稿');
  assert.equal(await f.go(),formNotice);
  assert.equal(f.tabs.size,3);
  assert.equal(f.requests.filter(r=>r.url===apply).length,1);
  assert.ok(f.requests.every(r=>r.method==='GET'));
  assert.equal(await form.locator('input[type="file"]').inputValue(),'');
  assert.equal(await form.evaluate(()=>Reflect.has(window,'wasClicked')),false);
});
test('direct form navigation respects an official login redirect and leaves its screen open',async t=>{
  const login='https://job.xiaohongshu.com/login';
  const f=await fixture(t,login);await f.current().goto(detail);
  assert.equal(await f.go(),loginNotice);assert.equal(f.current().url(),login);
  const count=f.tabs.size;
  assert.equal(await f.go(),loginNotice);assert.equal(f.tabs.size,count);
  assert.ok(f.requests.every(r=>r.method==='GET'));
});
test('wrong job redirect and a detail-only screen at the form URL cannot report an open application form',async t=>{
  const f=await fixture(t,detail.replace(position,'54321')+'/apply');await f.current().goto(detail);
  await assert.rejects(f.go(),/未显示这笔岗位的申请表/);
  assert.match(f.current().url(),/54321/);
  await assert.rejects(presentRedForm(f.current(),f.tabs,detail,'54321',f.newTab,()=>{}),/岗位链接不匹配/);
  const onlyDetail=await fixture(t,undefined,true);await onlyDetail.current().goto(apply);
  await assert.rejects(onlyDetail.go(),/未显示这笔岗位的申请表/);
});
test('opening a closed or restarted paused task only restores its bound form and never runs the application',async t=>{
  const f=await fixture(t);
  const dataDir=mkdtempSync(join(tmpdir(),'red-focus-'));
  const file=join(dataDir,'red-application.sqlite');
  const id=randomUUID();
  const db=new DatabaseSync(file);
  const record={id,positionId:position,url:detail,digest:'synthetic',status:'paused',events:[],submitStarted:false,message:'等待核对'};
  db.exec('CREATE TABLE runs(id TEXT PRIMARY KEY,pos TEXT NOT NULL,data TEXT NOT NULL)');
  db.prepare('INSERT INTO runs VALUES(?,?,?)').run(id,position,JSON.stringify(record));db.close();
  let opened=0, actions=0;
  const agent=new RedApplicationAgent({env:()=>({}),origins:[],dataDir},{
    open:async(_profile,url)=>{
      assert.equal(url,apply);opened++;
      const page=await f.newTab();f.choose(page);await page.goto(url);
      return {page,latest:f.current,close:()=>page.close(),presentForm:(target,pos)=>{
        assert.equal(target,detail);assert.equal(pos,position);return f.go();
      }};
    },act:async()=>{actions++;throw Error('must not act');},upload:async()=>{actions++;throw Error('must not upload');},
    observe:async()=>{actions++;throw Error('must not run or inspect a PDF');},
  });
  t.after(async()=>{await agent.shutdown();unlinkSync(file);rmdirSync(dataDir);});
  await assert.rejects(agent.focus(randomUUID()),/暂停/);assert.equal(opened,0);
  const result=await agent.focus(id);
  assert.equal(result.formNotice,formNotice);assert.equal(result.status,'paused');assert.equal(result.needsFile,true);
  assert.equal(result.events.length,0);
  await agent.focus(id);assert.equal(opened,1);
  await f.current().close();await agent.focus(id);
  assert.equal(opened,2);assert.equal(actions,0);
});
