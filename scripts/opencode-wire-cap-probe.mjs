/**
 * Opt-in wire contract for the pinned OpenCode server binary (not live AI).
 * Uses only a synthetic credential and a custom loopback model; never reads
 * service credentials, world state, the production OpenCode DB, or discovery.
 * Usage: SKALD_OPENCODE_PROBE_BIN=/absolute/opencode node scripts/opencode-wire-cap-probe.mjs
 */
import {createServer} from 'node:net';
import {createServer as httpServer} from 'node:http';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {execFileSync,spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {OpenCode} from '@opencode/client';
const bin=process.env.SKALD_OPENCODE_PROBE_BIN;
if (!bin?.startsWith('/')) throw Error('Set SKALD_OPENCODE_PROBE_BIN to the verified standalone OpenCode binary');
if(execFileSync(bin,['--version'],{encoding:'utf8'}).trim()!=='opencode v2.4.5') process.exit(2);
const work=mkdtempSync('/tmp/skald-opencode-cap-proof-');
const config=join(work,'config');
const plugin=join(work,'guard');
const guardLog=join(work,'guard-events.jsonl');
for(const part of ['home','workdir','config','data','state','cache','tmp','guard']) mkdirSync(join(work,part),{mode:0o700});
const models=['bound-ok','bound-missing','bound-oversize','bound-retry'];
const requests=[];
const phaseCalls=[];
const upstream=httpServer(async(req,res)=>{
 if(req.method!=='POST'||req.url!=='/v1/chat/completions'){res.writeHead(404).end();return;}
 let raw='';
 for await(const chunk of req){raw+=chunk;if(raw.length>16000){res.writeHead(413).end();return;}}
 let data;
 try{data=JSON.parse(raw);}catch{res.writeHead(400).end();return;}
 const limit={max_tokens:data.max_tokens??null,max_completion_tokens:data.max_completion_tokens??null};
 requests.push({model:data.model, ...limit});
 if(data.model==='bound-retry'&&requests.filter(row=>row.model==='bound-retry').length===1){
  res.writeHead(503,{'Content-Type':'application/json','Retry-After':'0'}).end(JSON.stringify({error:{message:'fixture retryable failure',type:'server_error'}}));return;
 }
 const header={id:'chatcmpl-skald-test',object:'chat.completion.chunk',created:1690000000,model:data.model};
 const sse=[
  {...header,choices:[{index:0,delta:{role:'assistant',content:'SKALD_BOUNDED'},finish_reason:null}]},
  {...header,choices:[{index:0,delta:{},finish_reason:'stop'}]},
  {...header,choices:[],usage:{prompt_tokens:2,completion_tokens:3,total_tokens:5}},
 ];
 res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
 for(const payload of sse)res.write('data: '+JSON.stringify(payload)+'\n\n');
 res.end('data: [DONE]\n\n');
});
const listen=async(s)=>await new Promise((ok,fail)=>{s.once('error',fail);s.listen(0,'127.0.0.1',()=>ok(s.address().port));});
const upstreamPort=await listen(upstream);
const chooser=createServer();const port=await listen(chooser);await new Promise(r=>chooser.close(r));
const baseURL='http://127.0.0.1:'+upstreamPort+'/v1';
const pluginCode=`
import {appendFileSync} from "node:fs";
export default {
  id: "skald.budget-proof",
  async setup(ctx) {
    const sent=new Set();
    const record=(id,outcome)=>appendFileSync(${JSON.stringify(guardLog)}, JSON.stringify({id,outcome})+"\\n",{mode:0o600});
    await ctx.session.hook("generate", event => {
      if(event.model.id === "bound-ok" || event.model.id === "bound-retry")event.options.maxTokens=512;
      if(event.model.id === "bound-oversize")event.options.maxTokens=513;
    }, {providerID:"skald-bounded-mock"});
    await ctx.session.hook("http.request", async event => {
      const deny=()=>{event.response=new Response(JSON.stringify({error:{message:"Skald fixture output cap not enforced",type:"invalid_request_error"}}),{status:400,headers:{"content-type":"application/json"}});};
      if(event.model.providerID!=="skald-bounded-mock"||event.kind!=="generate"||event.request.url!==${JSON.stringify(baseURL+'/chat/completions')}) {deny();return;}
      try{
        if(sent.has(event.sessionID)){
          record(event.model.id,"retry_blocked");deny();return;
        }
        const body=await event.request.clone().json();
        const fields=["max_tokens","max_completion_tokens"].filter(name=>Object.hasOwn(body,name));
        if(body.model!==event.model.id||fields.length!==1||body[fields[0]]!==512){record(event.model.id,"cap_blocked");deny();return;}
        sent.add(event.sessionID);record(event.model.id,"forward");
      }catch{deny();}
    });
  }
};
`;
writeFileSync(join(plugin,'server.js'),pluginCode,{mode:0o600,flag:'wx'});
const providers={"skald-bounded-mock":{
 name:"Skald cap fixture only",env:["SKALD_CAP_TEST_CREDENTIAL"],package:"@opencode/ai/providers/openai-compatible",
 settings:{baseURL},models:Object.fromEntries(models.map(id=>[id,{name:id,limit:{context:32768,output:512}}])),
}};
const perms=[{action:'*',resource:'*',effect:'deny'}];
const doc={
 model:'skald-bounded-mock/bound-ok',providers,plugins:[plugin],
 agents:{skald_fixt:{mode:'primary',permissions:perms}},permissions:perms,automations:false,
 policies:[{action:'provider.use',resource:'*',effect:'deny'},{action:'provider.use',resource:'skald-bounded-mock',effect:'allow'}],
};
const configPath=join(config,'opencode.json');
writeFileSync(configPath,JSON.stringify(doc),{mode:0o600,flag:'wx'});
const pw=randomBytes(32).toString('base64url');
const child=spawn(bin,['serve','--hostname','127.0.0.1','--port',String(port)],{
 cwd:join(work,'workdir'),stdio:'ignore',env:{
 PATH:'/usr/bin:/bin',HOME:join(work,'home'),XDG_CONFIG_HOME:config,XDG_DATA_HOME:join(work,'data'),
 XDG_STATE_HOME:join(work,'state'),XDG_CACHE_HOME:join(work,'cache'),TMPDIR:join(work,'tmp'),
 OPENCODE_CONFIG:configPath,OPENCODE_SERVER_PASSWORD:pw,SKALD_CAP_TEST_CREDENTIAL:'skald-invented-fixture-no-real-key',
 }});
const local='http://127.0.0.1:'+port, headers={Authorization:'Basic '+Buffer.from('opencode:'+pw).toString('base64')};
const op=OpenCode.make({baseUrl:local,headers,fetch:async(a,b)=>{
 const url=new URL(typeof a==='string'?a:a instanceof URL?a.href:a.url);
 if(url.origin!==local)throw Error('non-loopback');
 const r=await fetch(a,b);
 if(url.pathname!=='/api/info')phaseCalls.push({phase:url.pathname.replace(/ses_[a-f0-9]+/g,'session'),http:r.status});
 return r;
}});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let stage='starting';
try{
 let info;
 for(let i=0;i<35;i++){try{info=await op.server.info({signal:AbortSignal.timeout(600)});break;}catch{if(child.exitCode!==null)break;await delay(200);}}
 if(info?.version!=='2.4.5')throw Error('boot');
 stage='catalogue';
 let catalog;
 for(let i=0;i<20;i++){try{catalog=await op.model.list({types:['chat']},{signal:AbortSignal.timeout(1200)});if(models.every(id=>catalog.data.some(m=>m.providerID==='skald-bounded-mock'&&m.modelID===id)))break;}catch{}await delay(225);}
 if(!models.every(id=>catalog?.data?.some(m=>m.providerID==='skald-bounded-mock'&&m.modelID===id)))throw Error('catalog');
 stage='plugin';
 const pluginsRes=await fetch(local+'/api/plugin',{headers,signal:AbortSignal.timeout(2500)});
 const source=pluginsRes.ok?await pluginsRes.json():{};
 const summary=Array.isArray(source)?source:Array.isArray(source.data)?source.data:[];
 const pluginRow=summary.find(x=>x.id==='skald.budget-proof'||x.pluginID==='skald.budget-proof'||x.info?.id==='skald.budget-proof');
 console.log(JSON.stringify({check:'mock_plugin',http:pluginsRes.status,row:!!pluginRow,keys:pluginRow?Object.keys(pluginRow):null,status:pluginRow?.state?.status??null}));
 if(pluginRow?.state?.status!=='active')throw Error('fixture plugin is not active');
 stage='runs';
 const results=[];
 for(const model of models){
  const sessionID='ses_'+randomBytes(16).toString('hex');
  let session;
  let outcome;
  const before=requests.length;
  try {
   session=await op.session.create({id:sessionID,title:'Skald synthetic cap probe',model:{providerID:'skald-bounded-mock',id:model},agent:'skald_fixt',location:{directory:join(work,'workdir')},permissions:perms},{signal:AbortSignal.timeout(5000)});
   if(session.id!==sessionID)throw Error('session id');
   const res=await op.session.generate({sessionID,prompt:'Return the synthetic marker only'},{signal:AbortSignal.timeout(12000)});
   outcome={ok:res.text.trim()==='SKALD_BOUNDED',generationReturn:true};
  }catch(e){outcome={ok:false,generationReturn:false,kind:e?.name??'Error'};}
  finally{if(session)await op.session.remove({sessionID},{signal:AbortSignal.timeout(2000)}).catch(()=>{});}
  results.push({model,...outcome,calls:requests.slice(before)});
 }
 const events=readFileSync(guardLog,'utf8').trim().split('\n').map(l=>JSON.parse(l));
 const singleCallWithinCap=row=>row?.calls.length===1&&([row.calls[0].max_tokens,row.calls[0].max_completion_tokens].filter(x=>x!==null).join(',')==='512');
 const success=results[0]?.ok&&singleCallWithinCap(results[0])&&results.slice(1,3).every(row=>!row.generationReturn&&!row.calls.length&&events.some(e=>e.id===row.model&&e.outcome==='cap_blocked'))&&!results[3]?.generationReturn&&singleCallWithinCap(results[3])&&events.some(e=>e.id==='bound-retry'&&e.outcome==='retry_blocked');
 console.log(JSON.stringify({check:'synthetic_wire_proof',work,version:info.version,pass:!!success,results,events,phaseCalls}));
 if(!success)process.exitCode=1;
}catch(e){console.log(JSON.stringify({check:'synthetic_wire_proof',work,stage,pass:false,error:e?.name??'Error',phaseCalls,requests}));process.exitCode=1;}
finally{
 child.kill('SIGTERM');
 await Promise.race([new Promise(r=>child.once('exit',r)),delay(1200)]);
 if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
 upstream.closeAllConnections();
 await new Promise(r=>upstream.close(r));
}
