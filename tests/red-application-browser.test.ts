import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { executablePaths } from '../server/browser.ts';
import { actRed, observeRed, readRedDetailTitle, verifyRedTitle } from '../server/red-application-browser.ts';

import {discoverRedUploadOptions,uploadRedOption,readRedSelection,readRedUploadProof,snapshotRedPreview,bindRedPreviewConfirmation,recoverRedUploadSelection} from '../server/red-upload-options.ts';
import { position, title, detail, apply, pdf, form } from './fixtures/red-application.ts';

let browser: Browser;
before(async () => { browser = await chromium.launch({executablePath:executablePaths()[0], headless:true}); });
after(async () => { await browser?.close(); });
async function fixture(url = apply, content = form()): Promise<Page> {
  const page = await browser.newPage();
  await page.route('**/*', r => r.fulfill({contentType:'text/html;charset=utf-8',body:content}));
  await page.goto(url);
  return page;
}

test('RED agent binds the authorized title to the vacancy and opens the official apply action', async () => {
  const page = await fixture(detail, `<h1>${title}</h1><a>登录</a><button onclick="location.href='/campus/position/12345/apply'">投递简历</button>`);
  try {
    assert.equal(await verifyRedTitle(page,position,'增长运营实习生 － 运动方向'),true);
    assert.equal(await verifyRedTitle(page,position,'设计'),false);
    assert.equal((await observeRed(page,position,pdf.name)).state,'detail');
    await actRed(page,position,'open_apply',pdf);
    assert.equal(page.url(), apply);
  } finally { await page.close(); }
});

test('RED main PDF, parse choice, populated composite fields and one verified receipt', async () => {
  const page = await fixture();
  try {
    assert.equal(await verifyRedTitle(page,position,title),true);
    await page.locator('#optionalName').evaluate((el,name)=>{el.textContent=name;},pdf.name);
    const before = await observeRed(page,position,pdf.name);
    assert.equal(before.state,'need_upload');
    assert.equal(Object.isFrozen(before),true);
    await assert.rejects(actRed(page,position,'submit',pdf));
    await actRed(page,position,'upload_pdf',pdf);
    assert.equal((await observeRed(page,position,pdf.name)).state,'parse_prompt');
    await actRed(page,position,'keep_form',pdf);
    const ready = await observeRed(page,position,pdf.name);
    assert.equal(ready.state,'ready',JSON.stringify(ready));
    assert.doesNotMatch(JSON.stringify(ready), /合成|12345/);
    await actRed(page,position,'submit',pdf);
    assert.equal((await observeRed(page,position,pdf.name)).state,'submitted');
    await assert.rejects(actRed(page,position,'submit',pdf));
    assert.equal(await page.locator('body').getAttribute('data-clicks'),'1');
    assert.equal(await page.locator('#optional').inputValue(),'');
  } finally { await page.close(); }
});

test('existing application requires the exact progress button on the official target detail card',async()=>{
  const button='<button><span>已投递，查看进展</span></button>';
  const card=(heading:string,btn:string)=>'<section class="job-card"><div><span>'+heading+'</span><p>职位类型：运营</p><p>工作地点：北京市</p></div><div>'+btn+'</div></section>';
  const page=await fixture(detail,card(title,button));
  const read=async()=>(await observeRed(page,position,pdf.name,{agentMode:true,expectedTitle:title})).state;
  try{
    assert.equal(await read(),'already_applied');
    assert.equal((await observeRed(page,position,pdf.name,{agentMode:true})).state,'already_applied');
    for(const cta of ['<div class="card-actions"><span>已投递，查看进展</span></div>','<a href="/campus/my/application">已投递，查看进展</a>']){
      await page.setContent(card(title,cta));assert.equal(await read(),'already_applied');
    }
    await page.setContent(card('创新产品增长运营实习生（海外留学生优先）可线上',button));
    assert.equal((await observeRed(page,position,pdf.name,{agentMode:true,expectedTitle:'创新产品增长运营实习生(海外留学生优先)\u200b可线上'})).state,'already_applied');
    for(const html of [
      card(title,'<button>未投递，查看进展</button>'),card(title,'<button>查看进展</button>'),
      card(title,'<a href="https://other.example.test/">已投递，查看进展</a>'),
      card(title,'<button hidden>已投递，查看进展</button>'),card('其他运营实习生',button),
      '<div>'+card(title,'')+card('其他运营实习生',button)+'</div>',
      '<section><h1>'+title+'</h1><div class="recommend">'+button+'</div></section>',
      '<section><h1>'+title+'</h1><article><a href="/campus/position/67890">其他岗位</a>'+button+'</article></section>',
      '<section><h1>'+title+'</h1><div><h2>其他运营实习生</h2>'+button+'</div></section>'
    ]){await page.setContent(html);assert.notEqual(await read(),'already_applied',html);}
    for(const url of [apply,detail.replace(position,'67890'),detail.replace('job.xiaohongshu.com','other.example.test')]){
      await page.goto(url);await page.setContent(card(title,button));assert.notEqual(await read(),'already_applied',url);
    }
  }finally{await page.close();}
});

