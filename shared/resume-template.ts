import type { ResumeDocument, ResumeVersion } from './types';
import { DEFAULT_RESUME_DESIGN, resumeDesignSpecSchema, type ResumeDesignSpec } from './resume-design';

export function toResumeDocument(resume: ResumeVersion): ResumeDocument {
  if (resume.document) return structuredClone(resume.document);
  return {
    headline: resume.job.title || resume.profile.targetRole || '', summary: '', theme: 'modern', accent: 'forest',
    sections: [{ id: 'experience', title: '项目与实践', items: resume.bullets.map((bullet, index) => ({ id: `experience-${index}`, title: '', subtitle: '', date: '', content: bullet.text, factIds: [...bullet.factIds] })) }],
  };
}

const escape = (value: string | undefined) => String(value || '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!));
const paragraphs = (value: string) => value.split(/\n+/).map(line => line.trim()).filter(Boolean).map(line => `<p>${escape(line.replace(/^[-•]\s*/, ''))}</p>`).join('');

export function renderResumeHtml(resume: ResumeVersion): string {
  const document = toResumeDocument(resume);
  if (document.design || (document.layoutVersion === 2 && document.theme === 'modern')) return renderDesignedResume(resume, document);
  const profile = resume.profile;
  const colors = { forest: '#285c49', navy: '#24486f', plum: '#6e435e', ink: '#252a30' };
  const accent = colors[document.accent] || colors.forest;
  const contact = [profile.phone, profile.email, profile.city, profile.availability].filter(Boolean);
  const hasEducation = [profile.school, profile.major, profile.education, profile.graduation].some(Boolean);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(profile.name)} · 个人简历</title><style>
  @page{size:A4;margin:15mm 17mm}*{box-sizing:border-box}html{background:#fff}body{margin:0;font-family:"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",Arial,sans-serif;color:#29323a;font-size:13px;line-height:1.8;-webkit-print-color-adjust:exact;print-color-adjust:exact}main{padding:42px 46px;max-width:794px;margin:auto}header{padding:0 0 20px;border-bottom:3px solid ${accent};margin-bottom:22px}.name-row{display:flex;justify-content:space-between;gap:20px;align-items:flex-start}h1{font-size:33px;line-height:1.2;letter-spacing:3px;margin:0;color:${accent};font-weight:700}.headline{font-size:14px;font-weight:600;color:${accent};margin:12px 0 0;letter-spacing:.5px}.monogram{width:47px;height:47px;color:${accent};font-size:24px;display:flex;align-items:center;justify-content:center;border:1px solid ${accent}55;border-radius:50%;font-weight:500}.contact{display:flex;gap:4px 20px;flex-wrap:wrap;color:#65717c;margin-top:17px;font-size:12px;overflow-wrap:anywhere}.contact span{max-width:100%}section{margin-top:18px}h2{font-size:14px;letter-spacing:1.5px;color:${accent};margin:0 0 9px;break-after:avoid;page-break-after:avoid;display:flex;align-items:center;gap:12px;font-weight:700}h2:after{content:'';height:1px;background:${accent}30;flex:1}section>h2+*{break-before:avoid;page-break-before:avoid}.summary{color:#46515c}p{margin:4px 0;orphans:2;widows:2;white-space:pre-wrap;overflow-wrap:anywhere}.item{margin-bottom:12px;break-inside:avoid;page-break-inside:avoid}.item-head{display:flex;gap:18px;justify-content:space-between;align-items:baseline;break-after:avoid}.item-title{font-weight:650;font-size:14px;color:#29323a}.date{font-size:12px;white-space:nowrap;color:#737d87}.subtitle{font-size:12px;color:#677481;margin:2px 0 5px;break-after:avoid;page-break-after:avoid}.item-body p{padding-left:12px;position:relative;font-size:13px;color:#42505b;line-height:1.9;margin:5px 0}.item-body p:before{content:'•';position:absolute;left:0;color:${accent}}.education p{font-size:12px;color:#626f7c}.classic header{text-align:center;border-bottom:1px solid ${accent}}.classic .name-row{justify-content:center}.classic .monogram{display:none}.classic .contact{justify-content:center}.classic h1{font-size:29px}.classic h2{color:${accent};border-bottom:1px solid ${accent}55;padding-bottom:7px}.classic h2:after{display:none}.classic .headline{color:${accent}}@media print{main{padding:0;max-width:none}header{margin-bottom:16px}section{margin-top:18px}}@media screen and (max-width:560px){main{padding:27px 24px}h1{font-size:27px}.contact{gap:5px 13px}.item-head{gap:9px;flex-wrap:wrap}.date{white-space:normal}.monogram{display:none}}
  </style></head><body><main class="${document.theme === 'classic' ? 'classic' : 'modern'}"><header><div class="name-row"><div><h1>${escape(profile.name || '姓名待补充')}</h1>${document.headline ? `<p class="headline">${escape(document.headline)}</p>` : ''}</div><div class="monogram">${escape(profile.name?.slice(0, 1) || '简')}</div></div>${contact.length ? `<div class="contact">${contact.map(value => `<span>${escape(value)}</span>`).join('')}</div>` : ''}</header>
  ${document.summary.trim() ? `<section class="summary"><h2>个人简介</h2>${paragraphs(document.summary)}</section>` : ''}
  ${hasEducation ? `<section class="education"><h2>教育背景</h2><div class="item-head"><strong class="item-title">${escape(profile.school)}</strong><span class="date">${escape(profile.graduation)}</span></div><p>${[profile.major, profile.education].filter(Boolean).map(escape).join(' · ')}</p></section>` : ''}
  ${document.sections.map(section => `<section><h2>${escape(section.title)}</h2>${section.items.map(item => `<div class="item">${item.title || item.date ? `<div class="item-head"><strong class="item-title">${escape(item.title)}</strong><span class="date">${escape(item.date)}</span></div>` : ''}${item.subtitle ? `<p class="subtitle">${escape(item.subtitle)}</p>` : ''}<div class="item-body">${paragraphs(item.content)}</div></div>`).join('')}</section>`).join('')}
  </main></body></html>`;
}

/** The agent chooses validated values, never CSS, HTML, remote fonts or executable markup. */
function renderDesignedResume(resume: ResumeVersion, document: ResumeDocument): string {
  const design = resumeDesignSpecSchema.parse(document.design ?? DEFAULT_RESUME_DESIGN);
  const modernV2 = document.layoutVersion === 2 && document.theme === 'modern';
  const profile = resume.profile;
  const accent = ({ forest: '#285c49', navy: '#24486f', plum: '#6e435e', ink: '#252a30' })[document.accent] || '#252a30';
  const font = design.fontFamily === 'serif'
    ? '"SimSun","Songti SC","Noto Serif SC","Noto Serif CJK SC",serif'
    : '"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",Arial,sans-serif';
  const contact = [profile.phone, profile.email, profile.city, profile.availability].filter(Boolean);
  let education = [profile.school, profile.major, profile.education, profile.graduation].some(Boolean)
    ? `<section class="education"><h2>教育背景</h2><div class="item-head"><strong class="item-title">${escape(profile.school)}</strong><span class="date">${escape(profile.graduation)}</span></div><p>${[profile.major, profile.education].filter(Boolean).map(escape).join(' · ')}</p></section>` : '';
  const renderSection = (section: ResumeDocument['sections'][number], extra = '') => `<section><h2>${escape(section.title)}</h2>${extra}${section.items.map(item => modernV2 ? modernEntry(item) : `<div class="item">${item.title || item.date ? `<div class="item-head"><strong class="item-title">${escape(item.title)}</strong><span class="date">${escape(item.date)}</span></div>` : ''}${item.subtitle ? `<p class="subtitle">${escape(item.subtitle)}</p>` : ''}<div class="item-body">${paragraphs(item.content)}</div></div>`).join('')}</section>`;
  const authoredEducation = document.layoutVersion === 2
    ? document.sections.filter(s => /^(?:教育|教育背景|教育经历|学历|学历背景|education(?:al)?(?: background)?)$/iu.test(s.title.trim())) : [];
  if (authoredEducation.length) {
    // Keep authored text intact. Supplement missing profile fields inside the same education section.
    const compact = (s: string) => s.normalize('NFC').replace(/\s+/gu, '');
    const entries = authoredEducation.flatMap(s => s.items.map(i => compact([i.title,i.subtitle,i.date,i.content].join(' '))));
    const sameSchool = profile.school ? entries.filter(item => item.includes(compact(profile.school))) : entries;
    const extra = [profile.school, profile.major, profile.education, profile.graduation].filter(value => value?.trim() && !sameSchool.some(item => item.includes(compact(value))));
    education = authoredEducation.map((s,i) => renderSection(s, i === 0 && extra.length ? `<p>${extra.map(escape).join(' · ')}</p>` : '')).join('');
  }
  const sections = document.sections.filter(s => !authoredEducation.includes(s)).map(s => renderSection(s)).join('');
  if (modernV2) return renderModernV2(profile.name,document,contact,design,accent,font,education,sections);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(profile.name)} · 个人简历</title><style>
  @page{size:A4;margin:${design.marginMm}mm}*{box-sizing:border-box}html{background:#fff}body{margin:0;font-family:${font};color:#29323a;font-size:${design.bodyFontPt}pt;line-height:${design.lineHeight};-webkit-print-color-adjust:exact;print-color-adjust:exact}main{width:210mm;max-width:100%;padding:${design.marginMm}mm;margin:auto;overflow-wrap:anywhere;word-break:normal}header{padding-bottom:12px;border-bottom:2px solid ${accent};margin-bottom:${design.sectionGapPx}px;break-inside:avoid}.name-row{display:flex;justify-content:space-between;gap:16px;align-items:flex-start}.name-row>div:first-child{min-width:0}h1{font-size:27pt;line-height:1.2;letter-spacing:2px;margin:0;color:${accent};font-weight:700}.headline{font-size:1.05em;font-weight:600;color:${accent};margin:8px 0 0}.monogram{flex:0 0 42px;width:42px;height:42px;color:${accent};font-size:21px;display:flex;align-items:center;justify-content:center;border:1px solid ${accent}55;border-radius:50%}.contact{display:flex;gap:4px 16px;flex-wrap:wrap;color:#596571;margin-top:12px;font-size:.92em}.contact span{max-width:100%;min-width:0}section{margin-top:${design.sectionGapPx}px}h2{font-size:1.09em;line-height:1.45;color:${accent};margin:0 0 6px;break-after:avoid;page-break-after:avoid;font-weight:700;${design.headingStyle === 'line' ? `border-bottom:1px solid ${accent}55;padding-bottom:4px;` : ''}}section>h2+*{break-before:avoid;page-break-before:avoid}p{margin:3px 0;orphans:2;widows:2;white-space:pre-wrap;overflow-wrap:anywhere}.item{margin-bottom:${design.itemGapPx}px;break-inside:auto}.item-head{display:flex;gap:12px;justify-content:space-between;align-items:baseline;break-after:avoid;page-break-after:avoid}.item-title{flex:1 1 auto;min-width:0;font-weight:650;font-size:1em;color:#29323a}.date{flex:0 1 auto;max-width:43%;min-width:0;font-size:.92em;color:#626e78;text-align:right;white-space:normal;overflow-wrap:anywhere}.subtitle{font-size:.95em;color:#626e78;margin:2px 0 4px;break-after:avoid;page-break-after:avoid}.item-body p{padding-left:12px;position:relative;color:#36434e;line-height:inherit;margin:4px 0}.item-body p:before{content:'•';position:absolute;left:0;color:${accent}}.education p{color:#52606c}.classic header{text-align:center;border-bottom:1px solid ${accent}}.classic .name-row{justify-content:center}.classic .monogram{display:none}.classic .contact{justify-content:center}.classic h1{font-size:25pt}@media print{main{padding:0;width:auto;max-width:none}}@media screen and (max-width:560px){main{padding:24px}h1{font-size:24pt}.item-head{flex-wrap:wrap}.date{max-width:100%}.monogram{display:none}}
  </style></head><body><main class="${document.theme === 'classic' ? 'classic' : 'modern'}" data-resume-design="1"><header><div class="name-row"><div><h1>${escape(profile.name || '姓名待补充')}</h1>${document.headline ? `<p class="headline">${escape(document.headline)}</p>` : ''}</div><div class="monogram">${escape(profile.name?.slice(0, 1) || '简')}</div></div>${contact.length ? `<div class="contact">${contact.map(value => `<span>${escape(value)}</span>`).join('')}</div>` : ''}</header>
  ${document.summary.trim() ? `<section class="summary"><h2>个人简介</h2>${paragraphs(document.summary)}</section>` : ''}
  ${design.educationPosition === 'first' ? education : ''}${sections}${design.educationPosition === 'last' ? education : ''}
  </main></body></html>`;
}

function modernEntry(item: ResumeDocument['sections'][number]['items'][number]): string {
  const title=item.title.trim(), subtitle=item.subtitle.trim(), date=item.date.trim();
  const parts=item.content.split(/\n+/u).map(s=>s.trim().replace(/^[-•]\s*/u,'')).filter(Boolean);
  return `<article class="item">${title || subtitle || date ? `<div class="item-head"><div class="entry-label">${title ? `<strong class="item-title">${escape(title)}</strong>` : ''}${subtitle ? `<span class="subtitle">${escape(subtitle)}</span>` : ''}</div>${date ? `<span class="date">${escape(date)}</span>` : ''}</div>` : ''}${parts.length?`<ul class="item-body">${parts.map(p=>`<li>${escape(p)}</li>`).join('')}</ul>`:''}</article>`;
}

function renderModernV2(name:string,doc:ResumeDocument,contact:string[],d:ResumeDesignSpec,accent:string,font:string,education:string,sections:string) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(name)} · 个人简历</title><style>
  @page{size:A4;margin:${d.marginMm}mm}*{box-sizing:border-box}html,body{margin:0;background:white}
  body{font-family:${font};font-size:${d.bodyFontPt}pt;line-height:${d.lineHeight};color:#242d37;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  main{margin:auto;width:210mm;max-width:100%;padding:${d.marginMm}mm;overflow-wrap:anywhere}
  header{border-bottom:2px solid ${accent};padding-bottom:.85em;break-inside:avoid}
  .name-row{display:flex;flex-wrap:wrap;align-items:baseline;gap:.25em 1.4em}
  h1{margin:0;color:#18242f;font-size:2.30em;line-height:1.18;font-weight:700;letter-spacing:.04em}
  .headline{margin:0;color:${accent};font-weight:650;font-size:1.13em;line-height:1.4}
  .contact{display:flex;flex-wrap:wrap;column-gap:1.22em;row-gap:.18em;margin-top:.65em;color:#495664;font-size:.94em}
  .contact span{min-width:0;max-width:100%}
  section{margin-top:${d.sectionGapPx}px}
  h2{margin:0 0 .42em;color:${accent};font-weight:700;font-size:1.15em;line-height:1.45;letter-spacing:.045em;break-after:avoid;page-break-after:avoid}
  ${d.headingStyle==='line'?`h2{display:flex;align-items:center;gap:.8em}h2::after{content:'';flex:1;border-top:1px solid ${accent}42}`:''}
  p{margin:.15em 0;white-space:pre-wrap}.item+.item{margin-top:${d.itemGapPx}px}
  .item-head{display:flex;align-items:baseline;justify-content:space-between;gap:.85em;break-after:avoid;page-break-after:avoid}
  .entry-label{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 .7em;min-width:0}
  .item-title{font-weight:700;color:#18242f}.subtitle{color:#45515e;font-size:.98em}
  .date{flex:0 0 auto;max-width:36%;font-size:.90em;color:#4c5865;font-variant-numeric:tabular-nums;text-align:right}
  .item-body{margin:.2em 0 0;padding:0 0 0 1.08em}
  li{padding-left:.08em;margin:.15em 0;white-space:pre-wrap;orphans:2;widows:2}
  li::marker{font-size:.72em;color:${accent}}.summary p,.education p{margin:.15em 0}
  @media print{main{padding:0;max-width:none;width:auto}section>h2+*{break-before:avoid}}
  @media screen and (max-width:560px){main{padding:22px}.name-row{gap:.25em .8em}.item-head{gap:.55em;flex-wrap:wrap}.date{max-width:100%}}
  </style></head><body><main class="modern" data-resume-design="1" data-layout-version="2"><header><div class="name-row"><h1>${escape(name||'姓名待补充')}</h1>${doc.headline.trim()?`<p class="headline">${escape(doc.headline)}</p>`:''}</div>${contact.length?`<div class="contact">${contact.map(s=>`<span>${escape(s)}</span>`).join('')}</div>`:''}</header>
  ${doc.summary.trim()?`<section class="summary"><h2>个人简介</h2>${paragraphs(doc.summary)}</section>`:''}
  ${d.educationPosition==='first'?education:''}${sections}${d.educationPosition==='last'?education:''}</main></body></html>`;
}
