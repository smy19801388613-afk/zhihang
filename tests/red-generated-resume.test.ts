import assert from 'node:assert/strict';
import test from 'node:test';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {redGeneratedResumeOptions} from '../shared/red-generated-resume.ts';
import type {ResumeVersion} from '../shared/types.ts';
import {closeBrowser,renderResumePdf} from '../server/browser.ts';
import {resolveRedGeneratedPdf} from '../server/red-generated-resume.ts';
import {emptyProfile} from '../server/store.ts';

const url='https://job.xiaohongshu.com/campus/position/22917';
const job={url,title:'增长运营',company:'小红书',text:'公开的测试岗位'};
const version=(id:string,extra:Partial<ResumeVersion>={}):ResumeVersion=>({
  id,version:3,createdAt:'2026-01-01T00:00:00Z',profile:{...emptyProfile(),name:'Example Candidate'},
  job,bullets:[{text:'Generated version content XYZ123',factIds:[]}],rationale:'',approved:true,...extra,
});
const general=version('general',{scope:{kind:'general',name:'增长通用版',focus:'增长',targetJobs:[]}});
const multi=version('multiple',{scope:{kind:'multi',name:'增长运营多岗位',focus:'增长',targetJobs:[job]}});
const pdf=Buffer.from('%PDF-1.7\nfixture');

test('target, multi and general versions are listed with readiness and unrelated career imports never appear',()=>{
  const wrong={...job,url:url+'0'};
  const items=[general,version('old',{stale:true}),version('not-approved',{approved:false}),multi,
    version('unrelated',{job:wrong}),version('wrong-multi',{scope:{...multi.scope!,targetJobs:[wrong]}}),version('target')];
  const options=redGeneratedResumeOptions(items,url.replace('/campus/','/campus/intern/')+'/apply?from=share');
  assert.deepEqual(options.map(x=>x.id),['target','multiple','general','not-approved','old']);
  assert.deepEqual(options.map(x=>x.ready),[true,true,true,false,false]);
  assert.equal(options[0].fileName,'Example Candidate-增长运营-简历-V3.pdf');
  assert.deepEqual(redGeneratedResumeOptions(items,url.replace('job.','not-job.')),[]);
  assert.deepEqual(redGeneratedResumeOptions(items,url.replace('//','//example@')),[]);
  assert.equal(redGeneratedResumeOptions([],url).length,0);
});

test('the exported filename stays a bounded basename and contains its generated version',()=>{
  const poisoned=version('danger',{job:{...job,title:'\\../../a:b?*<a>|\n'+'岗'.repeat(400)},profile:{...emptyProfile(),name:'..\\test/name\u202e'}});
  const [{fileName}]=redGeneratedResumeOptions([poisoned],url);
  assert.doesNotMatch(fileName,/[\\/:*?"<>|\u202e]/u);
  assert.match(fileName,/-简历-V3\.pdf$/u);
  assert.ok(Buffer.byteLength(fileName)<255);
});

test('the server exports only the selected approved matching stored version',async()=>{
  const items=[general,multi,version('target'),version('stale',{stale:true}),version('draft',{approved:false}),
    version('wrong',{job:{...job,url:url+'1'}})];
  let called=0;
  const render=async(v:ResumeVersion)=>{called++;assert.equal(v,items[2]);return pdf;};
  const resolve=(id:string)=>resolveRedGeneratedPdf(()=>({resumes:items}),url,id,render);
  for(const [id,status] of [['missing',404],['stale',409],['draft',409],['wrong',409]] as const)
    await assert.rejects(resolve(id),{status});
  assert.equal(called,0);
  const result=await resolve('target');
  assert.equal(result.buffer,pdf);assert.equal(result.version,3);assert.equal(result.resumeId,'target');
  assert.match(result.name,/V3\.pdf$/u);assert.match(result.snapshotHash,/^[a-f\d]{64}$/u);
  assert.equal(called,1);
});

test('failed export and change during rendering never return a fallback attachment',async()=>{
  let current=version('mutable');
  const read=()=>({resumes:[current]});
  await assert.rejects(resolveRedGeneratedPdf(read,url,current.id,async()=>Buffer.from('broken')),{status:422});
  await assert.rejects(resolveRedGeneratedPdf(read,url,current.id,async()=>{
    current={...current,bullets:[]}; return pdf;
  }),{status:409});
});

test('the application attachment is exactly the ordinary generated version PDF and contains its authored bullet',async()=>{
  const current=version('print-generated');
  try {
    const actual=await resolveRedGeneratedPdf(()=>({resumes:[current]}),url,current.id);
    assert.deepEqual(actual.buffer,await renderResumePdf(current));
    const task=getDocument({data:new Uint8Array(actual.buffer),useSystemFonts:true});
    try {
      const doc=await task.promise;
      const text=await (await doc.getPage(1)).getTextContent();
      assert.match(text.items.map(x=>'str' in x?x.str:'').join(' '),/Generated version content XYZ123/u);
    } finally {await task.destroy();}
  } finally {await closeBrowser();}
});
