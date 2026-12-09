import {resumeLabel} from './resume-scope.ts';
import type {ResumeVersion} from './types.ts';

export interface RedGeneratedResumeOption {
  id:string; version:number; label:string; kind:'targeted'|'multi'|'general';
  fileName:string; approved:boolean; stale:boolean; ready:boolean;
}

function positionId(raw:string):string|undefined {
  try {
    const url=new URL(raw);
    if(url.origin!=='https://job.xiaohongshu.com'||url.username||url.password)return;
    return /^\/campus\/(?:intern\/)?position\/(\d{1,24})(?:\/apply)?\/?$/u.exec(url.pathname)?.[1];
  } catch {return;}
}

function filePart(text:string,max:number):string {
  // Keep the PDF portable across Windows, macOS and sites that reuse the uploaded name.
  const part=text.normalize('NFC').replace(/[\\/<>:"|?*.\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/gu,' ').replace(/\s+/gu,' ').trim();
  return Array.from(part).slice(0,max).join('').trim();
}

/** Only advertise immutable workspace versions that apply to this posting. No profile imports. */
export function redGeneratedResumeOptions(resumes:ReadonlyArray<ResumeVersion>,targetUrl:string):RedGeneratedResumeOption[] {
  const target=positionId(targetUrl);
  if(!target)return [];
  const result:RedGeneratedResumeOption[]=[];
  for(const resume of resumes) {
    const kind=resume.scope?.kind??'targeted';
    if(kind!=='general' && !(resume.scope?.targetJobs??[resume.job]).some(job=>positionId(job.url)===target))continue;
    const person=filePart(resume.profile.name,22)||'求职者';
    const purpose=filePart(resume.scope?.name||resume.job.title,35)||'求职';
    const fileName=`${person}-${purpose}-简历-V${resume.version}.pdf`;
    result.push({id:resume.id,version:resume.version,label:resumeLabel(resume),kind,fileName,
      approved:resume.approved,stale:!!resume.stale,ready:resume.approved&&!resume.stale});
  }
  const rank={targeted:0,multi:1,general:2};
  return result.sort((a,b)=>Number(b.ready)-Number(a.ready)||Number(a.stale)-Number(b.stale)||rank[a.kind]-rank[b.kind]||b.version-a.version);
}
