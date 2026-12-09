import type { Page } from 'playwright';

const origin='https://job.xiaohongshu.com';
const positionRoute=/^\/campus\/(?:intern\/)?position\/(\d{1,24})(\/apply)?\/?$/u;
function route(raw:string) {
  const u=new URL(raw);
  return u.origin===origin&&!u.username&&!u.password?positionRoute.exec(u.pathname):null;
}
export const formNotice='已在职航专用浏览器打开本次申请表。回复 Agent 时请回到投递记录。';
export const loginNotice='已切到职航专用浏览器。请先完成官网的登录或验证，再打开本次申请表。';

async function loginStep(page:Page) {
  const u=new URL(page.url());
  if (u.protocol!=='https:' || !/(^|\.)xiaohongshu\.com$/iu.test(u.hostname)) return false;
  if (/\/(?:login|signin|passport|captcha|verify)(?:\/|$)/iu.test(u.pathname)) return true;
  return (await page.getByText(/^(?:请先登录|验证码登录|短信登录|扫码登录|登录后投递|使用小红书扫码登录)$/u,{exact:true}).filter({visible:true}).count())>0;
}
async function foreground(page:Page) {
  const session=await page.context().newCDPSession(page).catch(()=>null);
  try {
    if(session) {
      const {windowId,bounds}=await session.send('Browser.getWindowForTarget');
      if(bounds.windowState==='minimized')await session.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'normal'}});
    }
  } catch { /* Non-Chromium hosts may only support focusing the tab. */ }
  finally {await session?.detach().catch(()=>{});}
  await page.bringToFront();
}
// Only tracked tabs of this task are passed in. Opening a form is a navigation-only
// action: do not click the employer's apply/submit buttons or reload an existing form.
export async function presentRedForm(current:Page,tracked:Iterable<Page>,expected:string,positionId:string,
  newTab:()=>Promise<Page>,activate:(page:Page)=>void) {
  const match=route(expected);
  if(!match || match[1]!==positionId)throw new Error('本次申请表的岗位链接不匹配。');
  const dest=origin+new URL(expected).pathname.replace(/(?:\/apply)?\/?$/u,'')+'/apply';
  const isForm=(p:Page)=>{if(p.isClosed())return false;const m=route(p.url());return m?.[1]===positionId&&!!m[2];};
  const currentRoute=current.isClosed()?null:route(current.url());
  if(!current.isClosed()&&(!currentRoute||currentRoute[1]===positionId)&&await loginStep(current)){
    await foreground(current);return loginNotice;
  }
  let page=isForm(current)?current:[...tracked].find(isForm);
  if(!page){
    page=await newTab();
    activate(page);
    await page.goto(dest,{waitUntil:'domcontentloaded',timeout:30000});
  }
  activate(page);
  await foreground(page);
  // A single-page app may leave the detail screen or a login prompt on the form URL.
  // Locate a file control or an application section without reading field values.
  const until=Date.now()+5000;
  do {
    if(await loginStep(page))return loginNotice;
    if(!isForm(page))break;
    const formFields=page.locator('input[type="file"]');
    const section=page.getByText(/^(?:联系信息|简历附件|教育经历)$/u,{exact:true}).filter({visible:true});
    if(await formFields.count()||await section.count())return formNotice;
    await new Promise(resolve=>setTimeout(resolve,160));
  } while(Date.now()<until);
  throw Object.assign(new Error('官网未显示这笔岗位的申请表。已保留职航窗口，可以把看到的页面告诉 Agent。'),{status:409});
}
