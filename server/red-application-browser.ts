import {armRedClosure,sawRedClosure} from './red-application-closure.ts';
import type { Locator, Page } from 'playwright';
import { completeRedTransferParse, readRedSelection, redUploadAttempted, uploadRedOption } from './red-upload-options.ts';
import { inspectRedRequiredFields, redRequiredEvidence } from './red-required-fields.ts';

export type RedAgentSelection = {agentMode:true; candidateId?:string; expectedTitle?:string};

const origin = 'https://job.xiaohongshu.com';
const applyButton = '投递简历';
const keepButton = '否，仅做附件上传';
const uploadButtons = /^(?:重新上传|上传简历|上传简历附件|上传附件简历|从本地上传简历)$/u;
const receipt = /^(?:(?:简历)?投递成功|申请成功|已成功投递|已投递|简历已投递|申请已提交)[！!。]?$/u;
const loginPrompt = /^(?:登录后(?:才可|即可|可)?投递|请先登录|手机号登录|短信登录|扫码登录|验证码登录|获取验证码|使用小红书扫码登录)$/u;
const parsePrompt = /是否需要对简历附件进行解析\s*并填充下方简历内容[？?]?/u;
const requiredNames = ['姓名', '出生年月', '手机号', '邮箱', '到岗时间', '实习时长', '每周出勤', '最高学历', '学校名称', '毕业时间'];

export type RedAction = 'open_apply' | 'upload_pdf' | 'keep_form' | 'submit';
export type RedState = 'detail' | 'need_login' | 'need_user' | 'need_upload' | 'parse_prompt' | 'ready' | 'submitted' | 'already_applied' | 'rejected_closed' | 'unknown';
export type RedObservation = Readonly<{ state: RedState; evidence: string }>;
type Pdf = { name: string; buffer: Buffer };
const observed = (state: RedState, evidence: string): RedObservation => Object.freeze({ state, evidence });
const submittedOn = new WeakMap<Page, string>();

function targetRoute(raw: string, positionId: string) {
  if (!/^\d{1,24}$/u.test(positionId)) return null;
  const url = new URL(raw);
  if (url.origin !== origin || url.username || url.password) return null;
  const match = /^\/campus\/(?:intern\/)?position\/(\d+)(\/apply)?\/?$/u.exec(url.pathname);
  return match?.[1] === positionId ? (match[2] ? 'apply' : 'detail') : null;
}

function positionLinks(page: Page, id: string) {
  if (!/^\d{1,24}$/u.test(id)) throw new Error('官网岗位编号无效。');
  const paths = [`/campus/intern/position/${id}`, `/campus/position/${id}`];
  const selectors = paths.flatMap(path => [path, origin + path]).flatMap(path => [`a[href="${path}"]`, `a[href="${path}/"]`, `a[href^="${path}?"]`]);
  return page.locator(selectors.join(',')).filter({ visible: true });
}

export function cleanRedTitle(text: string) {
  return text.normalize('NFKC').replace(/[‐‑‒–—―−]/gu,'-').replace(/[\s\u00ad\u200b-\u200f\u2060\ufeff]/gu,'');
}

function belongsToTargetCard(element: Element, positionId: string) {
  const owner = element.closest('a[href],article,li,[class*="card" i]');
  if (!owner) return true;
  const links = owner.matches('a[href]') ? [owner] : Array.from(owner.querySelectorAll('a[href]'));
  return links.every(link => {
    const url = new URL((link as HTMLAnchorElement).href);
    const id = /\/position\/(\d+)(?:\/|$)/u.exec(url.pathname)?.[1];
    return !id || (url.origin === location.origin && id === positionId);
  });
}

