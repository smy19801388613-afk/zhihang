import type { Page } from 'playwright';

const fields = ['姓名', '出生年月', '手机号', '邮箱', '到岗时间', '实习时长', '每周出勤', '最高学历', '学校名称', '毕业时间'];
export type RedRequiredReport = { empty:string[]; unmapped:string[]; invalid:string[] };

export async function inspectRedRequiredFields(page:Page):Promise<RedRequiredReport> {
  return page.evaluate((names:string[])=>{
    const out:RedRequiredReport={empty:[],unmapped:[],invalid:[]};
    const ctrl='input:not([type=hidden]):not([type=file]),textarea,select,[role=combobox]';
    const widget='[class*="select-selector"],[class*="Select-selector"],.ant-select,[class*="select-content"]';
    const chosen='[class*="selection-item"],[class*="Selection-item"],.ant-select-content-item,[role=option][aria-selected=true]';
    const dom={
      clean(s:string|null|undefined){return(s||'').replace(/[\s*＊:：]/gu,'');},
      visible(e:Element){return !!e.getClientRects().length && e.getBoundingClientRect().width>0 && !e.closest('[inert],[hidden],[aria-hidden=true]') && getComputedStyle(e).visibility!=='hidden';},
      meaningful(v:string|null|undefined){const s=v?.trim();return !!s && !/^(?:请选择|请输入|请填写|请搜索|选择日期|select an option)/iu.test(s);},
      caption(el:Element) {
        const keys = [el.getAttribute('title'),el.getAttribute('aria-label')];
        if (el instanceof HTMLLabelElement) keys.push(el.textContent);
        if(el.matches(ctrl)) {
          const refs=(el.getAttribute('aria-labelledby')||'').trim().split(/\s+/u).filter(Boolean);
          for (const id of refs) {
            const caption=document.getElementById(id);
            if(caption)keys.push(caption.textContent);
          }
          if(refs.length>1) keys.push(refs.map(id=>document.getElementById(id)?.textContent||'').join(' '));
        }
        return keys.map(x=>dom.clean(x)).filter(x=>names.includes(x));
      },
      value(input:Element,name:string):'filled'|'empty'|'invalid'|'unmapped' {
        const combo=input.matches('select,[role=combobox]');
        if(name==='手机号' && (combo || input.closest(widget)))return 'unmapped';
        // Ant's internal search input may be zero-width or aria-hidden. An actual selected
        // item's visible text belongs to this widget; the hidden search query is never a value.
        if(combo && !(input instanceof HTMLSelectElement)) {
          const owner=input.closest(widget) || input;
          if(!dom.visible(owner) && !dom.visible(input))return 'unmapped';
          if(input.getAttribute('aria-invalid')==='true')return 'invalid';
          if(dom.visible(input) && dom.meaningful(input.getAttribute('aria-valuetext')))return 'filled';
          const items=Array.from(owner.querySelectorAll(chosen)).filter(el=>
            !el.closest('[class*="placeholder" i]') && dom.visible(el) && dom.meaningful(el.textContent));
          if(items.length)return 'filled';
          const placeholder=Array.from(owner.querySelectorAll('[class*="placeholder" i]')).some(el=>dom.visible(el));
          return placeholder || (dom.visible(input) && !!input.getAttribute('placeholder')) ? 'empty':'unmapped';
        }
        if(!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement || input instanceof HTMLTextAreaElement) || !dom.visible(input))return 'unmapped';
        if(input instanceof HTMLInputElement && ['checkbox','radio','button','submit','reset','image','password','file','search'].includes(input.type))return 'unmapped';
        const value=input.value.trim();
        if(!value)return 'empty';
        if(input.getAttribute('aria-invalid')==='true' || !input.validity.valid)return 'invalid';
        if(name==='手机号' && /^\+?\d{1,4}$/u.test(value.replace(/[()\s-]/g,'')))return 'invalid';
        if(input instanceof HTMLSelectElement && !dom.meaningful(input.selectedOptions[0]?.textContent))return 'empty';
        if(!dom.meaningful(value))return 'empty';
        return 'filled';
      },
    };
    const annotated=Array.from(document.querySelectorAll('label,[aria-label],[aria-labelledby],[title]'))
      .map(el=>({el,keys:dom.caption(el)})).filter(x=>x.keys.length>0);
    for(const name of names) {
      const candidates=new Set<Element>();
      for(const {el:caption} of annotated.filter(x=>x.keys.includes(name))) {
        const linked=caption instanceof HTMLLabelElement ? caption.control : null;
        if(linked?.matches(ctrl))candidates.add(linked);
        if(caption.matches(ctrl))candidates.add(caption);
        if(linked?.matches(ctrl) && name!=='手机号')continue;
        // A phone label can point to the country-code combobox. Also inspect the siblings
        // in that same labelled field, stopping before any differently labelled field.
        if(!dom.visible(caption) || (caption.matches(ctrl) && name!=='手机号'))continue;
        let owner:Element|null=caption;
        for(let depth=0;owner && owner!==document.body && depth<7;depth++,owner=owner.parentElement) {
          if(annotated.some(x=>owner!.contains(x.el)&&x.keys.some(k=>k!==name)))break;
          const members=Array.from(owner.querySelectorAll(ctrl));
          if(!members.length)continue;
          for(const c of members)candidates.add(c);
          if(name!=='手机号' || members.some(c=>!c.matches('select,[role=combobox]') && !c.closest(widget)))break;
        }
      }
      const observations=[...candidates].map(c=>dom.value(c,name)).filter(s=>s!=='unmapped');
      if(observations.includes('invalid'))out.invalid.push(name);
      else if(!observations.length)out.unmapped.push(name);
      else if(!observations.includes('filled'))out.empty.push(name);
    }
    // Unknown native required controls with a visible validation failure still block submission.
    for(const el of document.querySelectorAll('input[required],select[required],textarea[required],[aria-required=true]')){
      if(!dom.visible(el) || el.matches(':disabled') || !el.matches('input[type=checkbox]:not(:checked),input:invalid,textarea:invalid,select:invalid'))continue;
      if(el.getAttribute('role')==='combobox' && dom.value(el,'')==='filled')continue;
      if(!annotated.some(x=>x.el===el || (x.el instanceof HTMLLabelElement && x.el.control===el))){
        out.invalid.push('官网必填项');break;
      }
    }
    return out;
  },fields);
}

export function redRequiredEvidence(report:RedRequiredReport):string {
  return [report.empty.length && '官网必填项尚未填写：'+report.empty.join('、')+'。',
    report.invalid.length && '官网必填项需要核对：'+report.invalid.join('、')+'。',
    report.unmapped.length && '职航未能识别这些官网字段是否已填：'+report.unmapped.join('、')+'。'].filter(Boolean).join('');
}
