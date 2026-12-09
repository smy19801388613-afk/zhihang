import type { CareerDirection, CompanyCandidate, JobSourceResult } from '../shared/types.ts';
import { matchesJobSpyRole, matchesSearchLocation, type JobSpySearchInput } from './jobspy.ts';

export const boards = {
  amazon: { label: '亚马逊中国招聘', industry: '电商与科技', org: '' },
  bosch: { label: '博世中国招聘', industry: '汽车与制造', org: 'BoschGroup' },
  ubisoft: { label: '育碧中国招聘', industry: '游戏与社区', org: 'Ubisoft2' },
  nielseniq: { label: '尼尔森IQ中国招聘', industry: '市场研究与消费洞察', org: 'NielsenIQ' },
} as const;
export type Board = keyof typeof boards;
export type SourcePlan = { directionId: string; boards: Board[] };
export const boardIds = Object.keys(boards) as [Board, ...Board[]];
export function localBoards(direction: CareerDirection): Board[] {
  const role = direction.industry + direction.role;
  const matches: Board[] = [];
  if (/汽车|制造|机械|硬件|嵌入式|供应链|工业/u.test(role)) matches.push('bosch');
  if (/游戏|社区|内容|创意|玩家/u.test(role)) matches.push('ubisoft');
  if (/市场|咨询|增长|洞察|数据|消费品/u.test(role)) matches.push('nielseniq');
  if (/互联网|电商|科技|研发|云计算|运营|软件|物流|销售/u.test(role)) matches.push('amazon');
  return matches;
}
type Reader = (url: string, body: undefined, signal: AbortSignal) => Promise<{value: unknown; fetchedAt: string}>;
type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const str = (v: unknown): string => typeof v === 'string' ? v.trim() : '';
const plain = (v: unknown) => str(v).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<(?:br\s*\/?|\/p|\/li)>/gi,'\n').replace(/<[^>]+>/g,'').replace(/&nbsp;|&#160;/g,' ').replace(/&amp;/g,'&').trim();
const isIntern = /实习|\bintern(?:ship)?\b/i;
const early = /校招|应届|毕业生|\bgraduate\b|new grad/i;

export async function fetchBoard(board: Board, input: JobSpySearchInput, read: Reader, signal: AbortSignal) {
  const config = boards[board];
  const source: JobSourceResult = { id: 'board-' + board, label: config.label, status: 'ok', count: 0 };
  const found = new Map<string, CompanyCandidate>(); let errors = 0, checked = 0, detailReads = 0;
  // Public defaults contain no free-form profile, personal names or pasted text.
  const defaultTerms: Array<[RegExp,string]> = [[/研发|软件|开发/u,'software'],[/增长|市场|营销/u,'marketing'],[/内容|社区/u,'content'],[/数据|分析/u,'analyst'],[/运营/u,'operations'],[/供应链/u,'supply chain'],[/法务|法律/u,'legal'],[/工程|机械|硬件/u,'engineer']];
  const terms = [...new Set(input.directions.map(d => input.searchTerms?.find(t => t.directionId === d.id)?.english[0]
    || defaultTerms.find(([pattern])=>pattern.test(d.role))?.[1] || 'graduate'))].slice(0,2);
  const internship = input.internshipOnly || input.directions.some(d => isIntern.test(d.role));
  if (internship && !terms.includes('intern')) terms.push('intern');
  const origin = board === 'amazon' ? 'https://www.amazon.jobs' : 'https://api.smartrecruiters.com';
  for (const term of terms) {
    if (signal.aborted) { errors++; break; }
    const url = new URL(board === 'amazon' ? '/en/search.json' : '/v1/companies/' + config.org + '/postings', origin);
    for (const [k,v] of board === 'amazon' ? [['base_query',term],['normalized_country_code[]','CHN'],['result_limit','30']] : [['q',term],['country','cn'],['limit','30']]) url.searchParams.set(k,v);
    try {
      const response = await read(url.href, undefined, signal);
      const items = row(response.value)[board === 'amazon' ? 'jobs' : 'content'];
      if (!Array.isArray(items)) throw Error();
      for (const item of items.slice(0,30)) {
        checked++; const r = row(item); const amazon = board === 'amazon';
        const id = String(amazon ? r.id_icims : r.id), title = str(amazon ? r.title : r.name);
        const geo = row(r.location); let loc = str(amazon ? r.location : geo.fullLocation || geo.city);
        const intern = isIntern.test(title) || (amazon ? r.is_intern === true : /^intern(?:ship)?$/i.test(str(row(r.typeOfEmployment).id)));
        const student = intern || early.test(title) || (amazon ? r.university_job === true : row(r.experienceLevel).id === 'entry_level');
        if (!student || !/^\d{5,20}$/.test(id) || found.has(id) || !loc || !title || !matchesSearchLocation(loc,input)) continue;
        if (amazon ? r.country_code !== 'CHN' : String(geo.country).toLowerCase() !== 'cn') continue;
        const roleMatch = (direction: CareerDirection, jd: string) => (intern || !input.internshipOnly && !isIntern.test(direction.role)) &&
          matchesJobSpyRole(title,jd,direction,input.searchTerms?.find(t => t.directionId === direction.id));
        let link: string, description: string, requirements: string, date = response.fetchedAt;
        if (amazon) {
          const path = str(r.job_path); if (!new RegExp('^/en/jobs/' + id + '/[a-zA-Z0-9%-]+/?$').test(path)) continue;
          link = origin + path; description = plain(r.description); requirements = plain(r.basic_qualifications);
        } else {
          if (detailReads >= 5 || !input.directions.some(d => roleMatch(d, title))) continue;
          detailReads++;
          try {
            const detail = await read(origin + '/v1/companies/' + config.org + '/postings/' + id,undefined,signal);
            const d = row(detail.value); const dl = row(d.location);
            if (String(d.id) !== id || row(d.company).identifier !== config.org || str(d.name) !== title || str(dl.country).toLowerCase() !== 'cn') continue;
            loc = str(dl.fullLocation || dl.city);
            if (!loc || !matchesSearchLocation(loc,input)) continue;
            if (str(row(d.typeOfEmployment).id) !== str(row(r.typeOfEmployment).id)) continue;
            const u = new URL(str(d.postingUrl));
            if (u.origin !== 'https://jobs.smartrecruiters.com' || !new RegExp('^/' + config.org + '/' + id + '(?:-[^/?#]+)?/?$','i').test(u.pathname) || u.username || u.password) continue;
            link = u.origin + u.pathname; const sections = row(row(d.jobAd).sections);
            description = plain(row(sections.jobDescription).text); requirements = plain(row(sections.qualifications).text); date = detail.fetchedAt;
          } catch { errors++; continue; }
        }
        if (description.length < 12 || requirements.length < 5) continue;
        const jd = ('岗位职责\n' + description + '\n\n任职要求\n' + requirements).slice(0,16000);
        const direction = input.directions.find(d => roleMatch(d, jd)); if (!direction) continue;
        found.set(id,{ id: 'official_' + board + '_' + id, companyId:board, sourceJobId:id, name:config.label.replace('中国招聘',''),
          role:title, careerUrl:link, sourceKind:'official_job', sourceLabel:config.label, industry:config.industry, location:loc,
          checkedAt:date, jobDescription:jd, jdComplete:true, hiringStatus:'listed', selected:false, requirements:[requirements.slice(0,500)],
          jobType:intern ? '实习' : early.test(title) || r.university_job === true ? '校园招聘' : '初级岗位',
          rationale:'公开职位符合「' + direction.role + '」检索条件，具体要求见岗位原文。' });
        if (found.size >= 8) break;
      }
    } catch { errors++; }
    if (found.size >= 8) break;
  }
  source.count = found.size; source.status = errors ? 'error' : 'ok';
  source.message = `按${input.directions.map(d=>d.role).join('、')}查询中国公开职位，检查 ${checked} 条，核实 ${found.size} 个岗位。` +
    (errors ? '部分查询未完成，已保留核实结果。' : '');
  return {candidates:[...found.values()],source};
}
