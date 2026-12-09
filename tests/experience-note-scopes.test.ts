import assert from 'node:assert/strict';
import test from 'node:test';
import {emptyProfile} from '../server/store.ts';
import {runExperienceAgent,type AgentRequester} from '../server/experience-agent.ts';

function organize(source:string,lines:string[],opts:{context?:string;groupQuestion?:string;factQuestion?:string}={}) {
  const profile={...emptyProfile(),experienceText:source};
  const request:AgentRequester=async (_task,data,schema)=>{
    const {phase}=data as {phase:string};
    const ref=(quote:string)=>({sourceId:'s_1',quote});
    const facts=lines.slice(1).map((line,index)=>({id:'f'+index,experienceId:'exp',text:line,quotes:[ref(line)],reviewNote:index===0?opts.factQuestion||'':''}));
    return schema.parse({experiences:[{id:'exp',kind:'project',title:lines[0],identityQuotes:[ref(lines[0])],sourceIds:['s_1'],
      contextNote:opts.context||'',reviewNote:opts.groupQuestion||''}],facts,unassigned:[],questions:[],warnings:[],
      ...(phase==='review'?{review:{sourceIds:['s_1'],factIds:facts.map(f=>f.id),notes:[]}}:{})});
  };
  return runExperienceAgent(profile,request);
}

test('review notes separate classification, group questions and fact-specific doubts without automatically confirming anything',async()=>{
  const lines=['校园项目','整理活动报名表。','协助活动负责人。'];
  const note='原文未说明人数是报名人数还是实际出席人数。';
  const out=await organize(lines.join('\n'),lines,{context:'归为校园经历。',groupQuestion:'两个活动是否同属一个项目？',factQuestion:note});
  assert.equal(out.facts[0].experience?.contextNote,'归为校园经历。');
  assert.equal(out.facts[0].experience?.reviewNote,'两个活动是否同属一个项目？');
  assert.equal(out.facts[0].experience?.reviewNoteScope,'separate');
  assert.equal(out.facts[0].reviewNote,note);
  assert.equal(out.facts[1].reviewNote,undefined);
  assert.ok(out.facts.every(f=>!f.confirmed));
});

test('isolated list bullets and spaced label dividers in the original are preserved as layout notes without spending a model repair pass',async()=>{
  const lines=['社区项目','项目助理','维护报名表。','核对报名记录。'];
  const out=await organize('社区项目 · 项目助理\n• 维护报名表。\n• 核对报名记录。',lines);
  assert.equal(out.agentRun.passes,2);
  assert.equal(out.agentRun.reviewed,true);
  assert.deepEqual(out.agentRun.unassigned?.map(x=>[x.kind,x.quote]),[['formatting','·'],['formatting','•'],['formatting','•']]);
  assert.deepEqual(out.questions,[]);
});

test('a substantive omission remains unresolved even when it is adjacent to a harmless list bullet',async()=>{
  const lines=['社区项目','整理名册。','安排排班。'];
  const out=await organize('社区项目\n• 整理名册。\n不负责审核。\n• 安排排班。',lines);
  assert.equal(out.agentRun.reviewed,false);
  assert.ok(out.agentRun.unassigned?.some(x=>x.kind==='uncertain'&&x.recovered&&x.quote.includes('不负责审核。')));
  assert.ok(out.agentRun.unassigned?.some(x=>x.kind==='formatting'&&x.quote==='•'));
});

test('a multiplication dot cannot be dismissed as layout',async()=>{
  const out=await organize('公益项目\n预算因子 2 · 3 元。',['公益项目','预算因子 2','3 元。']);
  assert.equal(out.agentRun.reviewed,false);
  assert.deepEqual(out.agentRun.unassigned?.map(x=>[x.kind,x.quote]),[['uncertain','·']]);
});
