import { randomUUID } from 'node:crypto';
import type { ElementHandle, Page } from 'playwright';

export interface ObservedField { id: string; label: string; type: string; empty: boolean }
export interface FieldAction { id: string; value: string }

const aliases: Record<string, string[]> = {
  姓名: ['真实姓名', '中文姓名', 'name', 'full name', 'applicant name'],
  邮箱: ['电子邮箱', '邮箱地址', '电子邮件', 'email', 'e-mail', 'email address'],
  手机号码: ['手机号', '手机', '电话', '联系电话', '联系电话号码', 'phone', 'phone number', 'mobile number', 'mobile phone'],
  学校: ['学校名称', '毕业院校', '就读学校', '院校名称', 'university', 'school', 'university name'],
  专业: ['专业名称', '所学专业', 'major', 'field of study'],
  学历: ['最高学历', 'education level', 'degree'],
  毕业时间: ['毕业年月', '预计毕业时间', '毕业日期', 'graduation date', 'expected graduation date'],
  意向城市: ['意向工作城市', '期望工作地点', 'preferred location', 'preferred city'],
  到岗时间: ['最早到岗时间', '预计到岗时间', '可到岗时间', 'earliest start date', 'available start date'],
  每周出勤天数: ['每周可实习天数', '每周可出勤天数', 'days per week'],
  实习时长: ['可实习时长', '实习持续时间', 'internship duration'],
  求职意向: ['目标岗位', '意向岗位', 'desired position'],
  个人经历: ['项目经历', '相关经历', '工作经历', '与岗位相关的个人经历', 'relevant experience'],
  自我介绍: ['个人简介', '个人总结', '个人陈述', '自我评价', 'personal summary', 'personal statement'],
};
const labelMap = Object.fromEntries(Object.entries(aliases).flatMap(([label, names]) => [label, ...names].map(name => [name, label])));
type FieldMeta = Omit<ObservedField, 'id'>;
type Observation = { url: string; fields: Map<string, { meta: ObservedField; handle: ElementHandle }> };
const observations = new WeakMap<Page, Observation>();

// This function runs entirely in the target frame. Only known, static label names
// leave the page. Existing input values are tested for emptiness within the frame.
function inspectField(element: Element, args: {
  url: string; labels: Record<string, string>; edit?: { label: string; type: string; value: string };
}): FieldMeta | null {
  if (location.href !== args.url || !element.isConnected || !(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) return null;
  const type = element instanceof HTMLTextAreaElement ? 'textarea' : element.type;
  if (!['text', 'email', 'tel', 'textarea'].includes(type) || element.matches(':disabled,[readonly]') ||
      element.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],[aria-readonly="true"],[role="combobox"]') ||
      element.hasAttribute('list') || element.getAttribute('role') === 'searchbox' || element.hasAttribute('aria-autocomplete')) return null;
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
  const labelText = [
    ...Array.from(element.labels || [], node => node.textContent || ''),
    ...((element.getAttribute('aria-labelledby') || '').trim().split(/\s+/u).filter(Boolean).map(id => document.getElementById(id)?.textContent || '')),
    element.getAttribute('aria-label') || '',
  ].filter(text => text.trim());
  const hints = [element.name, element.id, element.autocomplete, element.placeholder, ...labelText].join(' ');
  if (/验证码|校验码|证件|身份证|护照|密码|短信|薪资|薪酬|工资|待遇|同意|授权|协议|银行卡|国籍|种族|民族|宗教|婚姻|病史|紧急联系|担保人|推荐人|password|passwd|otp|captcha|verification|one.time|salary|compensation|passport|nationality|national.?id|identity.?number|id.?card|ssn|social.?security|credit.?card|cc-number|billing|cvv|consent|agreement|emergency|referee|reference.?contact/iu.test(hints)) return null;
  // Try a narrow placeholder only if this field has no other accessible label.
  // An unrecognized accessible label cannot be overridden by a misleading hint.
  const texts = labelText.length ? labelText : [element.placeholder.replace(/^(请输入|请填写|please enter\s+)/iu, '')];
  const names = texts.map(text => text.trim().toLowerCase().replace(/^[*＊\s]+|[*＊\s:：]+$/gu, '').replace(/\s+/gu, ' '));
  const matched = names.map(name => Object.hasOwn(args.labels, name) ? args.labels[name] : '');
  const label = matched[0];
  if (!label || !matched.every(value => value === label)) return null;
  if ((type === 'email' && label !== '邮箱') || (type === 'tel' && label !== '手机号码')) return null;
  const empty = element.value.length === 0;
  if (args.edit) {
    const { value } = args.edit;
    if (!empty || args.edit.label !== label || args.edit.type !== type || !value.trim() ||
        (element.maxLength >= 0 && value.length > element.maxLength) || (type !== 'textarea' && /[\r\n]/u.test(value))) return null;
    const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    if (!element.isConnected || element.value !== value) return null;
  }
  return { label, type, empty };
}

async function release(observation?: Observation) {
  if (observation) await Promise.allSettled([...observation.fields.values()].map(field => field.handle.dispose()));
}

export async function observeFields(page: Page): Promise<ObservedField[]> {
  const previous = observations.get(page);
  const next: Observation = { url: page.url(), fields: new Map() };
  observations.set(page, next);
  await release(previous);
  const handles = await page.locator('input:not([type]), input[type="text" i], input[type="tel" i], input[type="email" i], textarea').elementHandles();
  const found: Array<{ handle: ElementHandle; meta: FieldMeta }> = [];
  try {
    for (const handle of handles.slice(0, 100)) {
      const meta = await handle.evaluate(inspectField, { url: next.url, labels: labelMap }).catch(() => null);
      if (meta) found.push({ handle, meta });
    }
    if (next.url !== page.url() || observations.get(page) !== next) return [];
    for (const { handle, meta } of found) {
      // Two visually identical labels may refer to different education or work entries.
      if (found.some(other => other.handle !== handle && other.meta.label === meta.label)) continue;
      const id = randomUUID();
      next.fields.set(id, { handle, meta: { id, ...meta } });
    }
    return [...next.fields.values()].map(field => ({ ...field.meta }));
  } finally {
    const retained = new Set([...next.fields.values()].map(field => field.handle));
    await Promise.allSettled(handles.filter(handle => !retained.has(handle)).map(handle => handle.dispose()));
  }
}

export async function applyFields(page: Page, observed: ObservedField[], actions: FieldAction[]): Promise<{ filled: number; skipped: number }> {
  const current = observations.get(page);
  if (!current || page.url() !== current.url) return { filled: 0, skipped: actions.length };
  const known = new Map(observed.map(field => [field.id, field]));
  if (![...known.keys()].some(id => current.fields.has(id))) return { filled: 0, skipped: actions.length };
  observations.delete(page);
  let filled = 0;
  try {
    for (const action of actions) {
      const saved = current.fields.get(action.id), seen = known.get(action.id);
      if (!saved || !seen || !saved.meta.empty || !seen.empty || saved.meta.label !== seen.label || saved.meta.type !== seen.type ||
          typeof action.value !== 'string' || action.value.length > 4000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(action.value) ||
          actions.filter(other => other.id === action.id).length !== 1 || observations.has(page)) continue;
      const done = await saved.handle.evaluate(inspectField, {
        url: current.url, labels: labelMap, edit: { label: saved.meta.label, type: saved.meta.type, value: action.value },
      }).catch(() => null);
      if (done) filled++;
    }
  } finally { await release(current); }
  return { filled, skipped: actions.length - filled };
}
