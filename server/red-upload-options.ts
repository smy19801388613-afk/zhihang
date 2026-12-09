import { createHash, randomUUID } from 'node:crypto';
import type { ElementHandle, JSHandle, Page } from 'playwright';
import { observeRedTransfer } from './red-upload-transfer.ts';

export const RED_UPLOAD_LABELS = [
  '投递简历','主简历','简历','附件简历','简历附件','个人简历','我的简历','简历上传','上传简历',
  '上传简历附件','上传附件','重新上传','上传文件','点击上传','将简历拖到此处，或点击上传','作品或其他附件',
  '作品或其他材料','作品附件','其他附件','附件','作品集','作品','补充材料','必填','选填','可选',
] as const;
export const RED_UPLOAD_FORMATS = ['pdf','doc','docx','txt','zip','rar','ppt','pptx','png','jpg','jpeg'] as const;

export type RedUploadOption = {
  id:string; control:'file'|'picker'; labels:string[]; region:'before_contact'|'after_contact'|'no_contact_anchor';
  requirement:'required'|'optional'|'unspecified'; acceptsPdf:true|null; formats:string[]; multiple:boolean;
};
type ElementRef = ElementHandle<HTMLElement>;
type Pdf = {name:string; buffer:Buffer};
type ByteProof={sha:string;size:number;source:string};
type Binding = {id:string; positionId:string; input:ElementRef; section:ElementRef; signature:string; uploaded:boolean; previewToken?:string; byteProof?:ByteProof; superseded?:boolean; seen:number};
const bindings = new WeakMap<Page,Map<string,Binding>>();
type Transfer = {binding:Binding;name:string;watch:ReturnType<typeof observeRedTransfer>;guard?:JSHandle<{changed:boolean;received:boolean;close:()=>void}>;fingerprint?:string;existing:string|null};
const transfers=new WeakMap<Page,Transfer>();
export function discardRedTransfer(page:Page) {
  const old=transfers.get(page);if(!old)return;
  old.watch.stop();transfers.delete(page);
  if(old.guard)void old.guard.evaluate(g=>g.close()).catch(()=>{}).finally(()=>old.guard?.dispose().catch(()=>{}));
}
const lifetime = 60 * 60_000;

function matchesApplication(page:Page, id:string) {
  const url = new URL(page.url());
  return /^\d{1,24}$/u.test(id) && url.origin === 'https://job.xiaohongshu.com' && !url.username && !url.password &&
    new RegExp('^/campus/(?:intern/)?position/'+id+'/apply/?$').test(url.pathname);
}

// A file input is normally hidden behind a styled upload button. The enclosing
// visible upload card is the boundary for both labels and subsequent evidence.
function uploadSection(node: HTMLElement) {
  let scope: HTMLElement | null = null;
  for (let el=node.parentElement, depth=0; el && el!==document.body && depth<10; el=el.parentElement,depth++) {
    if (el.matches('form,footer,nav,dialog') || el.querySelector('input:not([type=file]):not([type=hidden]):not([readonly]):not(:disabled),select,textarea,[role=combobox],footer,form') ||
        el.querySelectorAll('input[type=file]').length !== (node.matches('input[type=file]')?1:0) || el.getElementsByTagName('*').length > 100) break;
    scope=el;
  }
  return scope || node;
}