function publicTitleFromDetail(positionId: string): string | null {
  if (location.origin !== 'https://job.xiaohongshu.com' ||
    !new RegExp('^/campus/(?:intern/)?position/' + positionId + '/?$').test(location.pathname)) return null;
  const excluded = 'a[href],nav,aside,footer,form,dialog,[role=dialog],[role=navigation],[hidden],[aria-hidden=true],[class*="recommend" i],[class*="related" i],[class*="profile" i],[class*="avatar" i],[class*="account" i],[class*="user-info" i]';
  const occupation = /实习生|培训生|管培生|工程师|研究员|研究实习|运营|经理|产品|设计师|开发|专员|顾问|分析师|策划|架构师|招聘专员|intern\b|engineer|designer|manager|specialist|analyst/iu;
  const buttons = Array.from(document.querySelectorAll<HTMLElement>('button,[role=button],a,div,span')).filter(el => {
    if(!el.matches('button,[role=button]') && (el.childElementCount || el.closest('button,[role=button]')))return false;
    if(!el.matches('button,[role=button]') && !/^已投递\s*[，,]\s*查看进展$/u.test(el.innerText.trim()))return false;
    return /^(?:投递简历|已投递\s*[，,]\s*查看进展)$/u.test(el.innerText.trim()) &&
      !el.closest(excluded.replace('a[href],','')) && el.getBoundingClientRect().width;
  });
  const candidates = new Map<string,number>();
  const selectors = ['h1,h2,[role=heading]', '[class*="title" i],[class*="position-name" i],[class*="positionName"],[class*="job-name" i],[class*="jobName"],[itemprop=title]'];
  const regions: Element[] = [];
  if (buttons.length === 1) {
    for (let parent = buttons[0].parentElement, depth=0; parent && depth<8 && parent !== document.body; parent=parent.parentElement,depth++) {
      if (parent.querySelector('nav,footer,form') || parent.querySelector('a[href*="/position/"]:not([href$="/'+positionId+'"])')) break;
      regions.push(parent);
    }
  }
  // Large unlabelled title spans are used on some versions of the detail card.
  // Consider them only inside a small, verified region of the main apply CTA.
  const elements = new Set(document.querySelectorAll<HTMLElement>(selectors.join(',')));
  const nearbyTitles = new Set<HTMLElement>();
  if (buttons.length === 1) {
    const labels = Array.from(document.querySelectorAll<HTMLElement>('span,div,p,label,dt')).filter(el =>
      !el.closest(excluded) && el.childElementCount < 3 && el.getBoundingClientRect().width);
    const types = labels.filter(el=>Array.from(el.childNodes).some(n=>n.nodeType === Node.TEXT_NODE && /^\s*职位类型\s*[:：]?/u.test(n.textContent || '')));
    const cities = labels.filter(el=>Array.from(el.childNodes).some(n=>n.nodeType === Node.TEXT_NODE && /^\s*工作地点\s*[:：]?/u.test(n.textContent || '')));
    if (types.length === 1 && cities.length === 1) {
      for (let card=types[0].parentElement,depth=0; card && card!==document.body && depth<8; card=card.parentElement,depth++) {
        if (card.querySelector('nav,footer,form,[class*="recommend" i]')) break;
        if (!card.contains(cities[0])) continue;
        const before = Array.from(card.querySelectorAll<HTMLElement>('span,div,p,strong,h1,h2')).filter(el=>
          el.childElementCount===0 && !el.closest(excluded) && occupation.test(el.innerText.trim()) &&
          Boolean(el.compareDocumentPosition(types[0]) & Node.DOCUMENT_POSITION_FOLLOWING));
        if (before.length) {
          for (const el of before) { elements.add(el);nearbyTitles.add(el); }
          break;
        }
      }
    }
  }
  for (const region of regions) {
    if (region.querySelectorAll('*').length > 90) break;
    for (const el of region.querySelectorAll<HTMLElement>('div,span,p,strong')) {
      if (el.childElementCount === 0 && parseFloat(getComputedStyle(el).fontSize) >= 18) elements.add(el);
    }
  }
  for (const el of elements) {
    if (!el.getBoundingClientRect().width || el.closest(excluded) || el.querySelector(excluded)) continue;
    const card = el.closest('article,li,[class*="card" i]');
    if (card && Array.from(card.querySelectorAll<HTMLAnchorElement>('a[href*="/position/"]')).some(link => {
      const url = new URL(link.href);
      return url.origin !== location.origin || !new RegExp('/position/' + positionId + '/?$').test(url.pathname);
    })) continue;
    const ownText = Array.from(el.childNodes).filter(n=>n.nodeType===Node.TEXT_NODE).map(n=>n.textContent).join('').trim();
    // Never serialize container or page text. A title with child badges can still
    // contribute its own direct text or a separately rendered leaf.
    const value = (ownText || (el.childElementCount === 1 && el.firstElementChild!.childElementCount === 0 ?
      (el.firstElementChild as HTMLElement).innerText : '')).trim().replace(/[\t \u00a0]+/gu,' ');
    if (value.length<2 || value.length>100 || !occupation.test(value) || /[\n\r@<>]|https?:|1[3-9]\d{9}|[。；！？]|(?:岗位|职位|实习生)(?:列表|推荐)|(?:相关|推荐)(?:岗位|职位)|岗位职责|岗位要求|投递简历|基本信息|联系电话|联系人|个人简历|个人资料/u.test(value)) continue;
    const region = regions.findIndex(r=>r.contains(el));
    const semantic = el.matches('h1,[aria-level="1"],[itemprop=title]') ? 5 : el.matches(selectors[1]) ? 4 : el.matches('h2,[role=heading]') ? 3 : 1;
    const score = semantic + (region<0 ? 0 : 10-region) + (nearbyTitles.has(el) ? 30 : 0);
    candidates.set(value,Math.max(score,candidates.get(value)??0));
  }
  const ranked = [...candidates].sort((a,b)=>b[1]-a[1]);
  return ranked.length && (ranked.length === 1 || ranked[0][1]>ranked[1][1]) ? ranked[0][0] : null;
}

