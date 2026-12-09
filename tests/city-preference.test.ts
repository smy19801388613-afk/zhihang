import test from 'node:test';
import assert from 'node:assert/strict';
import { createCareerEngine } from '../server/career-engine.ts';
import { conversationCities, discoveryLocation } from '../server/city-preference.ts';
import { createModelEngine } from '../server/model.ts';
import { emptyProfile, Store } from '../server/store.ts';
import { Workflow } from '../server/workflow.ts';

const user = (content: string) => ({ role: 'user' as const, content });
const profile = { ...emptyProfile(), major: '传播学', city: '上海' };
const browser = { fill: async () => ({ evidence: '' }), submit: async () => ({ evidence: '', receipt: '' }) };
const noSearch = async () => ({ sources: [] });
const live = { MODEL_BASE_URL: 'http://127.0.0.1:12345/v1', MODEL_NAME: 'synthetic', MODEL_API_KEY: 'synthetic-key' };
const reply = (data: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(data) } }] });
const direction = { id: 'growth', industry: '互联网', role: '增长运营', rationale: '关注用户增长', transferableSkills: [], gaps: [], entryRequirements: '逐岗核对', salaryContext: '查看岗位' };

test('offline and legacy turns keep negative lists separate, allow corrections and reset city limits', async () => {
  const messages = [user('只看北京，不考虑上海、深圳'), user('更关注成长')];
  const answer = await createCareerEngine({}, { search: noSearch }).chat(profile, messages, []);
  assert.deepEqual(answer.cityPreference, { include: ['北京'], exclude: ['上海', '深圳'] });
  assert.match(answer.decisionSummary!, /城市：北京，排除上海、深圳/);
  assert.deepEqual(conversationCities([...messages, user('上海也可以')]), { include: ['北京', '上海'], exclude: ['深圳'] });
  assert.deepEqual(conversationCities([...messages, user('改到杭州，北京也不考虑')]), { include: ['杭州'], exclude: ['上海', '深圳', '北京'] });
  assert.deepEqual(conversationCities([...messages, user('城市不限，上海和深圳都不考虑')]), { include: ['城市不限'], exclude: ['上海', '深圳'] });
  assert.equal(discoveryLocation(profile, [user('上海不考虑')]).city, '');
});

test('live interpretation handles unfamiliar cities, ignores incidental places and cannot include rejected cities', async t => {
  const engine = createCareerEngine(live, { search: noSearch });
  const proposals = [{ include: ['宁波市', '上海', '深圳'], exclude: [] }, null, { include: ['宁波', '上海'], exclude: [] }, { include: ['北京', '上海'], exclude: [] }];
  t.mock.method(globalThis, 'fetch', async () => reply({ message: '会按你的地点要求筛选。', directions: [direction], cityPreference: proposals.shift() }));
  const first = await engine.chat(profile, [user('我在北京读书，想留宁波做运营，不考虑上海')], []);
  assert.deepEqual(first.cityPreference, { include: ['宁波'], exclude: ['上海'] });
  assert.match(first.decisionSummary!, /城市：宁波，排除上海/);
  const snapshot = { role: 'assistant' as const, content: first.message, cityPreference: first.cityPreference };
  const next = await engine.chat(profile, [snapshot, user('请比较北京两家公司的运营岗位，不改变地点偏好')], [direction]);
  assert.deepEqual(next.cityPreference, first.cityPreference);
  const reopened = await engine.chat(profile, [snapshot, user('上海也可以')], [direction]);
  assert.deepEqual(reopened.cityPreference, { include: ['宁波', '上海'], exclude: [] });
  const correction = await engine.chat(profile, [snapshot, user('只看北京，不考虑上海')], [direction]);
  assert.deepEqual(correction.cityPreference, { include: ['北京'], exclude: ['上海'] });
});

test('search and refresh use the persisted location even when company recommendations fail', async t => {
  const store = new Store(':memory:'); t.after(() => store.close());
  const state = store.read(); state.profile = profile; store.save(state, state.revision);
  t.mock.method(globalThis, 'fetch', async () => reply({ message: '按你的意向筛选。', directions: [direction], cityPreference: { include: ['宁波'], exclude: ['上海'] } }));
  const career = { ...createCareerEngine(live, { search: noSearch }), recommendCompanies: async () => { throw new Error('private provider detail'); } };
  const requests: unknown[] = [];
  const workflow = new Workflow(store, createModelEngine({}), browser, career, async input => {
    requests.push([input.profile.city, input.excludedCities, input.companies.length > 0]);
    return { candidates: [], sources: [], fetchedAt: '2026-01-01' };
  });
  let next = await workflow.act({ type: 'career_chat', message: '想在宁波发展，上海就算了', expectedRevision: store.read().revision });
  next = await workflow.act({ type: 'select_directions', directionIds: [direction.id], expectedRevision: next.revision });
  next = await workflow.act({ type: 'recommend_companies', expectedRevision: next.revision });
  assert.match(next.exploration!.jobSearch!.sources.find(source => source.id === 'company-recommendation')!.message!, /本地企业目录/);
  assert.doesNotMatch(JSON.stringify(next), /private provider detail/);
  next = await workflow.act({ type: 'refresh_jobs', expectedRevision: next.revision });
  assert.deepEqual(requests, [['宁波', ['上海'], true], ['宁波', ['上海'], true]]);
  assert.equal(next.profile.city, '上海');
  next = await workflow.act({ type: 'career_chat', message: '只看北京，不考虑上海', expectedRevision: next.revision });
  assert.equal(next.exploration!.jobSearch, undefined);
  assert.equal(next.exploration!.companies.length, 0);
  assert.deepEqual(next.exploration!.selectedDirectionIds, [direction.id]);
  next = await workflow.act({ type: 'clear_career_chat', expectedRevision: next.revision });
  assert.equal(discoveryLocation(next.profile, next.exploration!.messages).city, '上海');
});

test('old summaries are repaired on read without an extra revision', t => {
  const store = new Store(':memory:'); t.after(() => store.close());
  const state = store.read(); state.profile = profile;
  state.exploration!.messages = [user('只看北京，不考虑上海'), { role: 'assistant', content: '已排除上海' }];
  state.exploration!.decisionSummary = '比较方向：互联网 × 运营。城市：北京、上海。继续选择方向。';
  const saved = store.save(state, state.revision), migrated = store.read();
  assert.equal(migrated.revision, saved.revision);
  assert.equal(migrated.exploration!.decisionSummary, '比较方向：互联网 × 运营。城市：北京，排除上海。继续选择方向。');
});