test('public title diagnostic binds identical breadcrumb and plain-text card title to the vacancy metadata',async()=>{
  const page=await fixture(detail,`<header><nav>职位列表 / <span>${title}</span></nav></header>
    <section><div><div><span>${title}</span></div><div><span>职位类型：</span><span>内容运营</span> <span>工作地点：北京市</span></div></div>
    <span>加入志愿清单</span><button>投递简历</button></section>
    <article class="recommend-card"><a href="/campus/position/777"><h1>推荐职位增长工程师</h1></a></article>
    <aside>个人信息</aside>`);
  try {
    assert.equal(await readRedDetailTitle(page,position),title);
    assert.equal(await verifyRedTitle(page,position,title),true);
    assert.equal(await verifyRedTitle(page,position,'推荐职位增长工程师'),false);
    await page.setContent('<nav><h1>用户运营</h1></nav><form><h1>工程师</h1></form><button>投递简历</button>');
    assert.equal(await readRedDetailTitle(page,position),null);
    await page.goto(apply);
    assert.equal(await readRedDetailTitle(page,position),null);
  } finally { await page.close(); }
});

test('RED pauses for declarations, omitted phone despite country code, non-unique upload and incorrect target', async () => {
  const page = await fixture();
  try {
    await page.locator('#filename').evaluate((el,name)=>{el.textContent=name;},pdf.name);
    await page.locator('input[type=tel]').evaluate(el=>{(el as HTMLInputElement).value='';});
    assert.match((await observeRed(page,position,pdf.name)).evidence,/手机号/);
    await page.locator('input[type=tel]').evaluate(el=>{(el as HTMLInputElement).value='secret-new';});
    await page.locator('footer').evaluate(el=>el.insertAdjacentHTML('beforebegin','<label><input type="checkbox">本人承诺上述信息真实</label>'));
    assert.match((await observeRed(page,position,pdf.name)).evidence,/声明/);
    await assert.rejects(actRed(page,position,'submit',pdf));
    await page.getByRole('checkbox').check();
    assert.equal((await observeRed(page,position,pdf.name)).state,'ready');
    await page.locator('#upload').evaluate(el=>el.remove());
    await page.locator('#optionalName').evaluate(el=>el.insertAdjacentHTML('afterend','<button>上传简历</button>'));
    assert.equal((await observeRed(page,position,pdf.name)).state,'unknown');
    await assert.rejects(actRed(page,position,'upload_pdf',pdf));
    assert.equal((await observeRed(page,'67890',pdf.name)).state,'unknown');
    assert.equal(await verifyRedTitle(page,'67890',title),false);
    await page.goto('https://other.example/campus/position/12345/apply');
    assert.equal((await observeRed(page,position,pdf.name)).state,'unknown');
  } finally { await page.close(); }
});

test('RED checks redirect receipts inside the matching target confirmation only after a submit attempt',async()=>{
  const page=await fixture();
  try{
    await page.locator('#filename').evaluate((el,name)=>{el.textContent=name;},pdf.name);
    await page.locator('#submit').evaluate(el=>{(el as HTMLButtonElement).onclick=()=>{history.pushState({},'','/campus/done');document.body.innerHTML='<div role="status"><a href="/campus/position/12345">本岗位</a><span>申请成功</span></div>';};});
    await actRed(page,position,'submit',pdf);
    assert.equal((await observeRed(page,position,pdf.name)).state,'submitted');
    await page.locator('a').evaluate(el=>el.setAttribute('href','/campus/position/44444'));
    assert.equal((await observeRed(page,position,pdf.name)).state,'unknown');
  }finally{ await page.close(); }
});

