import { useState, type Dispatch, type SetStateAction } from 'react';
import { ArrowRight, Check, ChevronDown, Pencil, ShieldCheck } from 'lucide-react';
import { reviewGroups } from '../shared/fact-review';
import type { Action, WorkspaceState } from '../shared/types';
import { AgentReviewStatus, FactSources, sourceNoteLabel } from './FactEvidence';
import { experienceReviewMessage } from './experience-feedback';
import './experience-review.css';

type Props = { state: WorkspaceState; busy: string; blocked: boolean; edits: Record<string,string>;
  setEdits: Dispatch<SetStateAction<Record<string,string>>>; next: () => void;
  act: (action: Action, message?: string) => Promise<WorkspaceState | null> };

export default function ExperienceReview({ state, busy, blocked, edits, setEdits, act, next }: Props) {
  const [choice, setFilter] = useState<'auto' | 'pending' | 'doubt' | 'confirmed'>('auto');
  const [opened, setOpened] = useState<string | null>(null);
  const [editor, setEditor] = useState('');
  const groups = reviewGroups(state.profile.facts, state.profile.experienceText, state.factOrganization);
  const all = groups.flatMap(g => g.rows);
  const confirmed = all.filter(r => r.fact.confirmed).length;
  const doubt = all.filter(r => !r.fact.confirmed && r.reason).length;
  const filter = choice === 'auto' ? (doubt ? 'doubt' : all.length > confirmed ? 'pending' : 'confirmed') : choice;
  const visible = groups.map(g => ({ ...g, rows: g.rows.filter(r => filter === 'confirmed' ? r.fact.confirmed :
    !r.fact.confirmed && (filter !== 'doubt' || !!r.reason)) })).filter(g => g.rows.length);
  const current = opened === '' ? '' : visible.some(g => g.key === opened) ? opened : visible.find(g => g.rows.some(r => r.reason))?.key ?? visible[0]?.key;
  const tabs = [['pending','待确认',all.length-confirmed],['doubt','仅看存疑',doubt],['confirmed','已确认',confirmed]] as const;
  const unassigned = state.factOrganization?.unassigned?.filter(item => !sourceNoteLabel(item) && (item.recovered || item.kind === 'uncertain' || item.kind === 'other')).length || 0;
  const questions = [...new Set(state.questions.filter(q=>unassigned>0 || !q.startsWith('请核对“未纳入事实的原文”中的待核对片段')).map(experienceReviewMessage).filter(Boolean))];
  const hiddenGroupQuestions=filter==='doubt'?groups.filter(g=>g.reviewNotes.length && g.rows.some(r=>!r.fact.confirmed) && !visible.some(v=>v.key===g.key)):[];
  if (!groups.length) return state.factOrganization || questions.length ? <section className="card experience-review">
    <h2>暂时没有可确认的经历</h2><p>请查看整理说明，补充经历原文后再次梳理。</p><AgentReviewStatus run={state.factOrganization}/>
    {questions.length > 0 && <ul>{questions.map(q=><li key={q}>{q}</li>)}</ul>}</section> : null;
  return <section className="card experience-review" aria-labelledby="experience-review-title">
    <header className="review-heading"><div><span className="review-kicker"><ShieldCheck size={16}/>经历档案</span><h2 id="experience-review-title">核对你的经历</h2></div><strong>{confirmed} / {all.length} 已确认</strong></header>
    <div className="review-filter" role="group" aria-label="筛选经历事实">{tabs.map(([id,label,count]) =>
      <button type="button" key={id} aria-pressed={filter === id} onClick={() => {setFilter(id); setOpened(null);}}>{label}<span>{count}</span></button>)}</div>
    {filter!=='confirmed' && <p className="review-count-hint">共 {all.length-confirmed} 条待你确认，其中 {doubt} 条有具体疑点。</p>}
    {!!hiddenGroupQuestions.length && <details className="review-group-questions"><summary>另有 {hiddenGroupQuestions.length} 组经历需要一起核对</summary>
      {hiddenGroupQuestions.map(g=><div key={g.key}><strong>{g.title}</strong>{g.reviewNotes.map(n=><p key={n}>{experienceReviewMessage(n)}</p>)}
        <button type="button" className="button quiet" onClick={()=>{setFilter('pending');setOpened(g.key);}}>查看本组事实</button></div>)}
    </details>}
    <div className="review-groups">{visible.map(g => {
      const groupIndex = groups.findIndex(group => group.key === g.key);
      const expanded = current === g.key;
      const safe = g.rows.filter(r => !r.fact.confirmed && r.bulkEligible);
      const risk = g.rows.filter(r => !r.fact.confirmed && r.reason).length;
      return <section className="review-group" key={g.key}>
        <button type="button" className="review-group-toggle" aria-expanded={expanded} aria-controls={'review-list-'+groupIndex} onClick={() => setOpened(expanded ? '' : g.key)}>
          <span><strong>{g.title}</strong>{g.subtitle && <small>{g.subtitle}</small>}</span><span className="group-count">{g.rows.length} 条{risk > 0 && <em>{risk} 条存疑</em>}<ChevronDown size={17}/></span>
        </button>
        {expanded && <div id={'review-list-'+groupIndex} className="review-rows">
          {g.contextNotes.map(note=><p key={note} className={g.reviewNotes.includes(note)?'review-reason':'review-group-note'}><strong>{g.reviewNotes.includes(note)?'整组待核对':'分组说明'}</strong> · {experienceReviewMessage(note)}</p>)}
          {g.rows.map(({fact,index,reason}) => {
          const value = edits[fact.id] ?? fact.text;
          const dirty = value !== fact.text;
          const editing = editor === fact.id || dirty;
          async function save(verify: boolean) {
            if (await act({ type:'update_fact', factId:fact.id, text:value, confirmed:verify })) setEditor('');
          }
          return <article className={'review-row'+(reason && !fact.confirmed ? ' has-question':'')} key={fact.id}>
            {!editing ? <p className="review-fact-text">{fact.text}</p> : <textarea aria-label={`事实 ${index+1}`} maxLength={3000} value={value} onChange={e => setEdits(prev=>({...prev,[fact.id]:e.target.value}))}/>}
            {!fact.confirmed && reason && <p className="review-reason">{experienceReviewMessage(reason)}</p>}
            <FactSources fact={fact} expanded={!fact.confirmed && !!reason}/>
            <div className="review-row-actions">{!editing ? <button className="button quiet" disabled={!!busy} onClick={() => setEditor(fact.id)}><Pencil size={13}/>修改</button>
              : <><button className="button quiet" disabled={!!busy} onClick={() => {setEditor('');setEdits(prev => {const copy={...prev};delete copy[fact.id];return copy;});}}>取消修改</button>
              {dirty && <button className="button secondary" disabled={!!busy || !value.trim()} onClick={()=>void save(false)}>保存修改</button>}</>}
              <button className="button quiet" disabled={!!busy || !value.trim()} onClick={()=>void save(!fact.confirmed || dirty)}>{fact.confirmed && !dirty ? '撤销确认' : <><Check size={14}/>确认属实</>}</button></div>
          </article>;
        })}
        {safe.length > 0 && <div className="group-approve"><span>{risk ? '存疑条目需单独核对。' : '核对上方内容后，可一起确认。'}</span>
          <button className="button secondary" disabled={!!busy || blocked || !!editor} onClick={()=>void act({type:'confirm_fact_group', factIds:safe.map(r=>r.fact.id)},`已确认本组 ${safe.length} 条经历。`)}><Check size={15}/>确认本组 {safe.length} 条</button></div>}
        </div>}
      </section>;
    })}</div>
    {!visible.length && <p className="review-empty">{filter === 'confirmed' ? '确认过的经历会显示在这里。' : filter === 'doubt' ? '没有需要单独核对的条目。' : '所有经历均已确认。'}</p>}
    <div className="section-next"><span>{confirmed ? `${confirmed} 条经历可用于简历` : '至少确认一条经历即可继续'}</span><button className="button primary" disabled={!!busy || !confirmed || blocked} onClick={next}>去探索方向与公司<ArrowRight size={16}/></button></div>
    {(state.factOrganization || questions.length > 0) && <details className="review-report"><summary>{unassigned ? `另有 ${unassigned} 段原文待核对 · 查看整理说明` : `整理说明与补充问题${questions.length ? ` · ${questions.length} 项` : ''}`}</summary><AgentReviewStatus run={state.factOrganization}/>
      {questions.length > 0 && <ul>{questions.map(q=><li key={q}>{q}</li>)}</ul>}</details>}
  </section>;
}
