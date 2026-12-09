import type {Locator, Page} from 'playwright';
import {existingOnDetail,readOnlyApplyReceipt} from './red-application-browser.ts';

const official='https://job.xiaohongshu.com';
const detailRoute=/^\/campus\/(?:intern\/)?position\/(\d{1,24})\/?$/u;
const recordNames=/^(?:我的投递(?:记录)?|我的申请|我的应聘|投递记录|应聘记录|申请记录|投递进度)$/u;
const personalNames=/^(?:个人中心|个人菜单|个人账户|个人头像|头像|用户菜单|用户头像|账号菜单|账户菜单|我的账户)$/u;
export type RedReceiptResult={confirmed:boolean;message:string;source?:'detail'|'records'|'progress';closed?:boolean};

function officialUrl(raw:string) {
  try {const u=new URL(raw);return u.origin===official&&!u.password&&!u.username?u:null;}catch{return null;}
}
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

async function receiptEvidence(page:Page,pos:string,title:string|undefined,source:'detail'|'records',checkClosed=false) {
  if(!officialUrl(page.url()))return null;
  return page.evaluate(({pos,title,source,checkClosed})=>{
    const url=new URL(location.href);
    if(url.origin!=='https://job.xiaohongshu.com'||url.username||url.password||
      source==='detail'&&url.pathname.match(/^\/campus\/(?:intern\/)?position\/(\d{1,24})\/?$/u)?.[1]!==pos)return null;
    // Keep these callbacks anonymous so tsx serializes them without module-scope helpers.
    const [clean]=[(text:string)=>(text||'').normalize('NFKC').replace(/[‐‑‒–—―−]/gu,'-').replace(/\s/gu,'')];
    const [visible]=[(el:Element)=>!!el.getClientRects().length&&getComputedStyle(el).visibility==='visible'&&!el.closest('[hidden],[aria-hidden="true"],template')];
    const [posId]=[(link:HTMLAnchorElement)=>{
      try {const u=new URL(link.href);return u.origin===location.origin?u.pathname.match(/^\/campus\/(?:intern\/)?position\/(\d+)(?:\/apply)?\/?$/u)?.[1]:undefined;}catch{return;}
    }];
    const [positionAnchors]=[(el:Element)=>[...(el.matches('a[href]')?[el as HTMLAnchorElement]:[]),...el.querySelectorAll<HTMLAnchorElement>('a[href*="/position/"]')].filter(visible)];
    const row='tr,li,article,[role=row],[role=listitem],[data-application-record],[class*="record-item" i],[class*="recordItem" i],[class*="delivery-item" i],[class*="deliveryItem" i],[class*="apply-item" i],[class*="applyItem" i],[class*="application-item" i],[class*="card" i]';
    const excluded='header nav, nav, aside, footer, [class*="recommend" i], [class*="related" i], [role=navigation]';
    const positive=/^(?:已投递|已申请|简历已投递|已成功投递|投递成功|申请成功|申请已提交|简历已提交|简历投递成功)[！!。]?$/u;
    const progress=/^(?:待筛选|待审核|审核中|简历(?:筛选中|审核中|评估中|已接收|初筛中|筛选通过|初筛通过|筛选未通过)|筛选中|初筛中|笔试(?:中|已安排|已通过|未通过)|面试(?:中|已安排|已完成|未通过|已通过)|流程(?:已结束|已终止)|应聘中|已发放[Oo]ffer)$/u;
    const [rowStatuses]=[(el:Element)=>[...el.querySelectorAll<HTMLElement>('button,span,small,b,p,strong,div,td,dd,em,label,[role=status]')].filter(n=>{
      if(!visible(n)||n.closest(excluded)||n.childElementCount)return false;
      const c=n.closest<HTMLElement>('button,[role=button],a[href]');
      return !c||c===n||c.innerText.trim()===n.innerText.trim();
    })
      .map(n=>n.innerText.trim().replace(/^(?:当前状态|投递状态|申请状态|当前进度)\s*[：:]\s*/u,''))];
    const all=[...document.querySelectorAll<HTMLElement>('a[href],h1,h2,h3,h4,[role=heading],div,p,span,strong,td')];
    const anchors=all.filter(el=>{
      if(!visible(el)||el.closest(excluded))return false;
      if(el.matches('a[href]')&&posId(el as HTMLAnchorElement)===pos)return true;
      return !!title&&el.childElementCount===0&&clean(el.innerText)===clean(title);
    });
    for(const el of anchors) {
      // Records must bind both signals to a single row. An outer list's or another
      // vacancy's "screening" status cannot establish a receipt for this job.
      const bound=source==='records'?el.closest(row):null;
      if(source==='records'&&!bound)continue;
      for(let box:Element|null=bound||el.parentElement,level=0;box&&level<5;box=box.parentElement,level++){
        if(box.matches('body,html,main,table,tbody,[role=list]')||box.closest(excluded))break;
        const links=positionAnchors(box).map(posId).filter(Boolean);
        if(links.some(id=>id!==pos))break;
        const descendants=[...box.querySelectorAll(row)].filter(o=>visible(o)&&!o.contains(el)&&!el.contains(o));
        if(descendants.some(o=>positionAnchors(o).length||o.querySelector('h1,h2,h3,h4,[role=heading]')))break;
        const statuses=rowStatuses(box);
        if(statuses.some(s=>/^(?:未投递|未提交|没有投过|尚未投递|尚未申请|投递失败|草稿|待投递|已撤回|已取消)[。！!]?$/u.test(s)))break;
        const hit=checkClosed?statuses.find(s=>/^(?:(?:该|此|本)?(?:岗位|职位)(?:已关闭|已下线|已停止招聘|已结束招聘)|停止招聘|招聘已结束|已停止招聘|已下线)[！!。]?$/u.test(s)):
          statuses.find(s=>positive.test(s)||(source==='records'&&progress.test(s)));
        if(hit)return hit;
        if(bound||box.matches(row))break;
      }
    }
    return null;
  },{pos,title,source,checkClosed});
}