export async function readRedDetailTitle(page: Page, positionId: string): Promise<string|null> {
  if (targetRoute(page.url(),positionId) !== 'detail') return null;
  return page.evaluate(publicTitleFromDetail,positionId);
}

export async function verifyRedTitle(page: Page, positionId: string, expectedTitle: string): Promise<boolean> {
  const route = targetRoute(page.url(), positionId);
  const wanted = cleanRedTitle(expectedTitle);
  if (!route || !wanted) return false;
  if (route === 'detail') {
    const actual = await readRedDetailTitle(page,positionId);
    if (actual) return cleanRedTitle(actual) === wanted;
  }
  const links = positionLinks(page, positionId);
  if ((await links.allInnerTexts()).some(title => cleanRedTitle(title) === wanted)) return true;
  // The detail view also renders a plain title alongside the location and job type.
  if (route !== 'detail') return false;
  const escaped = [...wanted].map(c => c === '-' ? '[-‐‑‒–—―−－]' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*');
  const title = page.getByText(new RegExp('^\\s*' + escaped + '\\s*$','u')).filter({ visible: true });
  if (await title.count() !== 1 || !await title.evaluate(belongsToTargetCard,positionId)) return false;
  return await title.evaluate(el=>Boolean(el.closest('h1,h2,h3,[role=heading]'))) ||
    await page.getByRole('button', { name: applyButton, exact: true }).count() === 1;
}

// The primary card can render a replacement button or an empty drop zone.
async function mainUpload(page: Page): Promise<Locator | null> {
  const dropLabel = /^(?:(?:请)?(?:点击|拖拽|拖入|拖动).{0,16}(?:简历|PDF)|(?:将|把)?简历.{0,24}(?:上传|点击此处)|上传简历附件)[。！]?$/iu;
  const candidates = page.getByRole('button', { name: uploadButtons })
    .or(page.getByText(uploadButtons))
    .or(page.getByText(dropLabel))
    .filter({ visible: true });
  const index = await candidates.evaluateAll(nodes => {
    const headings = Array.from(document.querySelectorAll('body *')).filter(el =>
      el.getBoundingClientRect().width > 0 && Array.from(el.childNodes).some(child => child.nodeType === Node.TEXT_NODE && child.textContent?.trim() === '联系信息'));
    const accepted = nodes.filter(node => {
      if (node.closest('footer,nav,aside,[role=dialog],[aria-disabled=true],:disabled')) return false;
      const beforeContact = headings.length > 0 && headings.every(el =>
        Boolean(node.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
      if (headings.length && !beforeContact) return false;
      // Without the contact block, accept only a dedicated, labelled primary resume field.
      let primaryLabel = false;
      for (let owner = node.parentElement, depth = 0; owner && owner !== document.body && depth < 7; owner=owner.parentElement, depth++) {
        if (headings.some(heading=>owner!.contains(heading)) || owner.matches('form') || owner.querySelector('footer,form')) break;
        const sectionText = owner.innerText;
        if (/作品或其他附件|作品附件|作品集|其他附件|选填/u.test(sectionText)) return false;
        if (/^(?:主简历|附件简历|简历附件|个人简历|上传你的简历)$/mu.test(sectionText) &&
            owner.querySelectorAll('input[type=file]').length === 1) primaryLabel = true;
      }
      return beforeContact || primaryLabel;
    });
    // A single clickable may contain both button wording and a drop instruction.
    const roots = accepted.filter(node => !accepted.some(other => other !== node && other.contains(node)));
    return roots.length === 1 ? nodes.indexOf(roots[0]) : -1;
  });
  return index >= 0 ? candidates.nth(index) : null;
}

async function hasMainFilename(button: Locator, fileName: string) {
  // Bind the name to the upload card before the first form section. Titles,
  // selected optional attachments and parsing message text cannot prove it.
  return button.evaluate((node, name) => {
    for (let owner = node.parentElement, i = 0; owner && i < 8; i++, owner = owner.parentElement) {
      if (owner.innerText.includes('联系信息') || owner.querySelector('form,footer')) break;
      if (Array.from(owner.querySelectorAll<HTMLElement>('*')).some(el =>
        el.getBoundingClientRect().width > 0 && (el.innerText?.trim() === name || el.getAttribute('title') === name))) return true;
      if (Array.from(owner.childNodes).some(child => child.nodeType === Node.TEXT_NODE && child.textContent?.trim() === name)) return true;
    }
    return false;
  }, fileName);
}

function visibleText(page: Page, text: RegExp) {
  return page.getByText(text, { exact: true }).filter({ visible: true });
}

function otherRequiredFieldIsIncomplete(names: string[]) {
  const markers = document.querySelectorAll<HTMLElement>('[required],[aria-required=true],.ant-form-item-required');
  for (const marker of markers) {
    if (marker.closest('[hidden],[inert],[aria-hidden=true]') || !marker.getBoundingClientRect().width) continue;
    const field = marker.closest('.ant-form-item,[role=group]') || marker.parentElement;
    const label = field?.querySelector<HTMLElement>('label,[class*="form-item-label"]');
    const possibleNames = [marker.title, marker.getAttribute('aria-label'), label?.title, label?.textContent];
    if (possibleNames.some(s => s && names.includes(s.replace(/[\s*＊:：]/gu,'')))) continue;
    const selector = 'input:not([type=hidden]),select,textarea,[role=combobox],[role=checkbox],[role=radio]';
    const inputs = marker.matches(selector) ? [marker] : marker instanceof HTMLLabelElement && marker.control
      ? [marker.control] : Array.from(field?.querySelectorAll<HTMLElement>(selector) || []);
    if (!inputs.length) return true;
    const radios = inputs.filter(el => el.matches('input[type=radio],[role=radio]'));
    if (radios.length && !radios.some(el => el.matches(':checked,[aria-checked=true]'))) return true;
    for (const el of inputs) {
      if (radios.includes(el)) continue;
      if (el.matches('input[type=checkbox],[role=checkbox]')) {
        if (!el.matches(':checked,[aria-checked=true]')) return true;
        continue;
      }
      if (el.getAttribute('role') === 'combobox') {
        const owner = el.closest('[class*="select-selector"],.ant-select') || el.parentElement;
        if (owner?.querySelector('[class*="selection-item"],[role=option][aria-selected=true]')?.textContent?.trim()) continue;
      }
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
        if (!el.value.trim() || !el.validity.valid) return true;
      } else {
        return true;
      }
    }
  }
  return false;
}

async function credibleReceipt(success: Locator, positionId: string, attempted: boolean) {
  // Recommendation cards can show a different position's "已投递" on this very
  // page. Only an explicitly bound receipt, or a response to our own click, counts.
  return success.evaluate((el, { id, attempted }) => {
    const scope = el.closest('[role=status],[role=alert],[role=dialog],.ant-result,.ant-message-notice,[class*="result"],[class*="success"]');
    if (!scope) return false;
    const links = Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href]'));
    for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
      if (!node.matches('article,li,[class*="card" i],a[href]')) continue;
      const relevant = node.matches('a[href]') ? [node] : Array.from(node.querySelectorAll('a[href]'));
      if (relevant.some(anchor => {
        const url = new URL((anchor as HTMLAnchorElement).href);
        return /\/position\/\d+(?:\/|$)/u.test(url.pathname) &&
          (url.origin !== location.origin || !new RegExp('/position/' + id + '/?$').test(url.pathname));
      })) return false;
    }
    const linkedIds = links.map(a => new URL(a.href)).filter(url => url.origin === location.origin)
      .map(url => /^\/campus\/(?:intern\/)?position\/(\d+)\/?$/u.exec(url.pathname)?.[1]).filter(Boolean);
    return linkedIds.length ? linkedIds.every(value => value === id) : attempted;
  }, { id:positionId, attempted });
}

