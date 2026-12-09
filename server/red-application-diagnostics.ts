import type { Page } from 'playwright';

// Every field sent to the workspace is an enum, count or boolean. No filenames,
// applicant input, page URLs, source HTML, class names or account text leave this page.
const vocabulary = [
  '投递简历','简历附件','主简历','附件简历','我的简历','上传简历','重新上传','上传简历附件','选择简历','选择已有简历','使用已有简历','已有简历','简历库',
  '添加简历','更新简历','在线简历','切换简历','上传附件','简历上传','本地上传','上传本地简历','从本地上传','添加附件','上传文件','点击上传','将简历拖到此处，或点击上传',
  '联系信息','联系方式','基本信息','补充信息','教育信息','附件','作品或其他附件','作品或其他材料','其他附件','必填','选填',
  '否，仅做附件上传','是，需同步更新简历内容','下一步','确定','确认','提交','确认投递','确认提交','提交成功','投递成功','申请成功','已投递','申请已提交','投递失败','提交失败','上传失败','请补全必填信息','请完善必填信息'
];
export async function readRedDiagnostics(page:Page,positionId:string) {
  if (!/^\d{1,24}$/.test(positionId)) return null;
  const url=new URL(page.url()),route=new RegExp('^/campus/(?:intern/)?position/'+positionId+'(?:/apply)?/?$');
  if(url.origin!=='https://job.xiaohongshu.com'||url.username||url.password||!route.test(url.pathname))return null;
  return page.evaluate(({words,id})=>{
    if(location.origin!=='https://job.xiaohongshu.com'||new URL(location.href).username||new URL(location.href).password||!new RegExp('^/campus/(?:intern/)?position/'+id+'(?:/apply)?/?$').test(location.pathname))return null;
    const util={
      visible(el:Element) {return el.getClientRects().length>0 && getComputedStyle(el).visibility!=='hidden'&&!el.closest('[hidden],[aria-hidden=true]');},
      at(el:Element,contact:Element|undefined) {return !contact?'no_anchor':el===contact?'anchor':el.compareDocumentPosition(contact)&Node.DOCUMENT_POSITION_FOLLOWING?'before_contact':'after_contact';}
    };
    const hits=new Map<Element,string[]>();
    const allowed=new Set(words),els=Array.from(document.querySelectorAll<HTMLElement>('body *:not(input):not(textarea):not(select):not(option):not(script):not(style)')).filter(el=>el.namespaceURI==='http://www.w3.org/1999/xhtml'&&!el.closest('[contenteditable=true],textarea,select,[role=textbox]'));
    for(const el of els) {
      const chunks=[el.getAttribute('aria-label'),el.getAttribute('title'),...Array.from(el.childNodes).filter(n=>n.nodeType===Node.TEXT_NODE).map(n=>n.textContent)];
      const tokens=[...new Set(chunks.map(s=>s?.trim().replace(/^[*＊\s]+/u,'').replace(/[：:]$/u,'').trim()).filter((s):s is string=>!!s&&allowed.has(s)))];
      if(tokens.length&&util.visible(el)) hits.set(el,tokens);
    }
    const contacts=[...hits].filter(([,v])=>v.includes('联系信息')).map(([el])=>el);
    const anchor=contacts.length===1?contacts[0]:undefined;
    const files=Array.from(document.querySelectorAll<HTMLInputElement>('input[type=file]'));
    const recognized=[...new Set([...hits.values()].flat())];
    return {
      page:location.pathname.endsWith('/apply')||location.pathname.endsWith('/apply/')?'apply':'detail',
      contactAnchors:contacts.length,labels:recognized,
      fileInputs:files.length,files:files.slice(0,12).map(el=>{
        const layers=[];
        for(let n:Element|null=el.parentElement,i=0;n&&i<6&&n!==document.body;n=n.parentElement,i++) {
          const tags=n.tagName.toLowerCase();
          layers.push({tag:['div','span','label','section','button','form','article','fieldset','p','a'].includes(tags)?tags:'other',
            classHints:['upload','dragger','drag','resume','attachment','file','select','button','ant-'].filter(term=>typeof n!.className==='string'&&n!.className.toLowerCase().includes(term)),
            controls:n.querySelectorAll('input[type=file]').length,
            labels:[...new Set([...hits].filter(([h])=>n!.contains(h)).flatMap(([,s])=>s))].slice(0,12)});
          if(n.tagName==='FORM'||n.querySelectorAll('input[type=file]').length>1)break;
        }
        const accept=el.accept.toLowerCase().split(',').map(s=>s.trim());
        return {at:util.at(el,anchor),visible:util.visible(el),disabled:el.disabled,multiple:el.multiple,pdf:accept.includes('.pdf')||accept.includes('application/pdf'),unrestricted:!el.accept,layers};
      }),
      // Exact static tokens on visible controls only. Unknown controls have no exposed label.
      buttons:[...document.querySelectorAll<HTMLElement>('button,[role=button],label')].filter(el=>util.visible(el)).map(el=>({at:util.at(el,anchor),
        labels:[...new Set([...hits].filter(([n])=>el===n||el.contains(n)).flatMap(([,s])=>s))],
        enabled:!el.matches(':disabled,[aria-disabled=true]')})).filter(x=>x.labels.length).slice(0,40),
      validationErrors:document.querySelectorAll('[aria-invalid=true],.ant-form-item-explain-error').length,
      dialogs:[...document.querySelectorAll('[role=dialog],[aria-modal=true]')].filter(el=>util.visible(el)).length,
    };
  },{words:vocabulary,id:positionId});
}
