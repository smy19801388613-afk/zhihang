import assert from 'node:assert/strict';
import test from 'node:test';
import { createModelEngine } from '../server/model.ts';
import { resumeBrief, exceedsResumeBrief } from '../server/resume-brief.ts';
import { emptyProfile } from '../server/store.ts';
import type { ResumeDocument } from '../shared/types.ts';

const env = { MODEL_BASE_URL: 'https://model.example/v1', MODEL_NAME: 'test', MODEL_API_KEY: 'test-only' };
const evidence = '按选题整理阅读数据，比较各类文章的阅读量。';
const fact = (id: string, text: string) => ({ id, text, confirmed: true, source: text });
const profile = { ...emptyProfile(), facts: [fact('reads', evidence), fact('chairs', '整理礼堂座椅并引导观众进场。')] };
const job = { company: '测试公司', title: '内容运营', url: '', text: '运营公众号，跟踪内容阅读数据。' };
const analysis = { summary: '', matches: [], questions: [], directionAdvice: [] };
const original: ResumeDocument = {
  headline: '内容运营', summary: '', theme: 'modern', accent: 'navy',
  sections: [{ id: 'practice', title: '实践经历', items: [
    { id: 'item', title: '校刊', subtitle: '', date: '', content: evidence.repeat(6), factIds: ['reads'] },
    { id: 'event', title: '礼堂活动', subtitle: '', date: '', content: profile.facts[1].text, factIds: ['chairs'] },
  ] }],
};
const edit = (content: string, factId = 'reads') => ({ summary: '', sections: [{
  sectionId: 'practice', items: [{ itemId: 'item', content, factIds: [factId] }],
}] });
const reply = (data: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(data) } }] }));

test('a dense but grounded draft gets one editorial pass that can omit weaker items', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    calls++;
    const { data } = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
    assert.equal(data.editorialBrief.pageGoal, 1);
    return reply(calls === 1 ? { document: original, rationale: '优先呈现内容数据。' } : edit(evidence));
  });
  const { document, bullets } = await createModelEngine(env).draftResume(profile, job, analysis);
  assert.equal(calls, 2);
  assert.deepEqual(document!.sections[0].items.map(i => i.id), ['item']);
  assert.deepEqual(bullets[0].factIds, ['reads']);
  assert.ok(!exceedsResumeBrief(document!, resumeBrief()));
  assert.equal(profile.facts.length, 2);
});

test('a failed compression retains the validated draft and explains that to the reviewer', async t => {
  for (const invalid of [edit('阅读提升80%。'), edit('整理座椅。', 'chairs'), edit(evidence.repeat(6))]) {
    let calls = 0;
    const mock = t.mock.method(globalThis, 'fetch', async () =>
      reply(++calls === 1 ? { document: original, rationale: '按关联排序。' } : invalid));
    const { document, reviewNotes } = await createModelEngine(env).draftResume(profile, job, analysis);
    assert.deepEqual(document, original);
    assert.ok(reviewNotes?.some(note => note.includes('保留已校验的原稿')));
    assert.equal(calls, 2);
    mock.mock.restore();
  }
});

test('a two-page design can retain more relevant items but still requires short paragraphs', () => {
  const document = structuredClone(original);
  document.sections[0].items = Array.from({ length: 7 }, (_, i) => ({
    ...original.sections[0].items[0], id: String(i), content: evidence,
  }));
  assert.equal(exceedsResumeBrief(document, resumeBrief(1)), true);
  assert.equal(exceedsResumeBrief(document, resumeBrief(2)), false);
  document.sections[0].items[0].content = evidence.repeat(6);
  assert.equal(exceedsResumeBrief(document, resumeBrief(2)), true);
});

test('offline targeting retains whole relevant facts without padding with lower-value errands', async () => {
  const draft = await createModelEngine({}).draftResume(profile, job, analysis);
  assert.deepEqual(draft.bullets, [{ text: evidence, factIds: ['reads'] }]);
});