// The progress CTA reports the account's existing application. It does not
// identify the PDF used and it is never a receipt for our own submission.
export async function existingOnDetail(page:Page,id:string,expected:string) {
  // Some detail headers replace the button with an ordinary link/span once
  // applied. Read the exact visible label; never activate it.
  if(!expected || targetRoute(page.url(),id)!=='detail')return false;
  const progress=/^已投递\s*[，,]\s*查看进展$/u;
  const native=page.getByRole('button',{name:progress}).filter({visible:true});
  const cta=await native.count() ? native : visibleText(page,progress);
  if(await cta.count()!==1 || !expected) return false;
  const actual=await readRedDetailTitle(page,id);
  if(!actual || cleanRedTitle(actual)!==cleanRedTitle(expected)) return false;
  return cta.evaluate((button,{id,wanted})=>{
    const pageUrl=new URL(location.href);
    if(location.origin!=='https://job.xiaohongshu.com' || pageUrl.username || pageUrl.password ||
      !new RegExp('^/campus/(?:intern/)?position/'+id+'/?$').test(location.pathname))return false;
    const excluded='nav,aside,footer,form,dialog,[role=navigation],[role=dialog],[hidden],[inert],[aria-hidden=true],[class*="recommend" i],[class*="related" i],[class*="breadcrumb" i]';
    const visibleButton=button as HTMLElement;
    const link=button.closest<HTMLAnchorElement>('a[href]');
    if(link){const url=new URL(link.href);if(url.origin!==location.origin || url.username || url.password ||
      /\/position\/\d+/u.test(url.pathname)&&!new RegExp('/position/'+id+'/?$').test(url.pathname))return false;}
    if(!button.isConnected || !visibleButton.getBoundingClientRect().width || getComputedStyle(button).visibility!=='visible' ||
      !/^已投递\s*[，,]\s*查看进展$/u.test(visibleButton.innerText.trim()) || button.closest(excluded))return false;
    const cardBoundary='article,li,[class~="card" i],[class$="-card" i],[class$="Card"],[class*="-card " i],[data-position-id],[data-job-id]';
    const nearest=button.closest(cardBoundary);
    for(let scope=button.parentElement,n=0;scope && n<9 && !scope.matches('body,html,main,[role=main]');scope=scope.parentElement,n++){
      if(nearest && !nearest.contains(scope))break;
      if(scope.querySelector('nav,aside,footer,form,[role=navigation]'))break;
      if(scope.querySelector('aside,[class*="recommend" i],[class*="related" i]'))break;
      if(Array.from(scope.querySelectorAll<HTMLElement>('h1,h2,h3,[role=heading],[itemprop=title]')).some(el=>
        el.getBoundingClientRect().width && el.innerText.normalize('NFKC').replace(/[‐‑‒–—―−]/gu,'-').replace(/[\s\u00ad\u200b-\u200f\u2060\ufeff]/gu,'')!==wanted))break;
      if(scope.querySelectorAll('button,[role=button]').length>5)break;
      if(Array.from(scope.querySelectorAll<HTMLElement>('button,[role=button],[role=status],span,div,p,small,b,strong,em,label')).some(el=>
        !el.childElementCount && !el.closest(excluded) && el.getBoundingClientRect().width && getComputedStyle(el).visibility==='visible' &&
        /^(?:未投递|未提交|尚未投递|没有投过|尚未申请|投递失败|已撤回|已取消)[。！!]?$/u.test(el.innerText.trim())))break;
      if(Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href*="/position/"]')).some(a=>{
        const u=new URL(a.href);
        return u.origin!==location.origin||!new RegExp('/position/'+id+'/?$').test(u.pathname);
      }))break;
      if(Array.from(scope.querySelectorAll('[data-position-id],[data-job-id]')).concat(scope).some(el=>
        ['data-job-id','data-position-id'].some(attr=>el.hasAttribute(attr)&&el.getAttribute(attr)!==id)))break;
      for(const el of scope.querySelectorAll<HTMLElement>('h1,h2,h3,[role=heading],[itemprop=title],div,span,p,strong')){
        if(el.closest(excluded+',a[href]') || el.closest(cardBoundary)!==nearest ||
          el.childElementCount || !el.getBoundingClientRect().width || getComputedStyle(el).visibility!=='visible')continue;
        if(el.innerText.normalize('NFKC').replace(/[‐‑‒–—―−]/gu,'-').replace(/[\s\u00ad\u200b-\u200f\u2060\ufeff]/gu,'')!==wanted)continue;
        // Without a semantic title, require both vacancy metadata fields in
        // the same header region. Ignore isolated links and generic containers.
        if(el.matches('h1,h2,h3,[role=heading],[itemprop=title],[class*="title" i],[class*="job-name" i]') ||
          (/职位类型\s*[:：]/u.test(scope.innerText) && /工作地点\s*[:：]/u.test(scope.innerText)))return true;
      }
    }
    return false;
  },{id,wanted:cleanRedTitle(expected)},{timeout:1500}).catch(()=>false);
}

