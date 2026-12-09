import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
const text: Record<string, string> = {
  model_settings: '正在验证模型连接', resume_import: '正在读取简历文件',
  extract_profile: '正在梳理经历', accept_resume_import: '正在整理导入资料', career_chat: '正在比较职业方向',
  finish_career_chat: '正在整理方向建议', research_company: '正在核对公司信息', analyze_job: '正在核对岗位要求',
  recommend_companies: '正在选择检索来源', refresh_jobs: '正在刷新岗位', generate_resume: '正在准备岗位简历',
  generate_general_resume: '正在准备通用简历', generate_multi_resume: '正在准备多岗简历',
  start_interview: '正在准备面试题', answer_interview: '正在生成面试反馈',
  chat_resume_edit: '正在更新简历', preview_resume_design: '正在解析设计要求',
  fill_application: '正在打开模拟表单', submit_application: '正在核验模拟投递',
};
export default function TaskProgress({ action, id }: { action: string; id?: string }) {
  const [stage, setStage] = useState(''), [seconds, setSeconds] = useState(0);
  useEffect(() => {
    let stopped = false;
    const controller = new AbortController();
    const start = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (id) try {
        const r = await fetch('/api/tasks/' + id, { cache: 'no-store', signal: controller.signal });
        if (r.ok) { const data = await r.json(); if (!stopped && data?.action === action) setStage(data.stage); }
      } catch { /* The original action reports failures. */ }
      if (!stopped) { setSeconds(Math.floor((Date.now()-start)/1000)); timer = setTimeout(poll, 1100); }
    }
    void poll(); return () => { stopped=true; clearTimeout(timer); controller.abort(); };
  }, [action,id]);
  return <div className="busy-indicator task-progress"><LoaderCircle size={18} className="spin"/><strong role="status">{stage || text[action] || '正在保存操作'}</strong>{seconds > 1 && <span aria-hidden="true">{seconds} 秒</span>}</div>;
}
