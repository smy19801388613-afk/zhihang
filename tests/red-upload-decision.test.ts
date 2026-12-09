import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test, {type TestContext} from 'node:test';
import {chooseRedUpload} from '../server/red-upload-decision.ts';
import type {RedUploadOption} from '../server/red-upload-options.ts';

const env={MODEL_BASE_URL:'https://model.example.test/v1',MODEL_NAME:'unit-model',MODEL_API_KEY:'unit-only'};
const candidate=(overrides:Partial<RedUploadOption>={}):RedUploadOption=>({
  id:randomUUID(),control:'file',labels:['主简历','重新上传'],region:'before_contact',requirement:'unspecified',
  acceptsPdf:true,formats:['pdf','docx'],multiple:false,...overrides,
});
function model(t:TestContext, pick:(input:{candidates:RedUploadOption[]})=>unknown) {
  const payloads:string[]=[];
  t.mock.method(globalThis,'fetch',async (_url:unknown,init:{body:string})=>{
    payloads.push(init.body);
    const input=JSON.parse(JSON.parse(init.body).messages[1].content).data;
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(pick(input))}}]}));
  });
  return payloads;
}
test('single RED candidate still requires the configured model; passes the declared evidence only',async t=>{
  const one={...candidate(),value:'PRIVATE-PHONE',fileName:'PRIVATE-NAME.pdf'};
  one.labels.push('PRIVATE-DETAIL');one.formats.push('PRIVATE-FORMAT');
  const payloads=model(t,({candidates})=>{
    assert.deepEqual(candidates[0].labels,['主简历','重新上传']);
    return {action:'select',candidateId:candidates[0].id,reason:'resume_label'};
  });
  assert.deepEqual(await chooseRedUpload(env,[one]),{action:'select',candidateId:one.id,reason:'resume_label'});
  assert.equal(payloads.length,1);assert.doesNotMatch(payloads[0],/PRIVATE/);
});
test('RED model compares both controls and selects by context in either DOM order',async t=>{
  const main=candidate({region:'after_contact'}),work=candidate({labels:['作品或其他附件','上传简历'],requirement:'optional'});
  const payloads=model(t,({candidates})=>{
    assert.equal(candidates.length,2);
    return {action:'select',candidateId:candidates.find(x=>x.labels.includes('主简历'))!.id,reason:'resume_label'};
  });
  for(const all of [[work,main],[main,work]]) {
    assert.deepEqual(await chooseRedUpload(env,all),{action:'select',candidateId:main.id,reason:'resume_label'});
  }
  assert.equal(payloads.length,2);
});
test('RED model can select a verified picker when a website only creates its file input after a click',async t=>{
  const main=candidate({control:'picker',acceptsPdf:null,labels:['重新上传']});
  const work=candidate({labels:['作品或其他附件','选填']});
  const requests=model(t,({candidates})=>{
    assert.deepEqual(candidates.map(x=>x.control),['file','picker']);
    return {action:'select',reason:'only_primary_region',candidateId:candidates.find(x=>x.control==='picker')!.id};
  });
  assert.deepEqual(await chooseRedUpload(env,[work,main]),{action:'select',candidateId:main.id,reason:'only_primary_region'});assert.equal(requests.length,1);
});
test('RED model ambiguity, wrong ids, unsupported grounds or a portfolio-only answer require clarification',async t=>{
  const work=candidate({labels:['作品或其他附件','上传简历'],requirement:'optional'}), main=candidate();
  const weak=candidate({labels:['附件'],region:'no_contact_anchor',requirement:'unspecified'});
  let reply:unknown;
  const requests=model(t,()=>reply);
  const cases:[RedUploadOption[],unknown][]=[
    [[main],{action:'ask_user',reason:'unclear'}],
    [[main],{action:'select',reason:'resume_label',candidateId:randomUUID()}],
    [[work],{action:'select',reason:'resume_label',candidateId:work.id}],
    [[work,main],{action:'select',reason:'resume_label',candidateId:work.id}],
    [[weak],{action:'select',reason:'only_primary_region',candidateId:weak.id}],
    [[main,{...main,id:randomUUID()}],{action:'select',reason:'resume_label',candidateId:main.id}],
  ];
  for(const [all,r] of cases){reply=r;assert.equal((await chooseRedUpload(env,all)).action,'ask_user');}
  assert.equal(requests.length,cases.length);
});
test('RED model unavailable, malformed output or missing usable controls never produce a default selection',async t=>{
  const main=candidate();
  assert.equal((await chooseRedUpload({},[main])).action,'ask_user');
  const mock=t.mock.method(globalThis,'fetch',async()=>new Response('busy',{status:503}));
  assert.equal((await chooseRedUpload(env,[main])).action,'ask_user');
  mock.mock.mockImplementation(async()=>new Response(JSON.stringify({choices:[{message:{content:'bad'}}]})));
  assert.equal((await chooseRedUpload(env,[main])).action,'ask_user');
  assert.equal((await chooseRedUpload(env,[])).action,'ask_user');
  assert.equal((await chooseRedUpload(env,[{...main,id:'private filename.pdf'}])).action,'ask_user');
  assert.equal(mock.mock.callCount(),2);
});