// The signed-in application progress view reuses /apply. Distinguish it from
// an editable form without opening the attachment or accessing any input values.
export async function readOnlyApplyReceipt(page:Page,id:string,title:string) {
  if(!title||targetRoute(page.url(),id)!=='apply')return false;
  return page.evaluate(({id,title})=>{
    const u=new URL(location.href);
    if(u.origin!=='https://job.xiaohongshu.com'||u.username||u.password||
      !new RegExp('^/campus/(?:intern/)?position/'+id+'/apply/?$').test(u.pathname))return false;
    const [visible]=[(el:HTMLElement)=>!!el.getClientRects().length&&getComputedStyle(el).visibility==='visible'&&
      !el.closest('aside,footer,template,[hidden],[inert],[aria-hidden=true],[class*="recommend" i],[class*="related" i]')];
    const links=[...document.querySelectorAll<HTMLAnchorElement>('a[href*="/position/"]')].filter(visible);
    if(!links.length||links.some(a=>{
      const dest=new URL(a.href);return dest.origin!==u.origin||dest.username||dest.password||!new RegExp('^/campus/(?:intern/)?position/'+id+'/?$').test(dest.pathname);
    })||!links.some(a=>a.innerText.normalize('NFKC').replace(/[‐‑‒–—―−]/gu,'-').replace(/[\s\u00ad\u200b-\u200f\u2060\ufeff]/gu,'')===title))return false;
    const nodes=[...document.querySelectorAll<HTMLElement>('button,a,h1,h2,h3,h4,p,div,span,strong,b,label,[role=heading],[role=status],[role=button]')].filter(visible);
    const texts=nodes.filter(el=>!el.closest('nav,header,[role=navigation],dialog,[role=dialog]')).map(el=>el.innerText.trim());
    if(texts.some(t=>/^(?:未投递|未提交|尚未投递|没有投过|尚未申请|投递失败|提交失败|已撤回|已取消)[。！!]?$/u.test(t)))return false;
    if(nodes.some(el=>/^(?:提交|提交简历|提交申请|投递简历|确认提交|确认投递)$/u.test(el.innerText.trim()))||
      [...document.querySelectorAll<HTMLInputElement>('input[type=submit]')].some(visible))return false;
    return texts.includes('投递成功')&&texts.includes('查看简历附件')&&texts.includes('完善投递信息');
  },{id,title:cleanRedTitle(title)});
}

