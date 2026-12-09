import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {randomUUID} from 'node:crypto';
import {executablePaths} from '../server/browser.ts';
import {emptyProfile,Store} from '../server/store.ts';
import type {RedApplicationView} from '../server/red-application-agent.ts';

const vite=await createServer({server:{host:'127.0.0.1',port:0,watch:null,hmr:false}});
await vite.listen();
const origin=new URL(vite.resolvedUrls!.local[0]).origin;
const browser=await chromium.launch({headless:true,executablePath:executablePaths()[0]});
const store=new Store(':memory:');
try{
  const workspace=store.read(),id=randomUUID(),url='https://job.xiaohongshu.com/campus/position/12345';
  workspace.resumes=[{id,version:7,approved:false,createdAt:new Date().toISOString(),rationale:'',bullets:[],profile:{...emptyProfile(),name:'测试'},
    job:{url,title:'增长运营',company:'测试',text:'离线岗位资料'}}];
  const old:RedApplicationView={id:randomUUID(),positionId:'12345',url,expectedTitle:'增长运营',fileName:'原件.pdf',status:'paused',
    message:'等待',question:{id:randomUUID(),prompt:'有什么问题？',options:[]},events:[],canEnd:true,canContinue:false,needsFile:false};
  let run:RedApplicationView|null=null;
  const requests:unknown[]=[];
  const page=await browser.newPage({viewport:{width:1000,height:820}});
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.origin!==origin)return route.abort();
    if(!u.pathname.startsWith('/api/'))return route.continue();
    let result:unknown=null;
    if(u.pathname==='/api/state')result=workspace;
    if(u.pathname==='/api/status')result={mode:'demo',browserAvailable:false};
    if(u.pathname==='/api/real-applications')result={runs:[]};
    if(u.pathname==='/api/red-application')result=run;
    if(u.pathname==='/api/red-application/start-generated'){
      requests.push(route.request().postDataJSON());
      run={...old,id:randomUUID(),fileName:'测试-增长运营-简历-V7.pdf',generatedResume:{id,version:7,label:'增长运营'},status:'running',question:undefined};
      result=run;
    }
    if(u.pathname==='/api/red-application/start')throw Error('不应使用原始 PDF');
    return route.fulfill({json:result});
  });
  await page.goto(origin+'/?view=applications');
  const extensionRecords=page.locator('.real-application-records');
  await extensionRecords.getByRole('heading',{name:'浏览器扩展网申记录'}).waitFor();
  await extensionRecords.getByText('暂无通过浏览器扩展创建的网申记录。').waitFor();
  assert.doesNotMatch(await extensionRecords.innerText(),/字节/u);
  const panel=page.getByRole('region',{name:'小红书官网投递'});
  await panel.getByLabel('小红书官网岗位链接').fill(url);
  assert.equal(await panel.getByLabel('投递使用的简历').inputValue(),'generated');
  assert.equal(await panel.getByLabel('职航简历版本').inputValue(),id);
  assert.equal(await panel.getByRole('button',{name:'授权职航 Agent 投递此岗位'}).isDisabled(),true);
  assert.equal(await panel.getByRole('link',{name:'查看 V7 PDF'}).getAttribute('href'),'/api/resumes/'+id+'/pdf');
  assert.equal(await panel.locator('input[type=file]').count(),0);
  workspace.resumes[0].approved=true;
  await page.reload();
  await panel.getByLabel('小红书官网岗位链接').fill(url);
  await panel.getByRole('button',{name:'授权职航 Agent 投递此岗位'}).click();
  await panel.getByText(/职航生成 · V7/).waitFor();
  assert.deepEqual(requests[0],{url,resumeId:id,confirmed:true});
  run=old;
  await page.reload();
  await panel.getByText(`本地选择的 PDF · ${old.fileName}`, {exact:true}).waitFor();
  await panel.getByRole('button',{name:'改用 V7 并投递此岗位'}).click();
  await panel.getByText(/职航生成 · V7/).waitFor();
  assert.deepEqual(requests[1],{url,resumeId:id,replacePausedId:old.id,expectedTitle:old.expectedTitle,confirmed:true});
  assert.equal(requests.length,2);
  console.log('生成版审核、预览、默认选择、替换原件与投递请求均已通过。');
}finally{await browser.close();await vite.close();store.close();}
