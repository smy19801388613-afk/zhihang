import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { Store } from '../server/store.ts';
import { createModelEngine } from '../server/model.ts';
import { Workflow } from '../server/workflow.ts';
import { actionSchema } from '../server/validation.ts';
import type { Fact } from '../shared/types.ts';

const store = new Store(':memory:');
const state = store.read();
const facts: Fact[] = Array.from({length:32}, (_,i) => {
 const text = `核对第${i+1}期内容的阅读数据。`;
 return {id:'f'+i, text, source:text, sourceQuotes:[text], confirmed:false,
    experience:{id:'g'+Math.floor(i/8), title:'运营项目 '+Math.floor(i/8), kind:'project'},
    ...(i===0?{reviewNote:'请核对本期数据所属项目。'}:{})};
});
state.profile.facts=facts;state.profile.experienceText=facts.map(f=>f.text).join('\n');
state.factOrganization={kind:'experience',model:'fixture',reviewed:true,warnings:[],passes:2,version:1};
store.save(state,state.revision);
const workflow=new Workflow(store,createModelEngine({}),{fill:async()=>({evidence:''}),submit:async()=>({evidence:'',receipt:''})});
const server=await createServer({server:{host:'127.0.0.1',port:0,watch:null,hmr:false},plugins:[{name:'experience-test',configureServer(vite){
 vite.middlewares.use(async(req,res,next)=>{
  const path=req.url?.split('?')[0]; if(!path?.startsWith('/api/')) return next();
  res.setHeader('Content-Type','application/json');
  if(path==='/api/state') return res.end(JSON.stringify(store.read()));
  if(path==='/api/status') return res.end(JSON.stringify({mode:'demo',model:'fixture',browserAvailable:false}));
  if(path==='/api/actions' && req.method==='POST') {
    let body='';for await(const chunk of req)body+=chunk;
    try {res.end(JSON.stringify(await workflow.act(actionSchema.parse(JSON.parse(body)))));}catch{res.statusCode=400;res.end('{}');}return;
  }res.end('{}');
 });
}}]});
await server.listen();const browser=await chromium.launch({headless:true,executablePath:['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',chromium.executablePath()].find(existsSync)});
try {
 const page=await browser.newPage({viewport:{width:1280,height:720}});
 await page.goto(server.resolvedUrls!.local[0],{waitUntil:'networkidle'});
 const button=(re:RegExp)=>page.getByRole('button',{name:re});
 assert.equal(await button(/仅看存疑/).getAttribute('aria-pressed'),'true');
 const visible=page.locator('.review-row:visible');assert.equal(await visible.count(),1);
 const height=await page.evaluate(()=>document.documentElement.scrollHeight);
 await button(/^待确认/).click();
 assert.equal(await visible.count(),8);
 await button(/确认本组 7 条/).click();await page.getByText('已确认本组 7 条经历。',{exact:true}).waitFor();
 const fresh=store.read();assert.equal(fresh.profile.facts.filter(f=>f.confirmed).length,7);assert.equal(fresh.profile.facts[0].confirmed,false);
 await button(/仅看存疑/).click();await button(/^修改$/).click();
 await page.getByLabel('事实 1',{exact:true}).fill('更正第1期内容核对信息。');
 await button(/^确认属实$/).click();
 await button(/^已确认/).click();await page.locator('.review-groups').getByText('更正第1期内容核对信息。',{exact:true}).waitFor();
 assert.equal(store.read().profile.facts.filter(f=>f.confirmed).length,8);
 const withImport=store.read();withImport.resumeImport={filename:'示例简历.txt',text:'简历原始文本',importedAt:new Date().toISOString(),warnings:[],proposedProfile:{...state.profile,name:'示例',email:'',school:'示例大学',experienceText:'核对阅读数据。'}};
 store.save(withImport,withImport.revision);await page.reload({waitUntil:'networkidle'});
 assert.equal(await page.getByLabel('邮箱',{exact:true}).isVisible(),true);
 assert.equal(await page.getByLabel('姓名',{exact:true}).isVisible(),false);
 assert.equal(await page.getByLabel('个人经历',{exact:true}).count(),0);
 await page.getByText(/^已识别的资料 ·/).click();assert.equal(await page.getByLabel('姓名',{exact:true}).inputValue(),'示例');
 await page.setViewportSize({width:390,height:800});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 // Legacy workspaces stored the same experience-level note on every fact. A partial
 // coverage review should leave grounded paraphrases pending without labelling every row doubtful.
 const saved=store.read();
 saved.resumeImport=null;
 const groupNote='赛事会务工作，归为campus。', question='参与人数是否包含工作人员，原文未说明。';
 const originals=['承担参赛队伍的报名登记工作。','负责汇总站点的会务资料。','现场参与人数总计约 80 人。'];
 const statements=['登记各参赛队伍的报名信息。','汇总各站点会务资料。','活动约有 80 人参与。'];
 saved.profile.facts=originals.map((source,i)=>({id:'legacy-'+i,text:statements[i],source,sourceQuotes:[source],confirmed:false,
   experience:{id:'event',title:'校园会务',kind:'campus'},reviewNote:groupNote+(i===2?'；'+question:'')}));
 saved.profile.experienceText=originals.join('\n');
 saved.factOrganization={kind:'experience',model:'fixture',reviewed:false,warnings:[],passes:3,version:1};
 store.save(saved,saved.revision);
 const baseline=store.read();
 const writes:string[]=[];
 page.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/')&&!['GET','HEAD','OPTIONS'].includes(r.method()))writes.push(r.method());});
 await page.reload({waitUntil:'networkidle'});
 const doubtTab=button(/^仅看存疑/);
 await doubtTab.waitFor();
 assert.match(await doubtTab.innerText(),/仅看存疑\s*1$/u);
 await doubtTab.click();
 assert.equal(await visible.count(),1);
 assert.ok((await visible.innerText()).includes(question));
 await button(/^待确认/).click();
 assert.deepEqual(await visible.locator('.review-fact-text').allTextContents(),statements);
 const words=await page.locator('.review-group').innerText();
 assert.equal(words.split('赛事会务工作').length-1,1,'分组原因只在该组出现一次');
 assert.equal(words.split(question).length-1,1,'具体问题只在对应的事实出现一次');
 for(const row of (await visible.all()).slice(0,2))assert.doesNotMatch(await row.innerText(),/赛事会务工作|人数是否包含/u);
 assert.equal(await page.locator('.review-group').getByRole('button',{name:/确认本组/u}).count(),0,'全文审查未完成的改述仍需单条核对');
 assert.equal(store.read().revision,baseline.revision);
 assert.deepEqual(store.read().profile.facts,baseline.profile.facts);
 assert.deepEqual(writes,[],'打开与筛选历史事实不应发送写入请求');
 console.log(JSON.stringify({result:'PASS',syntheticFacts:32,groups:4,initialVisible:1,initialHeight:height,bulkConfirmed:7,individualConfirmed:1,recognizedFieldsCollapsed:true,legacyFacts:3,legacySpecificQuestions:1,legacyWrites:0}));
}finally{await browser.close();await server.close();}

