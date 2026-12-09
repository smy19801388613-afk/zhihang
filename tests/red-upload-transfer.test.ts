import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {chromium,type Browser} from 'playwright';
import {executablePaths} from '../server/browser.ts';
import {acceptedRedUpload,sameRedUpload} from '../server/red-upload-transfer.ts';
import {actRed,observeRed} from '../server/red-application-browser.ts';
import {discoverRedUploadOptions,discardRedTransfer,readRedSelection,uploadRedOption} from '../server/red-upload-options.ts';
import {apply,pdf,position,form} from './fixtures/red-application.ts';

test('wire proof requires the complete raw PDF or a complete, unique file part',()=>{
  const bytes=Buffer.from('%PDF-1.7\r\nsynthetic'),type='multipart/form-data; boundary="Aa42"';
  const part=(head:string,value:Buffer)=>Buffer.concat([Buffer.from('--Aa42\r\nContent-Disposition: form-data; name="file"'+head+'\r\n\r\n'),value,Buffer.from('\r\n')]);
  const f=part('; filename="resume.pdf"',bytes),end=Buffer.from('--Aa42--\r\n');
  assert.equal(sameRedUpload('application/pdf',bytes,bytes),true);
  assert.equal(sameRedUpload(type,Buffer.concat([part('',Buffer.from('extra')),f,end]),bytes),true);
  for(const bad of [Buffer.concat([part('',bytes),end]),Buffer.concat([f,f,end]),Buffer.concat([f,Buffer.from('truncated')]),
    Buffer.concat([part('; filename="other.pdf"',Buffer.concat([bytes,Buffer.from('different')])),end])])assert.equal(sameRedUpload(type,bad,bytes),false);
});
test('wire response accepts a confirmed receipt and rejects business errors, HTML, redirects and asynchronous acceptance',()=>{
  const h={'content-type':'application/json'};
  assert.equal(acceptedRedUpload(200,h,Buffer.from('{"success":true,"code":0}')),true);
  assert.equal(acceptedRedUpload(204,{},Buffer.alloc(0)),true);
  for(const [status,v] of [[200,{}],[200,{code:1}],[200,{success:true,data:{error:'failed'}}],[200,{ok:false}],[202,{ok:true}],[403,{success:true}]] as const)
    assert.equal(acceptedRedUpload(status,h,Buffer.from(JSON.stringify(v))),false);
  assert.equal(acceptedRedUpload(200,{'content-type':'text/html'},Buffer.from('Login required')),false);
});

let browser:Browser;
before(async()=>{browser=await chromium.launch({headless:true,executablePath:executablePaths()[0]});});
after(async()=>{await browser?.close();});
async function scenario(mode:'raw'|'multipart'|'bad'|'retry'|'changed'|'old'|'history'|'http'|'mismatch'|'return') {
  const page=await browser.newPage();
  const destination=mode==='http'?'http://example.invalid/transfer':'/transfer';
  let uploads=0;
  await page.route('**/*',route=>{
    if(route.request().url().endsWith('/transfer')){
      uploads++;return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(mode==='bad'?{code:100,success:false}:{code:0,success:true})});
    }
    return route.fulfill({status:200,contentType:'text/html;charset=utf-8',body:form()+`<script>
      main.onchange=async()=>{
        const f=main.files[0];const bytes=await f.arrayBuffer();${mode==='mismatch'?'new Uint8Array(bytes)[0]=0;':''}
        async function send(){
          const fields=new FormData();fields.append('file',f);
          return fetch(${JSON.stringify(destination)},${mode==='multipart'?"{method:'POST',body:fields}":"{method:'PUT',headers:{'content-type':'application/pdf'},body:bytes}"}).catch(()=>null);
        }
        await send();${mode==='retry'?'await send();':''}
        ${mode==='old'?'':"filename.textContent='电子文件已保存';"}
        document.body.insertAdjacentHTML('beforeend','<section role="dialog"><p>是否需要对简历附件进行解析 并填充下方简历内容？</p><button onclick="this.parentElement.remove()">否，仅做附件上传</button></section>');
      };
      </script>`});
  });
  try{
    await page.goto(apply);const slot=(await discoverRedUploadOptions(page,position)).find(o=>o.region==='before_contact')!;
    const selection={agentMode:true as const,candidateId:slot.id};
    await uploadRedOption(page,position,slot.id,pdf,mode!=='history');
    await page.getByRole('dialog').waitFor();
    assert.equal(await readRedSelection(page,position,pdf.name,slot.id),false);
    if(mode==='changed')await page.locator('#main').evaluate(el=>el.parentElement!.replaceWith(el.parentElement!.cloneNode(true)));
    if(mode==='return'){await page.goto(apply+'#changed');await page.goBack();}
    await actRed(page,position,'keep_form',pdf,selection);
    let ready=false;
    for(let i=0;i<8;i++){ready=await readRedSelection(page,position,pdf.name,slot.id);if(ready)break;await page.waitForTimeout(30);}
    assert.equal(ready,mode==='raw'||mode==='multipart',mode);
    if(mode!=='http')assert.equal(uploads,mode==='retry'?2:1);
    if(ready){
      assert.equal((await observeRed(page,position,pdf.name,selection)).state,'ready');
      await page.locator('#main').dispatchEvent('change');
      assert.equal(await readRedSelection(page,position,pdf.name,slot.id),false);
    }
    discardRedTransfer(page);
  }finally{await page.close();}
}
for(const mode of ['raw','multipart','bad','retry','changed','old','history','http','mismatch','return'] as const)
  test('generated upload and parse proof on an intercepted, offline page: '+mode,()=>scenario(mode));
