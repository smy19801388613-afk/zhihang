import { useEffect, useState } from 'react';
import { Monitor, LoaderCircle } from 'lucide-react';
import type { ResumeVersion } from '../shared/types';
type Session = {id:string;site:string;version:number;status:string;plan?:{id:string;page:string;inspected:number;mode:string;fields:Array<{id:string;label:string;value:string}>}};
export default function WebAssistantPanel({resumes,blocked}:{resumes:ResumeVersion[];blocked:boolean}){
  const usable=resumes.filter(r=>r.approved && !r.stale);
  const [session,setSession]=useState<Session|null>(null),[loaded,setLoaded]=useState(false),[url,setUrl]=useState(''),[picked,setPicked]=useState(''),[ids,setIds]=useState<string[]>([]),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const resumeId=usable.some(r=>r.id===picked)?picked:usable.at(-1)?.id || '';
  useEffect(()=>{let mounted=true;fetch('/api/web-assistant',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error();return r.json();}).then(v=>{if(mounted)setSession(v);}).catch(()=>{if(mounted)setError('无法读取浏览器任务，请刷新后再试。');}).finally(()=>{if(mounted)setLoaded(true);});return()=>{mounted=false;};},[]);
  async function call(action:string,input:unknown){
    setBusy(action);setError('');try{
      const r=await fetch('/api/web-assistant/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
      const data=await r.json();if(!r.ok)throw Error(data.error||'浏览器操作未完成');setSession(data);setIds([]);
    }catch(e){setError(e instanceof Error?e.message:'浏览器操作未完成');}
    finally{setBusy('');}
  }
  const disabled=!!busy || blocked || !loaded;
  return <section className="card web-assistant" aria-label="网页辅助填写">
    <div className="web-title"><Monitor size={22}/><h2>网页辅助填写</h2></div>
    {!session ? <><p>选一份已审核简历，在独立浏览器窗口打开招聘官网。</p>
      <div className="web-start"><label>使用简历<select disabled={disabled || !usable.length} value={resumeId} onChange={e=>setPicked(e.target.value)}>
        {!usable.length && <option value="">请先在「岗位简历」审核一个有效版本</option>}
        {usable.map(r=><option key={r.id} value={r.id}>V{r.version} · {r.scope?.name || r.job.title}</option>)}</select></label>
        <label>官网岗位链接<input type="url" value={url} placeholder="粘贴具体岗位的 HTTPS 链接" onChange={e=>setUrl(e.target.value)}/></label>
        <button className="button primary" disabled={disabled || !resumeId || !url.trim()} onClick={()=>void call('start',{resumeId,url:url.trim()})}>打开招聘窗口</button></div>
      <details><summary>支持哪些网站和操作？</summary><p>小红书、美团、字节、腾讯和网易招聘官网。你先在打开的窗口登录并进入申请表。Agent 识别当前主页面上有明确标签的空白文本框，表单标签与可用档案字段名称可发送给已连接模型。人工处理附件、下拉选项、协议和最终提交。窗口最长保留一小时。</p></details></>
      : <><p><strong>{session.site.replace('https://','')}</strong> · 简历 V{session.version}</p><p role="status">{session.status}</p>
        <div className="inline-buttons"><button className="button secondary" disabled={disabled} onClick={()=>void call('inspect',{id:session.id})}>识别当前表单</button><button className="button quiet" disabled={disabled} onClick={()=>void call('close',{id:session.id})}>结束并关闭窗口</button></div>
        {session.plan && <div className="web-plan"><strong>{session.plan.mode} · 可填 {session.plan.fields.length} 项</strong><p>当前页面 {session.plan.page}</p>{session.plan.fields.map(f=><label key={f.id}>
          <input type="checkbox" checked={ids.includes(f.id)} onChange={e=>setIds(old=>e.target.checked?[...old,f.id]:old.filter(id=>id!==f.id))}/><span>{f.label}</span><b>{f.value}</b></label>)}
          {session.plan.fields.length>0 && <button className="button primary" disabled={disabled || !ids.length} onClick={()=>void call('fill',{id:session.id,planId:session.plan!.id,confirmed:true,ids})}>同意向此官网填写所选 {ids.length} 项</button>}</div>}</>}
      {busy && <p role="status"><LoaderCircle className="spin" size={14}/> {busy==='inspect'?'正在读取标签并规划填写':busy==='fill'?'正在填写并核对结果':'正在处理浏览器窗口'}</p>}
      {error && <p role="alert">{error}</p>}
    </section>;
}
