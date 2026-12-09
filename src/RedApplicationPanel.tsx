import { useEffect, useId, useRef, useState } from 'react';
import { AppWindow, CircleCheck, FileText, LoaderCircle, MessageCircleQuestion, RefreshCw, Send } from 'lucide-react';
import type { RedApplicationView } from '../server/red-application-agent';
import type { ResumeVersion } from '../shared/types';
import { redGeneratedResumeOptions } from '../shared/red-generated-resume';
import RedGeneratedResumePicker from './RedGeneratedResumePicker';
import './red-application.css';

type RedView = RedApplicationView & { formNotice?: string };
const endpoint = '/api/red-application';
const maxPdfBytes = 8 * 1024 * 1024;
const statuses: Record<RedApplicationView['status'], string> = {
  running: '执行中', paused: '已暂停', submitted: '官网已确认投递', uncertain: '结果待核实', rejected: '官网已拒绝', ended: '已结束',
};

function positionTarget(value: string) {
  try {
    const url = new URL(value.trim());
    const match = url.pathname.match(/^\/campus\/(?:intern\/)?position\/(\d+)(?:\/apply)?\/?$/);
    if (url.origin === 'https://job.xiaohongshu.com' && !url.username && !url.password && match) {
      return { url: url.origin + url.pathname.replace(/\/apply\/?$|\/$/g, ''), id: match[1] };
    }
  } catch { /* The link can be incomplete while the user types. */ }
  return null;
}

async function filePayload(file: File) {
  if (!file.name.toLowerCase().endsWith('.pdf') || file.size === 0 || file.size > maxPdfBytes) {
    throw new Error('请选择 8 MB 以内的 PDF 简历。');
  }
  const reader = new FileReader();
  const encoded = await new Promise<string>((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('无法读取文件，请重新选择 PDF。'));
    reader.readAsDataURL(file);
  });
  return { fileName: file.name, pdfBase64: encoded };
}

async function request(action = '', payload?: object): Promise<RedView | null> {
  const response = await fetch(endpoint + action, payload ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  } : { cache: 'no-store' });
  const result = await response.json().catch(() => { throw new Error('工作台连接中断，请刷新投递状态。'); });
  if (!response.ok) throw new Error(result?.error || '未能完成操作，请刷新投递状态。');
  return result;
}
function errorMessage(reason: unknown) {
  return reason instanceof Error ? reason.message : '未能完成操作，请刷新投递状态。';
}

type AnswerAction = 'answer' | 'reply';

function AgentQuestion({ question, busy, focusButton, onSend }: {
  question: NonNullable<RedApplicationView['question']>;
  busy: boolean;
  focusButton: React.ReactNode;
  onSend: (action: AnswerAction, value: string) => Promise<boolean>;
}) {
  const id = useId();
  const [draft, setDraft] = useState('');
  const [selected, setSelected] = useState('');
  const options = question.options;
  const onlyFallback = options.length === 1 && ['rescan', 'check-preview'].includes(options[0].id);
  const text = draft.trim();
  async function send() {
    if (!text && !selected) return;
    if (await onSend(selected ? 'answer' : 'reply', selected || text)) {
      setDraft('');
      setSelected('');
    }
  }
  return <fieldset className="red-question" aria-describedby={id+'-question'}>
    <legend><MessageCircleQuestion size={17}/>职航 Agent 想问你</legend>
    <div className="red-question-lead">
      <p id={id+'-question'}>{question.prompt}</p>
      {focusButton}
    </div>
    <form className="red-composer" onSubmit={e => { e.preventDefault(); void send(); }}>
      <label htmlFor={id+'-reply'}>回复职航 Agent</label>
      <textarea id={id+'-reply'} rows={2} maxLength={600} value={draft} disabled={busy}
        placeholder="描述你看到的页面或按钮，无需填写个人资料…"
        onChange={e => { setDraft(e.currentTarget.value); setSelected(''); }}/>
      {!onlyFallback && options.length > 0 && <div className="red-options" role="group" aria-label="快捷回答">
        {options.map(option => <label className="red-option" key={option.id}>
          <input type="radio" name={id+'-option'} disabled={busy || !!text} value={option.id} checked={selected===option.id}
            onChange={() => {setSelected(option.id);}}/>
          <span>{option.label}</span>
        </label>)}
      </div>}
      <div className="red-reply-actions">
        <button type="submit" className="button primary" disabled={busy || (!text && !selected)}><Send size={15}/>{selected ? '发送选中回答' : '发送回复'}</button>
        {onlyFallback && <button type="button" className="button secondary" disabled={busy}
          onClick={()=>void onSend('answer', options[0].id)}><RefreshCw size={15}/>{options[0].label}</button>}
      </div>
    </form>
  </fieldset>;
}

