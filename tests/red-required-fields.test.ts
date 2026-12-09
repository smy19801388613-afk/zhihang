import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {chromium,type Browser} from 'playwright';
import {executablePaths} from '../server/browser.ts';
import {inspectRedRequiredFields,redRequiredEvidence} from '../server/red-required-fields.ts';
import {form} from './fixtures/red-application.ts';

let br:Browser;
before(async()=>{br=await chromium.launch({executablePath:executablePaths()[0],headless:true});});
after(async()=>{await br?.close();});
test('known form captions bind by for and aria-labelledby; visible Ant selections survive a hidden search input',async()=>{
  const page=await br.newPage();try{
    await page.setContent(form());
    await page.locator('label[title="出生年月"]').evaluate(label=>{
      const caption=document.createElement('span');caption.id='date-hint';caption.textContent='* 出生年月';
      document.getElementById('出生年月')!.setAttribute('aria-labelledby',caption.id);label.replaceWith(caption);
    });
    await page.locator('label[title="姓名"]').evaluate(label=>document.body.prepend(label));
    await page.locator('[id="到岗时间"]').evaluate(el=>{el.setAttribute('aria-hidden','true');el.style.width='0';});
    const result=await inspectRedRequiredFields(page);
    assert.deepEqual(result,{empty:[],unmapped:[],invalid:[]});assert.equal(redRequiredEvidence(result),'');
  }finally{await page.close();}
});
test('empty, invalid, absent and unsafe unknown fields stay distinct and leak no field values',async()=>{
  const page=await br.newPage();try{
    await page.setContent(form());
    await page.locator('input[type=tel]').evaluate(el=>(el as HTMLInputElement).value='');
    await page.locator('[id="每周出勤"]').evaluate(el=>{
      el.setAttribute('aria-hidden','true');
      const chosen=el.nextElementSibling!;chosen.className='ant-select-selection-placeholder';chosen.textContent='请选择每周出勤天数';
    });
    await page.locator('[id="毕业时间"]').evaluate(el=>el.remove());
    await page.locator('[id="邮箱"]').evaluate(el=>{el.setAttribute('type','email');(el as HTMLInputElement).value='PRIVATE-invalid';});
    const result=await inspectRedRequiredFields(page);
    assert.deepEqual(result.empty,['手机号','每周出勤']);assert.deepEqual(result.unmapped,['毕业时间']);assert.deepEqual(result.invalid,['邮箱']);
    const msg=redRequiredEvidence(result);assert.match(msg,/未能识别.*毕业时间/);assert.doesNotMatch(msg,/PRIVATE|合成/);
    await page.locator('input[type=tel]').evaluate(el=>(el as HTMLInputElement).value='+86');
    assert.ok((await inspectRedRequiredFields(page)).invalid.includes('手机号'));
    await page.locator('footer').evaluate(el=>el.insertAdjacentHTML('beforebegin','<input required aria-label="不可转发的字段名">'));
    const additional=await inspectRedRequiredFields(page);assert.ok(additional.invalid.includes('官网必填项'));assert.doesNotMatch(JSON.stringify(additional),/不可转发/);
  }finally{await page.close();}
});
