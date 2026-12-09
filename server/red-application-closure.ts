import type {JSHandle, Locator, Page} from 'playwright';

type Watch = {seen:()=>boolean; stop:()=>void};
const watches=new WeakMap<Page,{id:string;watch:JSHandle<Watch>}>();

/** Retain one boolean from a transient employer notification, never field or account data. */
export async function armRedClosure(page:Page, button:Locator, id:string, title:string) {
  if (!/^\d{1,24}$/u.test(id) || !title.trim()) return;
  const previous=watches.get(page);
  if(previous){watches.delete(page);await previous.watch.evaluate(w=>w.stop()).catch(()=>{});await previous.watch.dispose().catch(()=>{});}
  const watch=await button.evaluateHandle((submit,{id,title})=>{
    const helpers={
    rightPage(){return location.origin==='https://job.xiaohongshu.com' && !new URL(location.href).username && !new URL(location.href).password
      && new RegExp('^/campus/(?:intern/)?position/'+id+'/apply/?$').test(location.pathname);},
    compact(s:string){return s.normalize('NFKC').replace(/\s+/gu,'');},
    visible(e:Element) {
      const rect=e.getBoundingClientRect();if(!rect.width||!rect.height||rect.right<=0||rect.bottom<=0||rect.left>=innerWidth||rect.top>=innerHeight)return false;
      for(let n:Element|null=e;n;n=n.parentElement){const c=getComputedStyle(n);if(c.display==='none'||c.visibility==='hidden'||Number(c.opacity)===0||n.getAttribute('aria-hidden')==='true')return false;}
      return true;
    },
    notification(e:Element) {
      if(e.closest('input,textarea,select,script,style,[contenteditable=true],form,nav,aside,footer,[hidden]'))return false;
      if(e.closest(alert))return true;
      // The campus site also uses an unlabelled, fixed-position toast near the top of the viewport.
      for(let p:Element|null=e;p&&p!==document.body;p=p.parentElement){
        const s=getComputedStyle(p);if(s.position==='fixed'&&p.getBoundingClientRect().top<innerHeight/3)return true;
      }
      return false;
    },
    exact(e:Element){
      // Read only display text nodes from a notification. Ignore text boxes and descendants containing inputs.
      if(!notification(e)||e.querySelector('input,textarea,select,[contenteditable=true]'))return false;
      const text=compact(e.textContent||'').replace(/[。.!！]$/u,'');return text===expected;
    },
    note(e:Element,baseline=false){
      if(!exact(e))return;
      if(baseline){if(visible(e))stale.add(e);return;}
      if(stale.has(e))return;
      if(visible(e)){seen=true;stop();}else if(pending.size<64)pending.add(e);
    },
    visit(root:Element,baseline=false){
      if(root===document.body||root===document.documentElement)return;
      note(root,baseline);
      for(const n of root.querySelectorAll('span,div,p,[role=alert],[role=status]')){if(seen)break;note(n,baseline);}
    },
    click(event:Event){
      if(!event.isTrusted||!event.composedPath().includes(submit)||!rightPage()||clicked)return;
      // Exclude notifications that were already visible when the user clicked.
      for(const e of document.querySelectorAll(alert))visit(e,true);
      clicked=true;
    },
    stop(){obs.disconnect();clearInterval(timer);clearTimeout(timeout);window.removeEventListener('click',click,true);pending.clear();}
    };
    const {rightPage,compact,visible,notification,exact,note,visit,click,stop}=helpers;
    const name=compact(title), expected='职位['+name+']已关闭,暂无法投递';
    const alert='[role=alert],[role=status],[aria-live],[class*="message" i],[class*="toast" i],[class*="notification" i],[class*="notice" i]';
    let clicked=false, seen=false;
    const stale=new WeakSet<Element>();const pending=new Set<Element>();
    const obs=new MutationObserver(records=>{
      if(!clicked||seen||!rightPage())return;
      for(const change of records){
        if(change.type==='childList'){
          for(const n of change.addedNodes){if(n instanceof Element)visit(n);else if(n.nodeType===Node.TEXT_NODE&&n.parentElement)note(n.parentElement);}
        }else if(change.type==='characterData'){if(change.target.parentElement)note(change.target.parentElement);}
        else if(change.target instanceof Element)visit(change.target);
        if(seen)break;
      }
    });
    const timer=window.setInterval(()=>{if(clicked&&rightPage()&&!seen)for(const e of pending){if(!e.isConnected)pending.delete(e);else if(visible(e)&&exact(e)){seen=true;stop();break;}}},80);
    const timeout=window.setTimeout(()=>stop(),15_000);
    if(rightPage()){obs.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','style','hidden','aria-hidden']});window.addEventListener('click',click,true);}else stop();
    return {seen(){return seen&&rightPage();},stop};
  },{id,title});
  watches.set(page,{id,watch});
}
export async function sawRedClosure(page:Page,id:string) {
  const item=watches.get(page);
  return !!item&&item.id===id&&await item.watch.evaluate(w=>w.seen()).catch(()=>false);
}

