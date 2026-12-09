import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import MatchAnalysis from '../src/MatchAnalysis.tsx';
import FactSplitReview from '../src/FactSplitReview.tsx';
import { AgentReviewStatus, FactContext, FactReviewNote, FactSources } from '../src/FactEvidence.tsx';
import { experienceFailureMessage } from '../src/experience-feedback.ts';
import { agentAnalysisFixture } from './fixtures/agent-analysis.ts';

test('experience preview preserves parent context and quotations without applying facts', () => {
  const state = agentAnalysisFixture(), before = structuredClone(state);
  const html = renderToStaticMarkup(createElement(FactSplitReview, { state, busy: '', act: async () => { throw new Error('Rendering must never apply the preview'); } }));
  assert.match(html, /所属经历.*校园迎新服务改进/u);
  assert.match(html, /FAQ 检索原型/u);
  assert.match(html, /尚未替换现有事实/u);
  assert.match(html, /查看原文引用 · 2 段引用/u);
  assert.match(html, /请核对原型是否由你独立完成/u);
  assert.match(html, /确认替换，重新审核/u);
  assert.deepEqual(state, before);
});

test('matching starts with work and advice, and distinguishes transferable evidence from direct experience', () => {
  const state = agentAnalysisFixture();
  const html = renderToStaticMarkup(createElement(MatchAnalysis, { analysis: state.analysis!, profile: state.profile, job: state.job }));
  assert.ok(html.indexOf('这个岗位主要做什么') < html.indexOf('申请建议'));
  assert.ok(html.indexOf('申请建议') < html.indexOf('逐项核对证据'));
  for (const label of ['能带去的优势', '需要补足或核对', '先核对关键条件', '能力可迁移', '直接经验', '招聘原文依据', '查看个人资料与经历依据', '核对说明']) assert.ok(html.includes(label), label);
  for (const group of ['required', 'capability', 'preferred', 'responsibility']) assert.ok(html.includes(`data-testid="match-${group}"`));
  assert.doesNotMatch(html, /录用概率|成功率|匹配率/u);
});

test('legacy facts and analyses remain readable without agent metadata', () => {
  const state = agentAnalysisFixture(), old = { id: 'old', text: '旧事实', source: '旧来源原文', sourceContext: '旧项目上下文', confirmed: true };
  assert.match(renderToStaticMarkup(createElement(FactContext, { fact: old })), /旧项目上下文/u);
  assert.match(renderToStaticMarkup(createElement(FactSources, { fact: old })), /旧来源原文/u);
  const analysis = { summary: '历史摘要', matches: [], questions: [], directionAdvice: [] };
  const html = renderToStaticMarkup(createElement(MatchAnalysis, { analysis, profile: state.profile, job: state.job }));
  assert.match(html, /历史摘要/u);
  assert.match(html, /旧版分析，可重新分析/u);
});

test('explicit non-restrictions remain readable as context rather than candidate gates', () => {
  const state = agentAnalysisFixture();
  state.analysis!.contextNotes = [{ note: '招聘方未限制工作经验，不作为能力门槛。', sourceQuotes: ['经验要求：经验不限'] }];
  const html = renderToStaticMarkup(createElement(MatchAnalysis, { analysis: state.analysis!, profile: state.profile, job: state.job }));
  assert.match(html, /data-testid="job-context-notes"[^]*经验要求：经验不限/u);
  const groupHtml = html.slice(html.indexOf('data-testid="match-required"'));
  assert.doesNotMatch(groupHtml, /经验不限/u);
});

test('evidence markup escapes untrusted text and separates demonstration from reviewed agent output', () => {
  const state = agentAnalysisFixture();
  const fact = { ...state.profile.facts[0], sourceQuotes: ['<img src=x onerror=alert(1)>'] };
  const html = renderToStaticMarkup(createElement(FactSources, { fact }));
  assert.doesNotMatch(html, /<img /u);
  assert.match(html, /&lt;img/u);
  const run = { ...state.factOrganization!, model: 'local-demo', reviewed: true };
  const status = renderToStaticMarkup(createElement(AgentReviewStatus, { run }));
  assert.match(status, /规则演示/u);
  assert.match(status, /待你核对/u);
  assert.doesNotMatch(status, /已检查依据/u);
});

