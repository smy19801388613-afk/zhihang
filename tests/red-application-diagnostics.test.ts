import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { executablePaths } from '../server/browser.ts';
import { readRedDiagnostics } from '../server/red-application-diagnostics.ts';

test('only fixed labels, bounded file structure and validation counts appear in red diagnostics; another position or site cannot be inspected',async()=>{
  const browser=await chromium.launch({executablePath:executablePaths()[0],headless:true});
  try {
    const page=await browser.newPage();
    await page.route('**/*',route=>route.fulfill({contentType:'text/html;charset=utf-8',body:`<main>
      <div class="uploader-person-PRIVATE_NAME"><span>简历附件</span><input type="file" accept=".pdf"><button onclick="window.closedByButton=true">重新上传</button><span>PRIVATE_RESUME.pdf</span></div>
      <section><h2>联系信息</h2><label title="PRIVATE_PHONE">私密联系方式</label><input type="text" value="PRIVATE_VALUE"><textarea>PRIVATE_COMMENT</textarea></section>
      <div><span>作品或其他附件</span><span>选填</span><input type="file" multiple></div>
      <div role="dialog"><p>确认投递</p><span aria-invalid="true">PRIVATE_ERROR</span></div><button>提交</button><p>已投递</p>
      <a href="https://example.com/?PRIVATE_URL">PRIVATE_LINK</a><div hidden>上传失败</div></main>`}));
    const target='https://job.xiaohongshu.com/campus/position/123/apply';await page.goto(target);
    const result=await readRedDiagnostics(page,'123');assert.ok(result);
    assert.deepEqual(result.files.map(x=>x.at),['before_contact','after_contact']);
    assert.equal(result.files[0].pdf,true);assert.equal(result.files[1].multiple,true);
    assert.equal(result.dialogs,1);assert.equal(result.validationErrors,1);
    assert.ok(result.labels.includes('已投递')&&result.labels.includes('联系信息'));
    assert.ok(!result.labels.includes('上传失败'));
    assert.ok(result.buttons.some(b=>b.labels.includes('重新上传')));
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|私密联系方式|example\.com|job\.xiaohongshu/u);
    assert.equal(await readRedDiagnostics(page,'124'),null);
    await page.goto(target.replace('job.xiaohongshu.com','example.com'));assert.equal(await readRedDiagnostics(page,'123'),null);
  } finally {await browser.close();}
});