async function action(page:Page,pattern:RegExp,avatar=false):Promise<Locator|null>{
  const choices=[page.getByRole('link',{name:pattern}),page.getByRole('menuitem',{name:pattern}),page.getByRole('button',{name:pattern}),
    page.getByText(pattern,{exact:true}),page.getByLabel(pattern),page.getByTitle(pattern),...(avatar?[page.getByRole('img',{name:pattern})]:[])];
  for(const choice of choices){
    const matches=choice.filter({visible:true});
    for(let i=0;i<Math.min(5,await matches.count());i++){
      const control=matches.nth(i);
      const safe=await control.evaluate((el,avatar)=>{
        if(el.closest('form,[role=form],footer')||el.closest('button[type=submit],button[type=reset],input,select,textarea,[contenteditable=true]'))return false;
        const anchor=el.closest<HTMLAnchorElement>('a[href]');
        if(anchor){
          const u=new URL(anchor.href);
          if(u.origin!==location.origin||u.username||u.password||anchor.hasAttribute('download')||/\/(?:apply|submit|upload|logout)(?:\/|$)/iu.test(u.pathname))return false;
        }
        return !!el.closest('a,button,[role=button],[role=menuitem],nav,header,[role=menu],[onclick]')||getComputedStyle(el).cursor==='pointer'||(avatar&&el.matches('img[alt]'));
      },avatar).catch(()=>false);
      if(safe)return control;
    }
  }
  return null;
}
async function recordLink(page:Page) {
  return await action(page,recordNames);
}
async function navigateControl(page:Page,control:Locator){
  const href=await control.evaluate(el=>{
    const a=el.closest<HTMLAnchorElement>('a[href]');
    return a&&a.getAttribute('href')?.trim()&&!a.getAttribute('href')?.startsWith('#')?a.href:null;
  });
  if(href){if(!officialUrl(href))throw new Error('offsite');await page.goto(href,{waitUntil:'domcontentloaded',timeout:12000});}
  else await control.click({timeout:2500});
}
async function loggedOut(page:Page) {
  const u=officialUrl(page.url());
  return !!u&&(/\/(?:login|signin|passport|captcha|verify)(?:\/|$)/iu.test(u.pathname)||await page.getByText(/^(?:请先登录|验证码登录|短信登录|扫码登录|登录后投递|使用小红书扫码登录)$/u,{exact:true}).filter({visible:true}).count()>0);
}
const unknown=(message:string):RedReceiptResult=>({confirmed:false,message});

