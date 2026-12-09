import {createHash} from 'node:crypto';
import {redGeneratedResumeOptions} from '../shared/red-generated-resume.ts';
import type {ResumeVersion} from '../shared/types.ts';
import {renderResumePdf} from './browser.ts';

type ReadState=()=>{resumes:ReadonlyArray<ResumeVersion>};
const fingerprint=(resume:ResumeVersion)=>createHash('sha256').update(JSON.stringify(resume)).digest('hex');
function fail(message:string,status:number):never {throw Object.assign(new Error(message),{status});}

function authorizedVersion(readState:ReadState,url:string,id:string) {
  const resume=readState().resumes.find(r=>r.id===id);
  if(!resume)return fail('找不到所选的职航简历版本，请刷新简历列表。',404);
  const [option]=redGeneratedResumeOptions([resume],url);
  if(!option)return fail('这份简历未关联该岗位。请选择对应的岗位简历、多岗位简历或通用简历。',409);
  if(option.stale)return fail('所选版本已过期，请重新生成并审核简历。',409);
  if(!option.approved)return fail('请先在职航审核并确认这版简历。',409);
  return {resume,option};
}

/** The only bytes here are the workbench export of the explicitly selected, approved version. */
export async function resolveRedGeneratedPdf(readState:ReadState,targetUrl:string,resumeId:string,
  render:(resume:ResumeVersion)=>Promise<Buffer>=renderResumePdf) {
  const {resume,option}=authorizedVersion(readState,targetUrl,resumeId);
  const snapshotHash=fingerprint(resume);
  const buffer=await render(resume);
  if(!Buffer.isBuffer(buffer)||buffer.length>8*1024*1024||buffer.subarray(0,5).toString('ascii')!=='%PDF-')
    return fail('所选版本未能导出为 8 MiB 以内的 PDF，请检查简历导出。',422);
  // The user may delete the version or change their profile while Chromium prints.
  if(fingerprint(authorizedVersion(readState,targetUrl,resumeId).resume)!==snapshotHash)
    return fail('简历版本在导出期间发生变化，请重新选择。',409);
  return {name:option.fileName,buffer,resumeId:option.id,version:option.version,label:option.label,snapshotHash};
}
