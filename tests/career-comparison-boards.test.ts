import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import type { CareerDirection, Profile } from '../shared/types.ts';
import { createDirectionComparator } from '../server/career-comparison.ts';
import { createAgentJobDiscoverer } from '../server/job-discovery-agent.ts';
import { createJobDiscoverer } from '../server/job-discovery.ts';
import { fetchBoard, localBoards } from '../server/career-boards.ts';

const dir = (id:string,role:string):CareerDirection=>({id,role,industry:'互联网',rationale:'旧助手结论',salaryContext:'',entryRequirements:'',transferableSkills:[],gaps:[]});
const directions=[dir('growth','用户增长实习生'),dir('content','内容运营实习生')];
const profile: Profile={name:'测试姓名',phone:'',email:'',school:'',education:'',city:'北京',targetRole:'实习',availability:'',graduation:'',experienceText:'私人原文',
facts:[{id:'f',text:'比较阅读量后调整选题',confirmed:true,source:''},{id:'x',text:'未确认内容',confirmed:false,source:''}]};
test('independent comparison uses only fixed role identities and verified quotes, never previous rankings',async()=>{
  let calls=0;
  const compare=createDirectionComparator(async<T>(_prompt:string,data:unknown,schema:z.ZodType<T>)=>{
    calls++;assert.doesNotMatch(JSON.stringify(data),/私人原文|测试姓名|未确认内容|旧助手结论/);
    const rows=(data as {directions:Array<{key:number;role:string}>}).directions.map(d=>({
      key:d.key, direct:d.role.includes('内容')?[{id:'f',quote:'调整选题'}]:[{id:'f',quote:'推动拉新'}],adjacent:d.role.includes('用户')?[{id:'f',quote:'比较阅读量'}]:[],gap:'待结合岗位核对渠道归因经验'}));
    return schema.parse({rows});
  });
  const a=await compare(profile,directions),b=await compare(profile,[...directions].reverse().map(d=>({...d,rationale:'历史排名发生变化'})));
  assert.equal(calls,1);assert.equal(a.message,b.message);assert.equal(a.directions[0].id,'content');
  assert.match(a.message,/可迁移经历「比较阅读量」/);assert.doesNotMatch(a.message,/推动拉新/);
});
const input={profile,directions,companies:[]};
test('agent selects only allowed supplementary boards per direction',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({
    terms:directions.map(d=>({directionId:d.id,chinese:['运营'],english:['Operations Intern']})),
    sourcePlan:[{directionId:'growth',boards:['amazon']},{directionId:'content',boards:['ubisoft']}],
  })}}]})));
  const discover=createAgentJobDiscoverer(()=>({ MODEL_BASE_URL:'https://model.example/v1',MODEL_NAME:'model',MODEL_API_KEY:'test' }),async args=>{
    assert.deepEqual(args.sourcePlan,[{directionId:'growth',boards:['amazon']},{directionId:'content',boards:['ubisoft']}]);return {sources:[],candidates:[],fetchedAt:''};
  });
  await discover(input);
  assert.ok(localBoards(dir('m','供应链制造实习生')).includes('bosch'));
});

const amazon = { id_icims:'12345678',country_code:'CHN',location:'CN, 11, Beijing',title:'Content Operations Intern',
  job_path:'/en/jobs/12345678/content-operations-intern',description:'Support content strategy and production.',basic_qualifications:'Bachelor degree or above.'};
test('Amazon Careers checks city, student type, country, real path and full JD before creating a card',async()=>{
  const calls:string[]=[];
  const discover=createJobDiscoverer({jobspy:false,requestIntervalMs:0,fetch:async url=>{
    calls.push(String(url)); return new Response(JSON.stringify({jobs:[amazon,{...amazon,job_path:'/en/jobs/10000000/other',id_icims:'10000001'},
      {...amazon,country_code:'USA',id_icims:'10000002'}, {...amazon,title:'Senior Content Operations Manager',id_icims:'10000003'},
      {...amazon,id_icims:'10000004',location:'Shanghai'}, {...amazon,id_icims:'10000005',basic_qualifications:''}]}));
  }});
  const result=await discover({...input,sourcePlan:[{directionId:'content',boards:['amazon']}],searchTerms:[{directionId:'content',chinese:['内容运营'],english:['Content Operations Intern']}]});
  assert.equal(result.candidates.length,1);assert.equal(result.candidates[0].careerUrl,'https://www.amazon.jobs'+amazon.job_path);
  assert.match(result.candidates[0].jobDescription!,/Bachelor degree/);assert.ok(calls.every(url=>url.startsWith('https://www.amazon.jobs/en/search.json?')));
  assert.doesNotMatch(calls.join(''),/私人|测试姓名|阅读量/);assert.equal(result.sources[0].status,'ok');
});

test('SmartRecruiters verifies org, id, role, location and official detail URL; one error does not erase another result',async()=>{
  const base={name:'Content Operations Intern',location:{country:'cn',fullLocation:'Beijing, China'},typeOfEmployment:{id:'intern'},ref:'https://evil.example/'};
  const content=['100001','100002','100003','100004','100005'].map(id=>({...base,id}));
  const okUrl='https://jobs.smartrecruiters.com/Ubisoft2/100001-content-operations-intern';
  const queries:string[]=[];
  const result=await fetchBoard('ubisoft',{city:'北京',internshipOnly:true,directions:[directions[1]],searchTerms:[{directionId:'content',english:['Content Operations Intern'],chinese:['内容运营']}]},async url=>{
    queries.push(url);const id=url.split('/').at(-1)!;if(url.includes('?'))return {fetchedAt:'today',value:{content}};
    if(id==='100005')throw Error('network');
    return {fetchedAt:'today',value:{...base,id,company:{identifier:id==='100002'?'other':'Ubisoft2'},
      location:{country:'cn',fullLocation:id==='100004'?'Shanghai':'Beijing, China'},postingUrl:id==='100003'?'https://evil.example':okUrl,
      jobAd:{sections:{jobDescription:{text:'Publish and analyze content.'},qualifications:{text:'Excellent writing skills.'}}}}};
  },AbortSignal.timeout(1000));
  assert.equal(result.candidates.length,1);assert.equal(result.candidates[0].careerUrl,okUrl);assert.equal(result.source.status,'error');
  assert.ok(queries.every(url=>url.startsWith('https://api.smartrecruiters.com/v1/companies/Ubisoft2/postings')));
});
