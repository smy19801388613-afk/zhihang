import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';

// Mount the production router in a clean, offline workspace. No accepted job or genuine file
// is used here. This checks the HTTP boundary before a model or browser may be invoked.
test('the dedicated application endpoint rejects foreign, unconfirmed and path-only requests without changing the workspace', {timeout: 35000}, async () => {
  await mkdir('test-results', {recursive:true});
  const dir=await mkdtemp(join(process.cwd(),'test-results','red-api-'));
  const sock=createServer();sock.listen(0,'127.0.0.1');await once(sock,'listening');
  const port=(sock.address() as {port:number}).port;
  await new Promise<void>(ok=>sock.close(()=>ok()));
  const base='http://127.0.0.1:'+port, endpoint=base+'/api/red-application';
  const child=spawn(process.execPath,['--import','tsx','server/index.ts'],{windowsHide:true,stdio:['ignore','ignore','pipe','ipc'],env:{...process.env,PORT:String(port),DATA_DIR:dir,MODEL_API_KEY:'',MODEL_NAME:'',MODEL_BASE_URL:'',JOB_DISCOVERY_ENABLED:'false',JOBSPY_ENABLED:'false'}});
  let startupError='';child.stderr?.on('data',v=>{startupError=(startupError+v).slice(-1500);});
  try {
    let ready=false;
    for(let n=0;n<120 && !ready;n++){
      if(child.exitCode!==null)throw Error(startupError);
      try {ready=(await fetch(base+'/api/status')).ok;} catch {/* booting */}
      if(!ready)await new Promise<void>(done=>setTimeout(done,100));
    }
    assert.ok(ready,'the isolated project server started');
    const current=()=>fetch(endpoint).then(res=>res.json());
    const revision=()=>fetch(base+'/api/state').then(res=>res.json()).then(v=>v.revision);
    const before=await revision();assert.equal(await current(),null);
    const post=(body:unknown,origin:string|null,contentType='application/json')=>fetch(endpoint+'/start',{method:'POST',headers:{'Content-Type':contentType,...(origin?{Origin:origin}:{})},body:JSON.stringify(body)});
    assert.equal((await post({},null)).status,403);
    assert.equal((await post({},'https://unrelated.example')).status,403);
    assert.equal((await post({},base,'text/plain')).status,403);
    for(const payload of [
      {url:'https://job.xiaohongshu.com/campus/position/123',fileName:'demo.pdf',pdfBase64:'eA==',confirmed:false},
      {url:'https://job.xiaohongshu.com/campus/position/123',filePath:'private.pdf',confirmed:true},
    ]){
      const res=await post(payload,base);assert.ok(res.status>=400 && res.status<500);
    }
    const generated={url:'https://job.xiaohongshu.com/campus/position/123',resumeId:'absent',confirmed:true};
    for(const [origin,payload,expected] of [
      ['https://unrelated.example',generated,403],
      [base,{...generated,confirmed:false},400],
      [base,{...generated,pdfBase64:Buffer.from('%PDF-private-file').toString('base64')},400],
      [base,generated,404],
    ] as const){
      const response=await fetch(endpoint+'/start-generated',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(payload)});
      assert.equal(response.status,expected);
    }
    assert.equal(await current(),null);assert.equal(await revision(),before);
  } finally {
    if(child.exitCode===null){
      const finished=once(child,'exit');if(child.connected)child.send('shutdown');else child.kill();
      const timer=setTimeout(()=>child.kill(),4000);try{await finished;}finally{clearTimeout(timer);}
    }
  }
});