test('experience failures describe recovery without exposing model repair instructions', () => {
  const missing = '原文 s_1 仍有未覆盖内容；请补精确引用或明确说明未纳入原因。';
  const message = experienceFailureMessage(missing, 'extract_profile');
  assert.match(message, /未能完整整理/u);
  assert.match(message, /现有已保存资料没有被替换/u);
  assert.match(message, /梳理经历/u);
  assert.doesNotMatch(message, /s_1|请补精确引用/u);
  assert.match(experienceFailureMessage(missing, 'preview_fact_split'), /重新检查分段/u);
  assert.match(experienceFailureMessage(missing, 'accept_resume_import'), /确认导入并梳理经历/u);
  assert.match(experienceFailureMessage('引用与 s_9 原文不完全一致；请逐字引用，不改写或拼接。', 'resume_import'), /重新上传文件/u);
  const credentialError = '模型服务认证失败，请检查 API 密钥。';
  assert.equal(experienceFailureMessage(credentialError, 'extract_profile'), credentialError);
  assert.equal(experienceFailureMessage(missing, 'analyze_job'), missing);
});

test('unverified experience output keeps review notes and source evidence visible', () => {
  const state = agentAnalysisFixture();
  const fact = { ...state.profile.facts[1], confirmed: false, reviewNote: '原文 s_2 未纳入事实：请核对所属项目。' };
  const note = renderToStaticMarkup(createElement(FactReviewNote, { fact }));
  assert.match(note, /待核对/u);
  assert.match(note, /请核对所属项目/u);
  assert.match(note, /修正表述后再确认属实/u);
  assert.doesNotMatch(note, /s_2/u);
  const quotes = renderToStaticMarkup(createElement(FactSources, { fact }));
  assert.match(quotes, /<details[^>]* open=""/u);
  assert.match(quotes, /迎新服务项目包含 FAQ 检索原型/u);
  const run = { ...state.factOrganization!, reviewed: false, warnings: [fact.reviewNote] };
  const status = renderToStaticMarkup(createElement(AgentReviewStatus, { run }));
  assert.match(status, /经历整理结果待核对/u);
  assert.match(status, /<details open=""/u);
  assert.doesNotMatch(status, /已检查依据|s_2/u);
  const confirmed = renderToStaticMarkup(createElement(FactReviewNote, { fact: { ...fact, confirmed: true } }));
  assert.match(confirmed, /核对说明/u);
  assert.doesNotMatch(confirmed, /待核对|再确认属实/u);
});

test('unassigned source remains visible and separate from confirmable facts', () => {
  const state = agentAnalysisFixture();
  const run = { ...state.factOrganization!, reviewed: false, unassigned: [{ sourceId: 's_7', quote: '<片段>补充活动记录', kind: 'uncertain' as const, reason: '所属项目需要本人核对。', recovered: true as const }] };
  const before = structuredClone(run);
  const html = renderToStaticMarkup(createElement(AgentReviewStatus, { run }));
  assert.match(html, /class="experience-unassigned" open=""/u);
  assert.match(html, /未纳入事实的原文 · 1 段 · 有内容待核对/u);
  assert.match(html, /经历归属待核对 · 自动保留待核对/u);
  assert.match(html, /&lt;片段&gt;补充活动记录/u);
  assert.match(html, /所属项目需要本人核对/u);
  assert.match(html, /梳理经历/u);
  assert.doesNotMatch(html, /s_7|<button|<textarea|已检查依据/u);
  assert.deepEqual(run, before);
});

