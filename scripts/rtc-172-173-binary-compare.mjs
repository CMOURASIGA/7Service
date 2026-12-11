// Run an ACTUAL official Java 25 jar and its own Flyway DB. No stubs/SQLite equivalence.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';


const version=process.env.RTC_COMPARE_VERSION;
const pin=process.env.RTC_COMPARE_SHA;
const folder=process.env.RTC_COMPARE_CHECKOUT;
const output=process.env.RTC_COMPARE_OUTPUT;
const valid={
 '1.7.2':'f1eebd7ce3157423b1a6aaca7dc1d6c3395452c4',
 '1.7.3':'354241487cc78173aa4836084b4a29c4da29d353',
};
if (!valid[version]||pin!==valid[version]||!folder||!output) throw Error('comparison_version_or_pin_missing');
const actual=execFileSync('git',['-C',folder,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
if(actual!==pin) throw Error('official_commit_mismatch_'+version);
const jdk=execFileSync('java',['-version'],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
const jar=resolve(folder,'target/api-regime-geral.jar');
if(!(await readFile(jar)).length)throw Error('compiled_jar_missing');
// Exact synthetic fiscal vector 101 from the already-approved CFiscal commercial
// contract (copied into this isolated comparison branch, NOT imported from it).
// Date is the ONLY changed fiscal parameter between each boundary case.
const example={
 motor:'regular',
 payload:{
  id:createHash('sha256').update('DEMO101').digest('hex').slice(0,32),
  versao:'1.0.0',dhFatoGerador:'2027-03-10T10:00:00-03:00',
  municipio:4314902,uf:'RS',
  itens:[{
   numero:1,cClassTrib:'200028',baseCalculo:1200,
   cst:'200',nbs:'122011200',
   aliquotasNominais:{cbs:8.8,ibsEstadual:0.05,ibsMunicipal:0.05}
  }]
 }
};
const dates=['2026-11-30','2026-12-01','2026-12-06','2026-12-07'];
const logs=[];
const child=spawn('java',['-Dspring.profiles.active=offline','-Dserver.address=127.0.0.1','-jar',jar],{
 cwd:folder,env:{...process.env,SPRING_PROFILES_ACTIVE:'offline'},stdio:['ignore','pipe','pipe'],
});
child.stdout.on('data',(b)=>{if(logs.join('').length<30000)logs.push(String(b).slice(0,1000))});
child.stderr.on('data',(b)=>{if(logs.join('').length<30000)logs.push(String(b).slice(0,1000))});
const base='http://127.0.0.1:8080';
function pick(item) {
 const tax=item?.tribCalc??{};
 const g=tax?.IBSCBS?.gIBSCBS??{};
 const errors=Array.isArray(item?.erros)?item.erros: Array.isArray(item?.mensagens)?item.mensagens:[];
 return {
  estadoItem:item?.estadoItem??null,
  cClassTrib:item?.cClassTrib??item?.tributacao?.cClassTrib??null,
  cst:item?.cst??item?.tributacao?.CST??null,
  regra:item?.regra??item?.regraAplicada??item?.regraTributaria??null,
  totalCBS:g?.gCBS?.vCBS??null,
  totalIBS:g?.vIBS??null,
  ibsUF:g?.gIBSUF?.vIBSUF??null,
  ibsMun:g?.gIBSMun?.vIBSMun??null,
  memoriaCalculo:tax?.IBSCBS?.memoriaCalculo??null,
  errorCodes:errors.map(x=>typeof x==='string'?x:x?.codigo??x?.codigoErro??x?.message??null).slice(0,10),
  availableResponseKeys:Object.keys(item??{}).sort(),
 };
}
const rows=[];
const masterData=[];
async function officialMasterData(date,route) {
  const query=route==='indicators'
   ? '/api/calculadora/nfse/indicador-operacao?dataOcorrenciaFatoGerador='+date+'&nbs=122011200'
   : '/api/calculadora/nfse/situacoes-classificacoes-tributarias?nbs=122011200&data='+date;
  try {
    const resp=await fetch(base+query,{redirect:'error',signal:AbortSignal.timeout(12000)});
    const body=await resp.json();
    if(!resp.ok||!Array.isArray(body))return {http:resp.status,state:'unavailable',count:null};
    const normalized=body.map(x=>route==='indicators'
      ? {cIndOp:x.cIndOp??null,prestacaoServicoOnerosa:x.prestacaoServicoOnerosa??null,adquirenteExterior:x.adquirenteExterior??null}
      : {cClassTrib:x.codigoClassificacaoTributaria??null,cst:x.codigoSituacaoTributaria??null}
    ).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return {http:resp.status,state:'available',count:normalized.length,
      digest:createHash('sha256').update(JSON.stringify(normalized)).digest('hex'),
      fields:normalized.slice(0,20)};
  }catch(e){return {state:'unavailable',reason:'http_'+String(e?.name??'exception')}}
}
try{
 let ready=false;
 for(let i=0;i<180;i++){
  if(child.exitCode!==null)break;
  try{
   const r=await fetch(base+'/api/calculadora/dados-abertos/aliquota-uniao',{signal:AbortSignal.timeout(600)});
   if(r.status<500){ready=true;break}
  }catch{}
  await sleep(1000);
 }
 if(!ready)throw Error('official_binary_not_ready_local_8080_'+logs.join('').slice(-900).replaceAll(/https?:\/\/\S+/g,'[URL]'));
 for(const date of dates){
  const row={date,nbs:'122011200',
    classifications:await officialMasterData(date,'classifications'),
    indicators:await officialMasterData(date,'indicators')};
  masterData.push(row);
  console.log('RTC_MASTER_DATA='+JSON.stringify({
    version,date,classificationCount:row.classifications.count??null,
    classificationHash:row.classifications.digest??null,
    indicatorCount:row.indicators.count??null,
    indicatorHash:row.indicators.digest??null,
    classStatus:row.classifications.http??null,indicatorStatus:row.indicators.http??null,
  }));
 }
 for(const date of dates)for(const mode of ['manual_rates','without_manual_rates']){
  const request=structuredClone(example.payload);
  request.id=(version.replaceAll('.','')+'-'+date.replaceAll('-','')+'-'+mode).slice(0,32);
  request.dhFatoGerador=date+'T10:00:00-03:00';
  if(mode==='without_manual_rates') delete request.itens[0].aliquotasNominais;
  let response,body;
  try{
   response=await fetch(base+'/api/calculadora/observabilidade/regime-geral',{
     method:'POST',headers:{'content-type':'application/json'},
     body:JSON.stringify(request),redirect:'error',signal:AbortSignal.timeout(18000)});
   const raw=await response.text();
   try{body=JSON.parse(raw)}catch{body={nonJson:true,bodyLength:raw.length}}
  }catch(e){
   rows.push({date,mode,status:'NOT_RUN',reason:'motor_http_'+(e?.name??'error')});
   continue;
  }
  const item=Array.isArray(body?.objetos)?body.objetos[0]:null;
  rows.push({
   date,mode,httpStatus:response.status,
   state:item?.estadoItem??null,
   requestedClassification:request.itens[0].cClassTrib,
   requestedCst:request.itens[0].cst,
   nbs:request.itens[0].nbs,
   extracted:pick(item),
   bodyErrorCodes:Array.isArray(body?.erros)?body.erros.map(x=>x?.codigo??x?.message??null).slice(0,10):[],
   insufficient:item===null,
  });
 }
 const report={motor:'ReceitaFederal/calculadora-rtc-regime-regular',version,commit:pin,
  binary:'target/api-regime-geral.jar',java:'JDK25 required',
  db:'own isolated Flyway SQLite offline, never commercial',
  scenario:'NFS-e 101 synthetic, base 1200, NBS 122011200, cClassTrib 200028, CST 200',
  comparisonAxis:'date changes only within each mode',rows,masterData};
 await mkdir(resolve(output,'..'),{recursive:true});
 await writeFile(output,JSON.stringify(report,null,2)+'\n');
 for(const row of rows) console.log('RTC_BINARY_CASE='+JSON.stringify({
  version,date:row.date,mode:row.mode,http:row.httpStatus??null,state:row.state??'unavailable',
  classification:row.extracted?.cClassTrib??row.requestedClassification??null,
  rule:row.extracted?.regra??null,
  cbs:row.extracted?.totalCBS??null,ibs:row.extracted?.totalIBS??null,
  errors:row.extracted?.errorCodes??row.bodyErrorCodes??[],
 }));
 if(rows.length!==8)throw Error('incomplete_official_execution');
}finally{
 child.kill('SIGTERM');
 await sleep(1000);
 if(child.exitCode===null)child.kill('SIGKILL');
}
