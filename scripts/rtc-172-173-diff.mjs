import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
const root=process.argv[2]??'/tmp/rtc-comparison';
const a=JSON.parse(await readFile(resolve(root,'1.7.2.json'),'utf8'));
const b=JSON.parse(await readFile(resolve(root,'1.7.3.json'),'utf8'));
const masterDiff=[];
for(const old of (a.masterData??[])){
 const newer=(b.masterData??[]).find(x=>x.date===old.date);
 if(!newer)throw Error('missing_official_master_data_'+old.date);
 masterDiff.push({
  date:old.date,nbs:old.nbs,
  classifications172:old.classifications,
  classifications173:newer.classifications,
  indicators172:old.indicators,
  indicators173:newer.indicators,
  classificationChanged:old.classifications?.digest!==newer.classifications?.digest,
  indicatorChanged:old.indicators?.digest!==newer.indicators?.digest,
 });
}
const changes=[];
for(const first of a.rows){
 const next=b.rows.find(r=>r.date===first.date&&r.mode===first.mode);
 if(!next)throw Error('case_missing_in_candidate_'+first.date+'_'+first.mode);
 const fields=['httpStatus','state'];
 const parts=['cClassTrib','cst','regra','totalCBS','totalIBS','ibsUF','ibsMun','errorCodes','memoriaCalculo'];
 const diff={};
 for(const k of fields)if(JSON.stringify(first[k]??null)!==JSON.stringify(next[k]??null))
  diff[k]={pin172:first[k]??null,candidate173:next[k]??null};
 for(const k of parts)if(JSON.stringify(first.extracted?.[k]??null)!==JSON.stringify(next.extracted?.[k]??null))
  diff[k]={pin172:first.extracted?.[k]??null,candidate173:next.extracted?.[k]??null};
 changes.push({
  date:first.date,mode:first.mode,
  official172State:first.state??'unavailable',
  official173State:next.state??'unavailable',
  classificationInput:first.requestedClassification,
  classificationFrom172:first.extracted?.cClassTrib??null,
  classificationFrom173:next.extracted?.cClassTrib??null,
  rule172:first.extracted?.regra??null,
  rule173:next.extracted?.regra??null,
  cbs172:first.extracted?.totalCBS??null,cbs173:next.extracted?.totalCBS??null,
  ibs172:first.extracted?.totalIBS??null,ibs173:next.extracted?.totalIBS??null,
  differences:diff,
 });
}
const result={
 source:'actual Java25 jars built from official commits; separate Flyway DB per checkout',
 commit172:a.commit,commit173:b.commit,
 migration:'V0074 changed active date 2026-11-30 -> 2026-12-06 and next start 2026-12-01 -> 2026-12-07',
 note:'A comparison with null results means NOT CALCULATED, not equivalent; response does not prove a cClassTrib mapping when only the input classification is known.',
 cases:changes, masterDataComparison:masterDiff,
};
await mkdir(root,{recursive:true});
await writeFile(resolve(root,'comparison.json'),JSON.stringify(result,null,2)+'\n');
for(const r of changes)console.log('RTC_VERSION_DIFF='+JSON.stringify(r));
for(const r of masterDiff)console.log('RTC_MASTER_DIFF='+JSON.stringify({date:r.date,nbs:r.nbs,classificationChanged:r.classificationChanged,indicatorChanged:r.indicatorChanged,counts:{class172:r.classifications172.count,class173:r.classifications173.count,indicator172:r.indicators172.count,indicator173:r.indicators173.count},states:{class172:r.classifications172.state,class173:r.classifications173.state,indicator172:r.indicators172.state,indicator173:r.indicators173.state}}));
if(changes.length!==8)throw Error('incomplete_comparison');
