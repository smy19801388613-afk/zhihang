import type { Page, Request, Response } from 'playwright';

/** Accept raw PDFs or one complete MIME file part. A digest inside metadata or a
 * PDF appearing as a substring (e.g. in a different file) proves nothing. */
export function sameRedUpload(contentType:string,body:Buffer|null,pdf:Buffer) {
  if(!body||!pdf.length||body.length<pdf.length||body.length>pdf.length+128*1024)return false;
  if(body.equals(pdf))return true;
  const boundary=/^multipart\/form-data\s*;\s*boundary=(?:"([\w'()+,./:=?-]{1,70})"|([\w'()+,./:=?-]{1,70}))\s*$/iu.exec(contentType);
  if(!boundary)return false;
  const marker=Buffer.from('--'+(boundary[1]||boundary[2])),end=Buffer.from('\r\n--'+(boundary[1]||boundary[2]));
  let at=0,files=0,exact=false;
  for(let n=0;n<60;n++){
    if(!body.subarray(at,at+marker.length).equals(marker))return false;
    at+=marker.length;
    if(body.subarray(at,at+2).toString('ascii')==='--'){
      return files===1&&exact&&['','\r\n'].includes(body.subarray(at+2).toString('latin1'));
    }
    if(body.subarray(at,at+2).toString('ascii')!=='\r\n')return false;
    const headerEnd=body.indexOf('\r\n\r\n',at+2);if(headerEnd<0||headerEnd-at>8192)return false;
    const headers=body.subarray(at+2,headerEnd).toString('latin1').split('\r\n');
    const dispositions=headers.filter(h=>/^content-disposition:/iu.test(h));
    if(dispositions.length!==1||headers.some(h=>/^content-transfer-encoding:/iu.test(h)))return false;
    const disposition=/^content-disposition:\s*form-data\s*;\s*name="[^";\r\n]*"(?:\s*;\s*filename="([^"\r\n]+)")?$/iu.exec(dispositions[0]);
    if(!disposition)return false;
    const next=body.indexOf(end,headerEnd+4);if(next<0)return false;
    if(disposition[1]!==undefined){
      files++;exact=body.subarray(headerEnd+4,next).equals(pdf);
    }
    at=next+2;
  }
  return false;
}

export function acceptedRedUpload(status:number,headers:Record<string,string>,body:Buffer) {
  if(status<200||status>=300||status===202||body.length>65536)return false;
  if(!body.length)return status===204||!!headers.etag;
  if(!/\bjson\b/iu.test(headers['content-type']||''))return false;
  try {
    const obj=JSON.parse(body.toString('utf8'));
    if(!obj||Array.isArray(obj)||typeof obj!=='object')return false;
    let ok=false;
    for(const layer of [obj,obj.data,obj.result])if(layer&&typeof layer==='object'){
      for(const [k,v] of Object.entries(layer)){
        if(['code','errcode','errno','status_code','statusCode','errorCode','error_code'].includes(k)){if(![0,200,'0','200'].includes(v as number))return false;ok=true;}
        if(['ok','success','successful'].includes(k)){if(v!==true)return false;ok=true;}
        if(['error','errors','err_msg','errmsg'].includes(k)&&v!=null&&v!==false&&v!==0&&v!==''&&!(Array.isArray(v)&&!v.length))return false;
        if(k==='status'&&![0,200,'0','200','OK','ok','success','SUCCESS'].includes(v as string))return false;
        if(['status','message','msg'].includes(k)&&typeof v==='string'&&/error|fail|denied|invalid|失败|错误|拒绝|未成功|无权限/iu.test(v))return false;
      }
    }
    return ok;
  }catch{return false;}
}

/** Memory-only, scoped to the original main frame and one authorized file chooser gesture.
 * Never persist or log requests, destinations, response data, or document bytes. */
export function observeRedTransfer(page:Page,pdf:Buffer) {
  const href=page.url();
  let valid=true,proof=false,parsed=false,match:Request|undefined;
  const onNav=(f:ReturnType<Page['mainFrame']>)=>{if(f===page.mainFrame())stop();};
  const onRequest=(req:Request)=>{
    try {
      if(!valid||page.url()!==href||!['POST','PUT'].includes(req.method())||!req.url().startsWith('https://')||req.frame()!==page.mainFrame())return;
      const headers=req.headers(),type=(headers['content-type']||'').toLowerCase(),length=Number(headers['content-length']);
      if(!/^multipart\/form-data(?:;|$)|^application\/(?:pdf|octet-stream)(?:;|$)/u.test(type)&&length!==pdf.length)return;
      if(length>pdf.length+128*1024)return;
      // Once sealed, another file upload invalidates this interaction; no further body is read.
      if(parsed&&proof)return stop();
      const body=req.postDataBuffer();if(!sameRedUpload(type.startsWith('multipart/')?headers['content-type']:type,body,pdf))return;
      if(match||req.redirectedFrom()||req.isNavigationRequest())return stop();
      match=req;
    }catch{/* Requests without a main-page frame cannot supply proof. */}
  };
  const onFailed=(req:Request)=>{if(req===match)stop();};
  const onResponse=async(res:Response)=>{
    if(!valid||res.request()!==match)return;
    try{
      if(res.status()<200||res.status()>=300||res.fromServiceWorker()||await res.finished())return stop();
      const h=res.headers(),sizes=await res.request().sizes();
      if(sizes.responseBodySize>65536||Number(h['content-length'])>65536)return stop();
      const body=res.status()===204?Buffer.alloc(0):await res.body();
      if(!valid||page.url()!==href||!acceptedRedUpload(res.status(),h,body))return stop();
      proof=true;
    }catch{stop();}
  };
  function stop(){valid=false;page.off('request',onRequest);page.off('response',onResponse);page.off('requestfailed',onFailed);page.off('framenavigated',onNav);page.off('close',stop);clearTimeout(timer);}
  const timer=setTimeout(stop,120_000);timer.unref();
  page.on('request',onRequest);page.on('response',onResponse);page.on('requestfailed',onFailed);page.on('framenavigated',onNav);page.on('close',stop);
  return {stop,completeParse:()=>{if(valid&&match)parsed=true;},accepted:()=>valid&&proof&&parsed&&page.url()===href};
}
