import type { AgentRun, Fact } from './types.ts';

export function reviewGroupKey(fact: Fact) {
  return fact.experience ? 'experience:' + fact.experience.id
    : fact.sourceContext?.trim() ? 'context:' + fact.sourceContext.trim() : 'ungrouped';
}

export interface FactReviewRow {
  fact: Fact;
  index: number;
  reason: string;
  bulkEligible: boolean;
}
interface FactReviewGroup {
  key: string;
  title: string;
  subtitle: string;
  rows: FactReviewRow[];
  /** All shared notes, including unresolved notes. Render a note only once. */
  contextNotes: string[];
  reviewNotes: string[];
}

function checkFact(fact: Fact, original: string, note: string, reviewed: boolean) {
  const reasons = note ? [note] : [];
  if (reviewGroupKey(fact) === 'ungrouped') reasons.push('请核对经历归属');
  if (fact.source.includes('\n用户修订：')) reasons.push('请核对修订后的表述');
  const quotes = fact.sourceQuotes?.length ? fact.sourceQuotes : [fact.source];
  if (!fact.text.trim() || quotes.some(q => !q.trim() || !original.includes(q))) reasons.push('请核对原文依据');
  return {
    reason: reasons.join(' '),
    // An unfinished whole-document review is not evidence against this fact.
    // It still cannot substitute for individual human review of a paraphrase.
    bulkEligible: !fact.confirmed && reasons.length === 0 && (reviewed || quotes.some(q => q.includes(fact.text))),
  };
}

export function individualReviewReason(fact: Fact, original: string, run?: AgentRun): string {
  return checkFact(fact, original, fact.reviewNote?.trim() || '', !!run?.reviewed).reason;
}

// Before note scope was stored, toFacts joined the experience and fact notes using
// '；'. Extract only identical complete parts shared across ALL distinct rows in
// an identified experience. Never remove a merely similar note from another row.
function sharedLegacyParts(facts:Fact[]):string[] {
  if (facts.length < 2 || !facts.every(f => !!f.experience && f.experience.reviewNoteScope !== 'separate') ||
      new Set(facts.map(f=>f.text)).size < 2) return [];
  const parts=facts.map(f=>(f.reviewNote || '').split('；').map(s=>s.trim()));
  let count=0;
  while(parts[0][count] && parts.every(p=>p[count]===parts[0][count])) count++;
  return parts[0].slice(0,count);
}

function legacyNoteNeedsReview(note:string) {
  // Old records do not distinguish a factual doubt from a grouping explanation.
  // Only recognise unambiguous descriptions of classification. Unknown or
  // explicitly uncertain shared notes stay visible as unresolved group items.
  if (/疑|冲突|核[实对]|确认|不清|不明|不[符详]|不能确定|不确定|争议|歧义|是否|无法|不一致|错误|[？?]|可能|口径|待补|未明|未说明|无.{0,5}依据/u.test(note)) return true;
  return !/(?:归为|归入|归类为|按.{1,10}拆分为|同一经历|(?:项目|经历)背景|未单列为父项目|(?:课程|课题)研究，非企业项目|已含.{1,50}未追问)/u.test(note);
}

export function reviewGroups(facts: Fact[], original: string, run?: AgentRun):FactReviewGroup[] {
  const groups = new Map<string,FactReviewGroup>();
  facts.forEach((fact, index) => {
    const key = reviewGroupKey(fact);
    const group = groups.get(key) || { key, title: fact.experience?.title || fact.sourceContext?.split('\n')[0] || '未分组经历',
      subtitle: [fact.experience?.parentTitle, fact.experience?.role, fact.experience?.date].filter(Boolean).join(' · '),
      rows: [], contextNotes:[], reviewNotes:[] };
    group.rows.push({fact,index,reason:'',bulkEligible:false});
    groups.set(key, group);
  });
  for (const group of groups.values()) {
    const shared = sharedLegacyParts(group.rows.map(r=>r.fact));
    const groupNotes = new Set(shared), unresolved = new Set(shared.filter(legacyNoteNeedsReview));
    for (const {fact} of group.rows) {
      const context=fact.experience?.contextNote?.trim(), concern=fact.experience?.reviewNote?.trim();
      if(context) groupNotes.add(context);
      if(concern) {groupNotes.add(concern);unresolved.add(concern);}
    }
    group.contextNotes=[...groupNotes];group.reviewNotes=[...unresolved];
    for(const row of group.rows) {
      const note=(row.fact.reviewNote||'').split('；').slice(shared.length).join('；').trim();
      const check=checkFact(row.fact,original,note,!!run?.reviewed);
      row.reason=check.reason;
      row.bulkEligible=check.bulkEligible && !unresolved.size;
    }
  }
  return [...groups.values()];
}
