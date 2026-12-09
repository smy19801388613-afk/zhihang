import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentJobDiscoverer } from '../server/job-discovery-agent.ts';
import type { DiscoveryInput } from '../server/job-discovery.ts';

const live = { MODEL_BASE_URL: 'https://model.example/v1', MODEL_NAME: 'test', MODEL_API_KEY: 'test' };
const input: DiscoveryInput = {
  profile: { name: '测试姓名', email: 'private@example.com', phone: '13900000000', school: '', education: '本科',
    graduation: '2028', city: '北京', availability: '每周五天', targetRole: '增长实习', experienceText: '私人原文',
    facts: [{ id: 'a', confirmed: false, text: '未核实经历', source: '' },
      { id: 'b', confirmed: true, text: '比较推送阅读量', source: '私人原文' }] },
  directions: [{ id: 'd', role: '内容增长', industry: '互联网', rationale: '', transferableSkills: [], gaps: [], entryRequirements: '', salaryContext: '' }],
  companies: [], excludedCities: ['上海'],
};
const result = { fetchedAt: 'today', sources: [], candidates: ['投资运营', '内容运营', '活动运营'].map((role, i) => ({
  id: String(i), name: '示例', industry: '互联网', role, rationale: '', requirements: [], careerUrl: 'https://example.com/' + i,
  sourceLabel: '招聘官网', checkedAt: 'today', hiringStatus: 'listed' as const, selected: false,
  jobDescription: i === 1 ? '分析投放效果，至少三个月' : '其他职责',
})) };
const terms = [{ directionId: 'd', chinese: ['内容', '新媒体'], english: ['Content Intern'] }];
const ranked = [
  { id: 0, fit: 'unrelated', fact: null, quote: '' },
  { id: 2, fit: 'adjacent', fact: 99, quote: '不存在的职责' },
  { id: 1, fit: 'direct', fact: 0, quote: '分析投放效果' },
];
const answer = (value: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }));

test('agent expands each direction, ranks real records and displays only source excerpts and confirmed facts', async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    calls.push(String(init.body)); return answer(calls.length === 1 ? { terms } : { ranked });
  });
  const discover = createAgentJobDiscoverer(() => live, async args => {
    assert.deepEqual(args.searchTerms, terms); assert.deepEqual(args.excludedCities, ['上海']); return result;
  });
  const output = await discover(input);
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls.join(''), /测试姓名|private@example|13900000000|私人原文|未核实经历/);
  assert.doesNotMatch(calls[0], /比较推送阅读量/);
  assert.match(calls[1], /比较推送阅读量/);
  assert.deepEqual(output.candidates.map(c => c.id), ['1', '2']);
  assert.match(output.candidates[0].rationale, /分析投放效果.*比较推送阅读量/);
  assert.doesNotMatch(output.candidates[1].rationale, /不存在|比较推送阅读量/);
  assert.deepEqual({ ...output.candidates[0], rationale: '' }, result.candidates[1]);
  assert.equal(output.sources.at(-1)?.status, 'ok');
});

test('reject unsafe public terms, partial, repeated and invented ranking ids without losing the original jobs', async t => {
  const replies = [
    { terms: [{ ...terms[0], chinese: ['https://other.example'] }] }, { ranked: ranked.slice(1) },
    { terms: [{ ...terms[0], chinese: ['测试姓名'] }] }, { ranked: [ranked[0], ranked[0], ranked[2]] },
    { terms: [] }, { ranked: [...ranked.slice(1), { ...ranked[0], id: 99 }] },
  ];
  t.mock.method(globalThis, 'fetch', async () => answer(replies.shift()));
  const discover = createAgentJobDiscoverer(() => live, async args => { assert.equal(args.searchTerms, undefined); return result; });
  for (let i = 0; i < 3; i++) {
    const output = await discover(input);
    assert.deepEqual(output.candidates, result.candidates);
    assert.equal(output.sources.at(-1)?.status, 'error');
    assert.match(output.sources.at(-1)!.message!, /本地关键词.*保留来源/);
  }
  assert.equal(replies.length, 0);
});

test('model switches apply on the next search, demo stays offline and provider failures fall back', async t => {
  let enabled = false, calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('private error'); });
  const discover = createAgentJobDiscoverer(() => enabled ? live : {}, async () => result);
  assert.deepEqual(await discover(input), result);
  assert.equal(calls, 0);
  enabled = true;
  const output = await discover(input);
  assert.equal(calls, 2);
  assert.deepEqual(output.candidates, result.candidates);
  assert.doesNotMatch(JSON.stringify(output.sources), /private error/);
});
