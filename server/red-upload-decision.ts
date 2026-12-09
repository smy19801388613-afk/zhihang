import { z } from 'zod';
import { createJsonRequester } from './model-provider.ts';
import { RED_UPLOAD_LABELS, RED_UPLOAD_FORMATS, type RedUploadOption } from './red-upload-options.ts';

type SelectReason = 'resume_label' | 'only_primary_region';
type AskReason = 'no_candidate' | 'unclear' | 'conflict' | 'model_unavailable';
export type RedUploadDecision =
  | { action: 'select'; candidateId: string; reason: SelectReason }
  | { action: 'ask_user'; reason: AskReason; question: string };

const resultSchema = z.discriminatedUnion('action', [
  z.strictObject({ action:z.literal('select'), candidateId:z.string().max(64), reason:z.enum(['resume_label','only_primary_region']) }),
  z.strictObject({ action:z.literal('ask_user'), reason:z.enum(['unclear','conflict']) }),
]);
const questions:Record<AskReason,string> = {
  no_candidate:'职航还没找到能上传 PDF 的控件。官网上是否需要先展开主简历上传区？',
  unclear:'官网上哪个上传栏用于这份申请的主简历？职航会等你确认后再上传。',
  conflict:'上传栏的标签不足以区分主简历和其他材料。你希望职航使用哪个栏位？',
  model_unavailable:'接入的模型未能完成判断，职航没有选择上传栏。你想检查模型连接后重试，还是结束本次投递？',
};
function ask(reason:AskReason):RedUploadDecision {
  return {action:'ask_user',reason,question:questions[reason]};
}
const labels = new Set<string>(RED_UPLOAD_LABELS);
const formats = new Set<string>(RED_UPLOAD_FORMATS);
const resumeLabel = /^(?:主简历|附件简历|简历附件|个人简历|我的简历|简历上传|上传简历|上传简历附件|上传附件简历|从本地上传简历)$/u;
const otherLabel = /作品|其他附件|其他材料|补充材料/u;
const genericUpload = /上传|附件|简历/u;

function project(option: RedUploadOption) {
  // The ids originate inside the browser observer. Reject arbitrary strings rather than sending
  // attacker-controlled text or filenames to a provider. No raw DOM or form values cross here.
  if (!z.uuid().safeParse(option.id).success || !['file','picker'].includes(option.control) ||
      !['before_contact','after_contact','no_contact_anchor'].includes(option.region) ||
      !['required','optional','unspecified'].includes(option.requirement) ||
      ![true,null].includes(option.acceptsPdf) || !Array.isArray(option.labels) ||
      !Array.isArray(option.formats) || typeof option.multiple!=='boolean') return null;
  return {id:option.id,control:option.control,labels:[...new Set(option.labels.filter(x=>labels.has(x)))],
    region:option.region,requirement:option.requirement,acceptsPdf:option.acceptsPdf,
    formats:[...new Set(option.formats.filter(x=>formats.has(x)))],multiple:option.multiple};
}

export async function chooseRedUpload(env:NodeJS.ProcessEnv, options:ReadonlyArray<RedUploadOption>):Promise<RedUploadDecision> {
  if (!options.length) return ask('no_candidate');
  const all=options.map(project);
  if(options.length>100 || all.some(o=>!o) || new Set(all.map(o=>o?.id)).size!==all.length) return ask('conflict');
  const candidates=all.filter((o):o is NonNullable<typeof o>=>o!==null);
  let result:z.infer<typeof resultSchema>;
  try {
    const request=createJsonRequester(env,'你是职航的投递 Agent。你的任务是选择用于本岗位主简历的上传控件。每个候选均为本机采集的有限界面信号，id 和排列顺序没有语义。',{maxOutputTokens:512,formatRepair:false});
    if(!request)return ask('model_unavailable');
    result=await request(
      '综合比较全部候选，即使仅有一项也要判断。“作品或其他附件”可能同样使用“上传简历”或“将简历拖到此处”按钮文字，必须结合周围标签。' +
      '不要把相对位置、支持 PDF、必填或唯一性单独视为主简历依据。选填标记本身也不能说明是作品。' +
      '如果候选有“主简历”“简历附件”“上传简历”等直接说明用途的标签，且与其他候选可区分，返回 {"action":"select","candidateId":"候选的原始id","reason":"resume_label"}。' +
      '另一种依据是区域和用途的组合。例如联系信息之前的“重新上传”，而另一个控件明确标着“作品或其他附件”。若只有一处与主简历相符，返回同样的 select 对象，理由使用 only_primary_region。' +
      '只有模糊按钮、没有足够依据时返回 {"action":"ask_user","reason":"unclear"}；标签矛盾、多个无法区分、只有作品入口时用 conflict。不要给出候选之外的 id。',
      {purpose:'选择主简历附件入口',candidates},resultSchema);
  } catch {return ask('model_unavailable');}
  if(result.action==='ask_user')return ask(result.reason);
  const selected=candidates.find(c=>c.id===result.candidateId);
  if(!selected || selected.labels.some(l=>otherLabel.test(l)))return ask('conflict');
  // Validate the stated evidence. These checks can veto a proposed click, never choose an alternative.
  const solid=selected.labels.some(l=>resumeLabel.test(l));
  const alternatives=candidates.filter(c=>c.id!==selected.id);
  const otherUsesClear=alternatives.length>0 && alternatives.every(c=>c.labels.some(l=>otherLabel.test(l)));
  const plausiblyPrimary=selected.labels.some(l=>genericUpload.test(l)) &&
    (selected.region==='before_contact' || selected.requirement==='required') &&
    (selected.labels.some(l=>l==='重新上传'||l.includes('简历')) || (selected.acceptsPdf===true && otherUsesClear));
  if(result.reason==='resume_label' ? !solid : !(solid || plausiblyPrimary))return ask('unclear');
  const key=(c:typeof selected)=>JSON.stringify([[...c.labels].sort(), c.region,c.requirement,c.acceptsPdf,[...c.formats].sort(),c.multiple]);
  if(candidates.some(c=>c.id!==selected.id && key(c)===key(selected)))return ask('conflict');
  return {action:'select',candidateId:selected.id,reason:result.reason};
}