test('formatting fragments are folded separately while every original quote remains available', () => {
  const state = agentAnalysisFixture();
  const unassigned = [
    { sourceId: 's_1', quote: '。\n • ', kind: 'uncertain' as const, reason: '分隔内容。', recovered: true as const },
    { sourceId: 's_2', quote: '• 用户调研', kind: 'uncertain' as const, reason: '标题片段。', recovered: true as const },
    { sourceId: 's_3', quote: '。 • 数据分析', kind: 'uncertain' as const, reason: '标题片段。', recovered: true as const },
    { sourceId: 's_4', quote: '项目经历', kind: 'heading' as const, reason: '章节标题。' },
    { sourceId: 's_5', quote: '【隐私1】', kind: 'contact' as const, reason: '联系信息。' },
    { sourceId: 's_6', quote: '组织了两次访谈，所属项目待确认。', kind: 'uncertain' as const, reason: '需要核对经历归属。', recovered: true as const },
  ];
  const run = { ...state.factOrganization!, reviewed: false, unassigned, warnings: ['概括仍需核对。', ...unassigned.map(item => `原文 ${item.sourceId} 未纳入事实：${item.reason}`)] };
  const before = structuredClone(run);
  const html = renderToStaticMarkup(createElement(AgentReviewStatus, { run }));
  const pending = html.slice(html.indexOf('data-testid="experience-unassigned"'), html.indexOf('class="experience-unassigned experience-source-notes"'));
  const notes = html.slice(html.indexOf('class="experience-unassigned experience-source-notes"'));
  assert.match(pending, /未纳入事实的原文 · 1 段 · 有内容待核对/u);
  assert.match(pending, /组织了两次访谈/u);
  assert.doesNotMatch(pending, /用户调研|数据分析|【隐私1】/u);
  assert.match(notes, /标题、标点与联系信息 · 5 段/u);
  assert.match(notes, /分隔标点/u);
  assert.match(notes, /项目符号标题/u);
  assert.doesNotMatch(notes.split('>')[0], /open=/u);
  assert.match(html, /查看整理说明 · 1/u);
  const generalNotes = html.slice(0, html.indexOf('data-testid="experience-unassigned"'));
  assert.match(generalNotes, /概括仍需核对/u);
  assert.doesNotMatch(generalNotes, /分隔内容|标题片段|联系信息/u);
  for (const item of unassigned) assert.ok(html.includes(item.quote), 'Every source quote is preserved');
  assert.equal((html.match(/<article>/gu) || []).length, unassigned.length);
  assert.deepEqual(run, before);
});

test('short headings require a complete bullet-title match and never consume narrative text', () => {
  const state = agentAnalysisFixture();
  const quotes = ['用户调研', '参与用户调研', '• 用户调研：访谈了 12 人', '。 • 数据分析，整理结果', '• 未开展用户调研', '• 数据分析提升 20%', '• 未知内容', '• 用户调研\n开展访谈'];
  const run = { ...state.factOrganization!, reviewed: false, unassigned: quotes.map((quote, index) => ({ sourceId: `s_${index + 1}`, quote, kind: 'uncertain' as const, reason: '待核对。', recovered: true as const })) };
  const html = renderToStaticMarkup(createElement(AgentReviewStatus, { run }));
  assert.match(html, /未纳入事实的原文 · 8 段 · 有内容待核对/u);
  assert.doesNotMatch(html, /experience-source-notes/u);
  for (const quote of quotes) assert.ok(html.includes(quote));
});

test('recognized bullet headings stay inspectable in the collapsed reference section', () => {
  const state = agentAnalysisFixture();
  const headings = ['工具开发', '数据分析', '知识管理', '采购比选', '用户调研', '产品设计', '功能迭代', '优化建模', '情景分析', '内容采编', '模板设计', '偏好分析'];
  const run = { ...state.factOrganization!, reviewed: false, unassigned: headings.map((heading, index) => ({ sourceId: `s_${index + 1}`, quote: `${index % 2 ? '。 ' : ''}• ${heading}`, kind: 'uncertain' as const, reason: '保留原文。', recovered: true as const })) };
  const html = renderToStaticMarkup(createElement(AgentReviewStatus, { run }));
  assert.match(html, /标题、标点与联系信息 · 12 段/u);
  assert.doesNotMatch(html, /data-testid="experience-unassigned"/u);
  assert.match(html, /class="experience-unassigned experience-source-notes" data-testid="experience-source-notes"/u);
  for (const item of run.unassigned) assert.ok(html.includes(item.quote));
  assert.equal((html.match(/<article>/gu) || []).length, headings.length);
});
