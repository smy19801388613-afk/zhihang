import { useState } from 'react';
import { FileUp, FileText, Check, LoaderCircle, X } from 'lucide-react';
import type { Action, Profile, ResumeImport, WorkspaceState } from '../shared/types';

type Draft = Omit<Profile, 'facts'>;
type Props = { compact?: boolean; imported?: ResumeImport | null; busy: boolean; upload: (file: File) => Promise<void>; act: (action: Action, message?: string) => Promise<WorkspaceState | null> };
export default function ResumeImportPanel({ compact, imported, busy, upload, act }: Props) {
  const [draft, setDraft] = useState<Draft | null>(imported?.proposedProfile || null);
  const [localError, setLocalError] = useState('');
  function choose(file?: File) {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) { setLocalError('文件超过 8 MB，请压缩后重试。'); return; }
    if (!/\.(pdf|docx|txt)$/i.test(file.name)) { setLocalError('请上传 PDF、DOCX 或 TXT 文件。'); return; }
    setLocalError(''); void upload(file);
  }
  const limits: Partial<Record<keyof Draft, number>> = { name: 80, email: 160, phone: 40, school: 160, graduation: 80, city: 100, availability: 120 };
  const fields: [keyof Draft, string][] = [['name', '姓名'], ['email', '邮箱'], ['phone', '手机号'], ['school', '学校'], ['major', '专业'], ['graduation', '毕业时间'], ['city', '意向城市'], ['availability', '到岗时间 / 实习时长'], ['targetRole', '已有意向岗位（可留空）']];
  const previewFields: [keyof Draft,string][] = [...fields, ['education','最高学历']];
  const missing = previewFields.filter(([key]) => !imported?.proposedProfile[key]?.trim());
  const identified = previewFields.filter(([key]) => !!imported?.proposedProfile[key]?.trim());
  const field = ([key, label]: [keyof Draft,string]) => draft && <label className="field" key={key}><span>{label}</span>{key === 'education'
    ? <select value={draft.education} onChange={e=>setDraft({...draft,education:e.target.value})}><option value="">暂不填写</option>{['本科','硕士','博士','专科','其他'].map(v=><option key={v}>{v}</option>)}</select>
    : <input maxLength={limits[key] || 200} value={draft[key] || ''} onChange={e=>setDraft({...draft,[key]:e.target.value})}/>}</label>;
  const uploadZone = <label className={`upload-zone ${busy ? 'disabled' : ''}`} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); if (!busy) choose(event.dataTransfer.files[0]); }}>
      <span className="upload-symbol">{busy ? <LoaderCircle className="spin" size={27} /> : <FileUp size={27} />}</span><strong>上传或拖入简历</strong><span>PDF / DOCX / TXT · 最大 8 MB</span><input aria-label="上传基础简历" type="file" accept=".pdf,.docx,.txt" disabled={busy} onChange={event => { choose(event.target.files?.[0]); event.target.value = ''; }} />
    </label>;
  if (compact && !imported) return <details className="card profile-manual resume-reimport"><summary>重新导入简历</summary>{uploadZone}{localError && <p role="alert">{localError}</p>}</details>;
  return <section className="card resume-import-card"><div className="card-heading"><span className="section-number"><FileUp size={18}/></span><h2>导入已有简历</h2></div>
    {!imported ? uploadZone : draft && <div className="import-preview">
      <div className="import-file"><FileText size={19} /><div><strong>{imported.filename}</strong><p>请核对识别结果，缺失信息可补充或留空。</p></div><span className="tag amber">等待你核对</span></div>
      {imported.warnings.length > 0 && <div className="import-warnings">{imported.warnings.map((warning, index) => <p key={index}>{warning}</p>)}</div>}
      {missing.length > 0 && <div className="missing-fields"><h3>可补充的信息 · {missing.length} 项</h3><div className="form-grid">{missing.map(field)}</div></div>}
      {identified.length > 0 && <details className="import-read"><summary>已识别的资料 · {identified.length} 项</summary><div className="form-grid">{identified.map(field)}</div></details>}
      <details className="import-read" open={!imported.proposedProfile.experienceText || undefined}><summary>查看或修改经历原文</summary><label className="field import-experience"><span className="sr-only">从简历整理出的经历</span><textarea maxLength={30000} value={draft.experienceText} onChange={event => setDraft({ ...draft, experienceText: event.target.value })} /></label></details>
      <details className="source-details"><summary>查看提取的原文</summary><pre>{imported.text}</pre></details>
      <div className="form-footer"><span>导入后按经历分组核对。</span><div className="inline-buttons"><button className="button quiet" disabled={busy} onClick={() => void act({ type: 'discard_resume_import' }, '已取消本次导入，现有资料保持不变。')}><X size={15} />取消导入</button><button className="button primary" disabled={busy || !draft.experienceText.trim()} onClick={() => void act({ type: 'accept_resume_import', profile: draft }, '已自动建立个人资料与经历。请在下方确认事实。')}><Check size={16} />确认导入并梳理经历</button></div></div>
    </div>}
    {localError && <p className="inline-error" role="alert">{localError}</p>}
  </section>;
}
