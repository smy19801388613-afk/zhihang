import { z } from 'zod';
import type { Fact, ResumeDocument, ResumeItem } from '../shared/types.ts';

const practiceKinds = new Set(['work', 'internship', 'campus', 'volunteer', 'project']);
const normalized = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const isPracticeSection = (s: string) => !/^(?:教育(?:背景|经历)?|学历(?:背景)?|(?:专业|相关|个人|核心)?(?:技能|工具|证书|资质)(?:与技能|与工具|清单)?|语言(?:与工具|与技能|能力)?|(?:荣誉与)?获奖(?:情况|经历)?|education(?:albackground)?|(?:technical)?skills|certifications?)$/iu.test(normalized(s));

// A fact is a piece of evidence. Only named experience groups are used for a coverage count.
// In particular, old archives without experience IDs are not counted as one job per fact.
export function experienceGroups(facts: Fact[]) {
  const groups = new Map<string, { id: string; title: string; kind: string; role: string; date: string; factIds: string[] }>();
  for (const f of facts) {
    const e = f.experience;
    if (!f.confirmed || !f.text.trim() || !e?.id || !practiceKinds.has(e.kind)) continue;
    const g = groups.get(e.id) || { id: e.id, title: e.title, kind: e.kind, role: e.role || '', date: e.date || '', factIds: [] };
    g.factIds.push(f.id);
    groups.set(e.id, g);
  }
  return [...groups.values()];
}

// Local reviewer feedback only. Neither these names nor unconfirmed text enter a model request.
export function pendingExperienceNote(facts: Fact[]) {
  const confirmed = new Set(experienceGroups(facts).map(g => g.id));
  const pending = new Map<string, string>();
  for (const f of facts) {
    const e = f.experience;
    if (!f.confirmed && e && practiceKinds.has(e.kind) && !confirmed.has(e.id)) pending.set(e.id, e.title);
  }
  return pending.size ? `另有 ${pending.size} 段经历尚无已确认事实，包括${[...pending.values()].slice(0, 3).map(t => '「' + t + '」').join('、')}。本版未使用这些材料；如要纳入，请先在「我的经历」核对，再重新生成。` : '';
}

function period(date: string) {
  return normalized(date).replace(/(\d{4})[年./-](\d{1,2})(?:月)?/gu, (_, y, m) => y + '.' + Number(m))
    .replace(/([~～—–－-]|到|至(?!今))/gu, '~')
    .replace(/~?至今$/u, '~至今')
    .replace(/^(\d{4})\.(\d{1,2})~(\d{1,2})月?$/u, (_, y, m, end) => y + '.' + m + '~' + y + '.' + Number(end));
}

function samePrintedJob(a: ResumeItem, b: ResumeItem) {
  if (!a.date.trim() || period(a.date) !== period(b.date)) return false;
  const baseRole = (s: string) => normalized(s).replace(/(?:\([^()]+\))+$/u, '');
  const matches = (orgA: string, roleA: string, orgB: string, roleB: string) =>
    !!orgA.trim() && normalized(orgA) === normalized(orgB) && baseRole(roleA) === baseRole(roleB)
    && /实习|助理|专员|经理|主管|编辑|运营|工程师|研究员|intern|analyst/iu.test(baseRole(roleA))
    // Two different specialties of an otherwise generic role may be real, distinct jobs.
    && (normalized(roleA) === normalized(roleB) || baseRole(roleA) === normalized(roleA) || baseRole(roleB) === normalized(roleB)
      || !/^(?:实习生|助理|专员|运营|intern)$/iu.test(baseRole(roleA)));
  return matches(a.subtitle, a.title, b.subtitle, b.title) || matches(a.title, a.subtitle, b.title, b.subtitle)
    || matches(a.title, a.subtitle, b.subtitle, b.title) || matches(a.subtitle, a.title, b.title, b.subtitle);
}

export function repeatedExperiences(doc: ResumeDocument, facts: Fact[]) {
  const factGroup = new Map(experienceGroups(facts).flatMap(g => g.factIds.map(id => [id, g.id] as const)));
  const buckets: Array<{ source?: string; items: ResumeItem[] }> = [];
  for (const s of doc.sections.filter(s => isPracticeSection(s.title))) for (const item of s.items) {
    const sources = new Set(item.factIds.map(id => factGroup.get(id)));
    const source = sources.size === 1 ? [...sources][0] : undefined;
    const bucket = buckets.find(b => (source && b.source === source || b.items.some(other => samePrintedJob(other, item)))
      && b.items.every(other => !other.date.trim() || !item.date.trim() || period(other.date) === period(item.date)));
    if (bucket) bucket.items.push(item);
    else buckets.push({ source, items: [item] });
  }
  return buckets.filter(b => b.items.length > 1).map(b => b.items);
}

