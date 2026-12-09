import {redGeneratedResumeOptions} from '../shared/red-generated-resume';
import type {ResumeVersion} from '../shared/types';

export default function RedGeneratedResumePicker({resumes,url,value,onChange,onReview,disabled}:{
  resumes:ResumeVersion[];url:string;value:string;onChange:(id:string)=>void;onReview:(id?:string)=>void;disabled:boolean;
}) {
  const options=redGeneratedResumeOptions(resumes,url);
  const selected=options.find(x=>x.id===value);
  if(!url)return <p className="red-material-hint">填好岗位链接后，可选择对应的岗位简历或通用简历。</p>;
  if(!options.length)return <div className="red-material-details"><p>还没有适用于这个岗位的职航简历。</p>
    <button type="button" className="button secondary" disabled={disabled} onClick={()=>onReview()}>前往岗位简历</button></div>;
  return <div className="red-material-details"><label className="red-field">职航简历版本
    <select value={selected?.id??''} onChange={e=>onChange(e.target.value)} disabled={disabled}>
      <option value="">请选择版本</option>{options.map(o=><option value={o.id} key={o.id}>
        V{o.version} · {o.label} · {o.stale?'历史版本':o.approved?'已审核':'待审核'}
      </option>)}
    </select></label>
    {selected && <div className="red-version-review">
      <span>{selected.fileName}</span>
      <a href={'/api/resumes/'+encodeURIComponent(selected.id)+'/pdf'} target="_blank" rel="noreferrer">查看 V{selected.version} PDF</a>
      {!selected.ready && <button type="button" className="button secondary" disabled={disabled} onClick={()=>onReview(selected.id)}>{selected.stale?'查看历史版本':'审核此版本'}</button>}
    </div>}
  </div>;
}
