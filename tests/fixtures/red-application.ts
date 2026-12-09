export const position = '12345';
export const title = '增长运营实习生-运动方向';
export const home = 'https://job.xiaohongshu.com';
export const detail = home + '/campus/position/' + position;
export const apply = detail + '/apply';
export const pdf = { name:'示例简历.pdf',buffer:Buffer.from('%PDF-1.4\nsynthetic') };
const text = (label: string, disabled = false) => `<div><label title="${label}" for="${label}">* ${label}</label><input ${disabled ? 'disabled' : ''} id="${label}" value="合成内容"></div>`;
const combo = (label: string) => `<div><label title="${label}" for="${label}">* ${label}</label><div class="ant-select-selector"><input role="combobox" id="${label}"><span class="ant-select-selection-item">合成值</span></div></div>`;
const phone = '<div><label title="手机号" for="zone">* 手机号</label><div class="ant-select-selector"><input id="zone" role="combobox" disabled><span class="ant-select-selection-item">中国大陆</span></div><input type="tel" disabled value="12345"></div>';
export function form() {
  return `<a href="/campus/intern/position/${position}">${title}</a>
    <div><span id="filename">旧附件.pdf</span><label><input type="file" id="main" hidden><button id="upload" type="button">重新上传</button></label></div>
    <section><h2>联系信息</h2>${text('姓名', true)}${text('出生年月')}${phone}${text('邮箱')}
    ${combo('到岗时间')}${combo('实习时长')}${combo('每周出勤')}${combo('最高学历')}${text('学校名称')}${text('毕业时间')}</section>
    <section><h2>作品或其他附件</h2><div>选填</div><span id="optionalName"></span><input type="file" id="optional"></section>
    <footer><button id="submit">提交</button></footer>
    <script>
      upload.onclick=()=>main.click();
      main.onchange=()=>{filename.textContent=main.files[0].name;document.body.insertAdjacentHTML('beforeend','<section role="dialog"><p>是否需要对简历附件进行解析 并填充下方简历内容？</p><button onclick="this.parentElement.remove()">否，仅做附件上传</button><button>是，需同步更新简历内容</button></section>');};
      submit.onclick=()=>{document.body.dataset.clicks=String(Number(document.body.dataset.clicks||0)+1);document.body.insertAdjacentHTML('beforeend','<div role="status">投递成功</div>');};
    </script>`;
}
