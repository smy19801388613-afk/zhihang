import type { AgentRun, Fact } from '../shared/types';
import { experienceReviewMessage } from './experience-feedback';

const kinds = { work: '工作', internship: '实习', project: '项目', campus: '校园', volunteer: '志愿服务', education: '教育', skill: '技能', other: '其他经历' };
const unassignedKinds = { formatting: '排版分隔符', contact: '联系信息', heading: '章节标题', duplicate: '重复内容', instruction: '与经历无关的指令', uncertain: '经历归属待核对', other: '其他原文' };
type UnassignedSource = NonNullable<AgentRun['unassigned']>[number];
const bulletHeading = /^[\s。；;，,、：:·]*[•●▪◦‣]\s*(?:用户调研|数据分析|需求分析|市场调研|竞品分析|活动策划|内容运营|用户运营|项目管理|成果总结|工具开发|知识管理|采购比选|产品设计|功能迭代|优化建模|情景分析|内容采编|模板设计|偏好分析)\s*[:：]?\s*$/u;

export function sourceNoteLabel(item: UnassignedSource): string | undefined {
  if (item.kind==='other' && /^(?:【隐私\d+】\s*)?\d{1,3}\s*\/\s*\d{1,3}$/u.test(item.quote.trim()) && /页码/u.test(item.reason)) return '页码';
  if (item.kind==='other' && /基本档案信息/u.test(item.reason) && /可实习|每周\s*\d+\s*天/u.test(item.quote) && !item.recovered) return '求职资料';
  if (item.kind === 'formatting') return '分隔标点';
  if (item.kind === 'contact') return '联系信息';
  if (item.kind === 'heading') return '章节标题';
  if (/^[\s\p{P}●▪■□◆◇►▸]+$/u.test(item.quote)) return '分隔标点';
  if (bulletHeading.test(item.quote)) return '项目符号标题';
  return undefined;
}

export function FactContext({ fact }: { fact: Fact }) {
  const experience = fact.experience;
  if (!experience) return fact.sourceContext ? <p className="fact-context-legacy">{fact.sourceContext}</p> : null;
  return <div className={`fact-experience-context ${experience.parentTitle ? 'is-child' : ''}`}>
    {experience.parentTitle && <p className="fact-parent-title"><span>所属经历</span>{experience.parentTitle}</p>}
    <div className="fact-experience-title"><h3>{experience.title}</h3><span>{kinds[experience.kind]}</span></div>
    {(experience.role || experience.date) && <p className="fact-experience-meta">{[experience.role, experience.date].filter(Boolean).join(' · ')}</p>}
  </div>;
}

export function FactSources({ fact, label = '查看经历原文', expanded }: { fact: Fact; label?: string; expanded?:boolean }) {
  const quotes = fact.sourceQuotes?.filter(quote => quote.trim()) || [];
  if (!quotes.length && !fact.source) return null;
  return <details className="fact-source fact-source-quotes" open={expanded ?? (!!fact.reviewNote && !fact.confirmed)}><summary>{label}{quotes.length ? ` · ${quotes.length} 段引用` : ''}</summary>
    {(quotes.length ? quotes : [fact.source]).map((quote,index) => <blockquote key={index}>{quote}</blockquote>)}
  </details>;
}

export function FactReviewNote({ fact }: { fact: Fact }) {
  return fact.reviewNote ? <p className="fact-review-note"><strong>{fact.confirmed ? '核对说明' : '待核对'}</strong>{experienceReviewMessage(fact.reviewNote)}{!fact.confirmed && <span> 请对照下方原文，必要时修正表述后再确认属实。</span>}</p> : null;
}

export function AgentReviewStatus({ run, kind = 'experience' }: { run?: AgentRun; kind?: 'experience' | 'job_analysis' }) {
  if (!run) return null;
  const demo = /demo|规则|演示|local/iu.test(run.model);
  const unassigned = kind === 'experience' ? run.unassigned || [] : [];
  const sources = unassigned.map((item, index) => ({ item, index, noteLabel: sourceNoteLabel(item) }));
  const pendingSources = sources.filter(source => !source.noteLabel);
  const sourceNotes = sources.filter(source => source.noteLabel);
  const hasUnresolvedSource = pendingSources.some(({ item }) => item.recovered || item.kind === 'uncertain' || item.kind === 'other');
  const recovered=unassigned.filter(item=>item.recovered);
  const onlyLayoutRecovered=recovered.length>0 && recovered.every(item=>['分隔标点','页码','项目符号标题','章节标题'].includes(sourceNoteLabel(item)||''));
  const warnings = [...new Set(run.warnings
    .filter(warning => !unassigned.some(item => warning === `原文 ${item.sourceId} 未纳入事实：${item.reason}`))
    .filter(warning=>!onlyLayoutRecovered || !/^\d+ 段原文未由模型完整处理，已逐字保留在待核对区；本次整理尚未完成全文审查。$/u.test(warning))
    .map(warning => kind === 'experience' ? experienceReviewMessage(warning) : warning))];
  const label = demo ? '规则演示' : kind === 'experience' ? run.reviewed ? 'Agent 已整理经历' : '经历整理结果待核对' : 'Agent 已分析岗位';
  return <div className={`agent-review-status ${demo ? 'is-demo' : ''}`}>
    <div><span>{label}</span><span>{!demo && run.reviewed ? '已检查依据' : '待你核对'}</span></div>
    <details open={!demo && !run.reviewed}><summary>{warnings.length ? `查看整理说明 · ${warnings.length}` : '关于这次整理'}</summary>
      <p>{demo ? '当前是规则演示结果，请逐项确认内容与所属经历。' : '检查仅依据本次提供的材料。经历是否真实、岗位是否适合，仍需你确认。'}</p>
      {warnings.length > 0 && <ul>{warnings.map((warning,index) => <li key={index}>{warning}</li>)}</ul>}
    </details>
    {pendingSources.length > 0 && <details className="experience-unassigned" open={hasUnresolvedSource} data-testid="experience-unassigned">
      <summary>未纳入事实的原文 · {pendingSources.length} 段{hasUnresolvedSource ? ' · 有内容待核对' : ''}</summary>
      <p>这些片段已保留，尚未作为经历事实使用。若其中有需要补入的经历，请在上方经历输入中说明所属项目或活动，再点击“梳理经历”。</p>
      {pendingSources.map(({ item, index }) => <article key={`${item.sourceId}:${index}`}>
        <strong>原文片段 {index + 1} · {unassignedKinds[item.kind]}{item.recovered ? ' · 自动保留待核对' : ''}</strong>
        <blockquote>{item.quote}</blockquote>
        <p>{experienceReviewMessage(item.reason)}</p>
      </article>)}
    </details>}
    {sourceNotes.length > 0 && <details className="experience-unassigned experience-source-notes" data-testid="experience-source-notes">
      <summary>{sourceNotes.some(s=>s.noteLabel==='页码'||s.noteLabel==='求职资料')?'版式与基本资料':'标题、标点与联系信息'} · {sourceNotes.length} 段</summary>
      <p>这些片段保留在这里供查阅，不计入经历疑点。</p>
      {sourceNotes.map(({ item, index, noteLabel }) => <article key={`${item.sourceId}:${index}`}>
        <strong>原文片段 {index + 1} · {noteLabel}</strong>
        <blockquote>{item.quote}</blockquote>
        <p>{experienceReviewMessage(item.reason)}</p>
      </article>)}
    </details>}
  </div>;
}