export function assertDistinctExperiences(doc: ResumeDocument, facts: Fact[]) {
  const repeated = repeatedExperiences(doc, facts);
  if (repeated.length) throw new Error(`同一段经历被拆成多个条目（${repeated[0].map(i => i.title || i.id).join('、')}）。请将同一岗位的行动和结果合并，并保留各自依据。`);
}

export const consolidationSchema = z.strictObject({ groups: z.array(z.strictObject({
  groupId: z.string(), headingItemId: z.string(), content: z.string().trim().min(1).max(4000), factIds: z.array(z.string()).min(1),
})).min(1) });

export function consolidate(doc: ResumeDocument, repeats: ResumeItem[][], edit: z.infer<typeof consolidationSchema>): ResumeDocument {
  if (edit.groups.length !== repeats.length) throw new Error('合并结果未逐组回答，未保存。');
  const removed = new Set<string>();
  const replacements = new Map<string, ResumeItem>();
  for (const items of repeats) {
    const id = items[0].id;
    const answer = edit.groups.find(g => g.groupId === id);
    const heading = items.find(i => i.id === answer?.headingItemId);
    const allowed = new Set(items.flatMap(i => i.factIds));
    if (!answer || !heading || answer.factIds.some(f => !allowed.has(f))) throw new Error('合并结果借用了其他条目或经历的依据，未保存。');
    replacements.set(id, { ...heading, id, content: answer.content, factIds: answer.factIds });
    items.slice(1).forEach(i => removed.add(i.id));
  }
  return { ...doc, sections: doc.sections.map(s => ({ ...s, items: s.items.filter(i => !removed.has(i.id)).map(i => replacements.get(i.id) || i) })).filter(s => s.items.length) };
}

type Group = ReturnType<typeof experienceGroups>[number];
export function omittedGroups(doc: ResumeDocument, groups: Group[]) {
  const sourceById = new Map(groups.flatMap(g => g.factIds.map(id => [id, g] as const)));
  const used = new Set<string>();
  for (const section of doc.sections.filter(s => isPracticeSection(s.title))) for (const item of section.items) {
    const sources = new Set(item.factIds.map(id => sourceById.get(id)).filter((g): g is Group => Boolean(g)));
    const heading = normalized(item.title + item.subtitle);
    // A row that cites many different jobs does not give each a place on the résumé.
    const attributable = sources.size <= 1 ? [...sources] : [...sources].filter(g => g.title.trim() && heading.includes(normalized(g.title)));
    if (attributable.length === 1) used.add(attributable[0].id);
  }
  return groups.filter(g => !used.has(g.id));
}

const addition = z.strictObject({ sectionTitle: z.string().trim().min(1).max(80), title: z.string().trim().min(1).max(160),
  subtitle: z.string().trim().max(160), date: z.string().trim().max(100), content: z.string().trim().min(1).max(700), factIds: z.array(z.string()).min(1) });
export const coverageSchema = z.strictObject({ decisions: z.array(z.strictObject({
  groupId: z.string(), reason: z.string().trim().min(1).max(180), item: addition.nullable(),
})) });

export function applyCoverage(doc: ResumeDocument, groups: Group[], edit: z.infer<typeof coverageSchema>) {
  const result = structuredClone(doc);
  const ids = new Set(result.sections.flatMap(s => [s.id, ...s.items.map(i => i.id)]));
  let count = 0;
  const allocate = () => { while (ids.has('coverage-' + count)) ++count; const id = 'coverage-' + count++; ids.add(id); return id; };
  if (groups.length !== edit.decisions.length) throw new Error('遗漏经历没有逐组审阅');
  for (const group of groups) {
    const decision = edit.decisions.find(d => d.groupId === group.id);
    if (!decision) throw new Error('遗漏经历没有逐组审阅');
    if (!decision.item) continue;
    const { sectionTitle, ...item } = decision.item;
    if (!isPracticeSection(sectionTitle) || item.factIds.some(id => !group.factIds.includes(id))) throw new Error('补入经历的章节或引用归属不正确');
    let section = result.sections.find(s => normalized(s.title) === normalized(sectionTitle));
    if (!section) { section = { id: allocate(), title: sectionTitle, items: [] }; result.sections.push(section); }
    section.items.push({ id: allocate(), ...item });
  }
  return result;
}