test('RED distinguishes a recommended role application, a loading page and a closed position',async()=>{
  const page=await fixture(detail,'<div class="recommend-card"><a href="/campus/position/999">其他岗位</a><button>已投递</button></div>');
  try {
    assert.equal((await observeRed(page,position,pdf.name)).state,'need_user');
    await page.setContent('<h1>不同岗位</h1><article><a href="/campus/position/22222">'+title+'</a><button>投递简历</button></article>');
    assert.equal(await verifyRedTitle(page,position,title),false);
    assert.equal((await observeRed(page,position,pdf.name)).state,'unknown');
    await page.setContent('<h1>职位详情</h1>');
    assert.equal((await observeRed(page,position,pdf.name)).state,'unknown');
    await page.setContent('<p>职位已下线</p>');
    assert.equal((await observeRed(page,position,pdf.name)).state,'need_user');
  } finally { await page.close(); }
});

test('RED pauses on additional custom required controls and unfamiliar personal declarations',async()=>{
  const page=await fixture();
  try {
    await page.locator('#filename').evaluate((el,name)=>{el.textContent=name;},pdf.name);
    for (const field of [
      '<div role="combobox" aria-required="true" aria-label="新增必填项"></div>',
      '<label class="ant-form-item-required" title="必需信息">必需信息</label><div>请选择</div>',
      '<label>确认已授权相关事项<input type="checkbox"></label>',
      '<select aria-required="true"><option value="">请选择</option></select>'
    ]) {
      await page.locator('footer').evaluate((el,html)=>el.insertAdjacentHTML('beforebegin','<section id="extra">'+html+'</section>'),field);
      assert.equal((await observeRed(page,position,pdf.name)).state,'need_user',field);
      await assert.rejects(actRed(page,position,'submit',pdf));
      await page.locator('#extra').evaluate(el=>el.remove());
    }
  } finally { await page.close(); }
});



test('RED uploads to the primary drop zone when an optional attachment uses the same wording', async () => {
  const page = await fixture();
  try {
    await page.locator('#upload').evaluate(button => {
      const drop = document.createElement('div');
      drop.textContent = '将简历拖到此处，或点击上传';
      drop.onclick = () => document.querySelector<HTMLInputElement>('#main')!.click();
      button.replaceWith(drop);
      document.querySelector('h2')!.insertAdjacentHTML('beforeend','<i aria-hidden="true"></i>');
      document.querySelector('#optionalName')!.insertAdjacentHTML('afterend','<span>将简历拖到此处，或点击上传</span><button>重新上传</button>');
    });
    assert.equal((await observeRed(page,position,pdf.name)).state,'need_upload');
    await actRed(page,position,'upload_pdf',pdf);
    assert.equal((await observeRed(page,position,pdf.name)).state,'parse_prompt');
    assert.equal(await page.locator('#optional').inputValue(),'');
  } finally { await page.close(); }
});

test('agent receives both PDF fields, chooses by opaque ID, and verifies only the selected upload',async()=>{
  const page=await fixture();
  try {
    await page.locator('#main').evaluate(el=>{el.setAttribute('accept','.pdf,.docx');el.insertAdjacentHTML('beforebegin','<span>简历附件</span><span>private@example.com</span>');});
    await page.locator('#optional').evaluate(el=>el.setAttribute('accept','.pdf,.zip,.png'));
    const options=await discoverRedUploadOptions(page,position);
    assert.equal(options.length,2);
    assert.deepEqual(await discoverRedUploadOptions(page,position),options);
    assert.doesNotMatch(JSON.stringify(options),/private|旧附件|合成内容/);
    const primary=options.find(option=>option.labels.includes('简历附件'))!;
    const optional=options.find(option=>option.requirement==='optional')!;
    assert.deepEqual(primary.formats,['docx','pdf']);assert.notEqual(primary.id,optional.id);
    const selected={agentMode:true as const,candidateId:primary.id};
    await assert.rejects(actRed(page,position,'upload_pdf',pdf,{agentMode:true}));
    await assert.rejects(actRed(page,position,'submit',pdf,selected));
    await actRed(page,position,'upload_pdf',pdf,selected);
    assert.equal((await observeRed(page,position,pdf.name,selected)).state,'parse_prompt');
    await actRed(page,position,'keep_form',pdf,selected);
    assert.equal((await observeRed(page,position,pdf.name,selected)).state,'ready');
    assert.equal(await page.locator('#optional').inputValue(),'');
    await page.locator('#main').evaluate(el=>el.replaceWith(el.cloneNode()));
    assert.equal(await readRedSelection(page,position,pdf.name,primary.id),true);
    await page.locator('#filename').evaluate(el=>el.remove());
    await page.locator('#optionalName').evaluate((el,name)=>{el.textContent=name;},pdf.name);
    assert.equal(await readRedSelection(page,position,pdf.name,primary.id),false);
    assert.equal((await observeRed(page,position,pdf.name,selected)).state,'need_user');
    await assert.rejects(actRed(page,position,'upload_pdf',pdf,selected));
  }finally{await page.close();}
});

