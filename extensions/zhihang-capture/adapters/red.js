(() => {
  const c = globalThis.__zhihangCapture;
  c.adapters.xiaohongshu = () => {
    const sourceUrl = c.jobUrl(location.href, 'xiaohongshu');
    const fail = () => ({jobs:[], reason:'未读取到完整的小红书岗位信息。请等待官网详情加载后，再次点击扩展。'});
    if (!sourceUrl) return fail();
    const cards = [...document.querySelectorAll('.main-container .bg-white')].filter(c.visible).filter(el => {
      const headings = [...el.children].filter(n => n.matches('.text-title')).map(n=>c.text(n,32));
      return headings.includes('工作职责') && headings.includes('任职资格');
    });
    if (cards.length !== 1) return fail();
    const card = cards[0], header = card.firstElementChild;
    if (!header) return fail();
    const title = c.read(header, ['.text-title.text-h2'], 200);
    const labels = [...header.querySelectorAll('.text-description > span')].filter(c.visible).map(el=>c.text(el,200));
    const city = (labels.find(t=>/^工作地点[：:]/u.test(t)) || '').replace(/^工作地点[：:]\s*/u,'');
    const readSection = name => {
      const heading=[...card.children].find(el=>el.matches('.text-title') && c.text(el,32)===name);
      const next=heading?.nextElementSibling;
      if(!next?.matches('.text-paragraph')) return '';
      const text=c.text(next,16001);return text==='-'?'':text;
    };
    const duties=readSection('工作职责'), requirements=readSection('任职资格');
    if (!title || title==='-' || !duties || !requirements) return fail();
    const full='工作职责\n'+duties+'\n\n任职资格\n'+requirements;
    if (full.length>16000) return {jobs:[],reason:'岗位正文过长，当前预览无法完整展示。'};
    return {jobs:[{sourceUrl,pageKind:'detail',fields:{company:'小红书',title,city:city==='-'?'':city,salary:'',education:'',experience:'',industry:'',jd:full,jdComplete:true}}],reason:'',stabilityCheck:true};
  };
})();
