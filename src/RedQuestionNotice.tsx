import { useEffect, useState } from 'react';

export default function RedQuestionNotice({onOpen}:{onOpen:()=>void}) {
  const [question, setQuestion]=useState('');
  useEffect(()=>{
    let mounted=true, fetching=false;
    async function check() {
      if (document.hidden || fetching) return;
      fetching=true;
      try {
        const response=await fetch('/api/red-application',{cache:'no-store'});
        if(!response.ok) return;
        const task=await response.json();
        if(mounted) setQuestion(task?.status==='paused' && task.question?.prompt || '');
      } catch { /* The application panel can retry when the service returns. */ }
      finally {fetching=false;}
    }
    void check();
    const timer=setInterval(()=>void check(),8000);
    document.addEventListener('visibilitychange',check);
    return ()=>{ mounted=false;clearInterval(timer);document.removeEventListener('visibilitychange',check);};
  },[]);
  return question ? <aside className="red-question-notice" aria-label="投递问题">
    <span role="status">职航 Agent 在等你回答一个投递问题</span>
    <button type="button" className="button secondary" onClick={onOpen}>查看问题</button>
  </aside> : null;
}