export async function observeRed(page: Page, positionId: string, fileName: string, selection?: RedAgentSelection): Promise<RedObservation> {
  const here = new URL(page.url());
  const route = targetRoute(here.href, positionId);
  if (here.origin !== origin || here.username || here.password) return observed('unknown','当前页不在指定招聘官网。');
  if (!route) {
    if (/\/(?:login|signin)(?:\/|$)/iu.test(here.pathname) && await visibleText(page, loginPrompt).count()) return observed('need_login','官网要求登录。');
    // Only recognize a post-submit redirect when a receipt and the target
    // position link are in the same visible confirmation component.
    if (submittedOn.get(page) === positionId && !/\/position\/\d+/u.test(here.pathname)) {
      const panel = page.locator('[role=dialog],[role=status],.ant-result').filter({ has: positionLinks(page, positionId) }).filter({ has: visibleText(page, receipt) });
      if (await panel.filter({ visible:true }).count() === 1) return observed('submitted','目标岗位的官网回执显示投递成功。');
    }
    return observed('unknown','当前页与本次职位链接不符。');
  }
  const success = visibleText(page, receipt);
  if (await success.count() === 1) {
    if (await credibleReceipt(success, positionId, submittedOn.get(page) === positionId)) {
      return observed('submitted','目标岗位页面显示“' + (await success.innerText()).trim() + '”。');
    }
  }
  if(route==='apply' && submittedOn.get(page)===positionId && await sawRedClosure(page,positionId))return observed('rejected_closed','官网提示本次岗位已关闭，暂无法投递。');
  if (await visibleText(page, loginPrompt).count()) return observed('need_login','官网要求登录或验证。');
  if (route === 'detail') {
    const existingTitle=selection?.agentMode ? selection.expectedTitle || (await readRedDetailTitle(page,positionId)) : undefined;
    if(existingTitle && await existingOnDetail(page,positionId,existingTitle))
      return observed('already_applied','目标岗位详情显示「已投递，查看进展」。该记录未说明投递时所用的简历。');
    const open = page.getByRole('button', { name: applyButton, exact:true });
    if (await open.count() === 1 && await open.isVisible() && await open.isEnabled() && await open.evaluate(belongsToTargetCard,positionId)) return observed('detail','目标岗位详情页可进入申请。');
    if (await visibleText(page,/^(?:岗位|职位)(?:已关闭|已下线|已过期)|^已停止招聘$/u).count()) return observed('need_user','岗位页面提示已停止招聘。');
    if (await success.count()) return observed('need_user','页面有投递记录，需核对是否属于目标岗位。');
    return observed('unknown','岗位入口尚未显示，页面可能仍在加载。');
  }
  if(selection?.agentMode&&selection.expectedTitle&&await readOnlyApplyReceipt(page,positionId,selection.expectedTitle))
    return observed('submitted','本岗位的官网投递进展页显示「投递成功」。官网未注明简历版本。');
  const sameJob = positionLinks(page, positionId);
  if (!await sameJob.count()) return observed('unknown','申请表未显示指向目标岗位的链接。');
  const keep = page.getByRole('button',{name:keepButton,exact:true});
  if (await keep.count() === 1 && await keep.isVisible() && await visibleText(page,parsePrompt).count()) return observed('parse_prompt','官网询问是否同步解析简历，可保留已填信息。');
  if (await page.locator('[role=dialog]:visible,[aria-modal=true]:visible').count()) return observed('need_user','官网有待处理的弹窗。');
  if (selection?.agentMode) {
    const id=selection.candidateId;
    if (!id || !redUploadAttempted(page,positionId,id)) return observed('need_upload','请识别并选择用于本次投递的 PDF 上传控件。');
    if (!await readRedSelection(page,positionId,fileName,id)) return observed('need_user','官网尚未在所选上传区域显示本次 PDF，请核对附件。');
  } else {
    const upload = await mainUpload(page);
    if (!upload) return observed('unknown','无法唯一识别主简历上传入口。');
    if (!await hasMainFilename(upload,fileName)) return observed('need_upload','主简历位置尚未显示本次文件。');
  }
  const declarations = page.getByText(/^(?:我已阅读|我已了解|我承诺|本人承诺|本人声明|我同意|请阅读并同意)/u).filter({ visible:true });
  if (await declarations.count()) {
    for (const declaration of await declarations.all()) {
      const accepted = await declaration.evaluate(el => {
        const container = el.closest('label,.ant-form-item,[role=group]') || el.parentElement;
        return Boolean(container?.querySelector('input[type=checkbox]:checked,[role=checkbox][aria-checked=true]'));
      });
      if (!accepted) return observed('need_user','官网需要本人确认声明或协议。');
    }
  }
  const requiredEvidence = redRequiredEvidence(await inspectRedRequiredFields(page));
  if (requiredEvidence) return observed('need_user',requiredEvidence);
  if (await page.evaluate(otherRequiredFieldIsIncomplete, requiredNames)) return observed('need_user','官网还有需要本人核对的必填项。');
  if (await page.locator('[role=checkbox][aria-checked=false]:visible,input[type=checkbox]:not(:checked):visible').count()) {
    return observed('need_user','请核对官网勾选项及其声明。');
  }
  if (await page.locator('[aria-invalid=true]:visible,.ant-form-item-explain-error:visible').count()) return observed('need_user','官网表单提示有待核对的字段。');
  const submit = page.getByRole('button',{name:'提交',exact:true});
  return await submit.count() === 1 && await submit.isVisible() && await submit.isEnabled()
    ? observed('ready','目标岗位、主简历和必填项均已核对。') : observed('need_user','官网暂未允许提交。');
}

