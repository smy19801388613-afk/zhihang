import assert from 'node:assert/strict';
import test from 'node:test';
import { createModelEngine, validateGroundedDocument } from '../server/model.ts';
import { consolidate, experienceGroups, omittedGroups, pendingExperienceNote, repeatedExperiences } from '../server/resume-experiences.ts';
import { emptyProfile } from '../server/store.ts';
import type { Fact, ResumeDocument, ResumeItem } from '../shared/types.ts';

const env = { MODEL_BASE_URL: 'https://model.example/v1', MODEL_NAME: 'test', MODEL_API_KEY: 'test-only' };
const date = '2025.07 – 2025.09';
function fact(id: string, group: string, text: string, kind: NonNullable<Fact['experience']>['kind'], confirmed = true): Fact {
  return { id, confirmed, text, source: text, experience: { id: group, title: group + '经历', kind } };
}
const facts = [
  fact('a', 'intern', date + ' 在晨星公司整理运营需求。', 'internship'),
  fact('b', 'intern', date + ' 汇总宣传物料并将差异交给项目组。', 'internship'),
  fact('c', 'media', '比较校园公众号各选题阅读量，调整内容排期。', 'campus'),
  fact('d', 'research', '访谈新用户，归纳首次使用遇到的障碍。', 'project'),
  fact('e', 'event', '帮助布置礼堂。', 'campus'),
  fact('unknown', 'pending', '绝不能发送的待核对业务材料', 'work', false),
];
const profile = { ...emptyProfile(), facts };
const job = { company: '示例公司', title: '增长运营', text: '公众号内容运营、用户调研、复盘内容数据', url: '' };
const analysis = { summary: '', matches: [], questions: [], directionAdvice: [] };
const item = (id: string, title: string, factId: string, content: string): ResumeItem => ({ id, title, subtitle: '晨星公司', date, content, factIds: [factId] });
const a = item('a-item', '项目助理', 'a', '整理运营需求。');
const b = item('b-item', '项目助理（物料比选）', 'b', '汇总宣传物料并交付项目组。');
const document = (...items: ResumeItem[]): ResumeDocument => ({ headline: '增长运营', summary: '', accent: 'navy', theme: 'modern', sections: [{ id: 'interns', title: '实习经历', items }] });
const initial = (doc: ResumeDocument) => ({ document: doc, rationale: '按实际工作选材。' });
const response = (data: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(data) } }] }));
const merge = { groups: [{ groupId: a.id, headingItemId: a.id, content: '整理运营需求。\n汇总宣传物料并交付项目组。', factIds: ['a', 'b'] }] };
const choices = { decisions: [
  { groupId: 'media', reason: '体现内容选题与复盘。', item: { sectionTitle: '校园与项目经历', title: '校报公众号', subtitle: '内容运营', date: '', content: facts[2].text, factIds: ['c'] } },
  { groupId: 'research', reason: '体现用户访谈。', item: { sectionTitle: '校园与项目经历', title: '用户调研项目', subtitle: '', date: '', content: facts[3].text, factIds: ['d'] } },
  { groupId: 'event', reason: '布置礼堂与本岗位职责关联很弱。', item: null },
] };

test('grounded validation catches duplicate positions with different IDs, parenthetical tasks, and date typography without changing old documents', () => {
  const doc = document(a, b);
  const before = structuredClone(doc);
  assert.throws(() => validateGroundedDocument(profile, doc), /同一段经历/);
  assert.deepEqual(doc, before);
  const old = facts.map(({ experience, ...f }) => f);
  assert.equal(repeatedExperiences(document({ ...b, date: '2025年7月至2025年9月' }, a), old).length, 1);
  assert.equal(repeatedExperiences(document({ ...b, date: '2025年7月至9月' }, a), old).length, 1);
  assert.equal(repeatedExperiences(document({ ...b, title: '项目助理(运营协作)' }, b), old).length, 1);
  assert.equal(repeatedExperiences(document(a, { ...b, title: a.title, date: '2025.10 – 2025.12' }), old).length, 0);
  assert.equal(repeatedExperiences(document(a, { ...b, title: '运营实习生' }), old).length, 0);
  assert.equal(repeatedExperiences(document(a, { ...b, subtitle: '另一家企业' }), old).length, 0);
  assert.equal(repeatedExperiences(document({ ...a, title: '实习生（数据研发）' }, { ...b, title: '实习生（渠道运营）' }), old).length, 0);
  assert.equal(repeatedExperiences(document({ ...a, title: '项目助理' }, { ...b, title: '协助筹备活动', date: '' }), facts).length, 1);
  assert.throws(() => consolidate(doc, [[a, b]], { groups: [{ ...merge.groups[0], factIds: ['c'] }] }), /借用/);
});

