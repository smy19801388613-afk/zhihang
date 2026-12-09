import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {chromium,type Browser} from 'playwright';
import {executablePaths} from '../server/browser.ts';
import {discoverRedUploadOptions,readRedSelection,verifyRedAttachmentBytes} from '../server/red-upload-options.ts';

const origin='https://job.xiaohongshu.com',position='123',url=origin+'/campus/position/123/apply';
const pdf={name:'PRIVATE-AUTHORIZED-NAME.pdf',buffer:Buffer.from('%PDF-1.7\nPrivate offline sample A')};
const other=Buffer.from('%PDF-1.7\nPrivate offline sample B');
let browser:Browser;
before(async()=>{browser=await chromium.launch({headless:true,executablePath:executablePaths()[0]});});
after(async()=>{await browser?.close();});
async function fixture(primary:string,portfolio='') {
  const page=await browser.newPage(),requests:{url:string;method:string;payload:string|null}[]=[];
  const values=new Map<string,Buffer>([['/shown',pdf.buffer],['/other',other],['/other.pdf',other]]);
  await page.route('**/*',async r=>{
    const request=r.request(),path=new URL(request.url()).pathname;
    if(request.url()===url)return r.fulfill({contentType:'text/html;charset=utf-8',body:`<form>
      <section><h2>主简历</h2><input type=file><div id="proof">${primary}</div></section>
      <section><h2>作品或其他附件</h2><input type=file>${portfolio}</section></form>`});
    requests.push({url:request.url(),method:request.method(),payload:request.postData()});
    if(path==='/redirect')return r.fulfill({status:302,headers:{location:'/shown'}});
    return r.fulfill({contentType:'application/pdf',body:values.get(path)||'missing'});
  });
  await page.goto(url);const options=await discoverRedUploadOptions(page,position);
  return {page,requests,values,main:options.find(o=>o.labels.includes('主简历'))!,work:options.find(o=>o.labels.includes('作品或其他附件'))!};
}
test('only the selected visible document is read; a matching attachment with a different display name is bound to its exact bytes',async()=>{
  const {page,requests,main,values}=await fixture('<a href="/shown" download>官网自定义标题</a>','<a href="/other" download>下载附件</a>');
  try {
    const id=await verifyRedAttachmentBytes(page,position,main,pdf);assert.equal(id,main.id);
    assert.equal(await readRedSelection(page,position,pdf.name,id!),true);
    assert.ok(requests.length>=1);assert.ok(requests.every(r=>r.url===origin+'/shown'&&r.method==='GET'&&r.payload===null));
    assert.doesNotMatch(JSON.stringify(requests),/PRIVATE|Private offline/u);
    values.set('/shown',other);
    assert.equal(await readRedSelection(page,position,pdf.name,id!),false);
  }finally{await page.close();}
});
test('an exposed preview in another card, matching filename, hidden link, generic action and external URLs cannot verify the selected file',async()=>{
  const {page,requests,main,work}=await fixture(`<span>${pdf.name}</span><button>预览</button>
    <a href="/shown" hidden>下载</a><a href="https://another.example/shown" download>下载附件</a><a href="/shown">查看岗位</a>`,'<a href="/shown" download>下载</a>');
  try {
    assert.equal(await verifyRedAttachmentBytes(page,position,main,pdf),null);
    assert.equal(await verifyRedAttachmentBytes(page,position,work,pdf),null);
    assert.equal(await verifyRedAttachmentBytes(page,'456',main,pdf),null);
    assert.equal(requests.length,0);
    await page.locator('#proof').evaluate(n=>n.innerHTML='<a href="/other" download>下载简历</a>');
    assert.equal(await verifyRedAttachmentBytes(page,position,main,pdf),null);
    assert.deepEqual(requests.map(r=>r.url),[origin+'/other']);
  }finally{await page.close();}
});
test('ambiguous links and redirects fail closed',async()=>{
  const {page,requests,main}=await fixture('<a download href="/shown">文件一</a><a download href="/other">文件二</a>');
  try{
    assert.equal(await verifyRedAttachmentBytes(page,position,main,pdf),null);assert.equal(requests.length,0);
    await page.locator('#proof').evaluate(n=>n.innerHTML='<a href="/redirect" download>下载</a>');
    assert.equal(await verifyRedAttachmentBytes(page,position,main,pdf),null);
    assert.deepEqual(requests.map(r=>r.url),[origin+'/redirect']);
  }finally{await page.close();}
});
test('a visible, same-origin blob preview can be compared locally without sending any document to the network',async()=>{
  const {page,requests,main}=await fixture('');
  try{
    await page.locator('#proof').evaluate((n,s)=>{
      const attachment=document.createElement('a');attachment.href=URL.createObjectURL(new Blob([s],{type:'application/pdf'}));
      attachment.textContent='预览';n.append(attachment);
    },pdf.buffer.toString());
    assert.equal(await verifyRedAttachmentBytes(page,position,main,pdf),main.id);
    await page.locator('#proof').evaluate(n=>n.replaceChildren());
    assert.equal(await readRedSelection(page,position,pdf.name,main.id),false);
    assert.equal(requests.length,0);
  }finally{await page.close();}
});
test('an embedded PDF preview requires the exact whole file; a prefix match never passes',async()=>{
  const {page,main,values}=await fixture('<iframe src="/shown" title="主简历预览"></iframe>');
  try{
    assert.equal(await verifyRedAttachmentBytes(page,position,main,pdf),main.id);
    values.set('/shown',Buffer.concat([pdf.buffer,Buffer.from('other bytes')]));
    assert.equal(await readRedSelection(page,position,pdf.name,main.id),false);
    assert.equal(await verifyRedAttachmentBytes(page,position,main,pdf),null);
  }finally{await page.close();}
});
