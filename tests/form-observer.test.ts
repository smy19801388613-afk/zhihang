import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { observeFields, applyFields } from '../server/form-observer.ts';

const executablePath = [
  chromium.executablePath(),
  resolve(process.env['PROGRAMFILES(X86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
  resolve(process.env.PROGRAMFILES || '', 'Google/Chrome/Application/chrome.exe'),
].find(existsSync);

test('browser field observer releases only canonical labels and safely rechecks the same empty input', async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<form onsubmit="event.preventDefault();document.body.dataset.submitted='yes'">
      <label for="fullName">姓名 *</label><input id="fullName" name="name" type="text">
      <label for="email">邮箱 *</label><input id="email" type="email" value="private@example.com">
      <label for="phone">联系电话</label><input type="tel" id="phone">
      <textarea aria-label="与岗位相关的个人经历"></textarea>
      <input aria-label="专业" placeholder="请输入代码">
      <input aria-label="学校" id="school">
      <input aria-label="意向城市" id="city">
      <input aria-label="薪资期望"><input aria-label="证件号码"><input aria-label="协议">
      <input type="password" aria-label="姓名"><input aria-label="姓名" autocomplete="one-time-code">
      <input type="checkbox" aria-label="姓名"><input aria-label="手机号码" name="emergencyContact">
      <input aria-label="求职意向" readonly><input aria-label="自我介绍" disabled>
      <input type="text" aria-label="每周出勤天数" style="opacity:0">
      <input aria-label="毕业时间 陈同学@example.com" value="秘密文字"><input placeholder="请输入个人内容，不要暴露">
      <input aria-label="身份证号码" placeholder="姓名"><input type="tel" aria-label="邮箱">
      <input aria-label="学历"><input aria-label="最高学历">
      <button type="submit">提交</button></form>`);
    const observed = await observeFields(page);
    const byLabel = new Map(observed.map(field => [field.label, field]));
    assert.deepEqual([...byLabel.keys()].sort(), ['姓名', '邮箱', '手机号码', '个人经历', '专业', '学校', '意向城市'].sort());
    assert.deepEqual(Object.keys(observed[0]).sort(), ['empty', 'id', 'label', 'type']);
    assert.doesNotMatch(JSON.stringify(observed), /private|example.com|陈同学|秘密文字|请输入/);
    assert.equal(byLabel.get('邮箱')?.empty, false);
    await page.locator('#phone').fill('已手填');
    await page.locator('#school').evaluate(el => el.replaceWith(el.cloneNode(true)));
    await page.locator('#city').evaluate(el => el.setAttribute('aria-label', '薪资'));
    await page.locator('[aria-label=专业]').evaluate(el => el.setAttribute('readonly', ''));
    const actions = observed.map(field => ({ id: field.id, value: field.type === 'textarea' ? '第一段\n第二段' : '测试' }));
    const stats = await applyFields(page, observed, actions);
    assert.deepEqual(stats, { filled: 2, skipped: 5 });
    assert.equal(await page.locator('#fullName').inputValue(), '测试');
    assert.equal(await page.locator('textarea').inputValue(), '第一段\n第二段');
    assert.equal(await page.locator('#phone').inputValue(), '已手填');
    assert.equal(await page.locator('#email').inputValue(), 'private@example.com');
    assert.equal(await page.locator('#city').inputValue(), '');
    assert.equal(await page.locator('#school').inputValue(), '');
    assert.equal(await page.locator('body').getAttribute('data-submitted'), null);
    assert.deepEqual(await applyFields(page, observed, actions), { filled: 0, skipped: 7 });
  } finally { await browser.close(); }
});

test('unknown, repeated, forged, stale and cross-document actions cannot retarget a field', async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    const html = '<label for="a">姓名</label><input id="a">';
    await page.setContent(html);
    const old = await observeFields(page), latest = await observeFields(page);
    const action = { id: latest[0].id, value: '模拟' };
    assert.deepEqual(await applyFields(page, old, [action]), { filled: 0, skipped: 1 });
    assert.deepEqual(await applyFields(page, latest, [action, action, { ...action, id: 'guess' }]), { filled: 0, skipped: 3 });
    const forged = await observeFields(page);
    assert.deepEqual(await applyFields(page, [{ ...forged[0], label: '邮箱' }], [{ ...action, id: forged[0].id }]), { filled: 0, skipped: 1 });
    const previous = await observeFields(page);
    await page.goto('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    assert.deepEqual(await applyFields(page, previous, [{ ...action, id: previous[0].id }]), { filled: 0, skipped: 1 });
    assert.equal(await page.locator('#a').inputValue(), '');
  } finally { await browser.close(); }
});