test('generation consolidates the actual work and reviews each missing group for relevance; no unconfirmed material sent', async t => {
  const doc = document(a, b);
  const calls: any[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    const payload = JSON.parse(String(init.body));
    calls.push(JSON.parse(payload.messages[1].content).data);
    return response([initial(doc), merge, choices][calls.length - 1]);
  });
  const result = await createModelEngine(env).draftResume(profile, job, analysis);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0].experienceGroups.map((g: any) => g.id), ['intern', 'media', 'research', 'event']);
  assert.deepEqual(calls[1].facts.map((f: any) => f.id), ['a', 'b']);
  assert.deepEqual(calls[2].facts.map((f: any) => f.id), ['c', 'd', 'e']);
  assert.ok(!JSON.stringify(calls).includes('待核对业务材料'));
  assert.deepEqual(result.bullets.map(v => v.factIds), [['a', 'b'], ['c'], ['d']]);
  assert.equal(result.document?.sections[0].items.length, 1);
  assert.ok(result.document?.sections[0].items[0].content.includes('宣传物料'));
  assert.match(result.reviewNotes!.join(' '), /补入 2 段/);
  assert.match(result.reviewNotes!.join(' '), /布置礼堂/);
});

test('a model can decline an irrelevant group, but cannot silently add a made-up achievement or borrow an unrelated citation', async t => {
  const noAddition = { decisions: choices.decisions.map(d => ({ ...d, item: null })) };
  for (const [review, warning] of [
    [noAddition, /补入 0 段/],
    [{ decisions: choices.decisions.slice(0, 1) }, /补充选材未通过验证/],
    [{ decisions: [{ ...choices.decisions[0], item: { ...choices.decisions[0].item, factIds: ['d'] } }, ...choices.decisions.slice(1)] }, /补充选材未通过验证/],
    [{ decisions: [{ ...choices.decisions[0], item: { ...choices.decisions[0].item, content: '提升阅读量 99%。' } }, ...choices.decisions.slice(1)] }, /补充选材未通过验证/],
  ] as const) {
    let call = 0;
    const mock = t.mock.method(globalThis, 'fetch', async () => response(++call === 1 ? initial(document(a)) : review));
    const result = await createModelEngine(env).draftResume(profile, job, analysis);
    assert.deepEqual(result.bullets.map(b => b.factIds), [['a']]);
    assert.match(result.reviewNotes!.join(' '), warning);
    mock.mock.restore();
  }
});

test('pending-only experiences are explained locally; deterministic demo allocates source groups before selecting more facts from the same job', async () => {
  assert.match(pendingExperienceNote(facts), /1 段.*pending经历.*核对/);
  assert.equal(pendingExperienceNote(facts.filter(f => f.confirmed)), '');
  const sources = experienceGroups(facts);
  assert.equal(omittedGroups(document({ ...a, factIds: ['a', 'c', 'd', 'e'] }), sources).length, 4);
  const many = Array.from({length: 6}, (_, i) => fact('many' + i, 'work', '公众号内容运营数据复盘，整理内容反馈。', 'work'));
  const demo = await createModelEngine({}).draftResume({ ...profile, facts: [...many, facts[2]] }, job, analysis);
  assert.equal(demo.bullets.length, 2);
  assert.ok(demo.bullets.some(b => b.factIds.includes('c')));
  assert.ok(demo.bullets[0].factIds.length > 1);
});