test('agent cannot use a replaced or repurposed file control',async()=>{
  const page=await fixture();
  try{
    let options=await discoverRedUploadOptions(page,position);
    const old=options.find(o=>o.region==='before_contact')!;
    await page.locator('#main').evaluate(el=>el.replaceWith(el.cloneNode()));
    await assert.rejects(uploadRedOption(page,position,old.id,pdf));
    options=await discoverRedUploadOptions(page,position);
    const current=options.find(o=>o.region==='before_contact')!;
    assert.notEqual(old.id,current.id);
    await page.locator('#main').evaluate(el=>el.insertAdjacentHTML('beforebegin','<b>作品集</b>'));
    await assert.rejects(uploadRedOption(page,position,current.id,pdf));
    const updated=await discoverRedUploadOptions(page,position);
    assert.deepEqual(await discoverRedUploadOptions(page,position),updated);
    await page.locator('#main').evaluate(el=>el.setAttribute('accept','image/png'));
    assert.equal((await discoverRedUploadOptions(page,position)).length,1);
    await page.locator('#optional').evaluate(el=>el.setAttribute('disabled',''));
    assert.equal((await discoverRedUploadOptions(page,position)).length,0);
  }finally{await page.close();}
});

test('real form layout keeps the replace button in its own candidate and separates the optional download formats',async()=>{
  const page=await fixture(apply,`<a href="/campus/intern/position/${position}">${title}</a><div><section><div>
    <input id="primary" type="file" accept=".pdf,.doc,.docx" style="display:none"><button>重新上传</button></div></section>
    <div>联系信息</div><div>补充信息</div><div>教育信息</div>
    <div><span>作品或其他附件</span><span>选填</span><div><div><span>上传附件</span><div><div><span><input type="file" accept=".pdf,.zip,.docx" hidden></span><span>将简历拖到此处，或点击上传</span></div></div></div></div></div></div>`);
  try {
    for (const wrap of [false,true]) {
      if(wrap) await page.locator('#primary').evaluate(el=>{const box=document.createElement('span');box.hidden=true;el.replaceWith(box);box.appendChild(el);});
      const opts=await discoverRedUploadOptions(page,position);
      assert.equal(opts.length,2,JSON.stringify(opts));
      assert.deepEqual(opts.find(o=>o.region==='before_contact')?.labels,['重新上传']);
      assert.equal(opts.find(o=>o.region==='after_contact')?.labels.includes('作品或其他附件'),true);
    }
  }finally{await page.close();}
});
test('a visible upload button can supply a transient chooser inside its selected section',async()=>{
  const page=await fixture(apply,`<a href="/campus/intern/position/${position}">${title}</a>
    <section><b id="fileName"></b><button id="replace">重新上传</button></section><h2>联系信息</h2>
    <section><b>作品或其他附件</b><input type=file></section><script>
    replace.onclick=()=>{const input=document.createElement('input');input.type='file';input.accept='application/pdf';input.onchange=()=>{fileName.textContent=input.files[0].name;};input.click();};</script>`);
  try {
    const opts=await discoverRedUploadOptions(page,position);
    const target=opts.find(o=>o.control==='picker')!;assert.ok(target);
    assert.equal(opts.length,2);
    await uploadRedOption(page,position,target.id,pdf);
    assert.equal(await readRedSelection(page,position,pdf.name,target.id),true);
  }finally{await page.close();}
});