async function describe(input:ElementRef, section:ElementRef, id:string): Promise<RedUploadOption|null> {
  return input.evaluate((element,{container,words,fileTypes,id}) => {
    const node=element;
    const file=node instanceof HTMLInputElement && node.type==='file' ? node : null;
    if (!node.isConnected || node.matches(':disabled,[aria-disabled=true]') || !container.isConnected || !container.contains(node) ||
        container.closest('[hidden],[inert],[aria-hidden=true]') || getComputedStyle(container).visibility==='hidden') return null;
    const visiblePicker=Array.from(container.querySelectorAll<HTMLElement>('button,[role=button],label')).some(el=>
      el.getClientRects().length && !el.closest('[hidden],[inert],[aria-hidden=true]') &&
      /上传|选择文件/u.test(el.innerText));
    if ((!container.getClientRects().length || node.parentElement?.closest('[hidden],[inert],[aria-hidden=true]')) && !visiblePicker) return null;
    const accept = (file?.accept||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
    const unrestricted = !accept.length || accept.includes('*/*') || accept.includes('*');
    const pdf = accept.some(v=>['.pdf','application/pdf','application/*'].includes(v));
    if (!unrestricted && !pdf) return null;
    const allowed = new Set<string>(words);
    const found = new Set<string>();
    const formats = new Set<string>(fileTypes.filter(f=>accept.includes('.'+f) || accept.includes('image/'+f) || accept.includes('application/'+f)));
    const sectionLabels = Array.from(container.querySelectorAll<HTMLElement>('*'));
    const associatedLabels = Array.from(file?.labels || []);
    for (const el of [container,...sectionLabels,...associatedLabels]) {
      if (!el.getClientRects().length || el.matches('input,textarea,select,option,script,style') || el.closest('[contenteditable=true]')) continue;
      const tokens=[el.getAttribute('title'),el.getAttribute('aria-label'),...Array.from(el.childNodes).filter(n=>n.nodeType===Node.TEXT_NODE).map(n=>n.textContent)];
      for (const token of tokens) {
        if (!token) continue;
        const normalized=token.trim().replace(/^[*＊\s]+|[：:\s*＊]+$/gu,'').trim();
        if (allowed.has(normalized)) found.add(normalized);
        if (/支持.{0,20}(?:格式|文件类型)|(?:支持|格式)[：:]\s*(?:pdf|doc|zip|rar)/iu.test(normalized))
          for(const f of fileTypes) if(new RegExp('(?:^|[^a-z])'+f+'(?:$|[^a-z])','i').test(normalized)) formats.add(f);
      }
    }
    const contacts = Array.from(document.querySelectorAll<HTMLElement>('h1,h2,h3,label,p,span,strong,div')).filter(el=>
      el.getClientRects().length && Array.from(el.childNodes).some(n=>n.nodeType===Node.TEXT_NODE && n.textContent?.trim()==='联系信息'));
    const before = contacts.length>0 && contacts.every(el=>Boolean(node.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING));
    const after = contacts.length>0 && contacts.every(el=>Boolean(node.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_PRECEDING));
    return {id,control:file?'file':'picker',multiple:file?.multiple??false,labels:[...found].sort(),formats:[...formats].sort(),
      region:before?'before_contact':after?'after_contact':'no_contact_anchor',
      requirement:file?.required || node.getAttribute('aria-required')==='true'||found.has('必填')?'required':found.has('选填')||found.has('可选')?'optional':'unspecified',
      acceptsPdf:pdf?true:null};
  },{container:section,words:[...RED_UPLOAD_LABELS],fileTypes:[...RED_UPLOAD_FORMATS],id});
}

export async function discoverRedUploadOptions(page:Page, positionId:string):Promise<RedUploadOption[]> {
  if (!matchesApplication(page,positionId)) return [];
  const known=bindings.get(page) || new Map<string,Binding>();
  bindings.set(page,known);
  for(const [id,entry] of known) {
    if(entry.positionId===positionId && Date.now()-entry.seen<lifetime)continue;
    known.delete(id);await Promise.all([entry.input.dispose(),entry.section.dispose()]).catch(()=>{});
  }
  const result:RedUploadOption[]=[];
  const files=await page.locator('input[type=file]').elementHandles() as ElementRef[];
  const pickerNames=/^(?:重新上传|上传简历|上传简历附件|上传附件|本地上传|上传文件|选择文件|从本地上传简历)$/u;
  const triggers=await page.getByRole('button',{name:pickerNames}).filter({visible:true}).elementHandles() as ElementRef[];
  const fileScopes:ElementRef[]=[];
  for (const node of [...files,...triggers]) {
    if (triggers.includes(node)) {
      let alreadyRepresented=false;
      for(const field of fileScopes) {
        if(await field.evaluate((el,button)=>el.contains(button),node)) {alreadyRepresented=true;break;}
      }
      if(alreadyRepresented){await node.dispose();continue;}
    }
    const handle=await node.evaluateHandle(uploadSection);
    const scope=handle.asElement() as ElementRef|null;
    if(!scope){await Promise.all([node.dispose(),handle.dispose()]);continue;}
    if(files.includes(node))fileScopes.push(scope);
    let existing:Binding|undefined;
    for(const item of known.values()){
      if(!item.superseded && await node.evaluate((el,previous)=>el===previous,item.input).catch(()=>false)){existing=item;break;}
    }
    const id=existing?.id||randomUUID(),option=await describe(node,scope,id);
    if (option) {
      const signature=JSON.stringify({...option,id:''});
      if(existing && signature===existing.signature && await scope.evaluate((a,b)=>a===b,existing.section)) {
        existing.seen=Date.now();
      } else {
        if(existing)existing.superseded=true;
        option.id=randomUUID();
        known.set(option.id,{id:option.id,positionId,input:node,section:scope,signature,uploaded:false,seen:Date.now()});
        result.push(option);continue;
      }
      result.push(option);
    }
    await node.dispose();
    if(!files.includes(node))await handle.dispose();
  }
  // Sections owned by a binding live as long as it does; temporary scans can release theirs.
  const owned=new Set(Array.from(known.values(),entry=>entry.section));
  for(const field of fileScopes)if(!owned.has(field))await field.dispose();
  return result;
}

export async function uploadRedOption(page:Page,positionId:string,id:string,pdf:Pdf,trackGenerated=false) {
  const selection=bindings.get(page)?.get(id);
  if(!matchesApplication(page,positionId)||!selection||selection.superseded||selection.uploaded||selection.positionId!==positionId||Date.now()-selection.seen>lifetime)
    throw new Error('上传候选已失效，请重新识别。');
  if(!/^[^\\/\u0000-\u001f]+\.pdf$/iu.test(pdf.name)||pdf.buffer.subarray(0,5).toString('ascii')!=='%PDF-') throw new Error('请选择有效 PDF。');
  const now=await describe(selection.input,selection.section,id);
  if(!now||JSON.stringify({...now,id:''})!==selection.signature) throw new Error('官网上传控件已变化，请重新识别。');
  const payload={name:pdf.name,mimeType:'application/pdf',buffer:pdf.buffer};
  discardRedTransfer(page);
  let transfer:Transfer|undefined;
  const arm=async(field:ElementRef)=>{
    if(!trackGenerated||now.labels.some(l=>/作品|其他附件|其他材料|补充材料/u.test(l)))return;
    if(await page.getByRole('button',{name:'否，仅做附件上传',exact:true}).filter({visible:true}).count())return;
    const before=await cardProof(selection,'');
    if(before.connected){
      transfer={binding:selection,name:pdf.name,watch:observeRedTransfer(page,pdf.buffer),existing:before.preview?before.fingerprint:null};
      transfers.set(page,transfer);
      transfer.guard=await selection.section.evaluateHandle((section,expected)=>{
        const guard={changed:false,received:false,last:null as Event|null,
          close(){window.removeEventListener('change',guard.onChange,true);expected.removeEventListener('change',guard.onChange,true);section.removeEventListener('click',guard.onClick,true);},
          onChange(event:Event){
            if(event===guard.last||!(event.target instanceof HTMLInputElement)||event.target.type!=='file')return;
            guard.last=event;
            if(event.target!==expected||guard.received)guard.changed=true;
            else guard.received=true;
          },
          onClick(event:Event){
            if(event.target instanceof Element&&event.target.closest('input[type=file],button,[role=button],label'))guard.changed=true;
          }};
        window.addEventListener('change',guard.onChange,true);expected.addEventListener('change',guard.onChange,true);
        section.addEventListener('click',guard.onClick,true);return guard;
      },field);
    }
  };
  try{
  if(now.control==='file'){await arm(selection.input);await selection.input.setInputFiles(payload,{timeout:6000});}
  else {
    const result=await Promise.all([page.waitForEvent('filechooser',{timeout:6000}),selection.input.click({timeout:4500})]);
    const chooser=result[0];
    const accept=await chooser.element().getAttribute('accept');
    if(!matchesApplication(page,positionId)||chooser.page()!==page||accept&&!/(?:^|,)\s*(?:\.pdf|application\/(?:pdf|\*)|\*\/\*)\s*(?:$|,)/iu.test(accept))
      throw new Error('此控件未打开匹配的 PDF 选择窗口。');
    if(trackGenerated&&await chooser.element().evaluate((el,s)=>!el.isConnected||s.contains(el),selection.section))await arm(chooser.element() as ElementRef);
    await chooser.setFiles(payload,{timeout:6000});
  }
  selection.uploaded=true;
  }catch(error){discardRedTransfer(page);throw error;}
}

async function cardProof(binding:Binding, fileName:string) {
  return binding.section.evaluate(async(scope,wanted)=>{
    if(!scope.isConnected || scope.matches('body,form') || scope.querySelectorAll('input[type=file]').length>1)
      return {connected:false,match:false,preview:false,fingerprint:''};
    let match=false, preview=false;
    const contents:string[]=[];
    for(const el of [scope,...scope.querySelectorAll<HTMLElement>('*')]){
      if(!el.getClientRects().length || getComputedStyle(el).visibility==='hidden' || el.closest('[hidden],[aria-hidden=true]') ||
          el.matches('input[type=file],input[type=password],textarea,select,script,style')) continue;
      const strings=[el.getAttribute('title'),el.getAttribute('aria-label'),el.getAttribute('download')];
      if(el instanceof HTMLInputElement) {
        if(el.readOnly || el.disabled)strings.push(el.value);
      }else{
        for(const child of el.childNodes)if(child.nodeType===Node.TEXT_NODE)strings.push(child.textContent);
        // A filename can be broken across inline spans (e.g. a separate extension).
        if(el.children.length && el.children.length<=6 && Array.from(el.children).every(c=>c.matches('span,b,strong,em,i')))
          strings.push(el.textContent);
      }
      const normalized=strings.filter((v):v is string=>!!v).map(v=>v.normalize('NFC').trim()).filter(Boolean);
      if(wanted && normalized.some(v=>v===wanted.normalize('NFC')))match=true;
      if(normalized.some(v=>v.length<190 && /(?:^|[^.])\.(?:pdf|docx?)(?:$|\s*$)/iu.test(v) && !/支持|格式|文件类型|[、，,]/u.test(v)))preview=true;
      if(el.matches('a[href],button,[role=button],[tabindex]') &&
        (normalized.some(v=>/^(?:预览|下载|查看(?:附件|简历)|(?:附件|简历)(?:预览|下载)|(?:预览|下载)(?:简历|附件))$/u.test(v)) ||
          (el instanceof HTMLAnchorElement && (el.hasAttribute('download')||/\.(?:pdf|docx?)(?:$|[?#])/iu.test(el.href)))))preview=true;
      if(el instanceof HTMLAnchorElement)contents.push(el.getAttribute('href')||'');
      contents.push(...normalized);
    }
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(contents)));
    return {connected:true,match,preview:preview||match,fingerprint:Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')};
  },fileName).catch(()=>({connected:false,match:false,preview:false,fingerprint:''}));
}

async function currentSlot(page:Page,positionId:string,previous:RedUploadOption) {
  const options=await discoverRedUploadOptions(page,positionId);
  const same=options.find(o=>o.id===previous.id);
  if(same)return bindings.get(page)?.get(same.id);
  // Structural re-identification is read-only. Require the same placement AND
  // a shared descriptive label; ordinal position and a filename alone cannot pick a card.
  const possible=options.filter(o=>o.region===previous.region && o.multiple===previous.multiple &&
    (o.requirement===previous.requirement || o.requirement==='unspecified' || previous.requirement==='unspecified') &&
    o.labels.some(l=>previous.labels.includes(l) && !['必填','选填','可选','附件','点击上传'].includes(l)) &&
    o.labels.some(l=>/作品|其他附件|其他材料/.test(l))===previous.labels.some(l=>/作品|其他附件|其他材料/.test(l)));
  return possible.length===1?bindings.get(page)?.get(possible[0].id):undefined;
}

export async function readRedUploadProof(page:Page,positionId:string,fileName:string,selectedId:string,previous?:RedUploadOption) {
  const onTarget=matchesApplication(page,positionId);
  const result={onTarget,originalSectionConnected:false,uniqueSection:false,displayNameMatches:false,canPreview:false};
  if(!onTarget)return result;
  const original=bindings.get(page)?.get(selectedId);
  const metadata=previous || (original?.positionId===positionId && {...JSON.parse(original.signature),id:selectedId} as RedUploadOption);
  if(!metadata)return result;
  if(original && original.positionId===positionId) result.originalSectionConnected=await original.section.evaluate(el=>el.isConnected).catch(()=>false);
  const bound=await currentSlot(page,positionId,metadata);
  if(!bound)return result;
  const proof=await cardProof(bound,fileName);
  result.uniqueSection=proof.connected;result.displayNameMatches=proof.match;result.canPreview=proof.preview;
  return result;
}

export async function recoverRedUploadSelection(page:Page,positionId:string,fileName:string,previous:RedUploadOption):Promise<string|null> {
  const bound=await currentSlot(page,positionId,previous);
  if(!bound || !(await cardProof(bound,fileName)).match)return null;
  bound.uploaded=true;
  return bound.id;
}

const nonResume=(option:RedUploadOption)=>option.multiple||option.labels.some(l=>/作品|其他附件|其他材料|补充材料|证书|证件|照片|头像/u.test(l));
async function readCardBytes(bound:Binding,size:number) {
  // The original file, its name and its hash never enter the employer's JS context.
  // Inspect only an explicit document already visible in the selected upload card.
  return bound.section.evaluate(async(scope,{size,position})=>{
    const helpers={
      permitted(){return location.origin==='https://job.xiaohongshu.com'&&new RegExp('^/campus/(?:intern/)?position/'+position+'/apply/?$').test(location.pathname)
        && scope.isConnected&&!scope.matches('body,form,html')&&scope.querySelectorAll('input[type=file]').length<=1;},
      visible(el:Element){return el.getClientRects().length>0&&!el.closest('[inert],[hidden],[aria-hidden=true]')&&getComputedStyle(el).visibility==='visible';},
      hex(array:ArrayBuffer){return Array.from(new Uint8Array(array),b=>b.toString(16).padStart(2,'0')).join('');},
      sources(){
      const links=new Set<string>();
      if(!helpers.permitted()||!helpers.visible(scope))return [];
      for(const node of scope.querySelectorAll<HTMLAnchorElement|HTMLIFrameElement|HTMLEmbedElement|HTMLObjectElement>('a[href],iframe[src],object[data],embed[src]')){
        if(!helpers.visible(node))continue;
        const attr=node instanceof HTMLAnchorElement?'href':node instanceof HTMLObjectElement?'data':'src';
        const raw=node.getAttribute(attr)?.trim();
        if(!raw||raw.startsWith('#'))continue;
        let u:URL;try{u=new URL(raw,document.baseURI);}catch{continue;}
        const blob=u.protocol==='blob:'&&u.href.startsWith('blob:'+location.origin+'/');
        if(u.origin!==location.origin||u.username||u.password||(!blob&&u.protocol!=='https:'))continue;
        u.hash='';
        if(u.href===location.href.split('#')[0])continue;
        const name=[node.getAttribute('title'),node.getAttribute('aria-label'),
          node instanceof HTMLAnchorElement?node.innerText:''].filter(Boolean).join(' ');
        const labelled=/(?:下载|预览|查看(?:附件|简历)|(?:附件|简历)查看|\.pdf(?:$|\s))/iu.test(name);
        const pdfTarget=/\.pdf$/iu.test(u.pathname);
        if(node instanceof HTMLAnchorElement) {
          if(!node.hasAttribute('download')&&!labelled&&!pdfTarget&&!blob)continue;
        }else if(!pdfTarget&&!blob&&node.getAttribute('type')?.toLowerCase()!=='application/pdf'&&!labelled)continue;
        links.add(u.href);
      }
      return [...links];
    }};
    const start=helpers.sources();if(start.length!==1)return null;
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),4500);
    try {
      const res=await fetch(start[0],{method:'GET',credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',signal:abort.signal});
      if(res.status!==200||res.redirected||res.url.split('#')[0]!==start[0]||!res.body)return null;
      const reader=res.body.getReader(),bytes=new Uint8Array(size);let n=0;
      for(;;){
        const {value,done}=await reader.read();if(done)break;
        if(n+value.length>size)return null;
        bytes.set(value,n);n+=value.length;
      }
      if(n!==size)return null;
      const [data,source]=await Promise.all([crypto.subtle.digest('SHA-256',bytes),crypto.subtle.digest('SHA-256',new TextEncoder().encode(start[0]))]);
      const end=helpers.sources();
      return end.length===1&&end[0]===start[0]?{sha:helpers.hex(data),source:helpers.hex(source)}:null;
    } catch{return null;} finally {clearTimeout(timer);abort.abort();}
  },{size,position:bound.positionId}).catch(()=>null);
}

export async function verifyRedAttachmentBytes(page:Page,positionId:string,option:RedUploadOption,pdf:Pdf):Promise<string|null> {
  if(!matchesApplication(page,positionId)||nonResume(option)||pdf.buffer.length>8*1024*1024||pdf.buffer.subarray(0,5).toString('ascii')!=='%PDF-')return null;
  const bound=await currentSlot(page,positionId,option);
  if(!bound||nonResume(JSON.parse(bound.signature)))return null;
  const actual=await readCardBytes(bound,pdf.buffer.length);
  if(!actual||actual.sha!==createHash('sha256').update(pdf.buffer).digest('hex')||!matchesApplication(page,positionId))return null;
  bound.byteProof={...actual,size:pdf.buffer.length};bound.uploaded=true;
  return bound.id;
}

export async function snapshotRedPreview(page:Page,positionId:string,option:RedUploadOption):Promise<string|null> {
  const bound=await currentSlot(page,positionId,option);
  if(!bound)return null;
  const proof=await cardProof(bound,'');
  return proof.preview ? bound.id + '.' + proof.fingerprint : null;
}

export async function bindRedPreviewConfirmation(page:Page,positionId:string,fileName:string,option:RedUploadOption,token:string):Promise<string|null> {
  if(!fileName || !token || await snapshotRedPreview(page,positionId,option)!==token)return null;
  const bound=bindings.get(page)?.get(token.split('.')[0]);
  if(!bound)return null;
  bound.previewToken=token;bound.uploaded=true;
  return bound.id;
}

export async function readRedSelection(page:Page,positionId:string,fileName:string,selectedId:string):Promise<boolean> {
  const original=bindings.get(page)?.get(selectedId);
  if(!matchesApplication(page,positionId)||original?.positionId!==positionId||!original.uploaded)return false;
  const metadata={...JSON.parse(original.signature),id:selectedId} as RedUploadOption;
  if(original.byteProof){
    const proof=await readCardBytes(original,original.byteProof.size);
    return !!proof&&proof.sha===original.byteProof.sha&&proof.source===original.byteProof.source&&matchesApplication(page,positionId);
  }
  if(original.previewToken)return await snapshotRedPreview(page,positionId,metadata)===original.previewToken;
  const proof=await cardProof(original,fileName);
  if(proof.connected && proof.match)return true;
  const transfer=transfers.get(page);
  if(transfer?.binding===original&&transfer.name===fileName&&transfer.fingerprint&&transfer.watch.accepted()){
    if(!original.superseded&&proof.connected&&proof.fingerprint===transfer.fingerprint&&
      await transfer.guard?.evaluate(g=>g.received&&!g.changed).catch(()=>false)&&await sameRedControl(original)&&transfer.watch.accepted())return true;
    discardRedTransfer(page);
  }
  return (await readRedUploadProof(page,positionId,fileName,selectedId,metadata)).displayNameMatches;
}

async function sameRedControl(b:Binding){
  const desc=await describe(b.input,b.section,b.id).catch(()=>null);
  return !!desc&&await b.section.evaluate((section,input)=>section.isConnected&&section.contains(input),b.input).catch(()=>false)&&
    JSON.stringify({...desc,id:''})===b.signature;
}
/** Called only after the observed parse prompt has closed following the keep-form action. */
export async function completeRedTransferParse(page:Page,positionId:string,selectedId:string) {
  const t=transfers.get(page);if(!t)return;
  if(!matchesApplication(page,positionId)||t.binding.id!==selectedId||t.binding.positionId!==positionId||
    t.binding.superseded||!await sameRedControl(t.binding)||!await t.guard?.evaluate(g=>g.received&&!g.changed).catch(()=>false))return discardRedTransfer(page);
  const proof=await cardProof(t.binding,'');
  if(!proof.connected||proof.fingerprint===t.existing)return discardRedTransfer(page);
  t.fingerprint=proof.fingerprint;t.watch.completeParse();
}

export function redUploadAttempted(page:Page,positionId:string,id:string):boolean {
  const selection=bindings.get(page)?.get(id);
  return !!selection?.uploaded && selection.positionId===positionId;
}
