import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewGroups } from '../shared/fact-review.ts';
import { actionSchema } from '../server/validation.ts';
import type { Action, AgentRun, Fact } from '../shared/types.ts';
import { Workflow } from '../server/workflow.ts';
import { Store } from '../server/store.ts';
import { createModelEngine } from '../server/model.ts';
const original = '发布推送并复盘。比较不同类别的阅读量。协助整理访谈。';
const run: AgentRun = { version:1,kind:'experience',model:'fixture',reviewed:true,passes:2,warnings:[] };
const make = (id:string,text:string,experienceId:string,title='运营实习'): Fact => ({
 id, text, source:text, sourceQuotes:[text], experience:{id:experienceId,title,kind:'internship'}, confirmed:false,
});
const a=make('a','发布推送并复盘。','one');
const b=make('b','比较不同类别的阅读量。','one');
const risky={...make('c','协助整理访谈。','one'), reviewNote:'请核对所属项目'};
const other=make('d','协助整理访谈。','two');

test('group review uses experience identity; provenance, attribution and individual warnings gate bulk review', () => {
 assert.deepEqual(reviewGroups([a,b,risky,other],original,run).map(g=>g.rows.map(r=>r.fact.id)),[['a','b','c'],['d']]);
 const reason=(fact:Fact,review:AgentRun=run)=>reviewGroups([fact],original,review)[0].rows[0].reason;
 assert.equal(reason(a),'');
 assert.match(reason(risky),/所属项目/);
 assert.match(reason({...a,sourceQuotes:['不存在的原文']}),/原文/);
 assert.match(reason({...a,experience:undefined}),/归属/);
 const paraphrase=reviewGroups([{...a,text:'概括过的事实'}],original,{...run,reviewed:false})[0].rows[0];
 assert.equal(paraphrase.reason,'');assert.equal(paraphrase.bulkEligible,false);
 assert.match(reason({...a,source:a.source+'\n用户修订：编辑'}),/修订/);
});

test('group confirmation is atomic, revision checked, does not confirm disputed facts, and remains reversible',async () => {
 const store=new Store(':memory:');
 const seed=store.read();seed.profile.experienceText=original;seed.profile.facts=structuredClone([a,b,risky,other]);seed.factOrganization=run;store.save(seed,seed.revision);
 const flow=new Workflow(store,createModelEngine({}),{fill:async()=>({evidence:''}),submit:async()=>({receipt:'',evidence:''})});
 const act=(action:Action)=>flow.act({...action,expectedRevision:store.read().revision});
 const revision=store.read().revision;
 for(const ids of [['a','c'],['a','d'],['a','missing'],['a','a'],[]]) {
   await assert.rejects(act({type:'confirm_fact_group',factIds:ids}));
   assert.equal(store.read().revision,revision);assert.equal(store.read().profile.facts.filter(f=>f.confirmed).length,0);
 }
 assert.ok(actionSchema.safeParse({type:'confirm_fact_group',factIds:['a','b'],expectedRevision:revision}).success);
 const state=await act({type:'confirm_fact_group',factIds:['a','b']});
 assert.equal(state.revision,revision+1);assert.deepEqual(state.profile.facts.filter(f=>f.confirmed).map(f=>f.id),['a','b']);
 await assert.rejects(flow.act({type:'confirm_fact_group',factIds:['d'],expectedRevision:revision}));
 await act({type:'update_fact',factId:'a',text:a.text,confirmed:false});
 assert.deepEqual(store.read().profile.facts.filter(f=>f.confirmed).map(f=>f.id),['b']);
});

test('legacy group explanations appear once and a fact-specific concern survives',()=>{
 const note='文体活动组织，归为campus。';
 const [g]=reviewGroups([{...a,reviewNote:note},{...b,reviewNote:note+'；阅读量是否为累计数？'}],original,run);
 assert.deepEqual(g.contextNotes,[note]);assert.deepEqual(g.reviewNotes,[]);
 assert.deepEqual(g.rows.map(r=>[r.reason,r.bulkEligible]),[['',true],['阅读量是否为累计数？',false]]);
 const [m]=reviewGroups([{...a,reviewNote:note},{...b,reviewNote:note+'；阅读量待核对',sourceQuotes:['原文中没有这句']}],original,run);
 assert.match(m.rows[1].reason,/阅读量.*原文/u);
 assert.ok(m.rows.every(r=>!r.fact.confirmed));
});

test('repeated doubtful group notes still gate every row; one-off or partially shared notes are untouched',()=>{
 const note='请核对这些工作的负责人。';
 const [g]=reviewGroups([{...a,reviewNote:note},{...b,reviewNote:note}],original,run);
 assert.deepEqual(g.reviewNotes,[note]);assert.deepEqual(g.contextNotes,[note]);
 assert.ok(g.rows.every(r=>!r.reason&&!r.bulkEligible));
 const [mixed]=reviewGroups([{...a,reviewNote:note+'；贡献存疑'},{...b,reviewNote:'独立完成的范围不明'}],original,run);
 assert.deepEqual(mixed.reviewNotes,[]);assert.equal(mixed.rows[0].reason,note+'；贡献存疑');
});

test('scoped facts never merge coincidentally identical individual notes',()=>{
 const experience={...a.experience!,reviewNoteScope:'separate' as const,contextNote:'整理说明',reviewNote:'实习角色是否相同？'};
 const [g]=reviewGroups([a,b].map(fact=>({...fact,experience,reviewNote:'请核对个人工作量'})),original,run);
 assert.deepEqual(g.contextNotes,['整理说明','实习角色是否相同？']);assert.deepEqual(g.reviewNotes,['实习角色是否相同？']);
 assert.ok(g.rows.every(r=>r.reason==='请核对个人工作量' && !r.bulkEligible));
});

test('incomplete run allows individual human checking but does not allow batch confirmation for paraphrases',async()=>{
 const store=new Store(':memory:');
 try{
   const seed=store.read();seed.profile.experienceText=original;seed.profile.facts=[a,{...b,text:'比较阅读表现。'}];
   seed.factOrganization={...run,reviewed:false};store.save(seed,seed.revision);
   const flow=new Workflow(store,createModelEngine({}),{fill:async()=>({evidence:''}),submit:async()=>({receipt:'',evidence:''})});
   const act=(action:Action)=>flow.act({...action,expectedRevision:store.read().revision});
   await assert.rejects(act({type:'confirm_fact_group',factIds:['a','b']}),/单独核对/);
   await act({type:'confirm_fact_group',factIds:['a']});assert.equal(store.read().profile.facts[1].confirmed,false);
 }finally{store.close();}
});