export async function actRed(page: Page, positionId: string, action: RedAction, pdf: Pdf, selection?: RedAgentSelection): Promise<void> {
  const href = page.url();
  if (!targetRoute(href,positionId)) throw new Error('请回到授权的官网岗位。');
  const { state } = await observeRed(page,positionId,pdf.name,selection);
  if (page.url() !== href) throw new Error('官网页面已改变，请重新识别。');
  if (action === 'open_apply' && state === 'detail') {
    await page.getByRole('button',{name:applyButton,exact:true}).click({timeout:5000});
    return;
  }
  if (action === 'upload_pdf' && selection?.agentMode) {
    if (state !== 'need_upload' || !selection.candidateId) throw new Error('请先由职航 Agent 或本人选择该岗位的上传区域。');
    await uploadRedOption(page,positionId,selection.candidateId,pdf);
    return;
  }
  if (action === 'upload_pdf' && ['need_upload','ready','need_user'].includes(state)) {
    if (!/^[^\\/\u0000-\u001f]+\.pdf$/iu.test(pdf.name) || pdf.buffer.subarray(0,5).toString('ascii') !== '%PDF-') throw new Error('请选择有效的 PDF 附件。');
    const upload = await mainUpload(page);
    if (targetRoute(href,positionId) !== 'apply' || !upload) throw new Error('无法识别主简历上传位置。');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser',{timeout:6000}),upload.click({timeout:5000})]);
    if (page.url() !== href || chooser.page() !== page) throw new Error('官网申请表已改变。');
    await chooser.setFiles({ name:pdf.name,mimeType:'application/pdf',buffer:pdf.buffer });
    return;
  }
  if (action === 'keep_form' && state === 'parse_prompt') {
    await page.getByRole('button',{name:keepButton,exact:true}).click({timeout:5000});
    if(selection?.agentMode&&selection.candidateId){
      const prompt=visibleText(page,parsePrompt);
      await prompt.first().waitFor({state:'hidden',timeout:1800}).catch(()=>{});
      if(page.url()===href&&!await prompt.count()&&!await page.getByRole('button',{name:keepButton,exact:true}).isVisible())
        await completeRedTransferParse(page,positionId,selection.candidateId);
    }
    return;
  }
  if (action === 'submit' && state === 'ready' && submittedOn.get(page) !== positionId) {
    submittedOn.set(page,positionId);
    const submit=page.getByRole('button',{name:'提交',exact:true});
    if(selection?.expectedTitle)await armRedClosure(page,submit,positionId,selection.expectedTitle).catch(()=>{});
    await submit.click({timeout:5000});
    return;
  }
  throw new Error('当前官网页面不允许此动作，请重新核对。');
}