export async function inspectRedReceipt(existing:Page,positionId:string,canonicalUrl:string,expectedTitle?:string):Promise<RedReceiptResult>{
  const target=officialUrl(canonicalUrl);
  if(!target||detailRoute.exec(target.pathname)?.[1]!==positionId)return unknown('岗位链接与本次授权不一致，未核验或再次投递。');
  // The employer may have redirected the submitting tab to a hydrated detail
  // page. Read its existing DOM without issuing any requests or clicking a CTA.
  // A fresh read-only page can have fewer signals (e.g. blocked write methods).
  const progress=async(p:Page):Promise<RedReceiptResult|null>=>{
    if(!expectedTitle||p.isClosed()||await loggedOut(p))return null;
    if(await readOnlyApplyReceipt(p,positionId,expectedTitle))
      return {confirmed:true,source:'progress',message:'本岗位的官网投递进展页显示「投递成功」。官网未注明简历版本。'};
    if(await existingOnDetail(p,positionId,expectedTitle))
      return {confirmed:true,source:'detail',message:'本岗位官网详情已显示「已投递，查看进展」。官网未注明简历版本。'};
    return null;
  };
  const existingEvidence=await progress(existing).catch(()=>null);
  if(existingEvidence)return existingEvidence;
  const page=await existing.context().newPage().catch(()=>null);
  if(!page)return unknown('职航专用窗口无法打开，未取得本次回执。');
  let closed=false,stage='打开官网岗位详情';
  const pending=(text:string):RedReceiptResult=>({...unknown(text),...(closed?{closed:true}:{})});
  try{
    // Browse the same logged-in context while leaving the editable application tab untouched.
    // Allow passive site assets on CDNs. Top-level navigation and data reads stay on the official origin.
    const cdp=await page.context().newCDPSession(page).catch(()=>null);
    if(cdp)await cdp.send('Network.setBypassServiceWorker',{bypass:true});
    await page.route('**/*',r=>{
      const req=r.request(),allowedMethod=['GET','HEAD','OPTIONS'].includes(req.method());
      const u=new URL(req.url());
      const staticHost=/(^|\.)(?:xhscdn\.com|xiaohongshu\.com)$/iu.test(u.hostname);
      const allowedOrigin=officialUrl(req.url())||(!req.isNavigationRequest()&&['image','stylesheet','script','font','media'].includes(req.resourceType())&&u.protocol==='https:'&&staticHost);
      const writePath=/\/(?:upload|submit|withdraw|logout)(?:\/|$)|\/position\/\d+\/apply\/?$/iu.test(u.pathname);
      return allowedMethod&&allowedOrigin&&!writePath?r.fallback():r.abort('blockedbyclient');
    });
    await page.addInitScript(()=>{
      document.addEventListener('submit',e=>{e.preventDefault();e.stopImmediatePropagation();},true);
      window.open=(url?:string|URL)=>{
        if(url){const u=new URL(String(url),location.href);if(u.origin===location.origin&&!u.password&&!u.username&&!/\/(?:apply|submit|upload|logout)(?:\/|$)/iu.test(u.pathname))location.assign(u.href);}
        return null;
      };
    });
    await page.goto(target.origin+target.pathname,{waitUntil:'domcontentloaded',timeout:12000});
    stage='读取本岗位的状态';
    let entry:Locator|null=null,personal:Locator|null=null;
    const loginResult=()=>pending('官网要求重新登录或验证，尚未取得本岗位回执。本次核验没有再次投递。');
    const end=Date.now()+4500;
    do{
      if(await loggedOut(page))return loginResult();
      const current=officialUrl(page.url());
      if(!current||detailRoute.exec(current.pathname)?.[1]!==positionId)return unknown('官网未打开本岗位详情，本次投递结果仍待核实。');
      if(!closed)closed=!!await receiptEvidence(page,positionId,expectedTitle,'detail',true);
      const hydrated=await progress(existing).catch(()=>null)||await progress(page).catch(()=>null);
      if(hydrated)return {...hydrated,...(closed?{closed:true}:{})};
      const evidence=await receiptEvidence(page,positionId,expectedTitle,'detail');
      if(evidence)return {confirmed:true,source:'detail',message:'本岗位官网详情已显示「'+evidence+'」。',...(closed?{closed:true}:{})};
      await sleep(200);
    }while(Date.now()<end);
    // The header/menu usually renders before the authenticated detail CTA.
    // Wait out the detail window before switching to the records fallback.
    entry=await recordLink(page);
    if(!entry)personal=await action(page,personalNames,true);
    if(!entry&&personal){
      stage='查找个人菜单里的投递记录';
      await personal.hover({timeout:2000});
      entry=await recordLink(page);
      if(!entry){await navigateControl(page,personal);}
      for(let n=0;!entry&&n<10;n++){
        if(await loggedOut(page))return loginResult();
        entry=await recordLink(page);if(!entry)await sleep(180);
      }
    }
    if(!entry)return pending('岗位详情未显示已投递，也没有找到可核验的官网投递记录入口。不会重新提交。');
    stage='打开官网投递记录';
    await navigateControl(page,entry);
    stage='核对这条岗位记录';
    for(let n=0;n<18;n++){
      if(!officialUrl(page.url()))return unknown('投递记录未在招聘官网打开，结果仍待核实。');
      if(await loggedOut(page))return loginResult();
      // A no-op menu click must never reinterpret an ordinary detail page as a list of applications.
      const recordsHeading=await page.getByRole('heading',{name:recordNames}).filter({visible:true}).count();
      if(!detailRoute.test(new URL(page.url()).pathname)||recordsHeading){
        const evidence=await receiptEvidence(page,positionId,expectedTitle,'records');
        if(evidence)return {confirmed:true,source:'records',message:'官网投递记录中，本岗位的状态为「'+evidence+'」。',...(closed?{closed:true}:{})};
      }
      await sleep(200);
    }
    return pending('已查看官网投递记录，未找到能与本岗位对应的投递进度，结果仍待核实。不会重新提交。');
  }catch{return pending('本次未能'+stage+'，尚未取得回执。可以稍后重新核验，不会重新提交。');}
  finally{await page.close().catch(()=>{});}
}
