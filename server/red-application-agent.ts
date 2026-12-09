import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Router } from 'express';
import { chromium, type Page } from 'playwright';
import { z } from 'zod';
import { executablePaths } from './browser.ts';
import {resolveRedGeneratedPdf} from './red-generated-resume.ts';
import {verifyRedAttachmentBytes} from './red-upload-options.ts';
import type {ResumeVersion} from '../shared/types.ts';
import { presentRedForm } from './red-application-navigation.ts';
import { bindRedPreviewConfirmation, recoverRedUploadSelection, snapshotRedPreview, discoverRedUploadOptions, uploadRedOption, RED_UPLOAD_LABELS, type RedUploadOption } from './red-upload-options.ts';
import { interpretRedReply, explainRedReply, redactRedReply, type RedChatContext, type RedChatTurn } from './red-clarification.ts';
import { discardRedTransfer } from './red-upload-options.ts';
import { chooseRedUpload } from './red-upload-decision.ts';
import { readRedDiagnostics } from './red-application-diagnostics.ts';
import { inspectRedReceipt } from './red-receipt-check.ts';
import { createJsonRequester } from './model-provider.ts';
import { observeRed, actRed, readRedDetailTitle, verifyRedTitle, cleanRedTitle } from './red-application-browser.ts';

const MAX_PDF_BYTES = 8 * 1024 * 1024;
const filename = z.string().min(5).max(180).regex(/^[^\\/<>:"|?*\x00-\x1f]+\.pdf$/iu);
const base64 = z.string().min(8).max(4 * Math.ceil(MAX_PDF_BYTES / 3));
const startBody = z.strictObject({url:z.string().max(1024), fileName:filename, pdfBase64:base64, confirmed:z.literal(true), expectedTitle:z.string().trim().min(1).max(200).optional()});
const generatedBody=z.strictObject({url:z.string().max(1024),resumeId:z.string().min(1).max(100),confirmed:z.literal(true),
  expectedTitle:z.string().trim().min(1).max(200).optional(),replacePausedId:z.uuid().optional()});
const resumeBody = z.strictObject({id:z.uuid(),fileName:filename.optional(),pdfBase64:base64.optional()});
type Start = z.infer<typeof startBody>;
type Resume = z.infer<typeof resumeBody>;
type Status = 'running'|'paused'|'submitted'|'uncertain'|'rejected'|'ended';
type Actor = '职航 Agent'|'职航浏览器'|'官网'|'用户';
type Log = {at:string; actor:Actor; action:string};
type Question = {id:string;prompt:string;options:{id:string;label:string}[];kind?:'conversation'};
const previewYes='confirmed-preview',previewNo='check-preview';
type Asked = {kind?:'upload'|'inspect'|'preview';previous?:RedUploadOption;token?:string;view:Question;page:Page;href:string;signature:string};
const rescanOption='rescan';
const otherUpload=(option:RedUploadOption)=>option.labels.some(label=>/作品|其他附件|其他材料|补充材料|证书|证件|照片|头像/u.test(label));
const describeUpload=(option:RedUploadOption,index:number)=> {
  const region=({before_contact:'联系信息之前',after_contact:'联系信息之后',no_contact_anchor:'未显示联系信息分区'})[option.region];
  return '第 '+(index+1)+' 个文件入口（'+[option.labels.join('、'),region,option.requirement==='required'?'必填':option.requirement==='optional'?'选填':''].filter(Boolean).join(' · ')+'）';
};
export interface RedApplicationView {
  existingApplication?:boolean;
  closedSource?:'user'|'official';
  id:string; positionId:string; url:string; expectedTitle?:string; fileName?:string;
  generatedResume?:{id:string;version:number;label:string};
  question?:Question; status:Status; message:string; events:Log[]; canContinue:boolean; canEnd:boolean; needsFile:boolean;
  conversation?:RedChatTurn[];
}
interface Saved {
  closedSource?:'user'|'official';
  id:string; positionId:string; url:string; expectedTitle?:string; digest:string;
  generatedResume?:{id:string;version:number;label:string};
  uploadStep?:'started'|'attached'|'accepted'; uploadOption?:RedUploadOption; requirePreview?:boolean;
  submitStarted:boolean; status:Status; events:Log[]; message:string;
  conversation?:RedChatTurn[]; lastTopic?:RedChatContext['lastTopic'];
}
type Pdf = {name:string; buffer:Buffer};
type State = Awaited<ReturnType<typeof observeRed>>['state'];
type Action = Parameters<typeof actRed>[2];
type Decision = Action | 'pause';
type Opened = {page:Page; latest:()=>Page; close:()=>Promise<void>;
  presentForm?:(expected:string,positionId:string)=>Promise<string>};
const labels:Record<Action,string> = {
  open_apply:'打开岗位申请表',upload_pdf:'上传授权的原始 PDF',
  keep_form:'保留官网已填信息，仅使用附件',submit:'提交该岗位申请'
};
const decisionSchema = z.strictObject({action:z.enum(['open_apply','upload_pdf','keep_form','submit','pause'])});
function problem(text:string, status=400):never { throw Object.assign(new Error(text),{status}); }
function target(raw:string) {
  let url:URL;
  try {url=new URL(raw);} catch {return problem('请填写小红书招聘官网岗位链接。');}
  const match=url.pathname.match(/^\/campus\/(?:intern\/)?position\/(\d{1,24})(?:\/apply)?\/?$/u);
  if(url.origin!=='https://job.xiaohongshu.com'||url.username||url.password||!match) return problem('请填写小红书招聘官网具体岗位的 HTTPS 链接。');
  return {positionId:match[1],url:url.origin+url.pathname.replace(/(?:\/apply)?\/?$/u,'')};
}
function pdfInput(name:string, encoded:string):Pdf {
  const bytes=Buffer.from(encoded,'base64');
  if(bytes.length>MAX_PDF_BYTES||bytes.toString('base64')!==encoded||bytes.subarray(0,5).toString()!=='%PDF-') problem('请选择 8 MiB 以内的原始 PDF。');
  return {name,buffer:bytes};
}
function digest(pdf:Pdf) {
  return createHash('sha256').update(pdf.name).update('\0').update(pdf.buffer).digest('hex');
}
async function openManaged(profile:string,url:string):Promise<Opened> {
  const paths=executablePaths();
  if(!paths.length) return problem('找不到职航可用的 Edge 或 Chrome。');
  const context=await chromium.launchPersistentContext(profile,{executablePath:paths[0],headless:false,acceptDownloads:false});
  try {
    const page=await context.newPage();
    let active=page;
    // Own only this task's tabs, including forms we opened and their login popups.
    const tracked=new Set<Page>();
    const track=(tab:Page,parent?:Page)=>{
      if(tracked.has(tab))return;
      tracked.add(tab);
      tab.on('popup',popup=>{track(popup,tab);if(active===tab)active=popup;});
      tab.on('close',()=>{
        tracked.delete(tab);
        if(active===tab)active=parent&&!parent.isClosed()?parent:([...tracked].reverse().find(p=>!p.isClosed())??tab);
      });
    };
    track(page);
    await page.goto(url,{waitUntil:'domcontentloaded',timeout:35000});
    return {page,latest:()=>active,close:()=>context.close(),
      presentForm:(expected,id)=>presentRedForm(active,tracked,expected,id,
        async()=>{const next=await context.newPage();track(next,active);return next;},next=>{active=next;})};
  } catch(error) {await context.close().catch(()=>{});throw error;}
}
async function pick(env:NodeJS.ProcessEnv, state:State, allowed:Decision[], completed:Action[]):Promise<Decision> {
  const request=createJsonRequester(env,'你是职航的投递 Agent，在用户已授权的单一岗位申请中选择并调用受限浏览器工具。',{maxOutputTokens:512});
  if(!request)throw new Error('missing_model');
  const result=await request('依据页面状态和已执行动作，从 allowed 选择下一步 action。用户已明确要求投递所选岗位和所选 PDF。详情进入申请，上传授权附件，解析弹窗保留已有资料，准备就绪时提交。若证据不足则 pause。只返回 {"action":"动作"}。',
    {state,allowed,completed},decisionSchema);
  if(!allowed.includes(result.action))throw new Error('invalid_action');
  return result.action;
}
function optionsFor(state:State,uploaded:boolean):Decision[] {
  const actions:Partial<Record<State,Action>> = {detail:'open_apply',need_upload:'upload_pdf',parse_prompt:'keep_form',ready:uploaded?'submit':'upload_pdf'};
  return actions[state]?[actions[state]!, 'pause']:['pause'];
}
const production = {verifyBytes:verifyRedAttachmentBytes,interpretReply:interpretRedReply,restore:recoverRedUploadSelection,previewSnapshot:snapshotRedPreview,bindPreview:bindRedPreviewConfirmation,discover:discoverRedUploadOptions,upload:uploadRedOption,chooseUpload:chooseRedUpload,open:openManaged,observe:observeRed,act:actRed,verify:verifyRedTitle,readTitle:readRedDetailTitle,choose:pick,wait:(ms:number)=>delay(ms)};
type Deps=typeof production;
type Settings={env:()=>NodeJS.ProcessEnv; dataDir:string; origins:string[];readState?:()=>{resumes:ReadonlyArray<ResumeVersion>}};
const uncertainMessage='已发起提交，官网结果尚未确认。请核对官网投递记录，职航已停止重复提交。';
export class RedApplicationAgent {
  private readonly db:DatabaseSync;
  private rec?:Saved;
  private pdf?:Pdf;
  private window?:Opened;
  private uploaded=false;
  private selectedId?:string;
  private transferPage?:Page;
  private question?:Asked;
  private answerChoice?:{question:Asked;optionId:string};
  private pendingReply?:Question;
  private chatPrompt?:{record:Saved;revision:number;view:Question};
  private questionFor(r:Saved) {
    if(r.status!=='paused'||r.submitStarted)return undefined;
    if(this.question)return this.question.view;
    // A general conversation is available even after restart, before the user reselects
    // the PDF. It carries no browser binding and must never block manual resume.
    if(this.chatPrompt?.record!==r||this.chatPrompt.revision!==r.events.length) {
      this.chatPrompt={record:r,revision:r.events.length,view:{id:randomUUID(),kind:'conversation',options:[],prompt:this.pdf
        ? '这笔投递已暂停。你可以问我停在哪一步，或告诉我在官网看到了什么。'
        : r.generatedResume?'本次生成的 PDF 未能恢复。你可以直接提问，也可以重新选择生成版简历。':'这笔投递已暂停。你可以直接回复我。若要继续用原简历，请重新选择原 PDF。'}};
    }
    return this.chatPrompt.view;
  }
  private clearQuestion() {this.question=undefined;this.answerChoice=undefined;}
  private ask(r:Saved,page:Page,opts:RedUploadOption[],reason?:string,inspect=false) {
    const usable=opts.map((opt,i)=>({id:opt.id,label:describeUpload(opt,i),other:otherUpload(opt)})).filter(opt=>!opt.other);
    const prompt=inspect
      ? (usable.length?'请指出官网当前的主简历附件栏。职航只核对已有附件，不会再次上传。':'请在官网展开已经上传的主简历栏，再让职航重新核对。不会再次上传。')
      : usable.length
      ? (reason?.includes('？') ? reason : (reason?reason+' ':'')+'官网上哪个上传栏用于这份申请的主简历？我会等你确认后再上传。')
      : (opts.length?'我目前只识别到作品或补充附件栏。':'当前页面还没有可用的 PDF 上传栏。')+'你能在官网展开主简历上传栏吗？展开后可以让我重新识别。';
    const view={id:randomUUID(),prompt,options:[...usable.map(({id,label})=>({id,label})),{id:rescanOption,label:'官网页面已调整，重新识别'}]};
    this.question={kind:inspect?'inspect':'upload',view,page,href:page.url(),signature:JSON.stringify(opts)};
    this.update(r,'paused',prompt,'职航 Agent');
  }
  private askPreview(r:Saved,page:Page,option:RedUploadOption,token:string|null,stale=false) {
    const verify=r.uploadStep==='accepted'||r.uploadStep==='attached';
    const prompt=token&&verify
      ? (stale?'官网上的附件已变化，请重新预览。':'')+'请在职航浏览器中预览主简历。当前显示的内容是《'+this.pdf!.name+'》吗？'
      : '职航没有重复上传。你能在官网展开本岗位主简历的已上传文件或预览入口吗？展开后请选择重新核对。';
    const opts=token&&verify?[{id:previewYes,label:'是，我已预览并确认是本次 PDF'},{id:previewNo,label:'不是或还不能确认，重新核对'}]:[{id:previewNo,label:'官网页面已调整，重新核对'}];
    this.question={kind:'preview',view:{id:randomUUID(),prompt,options:opts},page,href:page.url(),signature:'',previous:option,token:token||undefined};
    // The PDF name is for the transient local UI. Never persist it in logs or send it to the model.
    this.update(r,'paused',token&&verify?'需要你预览并核对本次主简历。':'需要在官网核对已上传的主简历。','职航 Agent');
  }
  answer(body:{id:string;questionId:string;optionId:string}) {
    const input=z.strictObject({id:z.uuid(),questionId:z.uuid(),optionId:z.string().min(1).max(150)}).parse(body);
    const r=this.rec,q=this.question;
    if(this.busy||this.shuttingDown||!q||!r||r.id!==input.id||r.submitStarted||r.status!=='paused'||!this.pdf||q.view.id!==input.questionId||!q.view.options.some(o=>o.id===input.optionId))return problem('当前问题已变化，请刷新后查看。',409);
    this.clearQuestion();
    if(input.optionId!==rescanOption&&input.optionId!==previewNo)this.answerChoice={question:q,optionId:input.optionId};
    if(input.optionId===previewNo&&q.token)r.requirePreview=true;
    this.update(r,'running',q.kind==='preview'?(input.optionId===previewYes?'用户已预览并确认本次 PDF，职航将复核当前附件。':'用户要求重新核对本次附件。'):input.optionId===rescanOption?'已要求重新识别官网附件入口。':'已指出本次申请的主简历位置，职航将重新核对。','用户');
    this.execute(r,false);return this.view()!;
  }
  async reply(body:{id:string;questionId:string;text:string}) {
    const input=z.strictObject({id:z.uuid(),questionId:z.uuid(),text:z.string().max(600).trim().min(1)}).parse(body);
    const r=this.rec,q=this.question,question=r&&this.questionFor(r);
    const current=()=>!this.shuttingDown&&!this.busy&&this.rec===r&&r?.status==='paused'&&!r.submitStarted&&this.questionFor(r)===question;
    if(!r||!question||r.id!==input.id||question.id!==input.questionId||!current()||this.pendingReply===question)
      return problem('当前问题已变化或正在回复，请稍后查看。',409);
    this.pendingReply=question;
    try {
      const text=redactRedReply(input.text,this.pdf?.name);
      const choices:RedUploadOption[]=q?.signature?JSON.parse(q.signature):[];
      const staticLabels=new Set<string>(RED_UPLOAD_LABELS);
      const context:RedChatContext={kind:q?q.kind||'upload':'conversation',needsOriginalPdf:!this.pdf&&!r.generatedResume,needsGeneratedPdf:!this.pdf&&!!r.generatedResume,handoff:r.uploadStep||'none',previewConfirmable:question.options.some(o=>o.id===previewYes),
        choices:choices.slice(0,100).map((opt,i)=>({number:i+1,labels:opt.labels.filter(l=>staticLabels.has(l)),selectable:question.options.some(o=>o.id===opt.id)})),
        lastTopic:r.lastTopic};
      const meaning=await this.deps.interpretReply(this.settings.env(),text,context);
      if(!current())return problem('当前问题已变化，请刷新后查看。',409);
      if(meaning.topic==='opened_preview'&&q?.kind==='preview'&&q.previous) {
        // Reading a fresh preview fingerprint may offer an explicit confirmation; it cannot bind the
        // file, resume the run, upload anything, or submit. Existing answers remain snapshot-bound.
        const w=this.window, page=q.page;
        const onOriginalForm=()=>!!w&&this.window===w&&w.latest()===page&&!page.isClosed()&&page.url()===q.href&&new URL(q.href).origin==='https://job.xiaohongshu.com'&&
          new RegExp('^/campus/(?:intern/)?position/'+r.positionId+'/apply/?$').test(new URL(q.href).pathname);
        const token=onOriginalForm()&&(!r.expectedTitle||await this.deps.verify(page,r.positionId,r.expectedTitle).catch(()=>false))
          ? await this.deps.previewSnapshot(page,r.positionId,q.previous).catch(()=>null) : null;
        if(!current())return problem('当前问题已变化，请刷新后查看。',409);
        const latest=onOriginalForm()?token:null;
        if((q.token||null)!==latest)this.askPreview(r,page,q.previous,latest,!!q.token);
        context.previewConfirmable=!!this.question?.view.options.some(o=>o.id===previewYes);
      }
      const reply=explainRedReply(meaning,context);
      r.conversation=[...(r.conversation||[]),{role:'user' as const,text},{role:'assistant' as const,text:reply}].slice(-16);
      r.lastTopic=meaning.topic;this.save(r);
      return this.view()!;
    } finally {if(this.pendingReply===question)this.pendingReply=undefined;}
  }
  private shuttingDown=false;
  private busy=false;
  private readonly profile:string;
  private readonly deps:Deps;

  constructor(private settings:Settings,overrides:Partial<Deps>={}) {
    this.deps={...production,...overrides};
    mkdirSync(settings.dataDir,{recursive:true});
    this.profile=join(settings.dataDir,'red-agent-browser');
    this.db=new DatabaseSync(join(settings.dataDir,'red-application.sqlite'));
    this.db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, pos TEXT NOT NULL, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS submit_guard(pos TEXT PRIMARY KEY)');
    this.db.exec(`PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS generated_pdfs(run_id TEXT PRIMARY KEY, name TEXT NOT NULL, pdf BLOB NOT NULL);
      DELETE FROM generated_pdfs WHERE NOT EXISTS(SELECT 1 FROM runs WHERE runs.id=generated_pdfs.run_id AND json_extract(data,'$.status') IN ('running','paused'))`);
    const row=this.db.prepare('SELECT data FROM runs ORDER BY rowid DESC LIMIT 1').get();
    if(!row)return;
    const r:Saved=JSON.parse(String(row.data));
    if(!r.uploadStep&&r.events.some(e=>e.actor==='职航浏览器'&&e.action==='已执行：'+labels.upload_pdf)) {
      r.uploadStep=r.events.some(e=>e.actor==='职航浏览器'&&e.action==='已执行：'+labels.keep_form)?'accepted':'attached';
      this.save(r);
    }
    this.rec=r;
    if(r.generatedResume&&!r.submitStarted&&(r.status==='running'||r.status==='paused'))this.pdf=this.savedGeneratedPdf(r);
    if(r.status==='running') this.update(r,r.submitStarted?'uncertain':'paused',r.submitStarted?uncertainMessage:r.generatedResume?'职航已重启，可继续使用本次已授权的生成版简历。':'职航已重启。请选择原 PDF 以恢复任务。','职航浏览器');
    if(r.generatedResume&&r.status==='paused'&&!this.pdf)this.update(r,'paused','本次授权的生成版 PDF 缺失或校验失败，请重新选择生成版本并授权。','职航浏览器');
  }
  private savedGeneratedPdf(r:Saved):Pdf|undefined {
    const row=this.db.prepare('SELECT name,pdf FROM generated_pdfs WHERE run_id=?').get(r.id);
    if(!row||typeof row.name!=='string'||!(row.pdf instanceof Uint8Array))return;
    const pdf={name:row.name,buffer:Buffer.from(row.pdf)};
    return digest(pdf)===r.digest?pdf:undefined;
  }
  private save(r:Saved) {
    this.db.prepare('INSERT INTO runs(id,pos,data) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(r.id,r.positionId,JSON.stringify(r));
  }
  private log(r:Saved, actor:Actor, action:string) {
    r.events.push({at:new Date().toISOString(),actor,action});
    this.save(r);
  }
  private update(r:Saved,status:Status,message:string,actor:Actor) {
    r.status=status;r.message=message;this.log(r,actor,message);
    if(r.generatedResume&&['submitted','ended','uncertain','rejected'].includes(status)){
      this.db.prepare('DELETE FROM generated_pdfs WHERE run_id=?').run(r.id);
      if(this.rec===r)this.pdf=undefined;
    }
  }
  private async pauseForTitle(r:Saved,page:Page) {
    const current=await this.deps.readTitle(page,r.positionId);
    const message=current && r.expectedTitle && cleanRedTitle(current)===cleanRedTitle(r.expectedTitle)
      ? '岗位名称已匹配，但官网页面正在变化，尚未核实同一岗位的投递状态。本次没有继续操作。'
      : current
      ? '官网当前岗位为「'+current+'」，与授权岗位「'+r.expectedTitle+'」不符。请在职航浏览器核对岗位。'
      : '尚未读到可核实的官网岗位名称。请在职航浏览器打开授权岗位后点击「继续」。';
    if(!this.shuttingDown)this.update(r,'paused',message,'职航浏览器');
  }
  view():RedApplicationView|null {
    const r=this.rec;
    if(!r)return null;
    return {id:r.id,positionId:r.positionId,url:r.url,expectedTitle:r.expectedTitle,fileName:this.pdf?.name,generatedResume:r.generatedResume,closedSource:r.closedSource,status:r.status,message:r.message,
      existingApplication:r.status==='submitted'&&!r.submitStarted,
      events:r.events.map(e=>({...e})),question:this.questionFor(r),canContinue:r.status==='paused'&&!this.question,canEnd:r.status==='paused',
      needsFile:r.status==='paused'&&!this.pdf&&!r.generatedResume,conversation:r.conversation?.map(turn=>({...turn}))};
  }
  async focus(id:string) {
    const r=this.rec;
    if(!r || r.id!==id || r.status!=='paused' || r.submitStarted || this.busy || this.pendingReply || this.shuttingDown)
      return problem('请在本次投递暂停时打开申请表。',409);
    this.busy=true;
    try {
      if(!this.window || this.window.latest().isClosed()) {
        await this.closeWindow();
        if(this.shuttingDown)return problem('职航正在关闭。',503);
        const opened=await this.deps.open(this.profile,r.url+'/apply');
        if(this.shuttingDown){await opened.close();return problem('职航正在关闭。',503);}
        this.window=opened;
        this.uploaded=!!r.uploadStep;this.selectedId=undefined;
      }
      const w=this.window;
      if(!w.presentForm)return problem('当前浏览器无法打开本次申请表。',409);
      const formNotice=await w.presentForm(r.url,r.positionId);
      return {...this.view()!,formNotice};
    } finally {this.busy=false;}
  }
  reportClosed(id:string, confirmedRejection=false) {
    const r=this.rec;
    if(!r||r.id!==id||r.status!=='uncertain'||this.busy||this.shuttingDown)
      return problem('只能在本次提交待核对时标记岗位状态。',409);
    if(confirmedRejection){
      if(!r.submitStarted)return problem('没有本岗位的提交动作可供核对。',409);
      r.closedSource='user';
      this.update(r,'rejected','已由人工核对本次提交后的官网提示，目标岗位已关闭，申请未被接受。不会重新提交。','用户');
      return this.view();
    }
    if(!r.closedSource){r.closedSource='user';this.log(r,'用户','反馈该岗位已经关闭。之前提交的结果单独核对，不再投递。');}
    return this.view();
  }
  async verifyReceipt(id:string) {
    const r=this.rec;
    if(!r||r.id!==id||r.status!=='uncertain'||!r.submitStarted||this.busy||this.shuttingDown)
      return problem('只能核对本次尚未确认的官网提交。',409);
    this.busy=true;
    try{
      if(!this.window||this.window.latest().isClosed()){
        await this.closeWindow();
        this.window=await this.deps.open(this.profile,r.url);
      }
      const result=await inspectRedReceipt(this.window.latest(),r.positionId,r.url,r.expectedTitle);
      if(this.rec!==r||this.shuttingDown)return problem('投递任务已变化，请刷新记录。',409);
      if('closed' in result && result.closed===true)r.closedSource='official';
      this.update(r,result.confirmed?'submitted':'uncertain',result.message,result.confirmed?'官网':'职航浏览器');
      return this.view();
    }finally{this.busy=false;}
  }
  async diagnostics() {
    const r=this.rec,w=this.window;
    if(!r||!w||this.busy||!['paused','uncertain'].includes(r.status)||w.latest().isClosed())return null;
    const page=w.latest(),href=page.url();
    const d=await readRedDiagnostics(page,r.positionId);
    if(!d || w!==this.window || w.latest()!==page || page.url()!==href || this.rec!==r || this.busy || !['paused','uncertain'].includes(r.status)) return null;
    // Show exactly the sanitized choices that prompted this question, without rediscovering or changing their bindings.
    return {...d, considered:this.question?.page===page && this.question.href===href && this.question.signature ? JSON.parse(this.question.signature) as RedUploadOption[] : undefined};
  }
  private checkGeneratedStart(positionId:string,replacing:string|undefined) {
    if(this.shuttingDown)return problem('职航正在关闭。',503);
    if(this.busy)return problem('当前投递任务正在运行，请稍后查看。',409);
    if(this.db.prepare('SELECT pos FROM submit_guard WHERE pos=?').get(positionId)
      ||this.db.prepare("SELECT id FROM runs WHERE pos=? AND (json_extract(data,'$.submitStarted')=1 OR json_extract(data,'$.status') IN ('submitted','uncertain')) LIMIT 1").get(positionId))
      return problem('该岗位已经提交或已有待核实的提交记录。请查看官网投递记录。',409);
    const old=this.rec;
    if(replacing) {
      if(!old||old.id!==replacing||old.positionId!==positionId||old.status!=='paused'||old.submitStarted)
        return problem('只能替换同一岗位尚未提交的暂停任务，请刷新投递记录。',409);
    } else if(old?.status==='paused'||old?.status==='running')return problem('请先明确替换或结束当前投递任务。',409);
  }
  async startGenerated(body:z.infer<typeof generatedBody>) {
    const input=generatedBody.parse(body),t=target(input.url),before=this.rec;
    this.checkGeneratedStart(t.positionId,input.replacePausedId);
    if(!this.settings.readState)return problem('当前工作区无法读取职航简历版本。',503);
    const generated=await resolveRedGeneratedPdf(this.settings.readState,t.url,input.resumeId);
    const pdf:Pdf={name:generated.name,buffer:generated.buffer};
    this.checkGeneratedStart(t.positionId,input.replacePausedId);
    if(this.rec!==before)return problem('投递任务在导出期间发生变化，请刷新后再选择。',409);
    const r:Saved={...t,id:randomUUID(),digest:digest(pdf),expectedTitle:input.expectedTitle,submitStarted:false,
      generatedResume:{id:generated.resumeId,version:generated.version,label:generated.label},
      status:'running',message:'正在打开职航浏览器。',events:[]};
    // Keep the old run intact until the approved export and the replacement run are both durable.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.checkGeneratedStart(t.positionId,input.replacePausedId);
      if(input.replacePausedId&&before)this.update(structuredClone(before),'ended','用户已授权改用生成的简历，本次旧任务已结束。','用户');
      this.db.prepare('INSERT INTO generated_pdfs(run_id,name,pdf) VALUES(?,?,?)').run(r.id,pdf.name,pdf.buffer);
      this.log(r,'用户','已授权向此岗位投递职航生成的简历 V'+generated.version);
      this.db.exec('COMMIT');
    } catch(error){this.db.exec('ROLLBACK');throw error;}
    this.rec=r;this.pdf=pdf;this.uploaded=false;this.selectedId=undefined;this.clearQuestion();
    this.execute(r,true);
    return this.view()!;
  }
  start(body:Start) {
    if(this.shuttingDown) return problem('职航正在关闭。',503);
    const input=startBody.parse(body);
    if(this.busy||this.rec?.status==='paused'||this.rec?.status==='running') problem('请先完成或结束当前投递任务。',409);
    const t=target(input.url),pdf=pdfInput(input.fileName,input.pdfBase64);
    if(this.db.prepare('SELECT pos FROM submit_guard WHERE pos=?').get(t.positionId)) problem('该岗位已经提交或已有待核实的提交记录。请查看官网投递记录。',409);
    const r:Saved={...t,id:randomUUID(),digest:digest(pdf),expectedTitle:input.expectedTitle,status:'running',message:'正在打开职航浏览器。',events:[],submitStarted:false};
    this.log(r,'用户','已授权向此岗位投递所选 PDF');this.rec=r;this.pdf=pdf;this.uploaded=false;this.selectedId=undefined;this.clearQuestion();
    this.execute(r,true);
    return this.view()!;
  }
  resume(body:Resume) {
    if(this.shuttingDown) return problem('职航正在关闭。',503);
    const input=resumeBody.parse(body),r=this.rec;
    if(this.busy||this.question||!r||r.id!==input.id||r.status!=='paused'||r.submitStarted) return problem('当前任务不能继续，请查看最新状态。',409);
    if(r.generatedResume){
      if(input.fileName!==undefined||input.pdfBase64!==undefined)return problem('此任务已绑定职航生成版本，无法用本地附件替换。',409);
      this.pdf=this.savedGeneratedPdf(r);
      if(!this.pdf)return problem('本次授权的生成版 PDF 缺失或校验失败，请重新选择生成版本并授权。',409);
    }else if(input.fileName||input.pdfBase64||!this.pdf) {
      if(!input.fileName||!input.pdfBase64) return problem('请选择最初授权的 PDF 继续任务。');
      const file=pdfInput(input.fileName,input.pdfBase64);
      if(digest(file)!==r.digest) return problem('所选文件与原授权 PDF 不一致。',409);
      this.pdf=file;
    }
    this.update(r,'running','继续检查职航浏览器中的申请。','用户');
    this.execute(r,false);
    return this.view()!;
  }
  async end(id:string) {
    const r=this.rec;
    if(this.busy||id!==r?.id||r.status!=='paused')return problem('请在任务暂停时结束。',409);
    this.busy=true;
    try {
      this.clearQuestion();this.update(r,'ended','用户已结束本次投递任务。','用户');
      this.pdf=undefined;await this.closeWindow();
      return this.view()!;
    } finally {this.busy=false;}
  }
  private async closeWindow() {
    const w=this.window;this.window=undefined;
    await w?.close().catch(()=>{});
  }
  private execute(r:Saved,fresh:boolean) {
    this.busy=true;
    void this.run(r,fresh).catch(()=>{
      if(!this.shuttingDown) this.update(r,r.submitStarted?'uncertain':'paused',r.submitStarted?uncertainMessage:'职航浏览器未能完成当前操作，请检查窗口后继续。','职航浏览器');
    }).finally(()=>{
      if(this.transferPage){discardRedTransfer(this.transferPage);this.transferPage=undefined;}
      this.busy=false;
    });
  }
  private async scan(w:Opened,r:Saved,file:Pdf, after?:Action) {
    // Older paused runs can have only a URL and an authorized resume id.
    // Recover the title from that exact saved posting, never from a PDF label.
    if(!r.expectedTitle && r.generatedResume){
      const version=this.settings.readState?.().resumes.find(v=>v.id===r.generatedResume!.id);
      const jobs=version ? [...(version.scope?.targetJobs??[]),version.job] : [];
      const titles=new Set(jobs.filter(job=>{try{return target(job.url).positionId===r.positionId;}catch{return false;}})
        .map(job=>job.title.trim()).filter(Boolean));
      if(titles.size===1){r.expectedTitle=[...titles][0];this.save(r);}
    }
    const limit=after==='submit'?16:9;
    const scan=()=>this.deps.observe(w.latest(),r.positionId,file.name,{agentMode:true,candidateId:this.selectedId,expectedTitle:r.expectedTitle});
    let step=await scan();
    // The detail shell can briefly show the apply button before the signed-in
    // account's application state arrives. Observe it once more before choosing.
    if(step.state==='detail'&&!after){await this.deps.wait(450);if(!this.shuttingDown)step=await scan();}
    for(let n=0;n<limit&&!this.shuttingDown;n++) {
      const loading=step.state==='unknown'||(step.state==='need_user'&&step.evidence.includes('未显示可用的投递入口'));
      const settling=loading||(after==='submit'&&step.state!=='submitted')||(after==='open_apply'&&step.state==='detail')||(after==='upload_pdf'&&(step.state==='need_upload'||step.state==='need_user'&&step.evidence.includes('尚未在所选上传区域显示')))||(after==='keep_form'&&step.state==='parse_prompt');
      if(!settling||step.state==='rejected_closed'||step.state==='already_applied')break;
      await this.deps.wait(450);
      step=await scan();
    }
    return step;
  }
  private async run(r:Saved,fresh:boolean) {
    const file=this.pdf!;
    if(fresh||!this.window||this.window.latest().isClosed()) {
      await this.closeWindow();if(this.shuttingDown)return;
      const opened=await this.deps.open(this.profile,r.uploadStep?r.url+'/apply':r.url);
      if(this.shuttingDown){await opened.close();return;}
      this.window=opened;this.uploaded=!!r.uploadStep;this.selectedId=undefined;
      this.log(r,'职航浏览器','已打开本岗位的职航专用浏览器');
    }
    const w=this.window!;
    const human=this.answerChoice;this.answerChoice=undefined;
    const actions:Action[]=[];
    let last:Action|undefined;let rebound=false;let titleRetries=0;
    for(let i=0;i<8&&!this.shuttingDown;i++) {
      const obs=await this.scan(w,r,file,last);
      if(this.shuttingDown)return;
      if(obs.state==='submitted'||obs.state==='already_applied'&&!r.submitStarted) {
        // already_applied is bound to origin, URL, visible title and compound
        // CTA within the same detail card in one DOM read. A later title-only
        // read can observe a different render and cannot strengthen that proof.
        if(obs.state!=='already_applied'&&!r.submitStarted&&r.expectedTitle&&!await this.deps.verify(w.latest(),r.positionId,r.expectedTitle)) {
          if(titleRetries++<2){await this.deps.wait(400);continue;}
          await this.pauseForTitle(r,w.latest());return;
        }
        // A visible existing application also blocks attempts to re-apply.
        this.db.prepare('INSERT OR IGNORE INTO submit_guard(pos) VALUES(?)').run(r.positionId);
        this.update(r,'submitted',r.submitStarted?'官网已显示该岗位的投递成功记录。':'官网显示该岗位已有投递，本次未重新提交。官网未说明此前使用的简历版本。','官网');
        this.pdf=undefined;return;
      }
      if(r.submitStarted&&obs.state==='rejected_closed'&&r.expectedTitle){
        r.closedSource='official';
        this.update(r,'rejected','官网明确拒绝了本次提交：职位「'+r.expectedTitle+'」已关闭，暂无法投递。不会重新提交。','官网');
        this.pdf=undefined;return;
      }
      if(r.submitStarted){this.update(r,'uncertain',uncertainMessage,'职航浏览器');return;}
      if(r.uploadStep && (obs.state==='need_upload' || obs.state==='need_user'&&obs.evidence.includes('所选上传区域') || obs.state==='ready'&&r.requirePreview)) {
        const page=w.latest(),href=page.url(),u=new URL(href);
        if(u.origin!=='https://job.xiaohongshu.com'||u.username||u.password||!new RegExp('^/campus/(?:intern/)?position/'+r.positionId+'/apply/?$').test(u.pathname)||
          r.expectedTitle&&!await this.deps.verify(page,r.positionId,r.expectedTitle)){
          this.update(r,'paused','请在职航浏览器打开原岗位申请表，再核对已有主简历。','职航浏览器');return;
        }
        const opts=await this.deps.discover(page,r.positionId);
        if(this.shuttingDown)return;
        const h=human?.question;
        let chosen=r.uploadOption;
        if(h?.kind==='inspect'&&!rebound){
          if(h.page!==page||h.href!==href||h.signature!==JSON.stringify(opts)){this.ask(r,page,opts,'官网控件已变化。',true);return;}
          chosen=opts.find(o=>o.id===human!.optionId&&!otherUpload(o));
        }
        if(!chosen) {
          const result=await this.deps.chooseUpload(this.settings.env(),opts).catch(()=>({action:'ask_user'} as const));
          if(this.shuttingDown)return;
          chosen=result.action==='select'?opts.find(o=>o.id===result.candidateId&&!otherUpload(o)):undefined;
          if(!chosen){this.ask(r,page,opts,undefined,true);return;}
        }
        // Older tasks may lack a recorded control. Only a current, reviewed candidate
        // can establish a replacement; recovering the attachment never writes to the site.
        r.uploadOption=chosen;this.save(r);
        if(!rebound&&r.generatedResume){
          const id=await this.deps.verifyBytes(page,r.positionId,chosen,file).catch(()=>null);
          if(this.shuttingDown)return;
          if(id&&w.latest()===page&&page.url()===href){
            this.selectedId=id;this.uploaded=true;rebound=true;r.requirePreview=false;
            if(r.uploadStep==='started')r.uploadStep='attached';
            this.log(r,'职航浏览器','已在本机比对官网主简历与授权生成版，两个 PDF 的完整内容一致。');continue;
          }
        }else if(!rebound&&!r.requirePreview&&r.uploadStep!=='started'){
          const exact=await this.deps.restore(page,r.positionId,file.name,chosen);
          if(this.shuttingDown)return;
          if(exact){this.selectedId=exact;rebound=true;continue;}
        }
        const token=await this.deps.previewSnapshot(page,r.positionId,chosen);
        if(this.shuttingDown)return;
        if(h?.kind==='preview'&&human!.optionId===previewYes&&!rebound&&token&&token===h.token&&page===h.page&&href===h.href&&JSON.stringify(chosen)===JSON.stringify(h.previous)
            &&(r.uploadStep==='accepted'||r.uploadStep==='attached')){
          const id=await this.deps.bindPreview(page,r.positionId,file.name,chosen,token);
          if(this.shuttingDown)return;
          if(id){this.selectedId=id;rebound=true;r.requirePreview=false;this.log(r,'职航浏览器','已将本人预览确认绑定到本岗位当前主简历。');continue;}
        }
        this.askPreview(r,page,chosen,token,!!h&&h.kind==='preview'&&h.token!==token);return;
      }
      if(['need_login','need_user','unknown'].includes(obs.state)) {
        const fallback=obs.state==='need_user'?'请在职航浏览器补齐官网要求的信息，然后继续。':'未能确认当前网页状态，请检查职航浏览器后继续。';
        const message=obs.state==='need_login'?'请在职航浏览器完成小红书登录或验证，再回到工作台点击「继续」。':obs.evidence||fallback;
        this.update(r,'paused',message,'职航浏览器');return;
      }
      if(r.expectedTitle&&!await this.deps.verify(w.latest(),r.positionId,r.expectedTitle)) {
        if(titleRetries++<2){await this.deps.wait(400);continue;}
        await this.pauseForTitle(r,w.latest());return;
      }
      if(this.shuttingDown)return;
      const page=w.latest(),href=page.url();
      if(obs.state==='parse_prompt'&&r.uploadStep){r.uploadStep='accepted';this.save(r);}
      const allowed=optionsFor(obs.state,this.uploaded);
      let choice:Decision,chosenUpload:RedUploadOption|undefined,source:'user'|'agent'='agent',uploadWhy='';
      let snapshot='';
      if(allowed.includes('upload_pdf')) {
        if(this.uploaded){this.update(r,'paused','已上传本次 PDF，但未能从主简历区核对附件。请在官网检查上传状态，再点击「继续」。','职航浏览器');return;}
        const opts=await this.deps.discover(page,r.positionId);
        snapshot=JSON.stringify(opts);
        if(this.shuttingDown)return;
        if(human&&actions.length===0){
          if(human.question.page!==page||human.question.href!==href||human.question.signature!==snapshot){this.ask(r,page,opts,'原问题对应的官网控件已变化。');return;}
          chosenUpload=opts.find(o=>o.id===human.optionId&&!otherUpload(o));
          source='user';uploadWhy='用户指定为主简历';
        }else {
          const result=await this.deps.chooseUpload(this.settings.env(),opts).catch(()=>({action:'ask_user' as const,reason:'model_unavailable',question:'模型暂时无法判断主简历入口。'}));
          if(this.shuttingDown)return;
          if(result.action==='ask_user'){this.ask(r,page,opts,opts.length?result.question:undefined);return;}
          if(result.action==='select'){
            chosenUpload=opts.find(o=>o.id===result.candidateId&&!otherUpload(o));
            uploadWhy=result.reason==='resume_label'?'控件标注简历':'主简历分区信息与用途一致';
          }
        }
        if(!chosenUpload){this.ask(r,page,opts);return;}
        choice='upload_pdf';
      }else try {choice=await this.deps.choose(this.settings.env(),obs.state,allowed,actions);}
      catch {if(!this.shuttingDown)this.update(r,'paused','接入的模型未能给出可执行决策，请检查模型连接后继续。','职航 Agent');return;}
      if(this.shuttingDown)return;
      if(!allowed.includes(choice)||choice==='pause'){
        const advice=obs.state==='detail'?'请核对官网是否仍可投递该职位，再点击「继续」。':obs.state==='parse_prompt'?'请在官网选择仅上传附件、保留原有资料，再点击「继续」。':obs.state==='ready'?'请核对官网表单、附件和声明后点击「继续」，无需手动提交。':'请查看当前官网申请状态后点击「继续」。';
        this.update(r,'paused','接入模型未确定下一步。'+advice,'职航 Agent');return;
      }
      if(actions.includes(choice)) {
        this.update(r,'paused','页面仍停留在上一步，请检查官网提示后继续。','职航浏览器');return;
      }
      const actionLabel=choice==='upload_pdf'&&r.generatedResume?'上传职航生成的简历 V'+r.generatedResume.version:labels[choice];
      const label=actionLabel+(chosenUpload?'（'+uploadWhy+'）':'');
      this.log(r,source==='user'?'用户':'职航 Agent','已选择：'+label);
      if(r.expectedTitle&&!await this.deps.verify(w.latest(),r.positionId,r.expectedTitle)) {
        if(titleRetries++<2){await this.deps.wait(400);continue;}
        await this.pauseForTitle(r,w.latest());return;
      }
      if(w.latest()!==page||page.url()!==href||(await this.deps.observe(page,r.positionId,file.name,{agentMode:true,candidateId:this.selectedId,expectedTitle:r.expectedTitle})).state!==obs.state) {
        this.update(r,'paused','决策期间官网状态或岗位发生变化，请核对窗口后继续。','职航浏览器');return;
      }
      if(this.shuttingDown)return;
      if(choice==='submit') {
        if(r.generatedResume&&(!this.uploaded||!this.selectedId||!['attached','accepted'].includes(r.uploadStep||''))){
          this.update(r,'paused','尚未核实本次生成版已上传到主简历栏。','职航浏览器');return;
        }
        // Durably reserve the click before invoking the browser. A timeout/crash cannot release this reservation.
        this.db.exec('BEGIN IMMEDIATE');
        try {
          this.db.prepare('INSERT INTO submit_guard(pos) VALUES(?)').run(r.positionId);
          r.submitStarted=true;this.log(r,'职航浏览器','已开始执行最终提交');this.db.exec('COMMIT');
        } catch(error) {this.db.exec('ROLLBACK');r.submitStarted=true;throw error;}
      }
      if(chosenUpload){
        const fresh=await this.deps.discover(page,r.positionId);
        if(this.shuttingDown)return;
        if(JSON.stringify(fresh)!==snapshot){this.ask(r,page,fresh,'官网控件已变化。');return;}
        // Reserve the side effect before giving bytes to the employer. After any crash,
        // resume in read-only verification mode and never repeat an uncertain transfer.
        r.uploadStep='started';r.uploadOption=chosenUpload;this.uploaded=true;this.save(r);
        if(r.generatedResume)this.transferPage=page;
        await this.deps.upload(page,r.positionId,chosenUpload.id,file,!!r.generatedResume);
        r.uploadStep='attached';this.save(r);
        this.selectedId=chosenUpload.id;
      }else await this.deps.act(page,r.positionId,choice,file,{agentMode:true,candidateId:this.selectedId,...(choice==='submit'&&r.expectedTitle?{expectedTitle:r.expectedTitle}:{})});
      if(this.shuttingDown)return;
      if(choice==='upload_pdf')this.uploaded=true;
      last=choice;actions.push(choice);
      this.log(r,'职航浏览器','已执行：'+actionLabel);
    }
    if(!this.shuttingDown)this.update(r,r.submitStarted?'uncertain':'paused',r.submitStarted?uncertainMessage:'请核对当前申请页后继续。','职航浏览器');
  }
  async shutdown() {
    if(this.shuttingDown)return;
    this.shuttingDown=true;
    if(this.rec?.status==='running')this.update(this.rec,this.rec.submitStarted?'uncertain':'paused',this.rec.submitStarted?uncertainMessage:this.rec.generatedResume?'服务已关闭，重启后可继续使用本次授权的生成版简历。':'服务已关闭，重新选择授权 PDF 后可继续。','职航浏览器');
    await this.closeWindow();this.pdf=undefined;this.db.close();
  }
}
export function redApplicationRouter(settings:Settings) {
  const agent=new RedApplicationAgent(settings), router=Router();
  router.get('/',(_req,res)=>res.json(agent.view()));
  router.get('/diagnostics',async(_req,res)=>res.json(await agent.diagnostics()));
  router.use((req,_res,next)=>{
    if(!settings.origins.includes(req.get('origin')||'')||!req.is('application/json'))return next(Object.assign(new Error('请从本机工作台操作。'),{status:403}));
    next();
  });
  router.post('/start',(req,res)=>res.json(agent.start(req.body)));
  router.post('/start-generated',async(req,res)=>res.json(await agent.startGenerated(req.body)));
  router.post('/continue',(req,res)=>res.json(agent.resume(req.body)));
  router.post('/answer',(req,res)=>res.json(agent.answer(req.body)));
  router.post('/reply',async(req,res)=>res.json(await agent.reply(req.body)));
  router.post('/focus',async(req,res)=>{const {id}=z.strictObject({id:z.uuid()}).parse(req.body);res.json(await agent.focus(id));});
  router.post('/end',async(req,res)=>{const {id}=z.strictObject({id:z.uuid()}).parse(req.body);res.json(await agent.end(id));});
  router.post('/verify',async(req,res)=>{const {id}=z.strictObject({id:z.uuid()}).parse(req.body);res.json(await agent.verifyReceipt(id));});
  router.post('/report-closed',(req,res)=>{const {id,confirmedRejection}=z.strictObject({id:z.uuid(),confirmedRejection:z.literal(true).optional()}).parse(req.body);res.json(agent.reportClosed(id,confirmedRejection));});
  return Object.assign(router,{shutdown:()=>agent.shutdown()});
}