test('read-only recovery verifies a React replacement only in one matching slot',async()=>{
  const page=await fixture();
  try{
    const option=(await discoverRedUploadOptions(page,position)).find(o=>o.region==='before_contact')!;
    await uploadRedOption(page,position,option.id,pdf);
    await page.locator('#filename').evaluate((e,name)=>{
      // The employer replaces the whole card and splits the filename into spans.
      const card=e.parentElement!;card.replaceWith(card.cloneNode(true));
      const title=document.querySelector('#filename')!;title.textContent='';
      const stem=document.createElement('span'),ext=document.createElement('span');
      stem.textContent=name.slice(0,-4);ext.textContent='.pdf';title.append(stem,ext);
    },pdf.name);
    assert.equal(await readRedSelection(page,position,pdf.name,option.id),true);
    assert.deepEqual(await readRedUploadProof(page,position,pdf.name,option.id),{onTarget:true,originalSectionConnected:false,uniqueSection:true,displayNameMatches:true,canPreview:true});
    const rebound=await recoverRedUploadSelection(page,position,pdf.name,option);assert.ok(rebound);
    await page.locator('#filename').evaluate((e,name)=>{e.innerHTML='';const i=document.createElement('input');i.readOnly=true;i.value=name;e.append(i);},pdf.name);
    assert.equal(await readRedSelection(page,position,pdf.name,rebound),true);
    await page.locator('#filename input').evaluate(el=>{(el as HTMLInputElement).value='合成别名.pdf';});
    assert.equal(await readRedSelection(page,position,pdf.name,rebound),false);
    const token=await snapshotRedPreview(page,position,option);assert.ok(token);
    assert.ok(await bindRedPreviewConfirmation(page,position,pdf.name,option,token));
    assert.equal(await readRedSelection(page,position,pdf.name,rebound),true);
    await page.locator('#filename input').evaluate(el=>{(el as HTMLInputElement).value='另一个附件.pdf';});
    assert.equal(await bindRedPreviewConfirmation(page,position,pdf.name,option,token),null);
    assert.equal(await readRedSelection(page,position,pdf.name,rebound),false);
    await page.locator('#filename').evaluate(el=>el.replaceChildren());
    assert.equal(await snapshotRedPreview(page,position,option),null);
    await page.locator('#filename').evaluate(el=>{const card=el.parentElement!;card.before(card.cloneNode(true));card.replaceWith(card.cloneNode(true));});
    assert.equal((await readRedUploadProof(page,position,pdf.name,option.id,option)).uniqueSection,false);
  }finally{await page.close();}
});

test('submission captures a transient official rejection bound to this vacancy and click',async()=>{
  const {armRedClosure,sawRedClosure}=await import('../server/red-application-closure.ts');
  const page=await fixture(apply,'<button>提交</button><div id="existing" role="status"></div>');
  try {
    const submit=page.getByRole('button',{name:'提交'}), exact='职位['+title+']已关闭，暂无法投递';
    await page.locator('#existing').evaluate((e,s)=>{e.textContent=s;},exact);
    await armRedClosure(page,submit,position,title);
    await submit.click();
    assert.equal(await sawRedClosure(page,position),false,'stale alert is not a new result');
    await page.evaluate(s=>{
      const {alert}={alert(msg:string,hide=false){const n=document.createElement('span');n.setAttribute('role','alert');n.textContent=msg;n.hidden=hide;document.body.append(n);return n;}};
      alert('职位[另一个运营岗位]已关闭，暂无法投递');alert('岗位可能已关闭');alert(s,true);
      const other=document.createElement('aside');other.innerHTML='<div role="status"></div>';other.firstElementChild!.textContent=s;document.body.append(other);
    },exact);
    assert.equal(await sawRedClosure(page,position),false);
    await page.evaluate(s=>{const box=document.createElement('div');box.className='toast';box.textContent=s;document.body.append(box);setTimeout(()=>box.remove(),40);},exact);
    await page.waitForTimeout(100);
    assert.equal(await sawRedClosure(page,position),true,'short-lived exact rejection survives removal');
    assert.equal(await sawRedClosure(page,'999'),false);
    await page.goto(detail);
    assert.equal(await sawRedClosure(page,position),false,'receipt cannot carry to a new document');
  }finally{await page.close();}
});