export default function RedApplicationPanel({resumes,onReview,blocked=false}:{resumes:ResumeVersion[];onReview:(id?:string)=>void;blocked?:boolean}) {
  const heading = useId();
  const [run, setRun] = useState<RedView | null>(null);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [link, setLink] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState('');
  const [material,setMaterial]=useState<'generated'|'local'>('generated');
  const [versionChoice,setVersionChoice]=useState<{url:string;id:string}|null>(null);
  const [startNew, setStartNew] = useState(false);
  const [formNotice, setFormNotice] = useState<{runId:string; text:string} | null>(null);
  const mutating = useRef(false);
  const revision = useRef(0);
  const target = positionTarget(link);
  const previouslySent = !!run && (['submitted','uncertain','rejected'].includes(run.status)) && target?.id === run.positionId;
  const canStartNew = !!run && ['uncertain', 'ended', 'submitted','rejected'].includes(run.status);
  const showForm = !run || (canStartNew && startNew);
  const materialUrl=showForm ? target?.url||'' : run?.url||'';
  const versions=redGeneratedResumeOptions(resumes,materialUrl);
  const chosen=versionChoice?.url===materialUrl ? versions.find(v=>v.id===versionChoice.id) : versions.find(v=>!v.stale);
  const canStart=!!target&&!previouslySent&&(material==='generated'?!!chosen?.ready:!!file);
  const showFile = showForm || (!!run?.canContinue && run.needsFile);
  const runId = run?.id;
  const running = run?.status === 'running';

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      const currentRevision = revision.current;
      try {
        const result = await request();
        if (!stopped && currentRevision === revision.current && !mutating.current) {
          setRun(result);
          setReady(true);
          setError('');
        }
      } catch (reason) {
        if (!stopped && currentRevision === revision.current) { setError(errorMessage(reason)); setReady(false); }
      } finally {
        if (!stopped) timer = setTimeout(() => void read(), running ? 1500 : 8000);
      }
    }
    void read();
    return () => { stopped = true; clearTimeout(timer); };
  }, [running, runId]);

  async function refresh() {
    const currentRevision = ++revision.current;
    try {
      const result = await request();
      if (currentRevision === revision.current) { setRun(result); setReady(true); setError(''); }
    } catch (reason) {
      if (currentRevision === revision.current) { setReady(false); setError(errorMessage(reason)); }
    }
  }

  function selectFile(next: File | null) {
    const valid = !next || (/\.pdf$/i.test(next.name) && next.size > 0 && next.size <= maxPdfBytes);
    setFile(valid ? next : null);
    setFileError(valid ? '' : '请选择 8 MB 以内的 PDF 简历。');
  }

  async function act(action: 'start' | 'replace' | 'continue' | 'end' | AnswerAction | 'focus' | 'verify' | 'report-closed' | 'report-rejection', value?: string): Promise<boolean> {
    if (mutating.current || !ready) return false;
    mutating.current = true;
    revision.current++;
    setPending(true);
    setError('');
    try {
      let payload: object;
      let path='/'+action;
      if (action === 'start' || action === 'replace') {
        if (blocked || (action==='start' && !canStart) || (action==='replace' && run?.status!=='paused')) return false;
        if (action==='replace' || material==='generated') {
          if(!chosen?.ready)return false;
          path='/start-generated';
          payload={url:materialUrl,resumeId:chosen.id,confirmed:true,...(action==='replace'&&run?{replacePausedId:run.id,expectedTitle:run.expectedTitle}:{})};
        } else {
          if(!file||!target)return false;
          payload={url:target.url,...await filePayload(file),confirmed:true};
        }
      } else if (action === 'answer' || action === 'reply') {
        if (!run?.question || !value) return false;
        if (action === 'answer' && !run.question.options.some(option => option.id === value)) return false;
        payload = { id:run.id, questionId:run.question.id, ...(action === 'reply' ? {text:value} : {optionId:value}) };
      } else {
        if (!run || (action === 'continue' && !run.canContinue)) return false;
        if (action === 'continue' && run.needsFile && !file) return false;
        if(action==='report-rejection')path='/report-closed';
        payload = { id: run.id, ...(action==='report-rejection'?{confirmedRejection:true}:{}), ...(action === 'continue' && run.needsFile && file ? await filePayload(file) : {}) };
      }
      const next = await request(path, payload);
      setRun(next);
      if (action === 'focus') {
        if (next) setFormNotice({runId:next.id, text:next.formNotice || '已打开职航专用浏览器，请查看本次申请表。'});
        return true;
      }
      if (action === 'reply') return true;
      setFormNotice(null);
      setStartNew(false);
      setFile(null);
      setFileError('');
      return true;
    } catch (reason) {
      // A lost response can still mean the local service started the task.
      try { setRun(await request()); setReady(true); } catch { setReady(false); }
      if (action === 'focus' && run) setFormNotice({runId:run.id, text:errorMessage(reason)});
      else setError(errorMessage(reason));
      return false;
    } finally {
      mutating.current = false;
      setPending(false);
    }
  }

  const focus = run?.status === 'paused' ? <div className="red-focus">
    <button type="button" className="button secondary" disabled={pending || !ready} onClick={()=>void act('focus')}>
      <AppWindow size={16}/>打开本次申请表</button>
    {formNotice?.runId === run.id && <p role="status">{formNotice.text}</p>}
  </div> : null;
  const recipient = '小红书招聘';
  const versionPicker=<RedGeneratedResumePicker resumes={resumes} url={materialUrl} value={chosen?.id||''} disabled={pending||blocked}
    onChange={id=>setVersionChoice({url:materialUrl,id})} onReview={onReview}/>;
  const filePicker = <label className="red-field">本地 PDF 简历
    <input type="file" accept=".pdf,application/pdf" disabled={pending} onChange={e => selectFile(e.currentTarget.files?.[0] || null)} />
    {fileError && <span className="red-error" role="alert">{fileError}</span>}
  </label>;

  return <section className="card red-application" aria-labelledby={heading}>
    <header className="red-head">
      <div className="red-heading"><Send size={21} /><h2 id={heading}>小红书官网投递</h2></div>
      {run && <span className={'red-badge red-' + run.status}>{run.existingApplication?'已有投递，本次未重新提交':run.status==='rejected'&&run.closedSource==='user'?'投递未成功（人工核对）':statuses[run.status]}</span>}
    </header>
    {run && <article aria-label="本次官网投递" className="red-run">
      {run.closedSource && <p className="red-review">{run.closedSource==='official'?'官网显示岗位已关闭':'你已反馈岗位关闭'}。职航不会再次投递该岗位。</p>}
      <p className="red-target"><strong>{run.expectedTitle || `小红书岗位 ${run.positionId}`}</strong>
        <span><FileText size={15}/>{run.existingApplication?'本次未提交的简历 · ':''}{run.generatedResume?'职航生成 · V'+run.generatedResume.version:'本地选择的 PDF'}{run.fileName?' · '+run.fileName:''}</span>
      </p>
      {(!run.question || run.question.kind==='conversation') && run.message!==run.question?.prompt && <p className="red-message" role="status">{running ? <LoaderCircle className="spin" size={16}/> : run.status === 'submitted' ? <CircleCheck size={16}/> : null}{run.message}</p>}
      {!!run.conversation?.length && <div className="red-conversation" role="log" aria-label="与职航 Agent 的对话">
        {run.conversation.map((entry,index) => <div key={index} className={'red-turn '+entry.role}>
          <strong>{entry.role==='user' ? '你' : '职航 Agent'}</strong><p>{entry.text}</p>
        </div>)}
      </div>}
      {run.question && <AgentQuestion key={run.id+'-'+run.question.id} question={run.question} busy={pending || !ready}
        focusButton={focus} onSend={(action,value) => act(action,value)}/>}
      {!run.question && focus}
      {run.status==='paused' && <section className="red-material-switch" aria-label="更换本次投递简历">
        <h3>更换本次投递简历</h3>
        {versionPicker}
        {chosen && chosen.id!==run.generatedResume?.id && <button type="button" className="button primary" disabled={pending||!ready||blocked||!chosen.ready}
          onClick={()=>void act('replace')}>改用 V{chosen.version} 并投递此岗位</button>}
      </section>}
      {run.events.length > 0 && <details className="red-events"><summary>职航 Agent 操作记录（{run.events.length}）</summary>
        <ol>{run.events.map((event, index) => <li key={index}>
          <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time>
          <strong>{event.actor}</strong><span>{event.action}</span></li>)}</ol>
      </details>}
      {!showForm && showFile && filePicker}
      <div className="red-actions">
        {run.status==='uncertain' && <button type="button" className="button secondary" disabled={pending || !ready} onClick={()=>void act('verify')}><RefreshCw size={15}/>核对官网投递记录</button>}
        {run.status==='uncertain' && !run.closedSource && <button type="button" className="button quiet" disabled={pending||!ready} onClick={()=>void act('report-closed')}>标记岗位已关闭</button>}
        {run.status==='uncertain' && <details><summary>人工核对本次拒绝提示</summary><p>请核对官网页面或本次录屏。只有提交后明确提示「{run.expectedTitle || '本岗位'}已关闭，暂无法投递」才选择此项。</p><button type="button" className="button secondary" disabled={pending||!ready} onClick={()=>void act('report-rejection')}>已看到本岗位本次提交被拒</button></details>}
        {run.canContinue && <button type="button" className="button primary" disabled={pending || !ready || (run.needsFile && !file)} onClick={() => void act('continue')}>让职航 Agent 继续</button>}
        {run.canEnd && <button type="button" className="button secondary" disabled={pending || !ready} onClick={() => void act('end')}>结束本次任务</button>}
        {canStartNew && !startNew && <button type="button" className="button secondary" disabled={pending || !ready} onClick={() => {setStartNew(true); setLink(''); selectFile(null);}}>投递其他岗位</button>}
      </div>
    </article>}
    {showForm && <form className="red-form" onSubmit={e => { e.preventDefault(); void act('start'); }}>
      <div className="red-fields">
        <label className="red-field">小红书官网岗位链接
          <input type="url" placeholder="粘贴具体岗位链接" value={link} disabled={pending} autoComplete="off" onChange={e => setLink(e.target.value)} />
          {link.trim() && !target && <span className="red-error">请使用 job.xiaohongshu.com 的校园招聘岗位详情链接。</span>}
        </label><label className="red-field">投递使用的简历
          <select disabled={pending} value={material} onChange={e=>{setMaterial(e.target.value==='local'?'local':'generated');selectFile(null);}}>
            <option value="generated">职航生成的简历</option><option value="local">从本机选择 PDF</option>
          </select></label>
      </div>
      {material==='generated'?versionPicker:filePicker}
      {target && (material==='generated'?chosen: file) && <p className="red-review">将《{material==='generated'?chosen?.fileName:file?.name}》投至{recipient} · 岗位 {target.id}</p>}
      {previouslySent && <p className="red-error">此岗位已有提交记录，请选择其他岗位。</p>}
      <div className="red-actions">
        <button type="submit" className="button primary" disabled={pending || !ready || blocked || !canStart}>
          {pending ? <LoaderCircle size={15} className="spin" /> : <Send size={15} />}授权职航 Agent 投递此岗位</button>
        {startNew && <button type="button" className="button quiet" disabled={pending} onClick={() => {setStartNew(false); selectFile(null);}}>取消</button>}
      </div>
      <details className="red-scope"><summary>职航 Agent 会做什么？</summary>
        <p>职航将页面状态交给已连接的模型，由模型比较上传栏并决定下一步。看不出哪个栏位用于主简历时，它会在这里提问，收到你的回答再操作。职航在专用浏览器里打开岗位、上传你选定的 PDF、提交申请并查验回执。文件从本机发送至该岗位官网。登录、声明和缺失的个人信息由你在专用窗口处理。</p></details>
    </form>}
    {error && <div className="red-retry"><p role="alert">{error}</p><button type="button" className="button secondary" disabled={pending} onClick={() => void refresh()}><RefreshCw size={14}/>刷新状态</button></div>}
  </section>;
}
