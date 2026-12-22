// ==UserScript==
// @name         Grassy Knoll Company Desk
// @namespace    grassyknoll.company.desk
// @version      4.0.0
// @description  Member-verified company analytics, staffing, stock and train sales. Official Torn API reads only. Manual gameplay.
// @match        https://www.torn.com/*
// @run-at       document-idle
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      api.torn.com
// ==/UserScript==
(function(){'use strict';
var advisor=null;
  var pdaTabState = null;
  function rememberTabState(value) {
    if (value && typeof value.isActiveTab === 'boolean' && typeof value.isWebViewVisible === 'boolean') {
      pdaTabState = value;
    }
  }
  function networkActive() {
    var state = pdaTabState;
    if (!state) {
      try { state = window.__tornpda && window.__tornpda.tab && window.__tornpda.tab.state; } catch (_) {}
    }
    if (state && typeof state.isActiveTab === 'boolean' && typeof state.isWebViewVisible === 'boolean') {
      return state.isActiveTab && state.isWebViewVisible && state.isOnScreen !== false;
    }
    return !document.hidden;
  }
  async function checkTabState() {
    var timer;
    try {
      var bridge = window.flutter_inappwebview;
      if (!bridge || typeof bridge.callHandler !== 'function') return;
      var value = await Promise.race([
        Promise.resolve(bridge.callHandler('PDA_getTabState')),
        new Promise(function(resolve) { timer = setTimeout(function() { resolve(null); }, 1500); })
      ]);
      rememberTabState(value);
    } catch (_) { /* Older PDA: retain the normal visibility fallback. */ }
    finally { clearTimeout(timer); }
  }
  function reportControlError(error) {
    var message = 'This control could not complete (' + (error && error.name || 'Error') + '). No company action was submitted.';
    var note = document.getElementById('gk-company-status');
    if (note) note.textContent = message;
    else {
      var b = document.getElementById('gk-company-launch');
      if (b) b.textContent = 'GK Company: tap to retry';
    }
    console.warn('[GK Company] UI action failed');
  }
  function wireControl(button, action) {
    button.addEventListener('click', function(event) {
      event.preventDefault();
      event.stopPropagation();
      try { if(advisor && !advisor.guard())return; Promise.resolve(action(event)).catch(reportControlError); }
      catch (error) { reportControlError(error); }
    });
  }


function makeAdvisor(){
// An industry has no defaults until its type has been selected from Torn's catalogue.
const GK=14821, own=(o,k)=>Object.prototype.hasOwnProperty.call(o||{},k), dict=()=>Object.create(null);
let category={name:'Unknown',products:dict(),roles:dict(),abilities:dict(),specials:[]},TYPE=null,P=category.products,R=category.roles;
function number(v){if(typeof v!=='number'&&!(typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v.trim())))return null;const n=Number(v);return Number.isFinite(n)&&n>=0?n:null;}
const num=number,strictNonneg=number,pick=(o,...ks)=>{for(const k of ks){const v=number(o?.[k]);if(v!==null)return v;}return null;};
const idOf=v=>{const n=number(v);return Number.isSafeInteger(n)&&n>0?n:null;};
const arr=o=>Array.isArray(o)?o:(o&&typeof o==='object'?Object.entries(o).filter(([,v])=>v&&typeof v==='object').map(([k,v])=>({...v,id:v.id??k})):[]);
const money=x=>Number.isFinite(x)?'$'+Math.round(x).toLocaleString():'Unknown',sum=a=>a.length&&a.every(Number.isFinite)?a.reduce((p,q)=>p+q,0):null,avg=a=>a.length&&sum(a)!==null?sum(a)/a.length:null;
const dictEntries=o=>o&&typeof o==='object'&&!Array.isArray(o)?Object.entries(o):[],safeName=x=>typeof x==='string'&&x.length>0&&x.length<=128&&!['__proto__','constructor','prototype'].includes(x);
function identity(u){const actor=idOf(u?.player_id);if(!actor||idOf(u?.faction?.faction_id)!==GK)throw Error('Access requires a verified Grassy Knoll [14821] member.');return {actor,company:idOf(u.job?.company_id),type:idOf(u.job?.company_type),job:String(u.job?.job||''),position:String(u.job?.position||''),name:String(u.name||actor)};}
function profileFor(i,d){const c=d?.company;if(!c||idOf(c.ID??c.id)!==i.company||!idOf(c.company_type)||!idOf(c.director)||i.type&&i.type!==idOf(c.company_type))throw Error('Company or director could not be verified. No private data was opened.');return c;}
function selectTier(i,c){return i.job==='Director'&&idOf(c.director)===i.actor?'director':'member';}
function loadCatalog(raw,type){if(!idOf(type))throw Error('Unknown company type.');const src=raw?.companies?.[String(type)];if(!src||!safeName(src.name))throw Error('Torn did not return this company type. No industry defaults were applied.');
 const roles=dict(),products=dict(),abilities=dict(),specials=[];
 for(const [role,s] of dictEntries(src.positions)){if(!safeName(role)||!s)continue;abilities[role]=String(s.special_ability||'unknown').trim().toLowerCase();const axes=[['man','manual_labor'],['int','intelligence'],['end','endurance']].map(([a,n])=>({stat:n,req:number(s[a+'_required']),gain:number(s[a+'_gain'])}));if(axes.some(p=>p.req===null))continue;const v=axes.filter(x=>x.req>0).sort((a,b)=>b.req-a.req||(b.gain||0)-(a.gain||0));if(v.length===2&&(v[0].req!==v[1].req||v[0].gain>v[1].gain))roles[role]=[v[0].req,v[1].req,v[0].stat,v[1].stat];}
 for(const [name,s] of dictEntries(src.stock)){if(safeName(name)&&s)products[name]=[number(s.cost),number(s.rrp)];}
 for(const [name,s] of dictEntries(src.specials))if(safeName(name)&&s)specials.push([number(s.rating_required),name,number(s.cost),String(s.effect||'')]);
 TYPE=idOf(type);category={name:src.name,roles,products,abilities,specials:specials.sort((a,b)=>a[0]-b[0])};P=products;R=roles;return category;}
const norm=x=>String(x??'').trim().replace(/\s+/g,' ').toLowerCase();
function roleName(x){let n=norm(x);const keys=Object.keys(category.abilities),direct=keys.find(k=>norm(k)===n);if(direct)return direct;if(TYPE===8&&['quality control','quality controller'].includes(n))return keys.find(k=>['quality control','quality controller'].includes(norm(k)))||null;return null;}
function completeProducts(list){const names=Object.keys(P);return Array.isArray(list)&&names.length>0&&list.length===names.length&&new Set(list.map(s=>s?.name)).size===names.length&&list.every(s=>s&&own(P,s.name));}
// Hungarian minimum-cost perfect matching; null means forbidden. O(n^3), no exponential bit mask.
function assign(weights){const n=weights.length;if(!n||weights.some(row=>row.length!==n))return null;const big=1e12, u=Array(n+1).fill(0),v=[...u],p=[...u],way=[...u];
 for(let i=1;i<=n;i++){p[0]=i;let j0=0;const min=Array(n+1).fill(Infinity),used=Array(n+1).fill(false);do{used[j0]=true;const i0=p[j0];let delta=Infinity,j1=0;for(let j=1;j<=n;j++)if(!used[j]){const w=weights[i0-1][j-1],cur=(w===null?big:-w)-u[i0]-v[j];if(cur<min[j]){min[j]=cur;way[j]=j0;}if(min[j]<delta){delta=min[j];j1=j;}}for(let j=0;j<=n;j++){if(used[j]){u[p[j]]+=delta;v[j]-=delta;}else min[j]-=delta;}j0=j1;}while(p[j0]!==0);do{const j1=way[j0];p[j0]=p[j1];j0=j1;}while(j0);}
 const result=Array(n);for(let j=1;j<=n;j++)result[p[j]-1]=j-1;return result.some((j,i)=>weights[i][j]===null)?null:result;}
function staffing(m,targetCounts=null){const es=m.employees||[],roles=es.map(e=>roleName(e.position)),n=es.length;const check={ok:false,factor:1};const audit=es.map((e,i)=>({employee:e,role:roles[i],torn:number(e.effectiveness?.working_stats),score:roleStatScore(e,roles[i]),total:number(e.effectiveness?.total)}));
 let reason=null;if(!n||n>150||idOf(m.c?.employees_hired)!==n||new Set(es.map(e=>idOf(e.id))).size!==n||es.some(e=>!idOf(e.id)))reason='The available roster does not match the reported headcount, is empty, or exceeds the 150-seat safety limit.';
 else if(audit.some(a=>!a.role||a.torn===null||a.score===null||Math.abs(a.torn-a.score)>1))reason='At least one employee has an unknown role, missing data or a score that does not match Torn within one point. Keep the current lineup.';
 if(reason)return {check,audit,moves:[],reason};check.ok=true;
 let seats=roles;if(targetCounts){const entries=Object.entries(targetCounts);if(entries.some(([r,n])=>!own(R,r)||!Number.isSafeInteger(n)||n<0||n>es.length)||entries.reduce((a,p)=>a+p[1],0)!==es.length||roles.some(r=>category.abilities[r]!=='none'&&(targetCounts[r]||0)<roles.filter(x=>x===r).length))return {check,audit,moves:[],reason:'Unsafe or invalid seat counts.'};seats=entries.flatMap(([r,n])=>Array(n).fill(r));}
 const weights=es.map((e,i)=>seats.map(r=>{const sc=roleStatScore(e,r);if(sc===null)return null;const keep=r===roles[i];if(!keep&&(!own(category.abilities,r)||category.abilities[r]==='unknown'||sc<=Math.max(audit[i].torn,audit[i].score)+2))return null;
 // Protect the weakest incumbent in each specialist role. Do not infer a dollar value for special abilities.
 if(!keep&&category.abilities[r]!=='none'){const incumbents=audit.filter(a=>a.role===r);if(!incumbents.length||incumbents.some(a=>a.total===null)||audit[i].total===null||audit[i].total+sc-audit[i].score<Math.min(...incumbents.map(a=>a.total)))return null;}
 return sc*(n+1)+(keep?1:0);}));const allocation=assign(weights);if(!allocation)return {check,audit,moves:[],reason:'No safe complete assignment.'};
 const moves=allocation.flatMap((j,i)=>seats[j]===roles[i]?[]:[{id:es[i].id,name:es[i].name,from:roles[i],to:seats[j],before:audit[i].score,after:roleStatScore(es[i],seats[j])}]);return {check,audit,moves,reason:moves.length?'Apply only as a complete reassignment. Role counts stay unchanged.':'Keep the current positions. No verified improvement meets the employee and specialist safeguards.'};}
// Allocates only actually orderable products. A blank catalogue cost means NOT purchasable, never free.
function planOrder(m,cfg){const stock=m.stock||[];if(!completeProducts(stock)||m.ledgerStatus==='Unverified')return {error:'Product totals are incomplete or not reconciled. No order prepared.'};const buy=stock.filter(x=>P[x.name][0]>0);
 if(!buy.length)return {error:'No catalogue product in this company can be ordered.'};const required=[m.funds,m.payroll,m.ad,cfg.reserve];if(!required.every(x=>Number.isFinite(x)&&x>=0)||cfg.reserve<1||buy.some(x=>!Number.isSafeInteger(x.order)||x.order<0||!Number.isSafeInteger(x.cost)||x.cost<=0||![x.stock,x.ordered,x.demand].every(v=>Number.isFinite(v)&&v>=0)))return {error:'Missing order, cost, cash or payroll data. No order prepared.'};
 const reserve=Math.ceil((m.ad+m.payroll)*cfg.reserve),budget=Math.max(0,Math.floor(m.funds-reserve));const cost=rows=>rows.reduce((v,x)=>v+x.order*x.cost,0);if(!Number.isSafeInteger(cost(buy)))return {error:'Order exceeds safe numeric range.'};
 if(cost(buy)<=budget)return {rows:buy,total:cost(buy),reserve,budget,limited:false};const byDays=d=>buy.map(x=>({...x,order:Math.max(0,Math.min(x.order,Math.floor(d*x.demand-x.stock-x.ordered)))}));let lo=0,hi=cfg.days;for(let k=0;k<52;k++){const mid=(lo+hi)/2;if(cost(byDays(mid))<=budget)lo=mid;else hi=mid;}const rows=byDays(lo);let total=cost(rows);for(const x of [...rows].sort((a,b)=>(a.stock+a.ordered+a.order)/Math.max(1,a.demand)-(b.stock+b.ordered+b.order)/Math.max(1,b.demand))){const cap=buy.find(y=>y.name===x.name).order;if(x.order<cap&&total+x.cost<=budget){x.order++;total+=x.cost;}}return {rows,total,reserve,budget,limited:true};}

function employeeStats(e) {
  const sources=[e?.working_stats,e?.stats,e].filter(x=>x&&typeof x==='object'&&!Array.isArray(x));
  const stat=(...keys)=>{for(const src of sources)for(const k of keys){const v=src[k];if((typeof v==='number'||(typeof v==='string'&&v.trim()!==''))&&Number.isFinite(Number(v))&&Number(v)>=0)return Number(v);}return null;};
  return {manual_labor:stat('manual_labor','manual','man'),intelligence:stat('intelligence','int'),endurance:stat('endurance','end')};
}
function statComponent(stat, required) {
  if (!Number.isFinite(stat) || stat < 0 || !(required > 0)) return null;
  if (stat === 0) return 0;
  const ratio = stat / required;
  return Math.floor(Math.min(45, 45 * ratio) + Math.max(0, 5 * Math.log2(ratio)));
}
function roleStatScore(e, role, factor=1) {
  const r = R[roleName(role)], s = employeeStats(e);
  if (!r) return null;
  if (![s[r[2]],s[r[3]],factor].every(Number.isFinite)||factor<=0)return null;
  const first = statComponent(s[r[2]]*factor, r[0]), second = statComponent(s[r[3]]*factor, r[1]);
  return first === null || second === null ? null : first + second;
}
function trainingPlan(m,staff){
 const reported=num(m.trains),B=reported===null?0:Math.min(20,Math.max(0,Math.floor(reported)));
 const ret={allocations:[],bank:B,known:reported!==null,used:0,gain:0,excluded:[]};if(!staff.check?.ok)return ret;
 const opts=[];for(const e of m.employees){const role=roleName(e.position),r=R[role],s=employeeStats(e),before=roleStatScore(e,role,staff.check.factor),days=pick(e,'days_in_company');
  if(!r||before===null||days===null||days<3){ret.excluded.push(e.name||String(e.id));continue;}
  const scores=Array.from({length:B+1},(_,n)=>roleStatScore({working_stats:{...s,[r[2]]:s[r[2]]+50*n,[r[3]]:s[r[3]]+25*n}},role,staff.check.factor)-before);
  opts.push({name:e.name||String(e.id),role,scores});
 }
 let dp=Array(B+1).fill(null);dp[0]={g:0,a:[]};for(const o of opts){const next=Array(B+1).fill(null);for(let j=0;j<=B;j++)if(dp[j])for(let n=0;j+n<=B;n++){const g=dp[j].g+o.scores[n];if(!next[j+n]||g>next[j+n].g)next[j+n]={g,a:[...dp[j].a,n]};}dp=next;}
 let best=0;for(let j=1;j<=B;j++)if(dp[j]&&dp[j].g>dp[best].g)best=j;
 ret.used=best;ret.gain=dp[best].g;ret.allocations=dp[best].a.flatMap((n,i)=>n?[{name:opts[i].name,role:opts[i].role,units:n,gain:opts[i].scores[n]}]:[]);return ret;
}
function median(a){if(!a.length)return null;const x=[...a].sort((a,b)=>a-b),i=x.length>>1;return x.length%2?x[i]:(x[i-1]+x[i])/2;}
function qtile(sorted,p){if(!sorted.length)return null;const i=(sorted.length-1)*p,lo=Math.floor(i);return sorted[lo]+(sorted[Math.ceil(i)]-sorted[lo])*(i-lo);}
// CSV from Torn only. Never use column positions as a fallback; reject ambiguous,
// truncated, inconsistent, duplicate, or insufficient data instead of guessing.
function snapshotCohorts(text,ownId){
 if(typeof text!=='string'||text.length>12000000||text.length===0)throw Error('Invalid snapshot size.');
 text=text.replace(/^\ufeff/,'');const header=text.split(/[\r\n]/,1)[0];
 const delim=[',',';','\t'].sort((a,b)=>header.split(b).length-header.split(a).length)[0];
 let row=[],field='',quoted=false,closed=false,cols=null,idx={},groups=Array.from({length:11},()=>[]),seen=new Set(),nrows=0;
 const col=(keys)=>{const a=cols.map((v,i)=>keys.includes(v)?i:-1).filter(i=>i>=0);if(a.length!==1)throw Error('Snapshot layout not recognized. No benchmark calculated.');return a[0];};
 function finish(){row.push(field);field='';closed=false;const r=row;row=[];if(r.length===1&&r[0]==='')return;
  if(!cols){cols=r.map(x=>x.trim().toLowerCase().replace(/[^a-z0-9]/g,''));idx.id=col(['id','companyid']);idx.type=col(cols.includes('companytypeid')?['companytypeid']:cols.includes('typeid')?['typeid']:['type','companytype']);idx.star=col(['rating','stars','starrating','companyrating']);idx.week=col(['weeklyincome','incomeweekly','companyweeklyincome','weeklyrevenue']);return;}
  if(r.length!==cols.length||++nrows>100000)throw Error('Incomplete or oversized company snapshot.');
  const t=String(r[idx.type]).trim().toLowerCase();if(t!==String(TYPE)&&t!==category.name.toLowerCase())return;
  const id=strictNonneg(r[idx.id]),stars=strictNonneg(r[idx.star]),week=strictNonneg(r[idx.week]);
  if(!Number.isSafeInteger(id)||id<1||!Number.isInteger(stars)||stars>10||!Number.isSafeInteger(week)||seen.has(id))throw Error('Invalid or duplicate peer record.');seen.add(id);if(id!==Number(ownId))groups[stars].push({week,id});
 }
 for(let i=0;i<text.length;i++){const c=text[i];if(quoted){if(c==='"'){if(text[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}else field+=c;}
  else if(c===delim){row.push(field);field='';closed=false;}else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;finish();}else if(closed||(c==='"'&&field.length))throw Error('Malformed snapshot quoting.');else if(c==='"')quoted=true;else field+=c;
 }
 if(quoted)throw Error('Incomplete quoted snapshot field.');if(field.length||row.length||closed)finish();
 if(!seen.has(Number(ownId)))throw Error('Snapshot does not identify your shop. No live comparison.');
 return groups.map((grp,star)=>{grp.sort((a,b)=>a.week-b.week||a.id-b.id);const g=grp.map(x=>x.week);return {n:g.length,p25:qtile(g,.25),median:qtile(g,.5),p75:qtile(g,.75),sampleIds:star===10&&g.length>=10?[.25,.5,.75].map(p=>grp[Math.round((g.length-1)*p)].id):[]};});
}
function shopEvidence(a,b){
 const byDay=list=>{const d=Array.from({length:7},()=>[]);for(const r of list){if(!r||!Number.isFinite(r.shop)||!/^\d{4}-\d{2}-\d{2}$/.test(r.day||''))continue;const i=new Date(r.day+'T12:00:00Z').getUTCDay();if(Number.isInteger(i))d[i].push(r.shop);}return d;};
 const x=byDay(a),y=byDay(b),gains=[];let base=0;
 for(let i=0;i<7;i++){if(!x[i].length||!y[i].length)return {ok:false,complete:false};const before=median(x[i]);base+=before;gains.push(median(y[i])-before);}
 const diff=median(gains),mad=median(gains.map(x=>Math.abs(x-diff))),threshold=Math.max(1,Math.abs(base/7)*.03,mad);
 return {ok:diff>threshold&&gains.filter(g=>g>0).length>=5,complete:true,delta:diff,threshold};
}
function fullShelf(st){return completeProducts(st)&&st.every(x=>number(x.stock)>0);}
function priceHurdle(s,to,mode){
 if(!s||!Number.isFinite(s.sold)||s.sold<=0||!Number.isFinite(s.price)||s.realizedPrice!==s.price||!Number.isFinite(to)||to<=0||to===s.price)return null;
 const cost=mode==='Profit'?s.cost:0;if(!Number.isFinite(cost)||s.price<=cost||to<=cost)return null;
 const units=Math.ceil(s.sold*(s.price-cost)/(to-cost));return 'At '+money(to)+', sell at least '+units.toLocaleString()+' units/day to match the last report ('+s.sold.toLocaleString()+' at '+money(s.price)+') on '+(mode==='Profit'?'replacement-cost contribution':'revenue')+'. This is a break-even hurdle, not predicted demand.';
}

function isoDay(ms) {return new Date(ms).toISOString().slice(0, 10);}
function reportWindow(ms = Date.now()) {
  const d = new Date(ms), minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
  // Company closing is around 18:00 TCT; do not interpret its settling window as a completed report.
  return {day: isoDay(ms - (minutes < 1080 ? 86400000 : 0)), settled: minutes < 1065 || minutes >= 1100};
}
function firstFullReportDay(ms) {
  const d = new Date(ms), afterClose = d.getUTCHours()*60+d.getUTCMinutes() >= 1065;
  return isoDay(ms + (afterClose ? 2 : 1) * 86400000);
}
function rosterSignature(employees) {
  return (employees || []).map(e => [String(e.id), roleName(e.position) || String(e.position || ''), pick(e, 'wage', 'salary')].join(':')).sort().join('|');
}
function trustedReports(history, now = Date.now()) {
  const limit = reportWindow(now).day, byDay = new Map();
  for (const h of Array.isArray(history) ? history : []) {
    if (h && h.schema === 2 && h.reportSettled && Number.isFinite(h.at) && reportWindow(h.at).settled && reportWindow(h.at).day===h.reportDay && !h.contextChanged && /^\d{4}-\d{2}-\d{2}$/.test(h.reportDay || '') && h.reportDay <= limit && h.reportDay >= isoDay(now - 30 * 86400000) && reconciledHistory(h)) byDay.set(h.reportDay, h);
  }
  return [...byDay.values()].sort((a, b) => a.reportDay.localeCompare(b.reportDay));
}
function near(a, b, tolerance = 5) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance;
}
function sameContext(h, m, kind, product, settings) {
  if (h.roster !== rosterSignature(m.employees) || h.rating !== m.rating || h.pricingEducation !== !!settings.pricingEducation || !!h.productEducation !== !!settings.productEducation) return false;
  if (!near(h.efficiency, m.efficiency) || !near(h.environment, m.environment)) return false;
  if (kind !== 'Advertising' && h.ad !== m.ad) return false;
  return m.stock.every(s => {
    if (kind === 'Price' && s.name === product) return true;
    const old = h.stock.find(x => x.name === s.name);
    return old && old.currentPrice === s.price && old.price === s.price && old.cost === s.cost;
  });
}
function priceBaseline(s, settings) {
  const rrp = num(s.rrp), cost = num(s.cost);
  if (!(rrp > 0) || cost === null || cost < 0) return null;
  return Math.max(Math.floor(cost) + 1, Math.floor(rrp * (100+(settings.pricingEducation?10:0)+(settings.productEducation?5:0))/100));
}
// A zero-sales close has no unit price. Only assign it to a known price
// if the prior calendar close confirms the same posted price and controls.
function observedUnitPrice(x,h,prev,product){
  if(!x || !Number.isFinite(x.cost)||!Number.isInteger(x.currentPrice)||!(x.stock>0)||!Number.isFinite(x.sold)||x.sold<0||!Number.isFinite(x.worth)||x.worth<0)return null;
  if(x.sold>0)return x.price===x.currentPrice && Math.abs(x.worth/x.sold-x.currentPrice)<0.001?x.currentPrice:null;
  const last=prev?.stock?.find(v=>v.name===product);
  if(x.worth!==0 || !last || !prev.context || prev.context!==h.context || last.currentPrice!==x.currentPrice || last.cost!==x.cost)return null;
  return x.currentPrice;
}
function productSamples(history, m, s, settings, now) {
  const reports=trustedReports(history,now), dates=new Map(reports.map(h=>[h.reportDay,h]));
  return reports.filter(h => sameContext(h, m, 'Price', s.name, settings)).map(h => {
    const x = h.stock.find(v => v.name === s.name);
    const price=observedUnitPrice(x,h,dates.get(isoDay(Date.parse(h.reportDay+'T12:00:00Z')-86400000)),s.name);
    if(price===null || price<=s.cost || x.cost!==s.cost || !fullShelf(h.stock))return null;
    return {day: h.reportDay, price, sold: x.sold, worth: x.worth, contribution: x.worth - x.sold * x.cost,shop:settings.mode==='Profit'?h.profit:h.revenue};
  }).filter(Boolean);
}
function pricingAdvice(m, history, settings, test = null, now = Date.now(), log=[], explore=false) {
  const reports = trustedReports(history, now), results = [];
  if(m.ledgerStatus==='Unverified')return m.stock.map(s=>({name:s.name,current:s.price,target:s.price,baseline:priceBaseline(s,settings),kind:'Hold',reason:'Daily product sales are not verified against daily shop income.',evidence:'Insufficient',samples:0,proposal:null}));
  for (const s of m.stock) {
    const baseline = priceBaseline(s, settings), current = num(s.price), samples = productSamples(history, m, s, settings, now);
    let target=current, kind='Hold', reason='No other observed price has shown a clear advantage under comparable conditions.';
    let evidence = 'Limited', proposal = null;
    if (baseline === null) {results.push({name: s.name, current, target: null, baseline, kind: 'Check data', reason: 'Missing cost or retail reference.', evidence, samples: 0}); continue;}
    if(current===null){results.push({name:s.name,current,target:null,baseline,kind:'Check data',reason:'Missing live selling price. Refresh before making a change.',evidence:'Unavailable',samples:0});continue;}
    if (current <= s.cost) {
      target = current; kind = 'Review margin'; evidence='Replacement cost only'; reason='At or below the listed replacement cost of '+money(s.cost)+'. Review actual production costs; this is not evidence to raise to retail.';
    } else if (test) {
      target=current;kind='Hold for test';reason='A saved experiment is open. See its separate instruction and results in Reports. No new price is recommended.';
    } else if (reports.length < 3) {
      target = current; kind = 'Hold';
      reason = 'Keep your positive-margin price while collecting evidence. Reference '+money(baseline)+'; not a reason to undercut an existing price.';
    } else {
      const groups = new Map();
      samples.forEach(x => {if (!groups.has(x.price)) groups.set(x.price, []); groups.get(x.price).push(x);});
      const metric = settings.mode === 'Profit' ? 'contribution' : 'worth';
      const here = (groups.get(current) || []).slice(-7);
      const tested=[...groups.entries()].filter(([,list])=>list.length>=3).map(([price,list])=>{const values=list.slice(-7).map(x=>x[metric]),value=median(values);return {price,n:values.length,value,mad:median(values.map(v=>Math.abs(v-value)))};}).sort((a,b)=>b.value-a.value||a.price-b.price);
      const currentValue = here.length >= 3 ? median(here.map(x => x[metric])) : null;
      if (tested.length && tested[0].price !== current && currentValue !== null && fullShelf(m.stock) && shopEvidence(groups.get(current)||[],groups.get(tested[0].price)||[]).ok && tested[0].value-currentValue>Math.max(1,Math.abs(currentValue)*.05,tested[0].mad+median(here.map(x=>Math.abs(x[metric]-currentValue))))) {
        target = tested[0].price; kind = 'Best observed'; evidence = 'Observed, not causal';
        reason = 'Matched weekday observations also support a whole-shop gain. For this product, the price had higher ' + (metric === 'worth' ? 'reported revenue' : 'replacement-cost contribution') + '. The median difference cleared both a 5% guardrail and observed dispersion. This is not proof the price caused the change.';
      } else if (explore && fullShelf(m.stock) && new Set(here.map(z=>new Date(z.day+'T12:00:00Z').getUTCDay())).size===7 && !log.some(t=>t?.kind==='Price'&&Number.isFinite(t.closedAt)&&now-t.closedAt>=0&&now-t.closedAt<7*86400000) && here.length >= 3 && s.cover !== null && s.cover >= 2 && m.environment !== null && m.environment >= 90 && m.efficiency !== null && m.efficiency >= 90) {
        const step=Math.max(1,Math.round(current*0.05));
        const tried=new Set(samples.map(r=>r.price));
        for(const t of log)if(t&&t.kind==='Price'&&t.product===s.name&&t.from===current&&t.result?.phase==='complete'&&t.closedAt>=now-30*86400000)tried.add(t.to);
        const dirs=current>baseline?[current-step,current+step]:[current+step,current-step];
        const testPrice=dirs.find(v=>v>s.cost&&((v>=Math.floor(baseline*.7)&&v<=Math.max(baseline,Math.floor(baseline*1.5)))||Math.abs(v-baseline)<Math.abs(current-baseline))&&!tried.has(v));
        if (Number.isFinite(testPrice)) {
          proposal = {kind: 'Price', product: s.name, from: current, to: testPrice, before: here.slice(-7), objective: settings.mode === 'Profit' ? 'contribution' : 'worth'};
          evidence = 'Test suggestion'; reason = 'Test one unmeasured price close to today\'s price; the direction is a trial, not a forecast.';
        } else reason = 'No unmeasured neighboring price within the trial limits. Hold and compare completed reports.';
      } else if (s.cover !== null && s.cover < 2) reason = 'Replenish inventory first; shortages make price comparisons misleading.';
    }
    results.push({name: s.name, current, target, baseline, kind, reason, evidence, samples: samples.length, proposal});
  }
  // Do not propose several observed price switches on the same day. Repairs to a
  // nonpositive margin are displayed separately and take precedence over trials.
  const required=results.some(r=>r.kind==='Review margin');
  let changed=false;for(const r of results)if(r.kind==='Best observed'){if(required||changed){r.kind='Hold';r.target=r.current;r.reason='Review this previously observed price after the other change is measured.';}else changed=true;}
  // Suggest only one price experiment. Do not mix baseline changes with experiments.
  if (!test && !required && !results.some(r => r.target !== null && r.target !== r.current)) {
    const next = results.filter(r => r.proposal).sort((a, b) => {
      const value = r => avg(r.proposal.before.map(x => x[r.proposal.objective])) / Math.max(0.01, Math.abs(r.proposal.to - r.proposal.from) / r.proposal.from);
      return value(b) - value(a) || a.name.localeCompare(b.name);
    })[0];
    // A trial is never promoted to a price target. Return it only on demand.
    if(next)next.reason='No proven change. The optional experiment is separate from your selling-price recommendation.';
    results.forEach(r => {if (r !== next) r.proposal = null;});
  } else results.forEach(r => r.proposal = null);
  return results;
}
function advertisingAdvice(m, history, settings, priceRows, test = null, now = Date.now()) {
  const current = num(m.ad);
  if (current === null) return {current, target: null, kind: 'Check data', reason: 'Advertising budget is not available.', proposal: null};
  let target = current, kind = 'Hold', reason = 'No competing advertising budgets or exact demand response are available.', proposal = null;
  const samples = trustedReports(history, now).filter(h => sameContext(h, m, 'Advertising', null, settings) && h.ad === current && h.revenue !== null && h.profit !== null && completeProducts(h.stock) && h.stock.every(s => s.stock > 0 && s.currentPrice === s.price)).slice(-7);
  const affordable = m.funds !== null && m.payroll !== null && m.cost !== null ? Math.max(0, Math.floor(m.funds / settings.reserve - m.payroll - m.cost)) : null;
  const cap = m.revenue !== null ? Math.max(0, Math.floor(m.revenue * settings.adCapPercent / 100)) : null;
  if (affordable !== null && affordable < current) {
    target = affordable; kind = 'Protect cash'; reason = 'Cash reserve guardrail: wages and estimated replacement stock costs leave this daily advertising amount. This is not an optimal-demand estimate.';
  } else if (test) {
    target = current; kind = 'Hold for test'; reason = 'Do not change advertising during another variable\'s test.';
  } else if (priceRows.some(r => r.target !== null && r.target !== r.current)) reason = 'Apply or measure the price recommendation first. Do not change advertising at the same time.';
  else if (m.stock.some(s => s.cover === null || s.cover < 2)) reason = 'Resolve inventory uncertainty or low stock before spending more to attract customers.';
  else if (new Set(samples.map(h=>new Date(h.reportDay+'T12:00:00Z').getUTCDay())).size===7 && affordable !== null && cap !== null && m.efficiency >= 90 && m.environment >= 90) {
    const step = Math.max(100, Math.round(current * 0.1));
    const next = m.profit < 0 ? Math.max(0, current - step) : Math.min(current + step, cap, affordable);
    if (next !== current) {
      target = current; kind = 'Hold';
      reason = 'Hold your current budget. Optional trial only: '+money(current)+' -> '+money(next)+' per day. Spending more is not evidence of more sales.';
      proposal = {kind: 'Advertising', product: null, from: current, to: next, before: samples.slice(-7).map(h => ({day: h.reportDay, shop:settings.mode==='Profit'?h.profit:h.revenue,worth:h.revenue,contribution:h.profit})), objective: settings.mode === 'Profit' ? 'contribution' : 'worth'};
    } else reason = 'Your budget is at the selected cash / revenue-share guardrail; do not increase it without evidence.';
  } else reason = 'Hold ' + money(current) + ' per day while collecting comparable completed reports for seven weekdays.';
  return {current, target, kind, reason, proposal, cap, affordable, samples: samples.length};
}
function reconcileLedger(list,revenue,history,at){
 const D=86400000,W=reportWindow(at),id=x=>String(x.name||x.id||''),valid=n=>Number.isSafeInteger(n)&&n>=0;
 const prevDay=isoDay(Date.parse(W.day+'T12:00:00Z')-D);
 const previous=(history||[]).filter(h=>h?.reportDay===prevDay&&Number.isFinite(h.at)&&reportWindow(h.at).settled&&reportWindow(h.at).day===prevDay&&h.reportSettled&&Array.isArray(h.stock)).sort((a,b)=>b.at-a.at)[0];
 const raw=list.map(s=>({name:id(s),qty:pick(s,'sold_amount','sold','daily_sold'),worth:pick(s,'sold_worth'),price:pick(s,'price','sale_price')}));
 const prior=new Map((previous?.stock||[]).map(s=>[s.name,s]));const out=(label,data)=>({label,data,raw});
 if(!W.settled||!valid(revenue)||!completeProducts(raw)||!raw.every(x=>Object.prototype.hasOwnProperty.call(P,x.name)&&valid(x.qty)&&valid(x.worth)&&valid(x.price)))return out('Unverified',null);
 let choices=new Map();for(const [dn,dw,label] of [[false,false,'Reported totals reconciled'],[true,true,'Adjacent-close differences reconciled'],[false,true,'Daily units and adjacent receipt differences reconciled'],[true,false,'Adjacent unit differences and daily receipts reconciled']]){
  if((dn||dw)&&(!previous||prior.size!==raw.length))continue;
  const data=raw.map(x=>{const old=prior.get(x.name);const n=dn?(valid(old?.rawQty)?x.qty-old.rawQty:NaN):x.qty,v=dw?(valid(old?.rawWorth)?x.worth-old.rawWorth:NaN):x.worth;
   // A price may have just changed after the reporting close. Both posted values are admissible here;
   // separate price-evidence filters require the realized price to equal the setting under test.
   const prices=[x.price,old?.currentPrice].filter(valid);return valid(n)&&valid(v)&&prices.some(p=>Number.isSafeInteger(p*n)&&v===n*p)?{n,v}:null;});
  if(data.some(x=>!x)||data.reduce((a,x)=>a+x.v,0)!==revenue)continue;
  const key=JSON.stringify(data);if(!choices.has(key))choices.set(key,out(label,data));
 }
 return choices.size===1?[...choices.values()][0]:out('Unverified',null);
}
function reconciledHistory(h){return Array.isArray(h?.stock)&&completeProducts(h.stock)&&Number.isSafeInteger(h.revenue)&&h.revenue>=0&&h.stock.every(s=>s&&Object.prototype.hasOwnProperty.call(P,s.name)&&Number.isSafeInteger(s.sold)&&s.sold>=0&&Number.isSafeInteger(s.worth)&&s.worth>=0&&(s.sold===0?s.worth===0:Number.isSafeInteger(s.price)&&s.price>=0&&s.price*s.sold===s.worth))&&h.stock.reduce((a,s)=>a+s.worth,0)===h.revenue;}

function stockRow(s, history, days, now = Date.now()) {
  const name = s.name || String(s.id), base = P[name] || [];
  const stock = pick(s, 'in_stock', 'stock', 'quantity'), sold = pick(s, 'sold_amount', 'sold', 'daily_sold');
  const ordered = pick(s, 'on_order', 'ordered'), price = pick(s, 'price', 'sale_price');
  const cost = base[0]>0 ? (pick(s, 'cost', 'buy_price') ?? base[0]) : null, rrp = pick(s, 'rrp') ?? base[1] ?? null;
  const worth = pick(s, 'sold_worth');
  const realized = sold > 0 && worth !== null ? worth / sold : null;
  const realizedPrice = realized !== null && Math.abs(realized - Math.round(realized)) < 0.001 ? Math.round(realized) : null;
  const window = reportWindow(now);
  const previous = trustedReports(history, now).filter(h => h.reportDay !== window.day).slice(-6).map(h => h.stock.find(x => x.name === name)?.sold).filter(v => Number.isFinite(v) && v >= 0);
  const readings = [...previous]; if (window.settled && sold !== null && sold >= 0) readings.push(sold);
  const demand = avg(readings), safeDays = Math.max(1, Math.min(14, Number(days) || 3));
  return {name, stock, sold, ordered, price, cost, rrp, worth, realizedPrice, demand, cover: demand > 0 && stock !== null ? stock / demand : null, order: [stock, ordered, demand].every(v => Number.isFinite(v) && v >= 0) ? Math.max(0, Math.ceil(safeDays * demand - stock - ordered)) : null};
}
function normalize(data, history, settings, now = Date.now()) {
  const c = data.company || {}, d = data.company_detailed || data.company_details || {};
  const employees = arr(data.company_employees).filter(e => e && typeof e === 'object' && idOf(e.id)!==idOf(c.director));
  const list=arr(data.company_stock),ledger=reconcileLedger(list,pick(c,'daily_income'),history,now);
  const stock=list.map((s,i)=>{const hit=ledger.data?.[i],out=stockRow({...s,sold_amount:hit?.n??null,sold:null,daily_sold:null,sold_worth:hit?.v??null},history,settings.days,now);out.rawQty=ledger.raw[i]?.qty;out.rawWorth=ledger.raw[i]?.worth;if(!hit){out.demand=out.cover=out.order=null;}return out;});
  const revenue = pick(c, 'daily_income'), ad = pick(d, 'advertising_budget', 'advertising');
  const payroll = employees.length===0 && number(c.employees_hired)===0 && data.company_employees && typeof data.company_employees==='object' ? 0 : employees.length ? sum(employees.map(e => pick(e, 'wage', 'salary'))) : null;
  const cost = sum(stock.map(s => s.cost !== null && s.sold !== null ? s.cost * s.sold : null));
  const expenses = [ad, payroll, cost].every(v => v !== null) ? ad + payroll + cost : null;
  return {c, d, employees, stock, ledgerStatus:ledger.label,revenue, ad, payroll, cost, expenses, profit: revenue !== null && expenses !== null ? revenue - expenses : null,
    funds: pick(d, 'company_funds', 'funds'), rating: pick(c, 'rating'), cap: pick(c, 'employees_capacity', 'capacity'), customers: pick(c, 'daily_customers'), trains: pick(d, 'trains_available', 'trains'), efficiency: pick(d, 'efficiency'), environment: pick(d, 'environment'), observedAt: now};
}
function makeObservation(m, settings, at = Date.now()) {
  const window = reportWindow(at);
  const stock = m.stock.map(s => ({name: s.name, sold: s.sold, price: s.realizedPrice, currentPrice: s.price, stock: s.stock, ordered: s.ordered, cost: s.cost, worth: s.worth, rawQty:s.rawQty,rawWorth:s.rawWorth}));
  const context = JSON.stringify({roster: rosterSignature(m.employees), productEducation:!!settings.productEducation, ad: m.ad, prices: stock.map(s => [s.name, s.currentPrice]), rating: m.rating, pricingEducation: !!settings.pricingEducation});
  return {schema: 2, productEducation:!!settings.productEducation,  day: window.day, reportDay: window.day, reportSettled: window.settled, at, context,
    roster: rosterSignature(m.employees), pricingEducation: !!settings.pricingEducation, revenue: m.revenue, profit: m.profit, ad: m.ad, payroll: m.payroll, cost: m.cost, funds: m.funds, rating: m.rating, customers: m.customers, efficiency: m.efficiency, environment: m.environment, staff: m.employees.length, stock};
}
// A service/manufactured line may have observable sales but no replacement cost.
// Never substitute zero cost into Profit mode. Evaluate revenue only in Growth mode.
function decisions(m,h,s,test=null,now=Date.now()){
 const rows=pricingAdvice(m,h,s,test,now);if(test||s.mode==='Profit'||m.ledgerStatus==='Unverified'||!fullShelf(m.stock))return rows;
 const reports=trustedReports(h,now),dates=new Map(reports.map(x=>[x.reportDay,x]));let changed=rows.some(x=>x.kind==='Best observed');
 for(const r of rows){const item=m.stock.find(x=>x.name===r.name);if(!item||item.cost!==null||!own(P,item.name)||P[item.name][0]>0)continue;
  r.kind='Hold';r.target=item.price;r.reason='Not orderable. Production cost is unknown; no profit estimate. A revenue comparison requires all weekdays at both settings.';
  if(changed||!Number.isFinite(item.price)||item.price<=0)continue;const groups=new Map();
  for(const v of reports){if(!fullShelf(v.stock)||!sameContext(v,m,'Price',item.name,s))continue;const x=v.stock.find(x=>x.name===item.name);if(!x||!Number.isSafeInteger(x.currentPrice)||x.currentPrice<=0)continue;
   const prev=dates.get(isoDay(Date.parse(v.reportDay+'T12:00:00Z')-86400000));if(!((x.sold>0&&x.price===x.currentPrice)||(x.sold===0&&x.worth===0&&prev?.context===v.context&&v.context)))continue;
   if(!groups.has(x.currentPrice))groups.set(x.currentPrice,[]);groups.get(x.currentPrice).push({day:v.reportDay,shop:v.revenue,worth:x.worth});}
  const baseline=groups.get(item.price)||[];const options=[];for(const [p,observed] of groups){if(p===item.price||!shopEvidence(baseline,observed).ok)continue;const a=median(baseline.map(v=>v.worth)),b=median(observed.map(v=>v.worth));if(b-a>Math.max(1,Math.abs(a)*.05))options.push({p,gain:b-a});}options.sort((x,y)=>y.gain-x.gain);
  if(options.length){r.kind='Best observed';r.target=options[0].p;r.reason='Higher observed product revenue and a matched-weekday whole-company gain. Not a margin estimate or causal proof.';changed=true;}}
 return rows;
}
function captureMix(m){const roster=m.employees,counts=dict();for(const e of roster){const r=roleName(e.position);if(!r||!own(R,r)||!idOf(e.id)||number(e.wage??e.salary)===null)return null;counts[r]=(counts[r]||0)+1;}if(!roster.length||!completeProducts(m.stock)||!Number.isFinite(m.ad)||m.stock.some(s=>!Number.isFinite(s.price)))return null;
 return {counts,layout:JSON.stringify(Object.entries(counts).sort()),controls:JSON.stringify([m.rating,m.ad,roster.map(e=>[String(e.id),number(e.wage??e.salary)]).sort(),m.stock.map(x=>[x.name,x.price,x.cost]).sort()])};}
function layoutEvidence(m,h,cfg,now=Date.now()){
 const cur=captureMix(m);if(!cur||!fullShelf(m.stock))return null;const rows=trustedReports(h,now),dates=new Map(rows.map(v=>[v.reportDay,v])),bins=new Map();for(const v of rows){const x=v.layoutEvidence,prior=dates.get(isoDay(Date.parse(v.reportDay+'T12:00:00Z')-86400000));if(!x||!prior?.layoutEvidence||x.controls!==cur.controls||prior.layoutEvidence.controls!==cur.controls||prior.layoutEvidence.layout!==x.layout||!fullShelf(v.stock)||!fullShelf(prior.stock)||!near(v.environment,m.environment)||!near(v.efficiency,m.efficiency))continue;const y=cfg.mode==='Profit'?v.profit:v.revenue;if(!Number.isFinite(y))continue;if(!bins.has(x.layout))bins.set(x.layout,{counts:x.counts,rows:[]});bins.get(x.layout).rows.push({day:v.reportDay,shop:y});}
 const baseline=bins.get(cur.layout)?.rows||[];let best=null;for(const [mix,g] of bins){if(mix===cur.layout)continue;const evidence=shopEvidence(baseline,g.rows);if(!evidence.ok||best&&evidence.delta<=best.delta)continue;const proposal=staffing(m,g.counts);if(!proposal.moves.length)continue;best={...evidence,moves:proposal.moves,counts:g.counts,n0:baseline.length,n1:g.rows.length};}return best;
}

function inspectTest(test, m, history, settings, now = Date.now()) {
  if (!test) return null;
  if(m.ledgerStatus==='Unverified')return {phase:'measuring',text:'Waiting for reconciled daily product sales; no new recommendation.'};
  const current = test.kind === 'Price' ? m.stock.find(s => s.name === test.product)?.price : m.ad;
  if (test.status === 'planned') return {phase: 'planned', current, text: 'Set ' + (test.product || 'daily advertising') + ' to ' + money(test.to) + ' using Torn, then refresh. No change has been made by this script.'};
  if (current !== test.to) return {phase: 'interrupted', text: 'The tested setting changed. Cancel this test or restore its planned value before drawing conclusions.'};
  const initial=test.controls;
  if(!initial||rosterSignature(m.employees)!==initial.roster||m.rating!==initial.rating||!!settings.pricingEducation!==initial.pricingEducation||!!settings.productEducation!==!!initial.productEducation||!near(m.efficiency,initial.efficiency)||!near(m.environment,initial.environment)||(test.kind==='Price'&&m.ad!==initial.ad)||!initial.prices.every(([name,price])=>(test.kind==='Price'&&name===test.product)||m.stock.find(s=>s.name===name)?.price===price))return {phase:'interrupted',text:'Staffing, other prices, advertising, rating, or operating conditions changed. Close this experiment and establish a new baseline.'};
  const allReports=trustedReports(history,now),dates=new Map(allReports.map(h=>[h.reportDay,h]));
  const reports = allReports.filter(h => h.reportDay >= test.firstFullDay && sameContext(h, m, test.kind, test.product, settings));
  // Compare against the recorded starting controls, not only against today's settings.
  const accepted = reports.filter(h => {
    const controls = test.controls;
    if (!controls || h.roster !== controls.roster || h.rating !== controls.rating || h.pricingEducation !== controls.pricingEducation || !near(h.efficiency, controls.efficiency) || !near(h.environment, controls.environment)) return false;
    if (test.kind === 'Price' && h.ad !== controls.ad) return false;
    return controls.prices.every(([name, price]) => test.kind === 'Price' && name === test.product || h.stock.find(s => s.name === name)?.currentPrice === price);
  }).map(h => {
    if (test.kind === 'Advertising') {
      if (h.ad !== test.to || h.revenue === null || h.profit === null || h.stock.some(s => !(s.stock > 0) || s.price !== s.currentPrice)) return null;
      return {day:h.reportDay,shop:test.objective==='contribution'?h.profit:h.revenue,worth:h.revenue,contribution:h.profit};
    }
    const s = h.stock.find(x => x.name === test.product);
    if(observedUnitPrice(s,h,dates.get(isoDay(Date.parse(h.reportDay+'T12:00:00Z')-86400000)),test.product)!==test.to)return null;
    if(!fullShelf(h.stock))return null;return {day:h.reportDay,shop:test.objective==='contribution'?h.profit:h.revenue,worth: s.worth, contribution: s.worth - s.sold * s.cost};
  }).filter(Boolean);
  if (accepted.length < 3) return {phase: 'measuring', n: accepted.length, text: accepted.length + ' comparable full report(s); need all seven weekdays. The change day and mixed-setting reports are excluded.'};
  const objective=test.objective, pre=test.before.map(s=>s[objective]), post=accepted.slice(0,7).map(s=>s[objective]);if(![...pre,...post].every(Number.isFinite))return {phase:'interrupted',text:'Missing comparable objective values.'};const before=median(pre),after=median(post);
  if (!Number.isFinite(before) || !Number.isFinite(after)) return {phase: 'interrupted', text: 'Missing baseline totals; do not infer an improvement.'};
  const threshold = Math.max(1, Math.abs(before) * 0.03,median(pre.map(v=>Math.abs(v-before)))+median(post.map(v=>Math.abs(v-after)))), delta = after - before;
  if (Math.abs(delta) <= threshold && accepted.length < 6) return {phase: 'measuring', n: accepted.length, text: 'The median change has not cleared the noise and 3% guardrails. Hold until six comparable reports.'};
  if(test.kind==='Price'||test.kind==='Advertising'){
    const liveShelf=fullShelf(m.stock);if(!liveShelf)return {phase:'interrupted',text:'Out-of-stock or incomplete current inventory; no experiment decision.'};
    if(!shopEvidence(test.before,test.before).complete || test.before.some(r=>!Number.isFinite(r.shop)))return {phase:'inconclusive',text:'Legacy trial lacks a whole-shop weekday baseline. Archive without a new recommendation.'};
    const comparison=shopEvidence(test.before,accepted);if(!comparison.complete)return {phase:'measuring',n:accepted.length,text:'Collect comparable reports for all seven weekdays at both settings. No change recommended yet.'};
    if(delta>threshold&&!comparison.ok)return {phase:'inconclusive',text:'The whole-shop objective did not clear the matched-weekday checks. No change recommended.'};
    if(Math.abs(delta)<=threshold)return {phase:'inconclusive',text:'Comparable prices are within the observed noise. No change recommended.'};
    if(delta < -threshold && !shopEvidence(accepted,test.before).ok)return {phase:'inconclusive',text:'The shop-wide evidence does not support reverting this setting. No change recommended.'};
  }
  const keep = delta > threshold;
  return {phase: 'complete', n: accepted.length, keep, target: keep ? test.to : test.from, delta, before, after,
    text: (keep ? 'Keep ' : 'Return to ') + money(keep ? test.to : test.from) + '. Median observed daily ' + (objective === 'worth' ? 'revenue' : 'replacement-cost contribution') + ' changed by ' + money(delta) + '; this is observational evidence, not causal proof.'};
}

// Train sales: separate local, company-scoped accounting. No payments or gameplay requests.
const TL_SCHEMA=2;
const tlDay=(ms=Date.now())=>new Date(ms).toISOString().slice(0,10);
const tlOK=(test,text)=>{if(!test)throw Error(text);};
const tlNum=(v,max,min=0)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const tlDate=d=>typeof d==='string'&&/^20\d\d-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&tlDay(Date.parse(d+'T00:00:00Z'))===d&&d<=tlDay();
const tlId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{8,80}$/.test(id);
const tlNewId=()=>typeof crypto.randomUUID==='function'?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
const tlEmpty=id=>({schema:TL_SCHEMA,company:id,rev:0,sales:[],days:{}});
// A term is one booked package. It never posts an automatic renewal, payment or delivery.
const TL_TERMS=Object.freeze({once:'One-time',week:'Weekly',month:'Monthly'});
function tlCalendar(d){return typeof d==='string'&&/^20\d\d-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&tlDay(Date.parse(d+'T00:00:00Z'))===d;}
function tlPeriod(term,start){
 tlOK(['week','month'].includes(term)&&tlCalendar(start),'Enter a valid package start date (TCT).');
 const [y,m,d]=start.split('-').map(Number);
 // Last day inclusive. If the anniversary does not exist next month, include its final day.
 const last=term==='week'?Date.UTC(y,m-1,d+6):Date.UTC(y,m,Math.min(d-1,new Date(Date.UTC(y,m+1,0)).getUTCDate()));
 return {start,end:tlDay(last)};
}
function tlTerms(s){return s.term===undefined?'Unspecified (older sale)':TL_TERMS[s.term];}
function tlWindow(s){if(!['week','month'].includes(s.term))return '';const a=tlPeriod(s.term,s.start);return a.start+' to '+a.end;}
const tlAmount=s=>s.pricing==='flat'?s.flat:s.qty*s.unit;
const tlRate=s=>s.pricing==='flat'?money(s.flat)+' per package':money(s.unit)+' per train';
function tlTotals(s){let given=0,paid=0;for(const e of s.events)if(!e.void){if(e.kind==='delivery')given+=e.n;else paid+=e.n;}return {given,paid,owed:s.void?0:s.qty-given,due:s.void?0:tlAmount(s)-paid};}
function tlValidate(b,id){
 // Earlier sales contain no term. Retain the original IDs, amounts and events rather than guessing.
 if(b&&b.schema===1){tlOK(Array.isArray(b.sales)&&b.sales.every(s=>s&&s.term===undefined&&s.pricing===undefined&&s.flat===undefined&&s.start===undefined),'Unrecognized version 1 ledger.');b={...b,schema:TL_SCHEMA};}
 tlOK(b&&b.schema===TL_SCHEMA&&tlNum(id,9999999999,1)&&b.company===id&&tlNum(b.rev,1e12)&&Array.isArray(b.sales)&&b.sales.length<=20000&&b.days&&Object.getPrototypeOf(b.days)===Object.prototype,'Invalid train ledger or wrong company.');
 const ids=new Set();let combinedValue=0;const unique=k=>{tlOK(tlId(k)&&!ids.has(k),'Duplicate or invalid train entry ID.');ids.add(k);};
 for(const s of b.sales){tlOK(s&&typeof s==='object','Invalid sale.');unique(s.id);tlOK(tlDate(s.day)&&typeof s.buyer==='string'&&s.buyer.trim()===s.buyer&&s.buyer.length>=1&&s.buyer.length<=64&&!/[\u0000-\u001f\u007f]/.test(s.buyer)&&typeof s.player==='string'&&/^(?:[1-9]\d{0,9})?$/.test(s.player),'Check the sale date, buyer name or player ID.');
 const period=['week','month'].includes(s.term);
 tlOK((s.term===undefined||(typeof s.term==='string'&&Object.prototype.hasOwnProperty.call(TL_TERMS,s.term)))&&(period?tlCalendar(s.start):s.start==null),'Invalid train sale term or coverage date.');
 tlOK(s.pricing===undefined||s.pricing==='unit'||s.pricing==='flat','Invalid train price basis.');
 const validPrice=s.pricing==='flat'?s.unit==null&&tlNum(s.flat,1e13,1):tlNum(s.unit,1e9,1)&&s.flat==null;
 tlOK(tlNum(s.qty,10000,1)&&validPrice&&tlNum(s.at,Date.now()+300000,1)&&typeof s.void==='boolean'&&Array.isArray(s.events)&&s.events.length<=20000,'Invalid quantity, unit price or sale record.');combinedValue+=tlAmount(s);tlOK(Number.isSafeInteger(combinedValue),'Ledger amount is too large.');
 for(const e of s.events){unique(e.id);tlOK(tlDate(e.day)&&e.day>=s.day&&['delivery','payment'].includes(e.kind)&&tlNum(e.n,e.kind==='delivery'?s.qty:tlAmount(s),1)&&tlNum(e.at,Date.now()+300000,1)&&typeof e.void==='boolean','Invalid payment/delivery amount or date.');}
 const t=tlTotals(s);tlOK(t.given<=s.qty&&t.paid<=tlAmount(s),'Cannot record more than the remaining quantity or amount.');tlOK(!s.void||(!t.given&&!t.paid),'Reverse deliveries and payments before voiding their sale.');}
 for(const [d,o] of Object.entries(b.days)){tlOK(tlDate(d)&&o&&Array.isArray(o)&&o.length>=1&&o.length<=2,'Invalid bank history.');for(const s of o)tlOK(tlNum(s.at,Date.now()+300000,1)&&tlDay(s.at)===d&&tlNum(s.bank,20)&&(s.expected===null||tlNum(s.expected,100)),'Invalid bank observation.');tlOK(o.length<2||o[0].at<o[1].at,'Invalid bank observation order.');}return b;
}
function tlGain(m){const base=number(m.rating);if(!m.c||number(m.c.employees_hired)!==m.employees?.length)return {base,bonus:null,total:null};if(!tlNum(base,10))return {base:null,bonus:null,total:null};let ee=0;for(const e of m.employees){const a=category.abilities[roleName(e.position)];if((!a||a==='unknown')&&!/^unassigned$/i.test(e.position||''))return {base,bonus:null,total:null};if(a!=='trainer')continue;const n=number(e.effectiveness?.total);if(n===null)return {base,bonus:null,total:null};ee+=n;}const bonus=Math.round(ee/100);return {base,bonus,total:base+bonus};}
function tlObserve(b,m,at){if(!tlNum(m.trains,20))return false;const d=tlDay(at),a=[...(b.days[d]||[]),{at,bank:m.trains,expected:tlGain(m).total}].sort((x,y)=>x.at-y.at);b.days[d]=a[0].at===a.at(-1).at?[a.at(-1)]:[a[0],a.at(-1)];return true;}
function tlSummary(b,date){const rows=b.sales.filter(s=>!s.void);let units=0,booked=0,receipts=0,deliveries=0,owed=0,due=0;for(const s of rows){const z=tlTotals(s);owed+=z.owed;due+=z.due;if(s.day===date){units+=s.qty;booked+=tlAmount(s);}for(const e of s.events)if(!e.void&&e.day===date){if(e.kind==='delivery')deliveries+=e.n;else receipts+=e.n;}}return {units,booked,receipts,deliveries,owed,due,observation:b.days[date]?.at(-1)||null};}
function tlCapacity(b,bank,at){if(!b||!tlNum(bank,20)||!Number.isFinite(at)||at<=0)return null;let owed=0,after=0;for(const s of b.sales)if(!s.void){owed+=tlTotals(s).owed;for(const e of s.events)if(!e.void&&e.kind==='delivery'&&e.at>at&&e.day>=tlDay(at))after+=e.n;}return {bank,owed,after,free:Math.max(0,bank-owed-after),short:Math.max(0,owed+after-bank)};}
function tlEntry(kind,n,day){return {id:tlNewId(),kind,n,day,at:Date.now(),void:false};}
function tlCsv(b){const lines=[['TCT date','Record','Sale ID','Buyer','Torn ID','Quantity','Price per train (Torn $)','Booked value (Torn $)','Payment received (Torn $)','Bank observed','Expected daily gain','Observed UTC','Void','Sale term','Coverage start TCT','Coverage end TCT (inclusive)','Price basis','Flat package price (Torn $)']];for(const [date,obs] of Object.entries(b.days))for(const o of obs)lines.push([date,'API observation','','','','','','','',o.bank,o.expected,new Date(o.at).toISOString(),'','','','','','']);for(const s of b.sales){const end=['week','month'].includes(s.term)?tlPeriod(s.term,s.start).end:'';const terms=[tlTerms(s),s.start||'',end,s.pricing==='flat'?'Per package':'Per train',s.flat??''];lines.push([s.day,'Sale',s.id,s.buyer,s.player,s.qty,s.unit,tlAmount(s),'','','','',s.void?'Yes':'No',...terms]);for(const e of s.events)lines.push([e.day,e.kind,s.id,s.buyer,s.player,e.kind==='delivery'?e.n:'',s.unit,'',e.kind==='payment'?e.n:'','','','',e.void?'Yes':'No',...terms]);}const h=lines.shift();lines.sort((a,z)=>String(a[0]).localeCompare(z[0]));const q=v=>{let text=v==null?'':String(v);if(typeof v==='string'&&/^\s*[=+@-]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';};return '\ufeff'+[h,...lines].map(row=>row.map(q).join(',')).join('\r\n')+'\r\n';}
// Serialize each update against the latest committed revision. A stale tab can never overwrite another sale.
let tlDbFlight=null,tlBook=null,tlError='',tlPicked=null,tlDraftSale=false;
async function tlAccess(id,modify=null,expected=null){const token=session;assertDirector(token,id);const db=await getDb();assertDirector(token,id);return new Promise((resolve,reject)=>{const tx=db.transaction('books',modify?'readwrite':'readonly'),store=tx.objectStore('books');let result,issue;const q=store.get(scope(token));q.onsuccess=()=>{try{assertDirector(token,id);result=tlValidate(q.result??tlEmpty(id),id);if(!modify)return;if(expected!==null&&result.rev!==expected)throw Error('Ledger changed in another tab. Reload the ledger before editing.');if(modify(result)!==false){result.rev++;tlValidate(result,id);store.put(result,scope(token));}}catch(e){issue=e;tx.abort();}};tx.oncomplete=()=>resolve(result);tx.onabort=()=>reject(issue||Error('Ledger write failed; nothing was committed.'));});}
async function tlLoad(id,observation=null){const token=session;try{const b=await tlAccess(id,observation?x=>tlObserve(x,observation.model,observation.at):null);if(session===token){tlBook=b;tlError='';}}catch(e){if(session===token){tlBook=null;tlError=e.message;}}}
async function tlCommit(button,change,msg,revision){if(button.disabled||!tlBook||!isDirector())return;const token=session,id=companyId;button.disabled=true;try{const b=await tlAccess(id,change,revision);if(session===token){tlBook=b;tlDraftSale=false;draw();status.textContent=msg;}}catch(e){if(session===token){await tlLoad(id);draw();status.textContent=e.message;}}finally{button.disabled=false;}}
function tlInt(text,max,min=1){const str=String(text).trim();if(!/^\d+$/.test(str)||!tlNum(Number(str),max,min))throw Error('Enter a whole number between '+min+' and '+max.toLocaleString()+'.');return Number(str);}
function tlRowInput(box,title,val,type='text'){const field=input(box,title,val,type);field.autocomplete='off';if(type==='date')field.max=tlDay();return field;}
function tlDo(box,label,fn,style){let button=action(box,label,async()=>{try{await fn(button);}catch(e){status.textContent=e.message;}},style);return button;}
function tlTermFields(parent,existing,defaultStart){
 const term=select(parent,'Sale term',Object.values(TL_TERMS),existing?.term?TL_TERMS[existing.term]:'One-time');
 const box=el('div',null,parent),start=tlRowInput(box,'Package starts (TCT)',existing?.start||defaultStart,'date');
 start.removeAttribute('max');const hint=note(box,'');
 const value=()=>Object.keys(TL_TERMS).find(k=>TL_TERMS[k]===term.value);
 function paint(){const k=value();box.hidden=k==='once';if(!box.hidden){try{const range=tlPeriod(k,start.value);hint.textContent='Covers '+range.start+' through '+range.end+' (inclusive, TCT).';}catch{hint.textContent='Choose the first day covered.';}}}
 term.addEventListener('change',paint);start.addEventListener('input',paint);paint();
 return {term,start,read:()=>{const k=value();tlOK(k,'Choose a sale term.');if(k==='once')return {term:k,start:null};return {term:k,start:tlPeriod(k,start.value).start};},paint};
}
function tlScreen(){
 const book=tlBook&&tlBook.company===companyId?tlBook:null;
 const hero=section(body,'Train desk','SALES & DELIVERY');if(!book){note(hero,tlError||'Ledger not yet loaded. No train balances are assumed.','warning');action(hero,'Reload ledger',async()=>{await tlLoad(companyId);draw();});return;}
 const revision=book.rev,today=tlDay(),selected=tlPicked||today,summary=tlSummary(book,selected),calc=tlGain(model),cap=tlCapacity(book,model.trains,observedAt);
 const top=cls('div','gkc-metrics',null,hero);metric(top,'Bank at refresh',cap?String(cap.bank)+'/20':'Unknown');metric(top,'Owed to buyers',summary.owed.toLocaleString());metric(top,'Uncommitted estimate',cap?String(cap.free):'Unknown');metric(top,'Est. / close',calc.total===null?'Unknown':String(calc.total));
 note(hero,'Bank last read: '+new Date(observedAt).toISOString().slice(0,16).replace('T',' ')+' TCT. Planning estimate (not a bank reading): '+(calc.base??'?')+' stars + '+(calc.bonus??'?')+' from Trainer-ability roles. Bonus uses rounded effectiveness / 100; validate against closes. Actual accrual can be limited by the 20-train cap.');
 if(cap&&cap.short)note(hero,cap.short+' committed train(s) are not covered by the last observed bank after logged deliveries.','warning');
 if(cap&&cap.after)note(hero,cap.after+' train(s) logged as delivered since this reading. Refresh to reconcile the bank.');
 note(hero,'No money is moved and no employee is trained here. Record what you agreed and what actually happened in Torn.');
 const create=action(hero,tlDraftSale?'Close sale form':'Record a sale',()=>{tlDraftSale=!tlDraftSale;draw();},'primary');
 if(tlDraftSale){const box=section(body,'Record a train sale','LOCAL BOOKING');const roster=el('select',null,el('label','Roster buyer ',box));roster.appendChild(el('option','Choose employee or type a name'));for(const e of model.employees){const o=el('option',e.name+' ['+e.id+']',roster);o.value=String(e.id);}
 const buyer=tlRowInput(box,'Buyer name',''),player=tlRowInput(box,'Torn ID (optional)','');
 const date=tlRowInput(box,'Purchase date (TCT)',selected,'date'),terms=tlTermFields(box,null,date.value);
 let customStart=false;terms.start.addEventListener('input',()=>{customStart=true;});date.onchange=()=>{if(!customStart){terms.start.value=date.value;terms.paint();}};
 const qty=tlRowInput(box,'Trains bought',1,'number');qty.min=1;qty.step=1;
 note(box,'Enter the total trains promised for this one booking, not a daily quantity. Book another sale to renew.');
 const basis=select(box,'Charge by',['Per train','Flat package price'],'Per train');
 const unitBox=el('div',null,box),flatBox=el('div',null,box);
 const unit=tlRowInput(unitBox,'Price per train (Torn $)','','number'),flat=tlRowInput(flatBox,'Total package price (Torn $)','','number');unit.min=flat.min=1;unit.step=flat.step=1;
 roster.onchange=()=>{const e=model.employees.find(x=>String(x.id)===roster.value);if(e){buyer.value=e.name;player.value=String(e.id);}};
 const check=(text)=>{const l=el('label',null,box),c=el('input',null,l);c.type='checkbox';l.appendChild(document.createTextNode(' '+text));return c;};const paid=check('Already paid in full on the purchase date'),given=check('Already delivered in full on the purchase date');
 const quote=note(box,'');function prices(){return basis.value==='Flat package price'?{pricing:'flat',unit:null,flat:tlInt(flat.value,1e13)}:{pricing:'unit',unit:tlInt(unit.value,1e9)};}
 function preview(){const pkg=basis.value==='Flat package price';unitBox.hidden=pkg;flatBox.hidden=!pkg;try{const q=tlInt(qty.value,10000),amount=tlAmount({qty:q,...prices()});quote.textContent='Sale total: '+money(amount)+(cap&&q>cap.free?' • Part or all of this order is a future commitment.':'');}catch{quote.textContent=pkg?'Enter the total charge for the whole package.':'Enter a valid quantity and price per train.';}}
 qty.oninput=unit.oninput=flat.oninput=basis.onchange=preview;preview();
 tlDo(box,'Save sale',async button=>{const q=tlInt(qty.value,10000),d=date.value;const s={id:tlNewId(),buyer:buyer.value.trim(),player:player.value.trim(),qty:q,...prices(),...terms.read(),day:d,at:Date.now(),void:false,events:[]};if(paid.checked)s.events.push(tlEntry('payment',tlAmount(s),d));if(given.checked)s.events.push(tlEntry('delivery',q,d));await tlCommit(button,b=>{b.sales.push(s);},'Sale saved: '+q+' train(s) for '+s.buyer+' • '+tlTerms(s)+' • '+money(tlAmount(s))+' total.',revision);},'primary');}
 const sectionDay=section(body,'Daily activity','TORN CALENDAR DAY · 00:00–23:59 TCT');const picker=tlRowInput(sectionDay,'View date',selected,'date');picker.onchange=()=>{if(tlDate(picker.value)){tlPicked=picker.value;tlDraftSale=false;draw();}};
 const g=cls('div','gkc-metrics',null,sectionDay);metric(g,'Trains bought',summary.units);metric(g,'Sales booked',money(summary.booked));metric(g,'Money received',money(summary.receipts));metric(g,'Delivered (logged)',summary.deliveries);
 const obs=book.days[selected];note(sectionDay,obs?'Bank: first read '+obs[0].bank+' at '+new Date(obs[0].at).toISOString().slice(11,16)+' TCT; last read '+obs.at(-1).bank+' at '+new Date(obs.at(-1).at).toISOString().slice(11,16)+' TCT. These are readings, not opening/closing balances.':'No API bank reading was saved for this date.');
 if(obs)note(sectionDay,'Expected generation at the last reading: '+(obs.at(-1).expected??'Unknown')+' trains per close before the cap.');
 const sold=book.sales.filter(s=>!s.void&&s.day===selected);if(sold.length)table(sectionDay,['Buyer','Term / coverage (TCT)','Bought','Rate','Sale total'],sold.map(s=>[s.buyer+(s.player?' ['+s.player+']':''),[tlTerms(s),tlWindow(s)].filter(Boolean).join(' · '),s.qty,tlRate(s),money(tlAmount(s))]));else note(sectionDay,'No sales recorded for this date.');
 const cash=book.sales.flatMap(s=>s.void?[]:s.events.filter(e=>!e.void&&e.day===selected).map(e=>[s.buyer,e.kind==='delivery'?'Delivered':'Payment',e.kind==='delivery'?String(e.n)+' train(s)':money(e.n)]));if(cash.length)table(sectionDay,['Buyer','Activity','Quantity / cash'],cash);
 const work=section(body,'Buyer balances','ALL DATES');note(work,summary.owed+' train(s) still owed • '+money(summary.due)+' still to collect. Sale proceeds stay separate from company sales.');
 const rows=[...book.sales].reverse().filter(s=>!s.void);const open=rows.filter(s=>{const t=tlTotals(s);return t.due||t.owed;});if(!open.length)note(work,'No outstanding sales.');
 function saleCard(parent,s){const t=tlTotals(s),card=disclosure(parent,s.buyer+(s.player?' ['+s.player+']':'')+' · '+tlTerms(s)+' · '+t.owed+' owed · '+money(t.due)+' unpaid');note(card,'Booked '+s.day+' · '+s.qty+' trains · '+tlRate(s)+' · '+money(tlAmount(s))+' total'+' · '+t.given+' delivered · '+money(t.paid)+' received.');if(tlWindow(s))note(card,'Coverage: '+tlWindow(s)+' (inclusive, TCT). Unfulfilled trains remain owed after the term ends.');
 const edit=disclosure(card,'Edit sale term');note(edit,'Change the term or coverage dates only. Quantity, charges, payments and deliveries stay unchanged.');
 edit.addEventListener('toggle',()=>{if(!edit.open||edit.dataset.ready)return;edit.dataset.ready='1';const f=tlTermFields(edit,s,s.day);tlDo(edit,'Save sale term',async btn=>{const change=f.read();await tlCommit(btn,b=>Object.assign(b.sales.find(x=>x.id===s.id),change),'Sale term updated. Amounts unchanged.',revision);});});
 if(t.due||t.owed){const dates=tlRowInput(card,'Activity date (TCT)',today,'date');dates.min=s.day;
 for(const [kind,remaining,label] of [['delivery',t.owed,'Trains delivered'],['payment',t.due,'Payment received ($)']]){if(!remaining)continue;const field=tlRowInput(card,label,kind==='delivery'?1:remaining,'number');field.min=1;field.max=remaining;tlDo(card,kind==='delivery'?'Log delivery':'Log payment',async btn=>{const n=tlInt(field.value,remaining),d=dates.value;tlOK(tlDate(d)&&d>=s.day,'Activity date must be on or after purchase and not in the future.');await tlCommit(btn,b=>{b.sales.find(x=>x.id===s.id).events.push(tlEntry(kind,n,d));},kind==='delivery'?'Delivery logged. No in-game train was issued.':'Payment logged. No in-game transfer was made.',revision);});}}
 for(const e of s.events.filter(e=>!e.void)){const row=el('div',null,card);note(row,e.day+' • '+(e.kind==='delivery'?e.n+' delivered':money(e.n)+' received'));tlDo(row,'Reverse '+e.kind,btn=>{if(confirm('Reverse this ledger entry only? No Torn action will be reversed.'))return tlCommit(btn,b=>{b.sales.find(x=>x.id===s.id).events.find(x=>x.id===e.id).void=true;},'Entry reversed.',revision);});}
 if(!t.paid&&!t.given)tlDo(card,'Void mistaken sale',btn=>{if(confirm('Void this sale and remove it from totals?'))return tlCommit(btn,b=>{b.sales.find(x=>x.id===s.id).void=true;},'Sale voided.',revision);});}
 for(const s of open)saleCard(work,s);const closed=disclosure(work,'Completed sales for selected date');for(const s of rows.filter(s=>s.day===selected&&!tlTotals(s).owed&&!tlTotals(s).due))saleCard(closed,s);
 const hist=disclosure(body,'History and private exports');const days=[...new Set([today,...Object.keys(book.days),...rows.flatMap(s=>[s.day,...s.events.filter(e=>!e.void).map(e=>e.day)])])].sort().reverse();table(hist,['TCT day','Last bank','Bought','Booked $','Received $'],days.slice(0,30).map(d=>{const x=tlSummary(book,d);return [d,x.observation?.bank??'—',x.units,money(x.booked),money(x.receipts)];}));note(hist,'Latest 30 recorded dates above. Use View date for older records. Export contains the complete ledger.');
 action(hist,'Export train ledger CSV',()=>downloadText(tlCsv(book),'company-'+companyId+'-train-sales.csv','text/csv;charset=utf-8'));
 action(hist,'Back up train ledger',()=>downloadText(JSON.stringify({app:'gkc-train-ledger',owner:session.actor,book}),'company-'+companyId+'-train-backup.json'));
 const restore=el('input',null,el('label','Restore a train ledger backup for this company ',hist));restore.type='file';restore.accept='.json,application/json';restore.onchange=async()=>{try{const f=restore.files[0];if(!f)return;tlOK(f.size<=10000000,'File too large.');const j=JSON.parse(await f.text());tlOK(j.app==='gkc-train-ledger'&&j.owner===session.actor,'Not an owner train backup.');tlValidate(j.book,companyId);if(!confirm('Replace this company train ledger with the backup? Export the current ledger first.'))return;await tlCommit(restore,b=>{b.sales=j.book.sales;b.days=j.book.days;},'Train ledger restored.',revision);}catch(e){status.textContent=e.message;}};
 tlDo(hist,'Erase this train ledger',btn=>{if(confirm('Erase ALL sales, payments, deliveries and bank readings for this company on this device? Back up first.'))return tlCommit(btn,b=>{b.sales=[];b.days={};},'Train ledger erased.',revision);});
 note(hist,'Local to this Torn browser profile (IndexedDB), not synced across devices. Back up here before clearing site data. No key is exported.');
}


const PDA_KEY='###PDA-APIKEY###', validKey=k=>typeof k==='string'&&/^[A-Za-z0-9]{16}$/.test(k);
const active=networkActive,gmXhr=typeof GM_xmlhttpRequest==='function'?GM_xmlhttpRequest:typeof GM!=='undefined'&&GM?(GM.xmlHttpRequest||GM.xmlhttpRequest):null;
let root=null,body=null,status=null,tab='Today',key='',session=null,epoch=0,companyId=null,model=null,observedAt=0,busy=false,warning='',tabTimer=null,bench=null,history=[],cacheCatalog=null;
const defaults={mode:'Growth',days:3,reserve:7,pricingEducation:false,productEducation:false,adCapPercent:10};let cfg={...defaults};
let trial=null,trialLog=[],savedTrialRev=0;
let dbFlight=null;function getDb(){if(dbFlight)return dbFlight;dbFlight=new Promise((resolve,reject)=>{const req=indexedDB.open('gk-company-desk-v4',1);req.onupgradeneeded=()=>{req.result.createObjectStore('books');req.result.createObjectStore('reports');req.result.createObjectStore('settings');req.result.createObjectStore('trials');};req.onblocked=req.onerror=()=>reject(Error('Local storage unavailable. Close competing tabs or check device storage.'));req.onsuccess=()=>{req.result.onversionchange=()=>{req.result.close();dbFlight=null;};resolve(req.result);};}).catch(e=>{dbFlight=null;throw e;});return dbFlight;}
const scope=t=>t.actor+':'+t.company+':'+t.type;
const isDirector=()=>session?.tier==='director'&&session.expires>Date.now();
function assertDirector(t,id){if(!t||session!==t||!isDirector()||t.company!==id)throw Error('This director session expired. Verify your key again.');}
async function records(t,storeName,change=null){assertDirector(t,t.company);const db=await getDb();assertDirector(t,t.company);return new Promise((resolve,reject)=>{const tx=db.transaction(storeName,change?'readwrite':'readonly'),os=tx.objectStore(storeName),q=os.get(scope(t));let v,e;q.onsuccess=()=>{try{assertDirector(t,t.company);v=q.result;if(change){v=change(v);os.put(v,scope(t));}}catch(err){e=err;tx.abort();}};tx.oncomplete=()=>resolve(v);tx.onabort=()=>reject(e||Error('Local save failed.'));});}
function appendReport(rows,row){const items=Array.isArray(rows)?rows:[];if(!row.reportSettled)return items;const old=items.find(h=>h.reportDay===row.reportDay);if(old&&old.at>row.at)return items;row.contextChanged=!!(old&&(old.contextChanged||old.context!==row.context));return [...items.filter(h=>h.reportDay!==row.reportDay),row].sort((a,b)=>a.reportDay.localeCompare(b.reportDay)).slice(-90);}
const calls=[];let retryAt=0;
function request(path,k){const ok=/^(?:user\/\?selections=profile|torn\/\?selections=companies|company\/[1-9]\d{0,9}\?selections=(?:profile|profile,detailed,employees,stock)|v2\/company\/snapshot)$/.test(path);if(!ok||!active()||!validKey(k))return Promise.reject(Error('Use a valid key in the foreground Torn tab.'));
 const now=Date.now();while(calls.length&&calls[0]<=now-60000)calls.shift();if(now<retryAt||calls.length>=6)return Promise.reject(Error('Request budget reached. Retry in one minute.'));calls.push(now);
 const csv=path.startsWith('v2/'),url='https://api.torn.com/'+path+(csv?'?':'&')+'comment=GKCompanyDesk',headers={Accept:csv?'text/csv':'application/json',Authorization:'ApiKey '+k};
 return new Promise((resolve,reject)=>{let handle,done=false;const finish=(err,val)=>{if(done)return;done=true;clearTimeout(timer);err?reject(err):resolve(val);};const timer=setTimeout(()=>{finish(Error('Torn API timed out.'));try{handle?.abort?.();}catch{}},16000);
 const fail=()=>finish(Error('Torn API connection failed.'));const receive=r=>{if(done)return;try{if(r?.finalUrl&&new URL(r.finalUrl).origin!=='https://api.torn.com')throw Error('Unexpected API origin.');const http=Number(r?.status),raw=r?.responseText??r?.body;if(http===429){retryAt=Date.now()+60000;throw Error('Torn rate limit. Retry in one minute.');}if(csv&&http===200&&typeof raw==='string'&&!/^\s*[\[{]/.test(raw)){finish(null,raw);return;}let d=typeof raw==='string'?JSON.parse(raw):raw;if(d?.error){if(Number(d.error.code)===5)retryAt=Date.now()+60000;throw Error('Torn API error '+Number(d.error.code)+'. Check key access or retry after cooldown.');}if(http!==200||!d||Array.isArray(d)||typeof d!=='object')throw Error('Unexpected Torn response.');finish(null,d);}catch(e){finish(Error(e instanceof SyntaxError?'Torn did not return a readable response.':e.message));}};
 try{if(gmXhr){handle=gmXhr({method:'GET',url,headers,timeout:15000,anonymous:true,redirect:'error',onload:receive,onerror:fail,ontimeout:fail,onabort:fail});handle?.catch?.(fail);}else if(typeof PDA_httpGet==='function')Promise.resolve(PDA_httpGet(url,headers)).then(receive,fail);else finish(Error('No Torn PDA / userscript network permission.'));}catch{fail();}});}
function clearSession(){epoch++;clearTimeout(tabTimer);session=null;companyId=null;model=null;observedAt=0;bench=null;history=[];trial=null;trialLog=[];savedTrialRev=0;tlBook=null;tlError='';tlDraftSale=false;tlPicked=null;busy=false;cfg={...defaults};warning='';tab='Today';}
function lock(msg){clearSession();draw();if(status)status.textContent=msg;}
function validateRoster(m){return Number.isSafeInteger(number(m.c.employees_hired))&&number(m.c.employees_hired)===m.employees.length&&m.employees.every(e=>idOf(e.id))&&new Set(m.employees.map(e=>idOf(e.id))).size===m.employees.length;}
async function connect(k){if(busy||!validKey(k)){if(status)status.textContent=busy?'A request is running.':'Use a 16-character Torn API key.';return;}
 clearSession();key=k;busy=true;const generation=epoch;draw();status.textContent='Verifying faction and company with Torn...';const alive=()=>{if(epoch!==generation||key!==k||!root?.isConnected||!active())throw Error('Session changed. Reconnect to continue.');};
 try{await checkTabState();alive();const ident=identity(await request('user/?selections=profile',k));alive();const all=cacheCatalog&&Date.now()-cacheCatalog.at<86400000?cacheCatalog.data:await request('torn/?selections=companies',k);alive();cacheCatalog={data:all,at:Date.now()};
 let profile=null,details=null,tier='member',catOK=false;if(ident.company){profile=profileFor(ident,await request('company/'+ident.company+'?selections=profile',k));alive();ident.type=idOf(profile.company_type);tier=selectTier(ident,profile);
 try{loadCatalog(all,ident.type);catOK=true;}catch{loadCatalog({companies:{[ident.type]:{name:'Uncatalogued type '+ident.type}}},ident.type);warning='Missing company catalogue. Role, price and order recommendations are paused.';}
 if(tier==='director'){details=await request('company/'+ident.company+'?selections=profile,detailed,employees,stock',k);alive();const final=profileFor(ident,details);if(selectTier(ident,final)!=='director'||!details.company_detailed||typeof details.company_detailed!=='object'||(details.company_detailed.ID!=null&&idOf(details.company_detailed.ID)!==ident.company))throw Error('Torn did not confirm director access to this company.');profile=final;}}
 const t={...ident,tier,expires:Date.now()+10*60000,profile,catOK};session=t;companyId=t.company;
 if(tier==='director'){try{history=await records(t,'reports')||[];const saved=await records(t,'settings');if(saved)cfg=preferences(saved);}catch{warning+=' Local history unavailable; use fresh figures only.';}alive();assertDirector(t,companyId);observedAt=Date.now();model=normalize(details,history,cfg,observedAt);
 if(!validateRoster(model)){model.payroll=model.cost=model.expenses=model.profit=null;warning+=' Roster incomplete: no staffing, cost or order plan.';}
 const row=makeObservation(model,cfg,observedAt);row.layoutEvidence=captureMix(model);try{if(row.reportSettled)history=await records(t,'reports',h=>appendReport(h,row));}catch{warning+=' This report could not be saved.';}alive();await tlLoad(t.company,{model,at:observedAt});alive();try{const trials=await records(t,'trials',v=>advanceTrial(v,model));alive();applyTrial(trials);}catch{warning+=' Trial history unavailable.';}alive();}
 tab='Today';tabTimer=setTimeout(()=>{if(session===t)lock('Session expired. Verify again to view company records.');},Math.max(0,t.expires-Date.now()));draw();status.textContent=tier==='director'?'Verified director · reported figures are a snapshot, not live orders.':'Verified GK member · public information only.';
 }catch(e){if(epoch===generation){clearSession();draw();status.textContent=e.message;}}finally{if(generation===epoch){busy=false;drawHeaders();}}}
function preferences(s){const bounded=(v,lo,hi,d)=>Number.isFinite(number(v))?Math.max(lo,Math.min(hi,Math.round(number(v)))):d;return {...defaults,mode:s.mode==='Profit'?'Profit':'Growth',days:bounded(s.days,1,14,3),reserve:bounded(s.reserve,1,30,7),adCapPercent:bounded(s.adCapPercent,1,50,10)};}
async function peers(){if(busy||!session?.company||session.expires<=Date.now())return;const t=session;busy=true;drawHeaders();try{await checkTabState();if(session!==t)return;const text=await request('v2/company/snapshot',key);if(session!==t||t.expires<=Date.now()||!root?.isConnected)return;bench=snapshotCohorts(text,companyId);draw();status.textContent='Daily snapshot read; comparison is not a promotion threshold.';}catch(e){if(t===session)status.textContent=e.message;}finally{if(t===session){busy=false;drawHeaders();}}}
const el=(tag,text,parent)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(parent)parent.appendChild(n);return n;},btn=(parent,text,fn)=>{const b=el('button',text,parent);b.type='button';wireControl(b,fn);return b;},heading=(p,t)=>el('h3',t,p);

function advanceTrial(value,m){const v=value||{current:null,log:[],rev:0},x=v.current;if(!x||x.status!=='planned')return v;const actual=x.kind==='Price'?m.stock.find(s=>s.name===x.product)?.price:m.ad;if(actual!==x.to)return v;return {...v,rev:v.rev+1,current:{...x,status:'running',firstFullDay:firstFullReportDay(Date.now())}};}
function applyTrial(v){trial=v?.current||null;trialLog=Array.isArray(v?.log)?v.log:[];savedTrialRev=v?.rev||0;}
async function writeTrial(change){const t=session,rev=savedTrialRev;assertDirector(t,t.company);try{const val=await records(t,'trials',old=>{const v=old||{current:null,log:[],rev:0};if(v.rev!==rev)throw Error('Trial changed in another tab. Refresh before editing.');return {...change(v),rev:v.rev+1};});if(session!==t)return;applyTrial(val);draw();status.textContent='Trial record saved locally. No Torn setting was changed.';}catch(e){if(session===t)status.textContent=e.message;}}
function trialsUI(parent){const box=disclosure(parent,'Controlled price or advertising trial');if(trial){const review=inspectTest(trial,model,history,cfg);note(box,(trial.product||'Advertising')+': '+money(trial.from)+' → '+money(trial.to));note(box,review.text);action(box,'Archive / cancel this trial',()=>writeTrial(v=>({current:null,log:[...v.log,{...v.current,closedAt:Date.now(),result:review}].slice(-10)})));return;}
 note(box,'Optional. One change at a time. Nothing is submitted. Compare like weekdays and whole-company results, not just one product.');action(box,'Look for one measurable trial',()=>{if(Date.now()-observedAt>120000){status.textContent='Refresh the company before planning a test.';return;}const prices=pricingAdvice(model,history,cfg,null,Date.now(),trialLog,true),ads=advertisingAdvice(model,history,cfg,prices),one=prices.find(p=>p.proposal)?.proposal||ads.proposal;if(!one){status.textContent='No supported trial: keep settings unchanged and collect comparable closed reports.';return;}note(box,'Optional '+(one.product||'advertising')+' trial: '+money(one.from)+' → '+money(one.to)+'.');action(box,'Save this trial (manual changes only)',()=>writeTrial(v=>{if(v.current)throw Error('Archive your existing trial first.');return {...v,current:{...one,createdAt:Date.now(),status:'planned',controls:{roster:rosterSignature(model.employees),rating:model.rating,pricingEducation:!!cfg.pricingEducation,productEducation:!!cfg.productEducation,environment:model.environment,efficiency:model.efficiency,ad:model.ad,prices:model.stock.map(s=>[s.name,s.price])}}};}));});}

function table(root,hs,rs){const w=el('div',null,root);w.style.overflowX='auto';const t=el('table',null,w);const h=el('tr',null,t);hs.forEach(x=>el('th',x,h));rs.forEach(r=>{const tr=el('tr',null,t);r.forEach(x=>el('td',x??'—',tr));});}
function input(root,label,value,type='number'){const l=el('label',label+' ',root),i=el('input',null,l);i.type=type;i.value=value??'';return i;}
function select(root,label,values,value){const l=el('label',label+' ',root),s=el('select',null,l);s.setAttribute('aria-label',label);values.forEach(v=>{const o=el('option',v,s);o.value=v;});s.value=value;return s;}
function cls(tag,className,text,parent){const node=el(tag,text,parent);node.className=className;return node;}
function action(parent,label,fn,kind='secondary'){const node=btn(parent,label,fn);node.className='gkc-button gkc-'+kind;return node;}
function note(parent,text,kind='muted'){return cls('p','gkc-note gkc-'+kind,text,parent);}
function section(parent,title,kicker){const box=cls('section','gkc-section',null,parent);if(kicker)cls('span','gkc-eyebrow',kicker,box);heading(box,title);return box;}
function disclosure(parent,title){const box=cls('details','gkc-disclosure',null,parent);el('summary',title,box);return box;}
function metric(parent,label,value){const card=cls('div','gkc-metric',null,parent);cls('span','gkc-metric-label',label,card);cls('strong','gkc-metric-value',value,card);return card;}
function ageLabel(at){const minutes=Math.max(0,Math.floor((Date.now()-at)/60000));return minutes<1?'just now':minutes<60?minutes+'m ago':minutes<1440?Math.floor(minutes/60)+'h ago':Math.floor(minutes/1440)+'d ago';}
function injectCss(){
 let style=document.getElementById('gk-company-css');if(!style){style=document.createElement('style');style.id='gk-company-css';(document.head||document.documentElement).appendChild(style);}
 style.textContent=`
 #gk-company-desk{--gkc-bg:#0b1719;--gkc-card:#112326;--gkc-line:#294346;--gkc-text:#edf6f2;--gkc-dim:#a4bbb8;--gkc-accent:#e5c080;position:fixed!important;top:12px!important;bottom:12px!important;left:50%!important;right:auto!important;transform:translateX(-50%)!important;width:min(720px,calc(100vw - 24px))!important;max-height:calc(100dvh - 24px)!important;min-height:0!important;box-sizing:border-box!important;display:flex!important;flex-direction:column!important;background:var(--gkc-bg)!important;color:var(--gkc-text)!important;border:1px solid #476064!important;border-radius:20px!important;box-shadow:0 24px 80px #000b!important;padding:0!important;overflow:hidden!important;z-index:2147483646!important;font:14px/1.5 Arial,sans-serif!important;text-align:left!important;pointer-events:auto!important;isolation:isolate;overscroll-behavior:contain}
 #gk-company-desk *,#gk-company-desk *:before,#gk-company-desk *:after{box-sizing:border-box!important;text-shadow:none!important}
 #gk-company-desk [hidden]{display:none!important}
 #gk-company-desk h3,#gk-company-desk h4,#gk-company-desk p,#gk-company-desk strong,#gk-company-desk span,#gk-company-desk label,#gk-company-desk td,#gk-company-desk th,#gk-company-desk summary{color:inherit!important;background:none;max-width:100%;overflow-wrap:anywhere}
 #gk-company-desk h3{font-size:21px!important;line-height:1.25!important;letter-spacing:-.5px;margin:7px 0 10px!important;font-weight:700!important}
 #gk-company-desk p{margin:6px 0 12px!important;line-height:1.5!important}
 #gk-company-desk button{font:inherit!important;touch-action:manipulation!important;cursor:pointer!important;pointer-events:auto!important;text-align:center!important;letter-spacing:0!important;text-transform:none!important;white-space:normal!important;box-shadow:none!important;min-width:0!important;opacity:1}
 #gk-company-desk button:disabled{opacity:.45!important;cursor:not-allowed!important}
 #gk-company-desk .gkc-button{border:1px solid #446266!important;border-radius:10px!important;color:#eaf5f1!important;background:#193236!important;padding:10px 14px!important;margin:4px 0!important;min-height:44px!important;font-weight:600!important}
 #gk-company-desk .gkc-primary{background:#e5c080!important;color:#19282b!important;border-color:#e5c080!important}
 #gk-company-desk .gkc-icon{width:44px!important;height:44px!important;padding:4px!important;font-size:24px!important;background:transparent!important;border-color:transparent!important}
 #gk-company-desk button:focus-visible,#gk-company-desk summary:focus-visible,#gk-company-desk input:focus-visible,#gk-company-desk select:focus-visible{outline:2px solid #e5c080!important;outline-offset:2px!important}
 #gk-company-desk .gkc-header{display:flex!important;align-items:center;justify-content:space-between;gap:8px;flex:none;padding:15px 18px 9px;border-bottom:1px solid #20393d;background:#102024!important}
 #gk-company-desk .gkc-brand{display:flex;align-items:center;gap:10px;min-width:0}
 #gk-company-desk .gkc-emblem{display:grid;place-items:center;border:1px solid #6b7765;border-radius:10px;color:#e5c080!important;font:bold 23px Georgia,serif;width:42px;height:42px;flex:0 0 42px;background:#203335!important}
 #gk-company-desk .gkc-eyebrow{display:block;color:#afc2bd!important;font-size:10px!important;letter-spacing:1.7px;font-weight:bold}
 #gk-company-desk .gkc-wordmark{display:block;font-size:19px!important;letter-spacing:-.4px}
 #gk-company-desk .gkc-header-actions{display:flex;gap:0;align-items:center;flex:none}
 #gk-company-desk .gkc-toolbar{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 18px 5px;flex:none}
 #gk-company-desk .gkc-freshness{display:block;font-weight:bold;font-size:12px!important}
 #gk-company-desk .gkc-save-indicator{display:block;font-size:11px!important;color:#a6c7ba!important;margin-top:2px}
 #gk-company-desk .gkc-save-indicator[data-state=error]{color:#ffb4a2!important}
 #gk-company-desk .gkc-save-indicator[data-state=pending]{color:#e5c080!important}
 #gk-company-desk .gkc-viewbar{display:flex;justify-content:space-between;align-items:center;padding:10px 20px 4px;flex:none}
 #gk-company-desk .gkc-build{font-size:10px!important;color:#93aaa7!important}
 #gk-company-desk .gkc-body{flex:1 1 0%;overflow-y:auto!important;overflow-x:hidden!important;min-height:0;padding:5px 18px 20px;overscroll-behavior:contain;touch-action:pan-y;-webkit-overflow-scrolling:touch}
 #gk-company-desk .gkc-section{margin:8px 0 20px}
 #gk-company-desk .gkc-note{font-size:12px!important;color:var(--gkc-dim)!important;line-height:1.55!important}
 #gk-company-desk .gkc-warning{color:#f4d6a0!important;background:#392e1b!important;border:1px solid #766144;border-radius:10px;padding:10px}
 #gk-company-desk .gkc-context{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:7px 0 12px}
 #gk-company-desk .gkc-context-name{font-weight:bold;font-size:13px!important}
 #gk-company-desk .gkc-tag{display:inline-block;border:1px solid #375b5c;border-radius:6px;padding:3px 7px;font-size:10px!important;font-weight:bold;white-space:nowrap;color:#b8d6cd!important;background:#163032!important}
 #gk-company-desk .gkc-tag-change{color:#f3d49e!important;border-color:#716142;background:#372f21!important}
 #gk-company-desk .gkc-metrics{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin:15px 0}
 #gk-company-desk .gkc-metric{padding:13px 12px;border:1px solid #2e4c4e;border-radius:12px;background:#12272a!important;min-width:0}
 #gk-company-desk .gkc-metric-label{font-size:11px!important;color:#a3bdb8!important;display:block}
 #gk-company-desk .gkc-metric-value{font-size:23px!important;line-height:1.5!important;display:block;font-weight:700;letter-spacing:-.5px}
 #gk-company-desk .gkc-action-card,#gk-company-desk .gkc-person,#gk-company-desk .gkc-product,#gk-company-desk .gkc-advice{background:var(--gkc-card)!important;border:1px solid var(--gkc-line);border-radius:13px;padding:14px;margin:10px 0 14px}
 #gk-company-desk .gkc-card-title{display:flex;gap:10px;align-items:flex-start;margin-bottom:10px}
 #gk-company-desk .gkc-index{border-radius:6px;background:#233a38!important;color:#e5c080!important;min-width:28px;text-align:center;font-size:11px!important;padding:4px 5px;flex:0 0 28px}
 #gk-company-desk .gkc-card-title strong{font-size:16px!important;line-height:1.4}
 #gk-company-desk .gkc-action-card .gkc-button{width:100%;background:transparent!important;font-size:12px!important;min-height:40px!important}
 #gk-company-desk .gkc-row-between{display:flex;align-items:center;justify-content:space-between;gap:10px}
 #gk-company-desk .gkc-role-change{font-size:17px!important;font-weight:bold;color:#e5c080!important}
 #gk-company-desk .gkc-price-line{display:flex;align-items:baseline;gap:12px;margin-top:10px}
 #gk-company-desk .gkc-old-price{font-size:19px!important;color:#acc2bb!important}
 #gk-company-desk .gkc-new-price{font-size:29px!important;color:#f3d298!important;letter-spacing:-.5px}
 #gk-company-desk .gkc-arrow{color:#94aaa2!important}
 #gk-company-desk .gkc-stock-line{display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;font-size:11px!important;border-top:1px solid #2c4447;padding-top:10px;margin-top:10px}
 #gk-company-desk .gkc-disclosure{padding:10px 0;margin:8px 0;border-top:1px solid #2c4447}
 #gk-company-desk summary{font-weight:bold;font-size:12px!important;cursor:pointer;padding:7px 0}
 #gk-company-desk .gkc-order-total{display:block;font-size:30px!important;color:#e5c080!important}
 #gk-company-desk .gkc-ledger-row{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #274044;padding:10px 0;gap:12px;font-size:12px}
 #gk-company-desk label{display:block!important;margin:13px 0!important;font-size:12px!important;font-weight:600}
 #gk-company-desk input:not([type=checkbox]),#gk-company-desk select,#gk-company-desk textarea{display:block!important;width:100%!important;max-width:100%!important;border:1px solid #4b6867!important;border-radius:9px!important;background:#142e30!important;color:#f0f6f3!important;padding:11px!important;margin:6px 0!important;min-height:44px!important;font:14px Arial,sans-serif!important;box-shadow:none!important;pointer-events:auto!important}
 #gk-company-desk input[type=checkbox]{appearance:auto!important;position:static!important;width:19px!important;height:19px!important;vertical-align:middle!important;margin-right:7px!important;display:inline-block!important;opacity:1!important;accent-color:#e5c080;pointer-events:auto!important}
 #gk-company-desk table{width:100%;border-collapse:collapse;font-size:11px!important}
 #gk-company-desk th,#gk-company-desk td{border-bottom:1px solid #365252;padding:9px 5px;white-space:normal!important;min-width:0!important;text-align:left}
 #gk-company-desk .gkc-status{flex:none;border-top:1px solid #284347;color:#b8cec6!important;background:#0d1c1f!important;font-size:11px!important;padding:8px 18px!important;margin:0!important;max-height:86px;overflow:auto}
 #gk-company-desk .gkc-nav{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:4px;flex:none;padding:7px 10px 10px;background:#102428!important;border-top:1px solid #284347}
 #gk-company-desk .gkc-tab{background:transparent!important;border:0!important;color:#b6cdc8!important;font-size:12px!important;min-height:43px!important;padding:8px 2px!important;margin:0!important;border-radius:9px!important}
 #gk-company-desk .gkc-tab[aria-pressed=true]{background:#2b4845!important;color:#f2d39d!important}
 #gk-company-desk .gkc-storage-issue{padding:8px 12px;background:#462b21!important;color:#ffe3cb!important;font-size:12px!important;max-height:130px;overflow:auto}
 #gk-company-desk .gkc-storage-issue .gkc-button{margin:6px 0 0!important;min-height:34px!important}
 @media(min-width:650px){#gk-company-desk .gkc-body{padding:10px 25px 24px}#gk-company-desk .gkc-header{padding:18px 25px}#gk-company-desk .gkc-toolbar{padding:10px 25px}#gk-company-desk .gkc-metric-value{font-size:29px!important}}
 @media(max-width:360px){#gk-company-desk{width:calc(100vw - 12px)!important;top:6px!important;bottom:6px!important;border-radius:14px!important}#gk-company-desk .gkc-header{padding:10px}.gkc-emblem{display:none!important}#gk-company-desk .gkc-body{padding:6px 12px 15px}#gk-company-desk .gkc-wordmark{font-size:16px!important}#gk-company-desk .gkc-metric-value{font-size:20px!important}}
 `;
}

let refreshButton,viewHeading,nav;const sections=['Today','Team','Stock','Trains','Reports'];
function drawHeaders(){if(!root?.isConnected)return;refreshButton.hidden=!session;refreshButton.disabled=busy;nav.hidden=!session;nav.querySelectorAll('button').forEach(b=>{b.hidden=session?.tier!=='director'&&['Stock','Trains'].includes(b.textContent);b.setAttribute('aria-pressed',String(b.textContent===tab));});viewHeading.textContent=session?(session.profile?.name||'Member directory')+' · '+(session.tier==='director'?'Director':'Member view'):'Private workspace';}
function draw(){if(!root?.isConnected)return;if(session&&session.expires<=Date.now())clearSession();drawHeaders();body.replaceChildren();if(!session){const box=section(body,'Open your company workspace','GRASSY KNOLL · 14821');note(box,'Use your own Torn key. We verify faction membership first. Directors see their own company finances; employees see public company information. No data or keys go to faction HQ.');const field=input(box,'Torn API key', '', 'password');field.autocomplete='off';action(box,'Verify and open',()=>{const k=field.value.trim();field.value='';return connect(k);},'primary').disabled=busy;if(validKey(PDA_KEY))action(box,'Use Torn PDA key',()=>connect(PDA_KEY)).disabled=busy;else if(validKey(key))action(box,'Reverify this session',()=>connect(key)).disabled=busy;
 note(box,'Director reports need company detailed, stock and employees access (Limited or appropriate custom key). No Full Access key is needed. Keys stay in page memory. Only manual, foreground, read-only requests to api.torn.com.');note(box,'Your ledger and up to 90 closed reports are stored in this browser, separately by director, company and type. Not encrypted or synced. No API key is included in exports.');return;}
 if(warning)note(body,warning,'warning');if(session.tier!=='director'){memberScreen();return;}
 if(tab==='Trains')tlScreen();else if(tab==='Stock')stockScreen();else if(tab==='Team')teamScreen();else if(tab==='Reports')reports();else today();}
function memberScreen(){const t=session,box=section(body,t.profile?.name||'Company reference','GK MEMBER');note(box,t.name+' · '+(t.position||t.job||'No company position reported'));if(t.profile){const c=t.profile;table(box,['Public metric','Reported'],[['Type',category.name],['Stars',c.rating??'Unknown'],['Weekly sales',money(number(c.weekly_income))],['Staff',String(c.employees_hired??'?')+' / '+String(c.employees_capacity??'?')]]);if(tab==='Reports')peerBox(box);if(tab==='Team')table(box,['Employee','Public position'],arr(c.employees).map(e=>[e.name,e.position]));catalogBox(box,category);}else{note(box,'There is no player-run company on this Torn profile. You can still look up jobs and specials.');const list=dictEntries(cacheCatalog?.data?.companies).filter(([,v])=>safeName(v?.name)).sort((a,b)=>a[1].name.localeCompare(b[1].name));if(list.length){const select=el('select',null,box);for(const [id,c] of list){const o=el('option',c.name,select);o.value=id;}const output=el('div',null,box);const render=()=>{output.replaceChildren();catalogBox(output,loadCatalog(cacheCatalog.data,select.value));};select.onchange=render;render();}}
 note(box,'Director-only reports, employee stats, train buyers and prices are never loaded in member view.');}
function catalogBox(parent,cat){const d=disclosure(parent,'Company roles and specials · '+cat.name);table(d,['Position','Primary / secondary requirement','Special ability'],Object.entries(cat.abilities).map(([r,a])=>{const v=cat.roles[r];return [r,v?v[0]+' '+v[2]+' / '+v[1]+' '+v[3]:'Not comparable',a];}));table(d,['Stars','Special','JP','Effect'],cat.specials);}
function today(){const box=section(body,model.c.name,'DIRECTOR BRIEF · '+category.name),g=cls('div','gkc-metrics',null,box);metric(g,'Stars',model.rating??'?');metric(g,'Weekly sales',money(number(model.c.weekly_income)));metric(g,'Daily sales',money(model.revenue));metric(g,'Funds',money(model.funds));const a=staffing(model),tr=tlCapacity(tlBook,model.trains,observedAt);note(box,trial?'Keep staffing unchanged during the measurement period.':a.moves.length?a.moves.length+' coordinated role change(s) improve modeled stat fit. Review Team before moving anyone.':a.reason);note(box,tr?tr.owed+' trains promised; '+tr.free+' uncommitted at your last reading.':'Train availability not verified. Do not spend commitments.');const order=planOrder(model,cfg);note(box,order.error||('Proposed order: '+money(order.total)+' after a '+money(order.reserve)+' operating reserve. Review warehouse space first.'));note(box,'Rating is not a profit forecast. Compare sales against companies of your own type in Reports.');catalogBox(box,category);}
function teamScreen(){const box=section(body,'Current seats and safe changes','WORKFORCE');const a=staffing(model);if(trial){a.moves=[];a.reason="Keep staffing unchanged during the recorded price or advertising trial.";}note(box,a.reason,a.check.ok?'muted':'warning');table(box,['Employee','Current role','Torn work / model','Total effectiveness'],a.audit.map(x=>[x.employee.name??x.employee.id,x.role||x.employee.position||'Unknown',(x.torn??'?')+' / '+(x.score??'?'),x.total??'Unknown']));if(a.moves.length){table(box,['Employee','Current → suggested','Work points'],a.moves.map(x=>[x.name,x.from+' → '+x.to,x.before+' → '+x.after]));note(box,'This preserves seat counts. The solver maximizes working-stat points, not predicted income. Current-role checks are not a guarantee about other modifiers.');}
 const alt=trial?null:layoutEvidence(model,history,cfg);if(alt){const panel=section(body,'One previously observed layout to review','NOT A GUARANTEE');note(panel,'Comparable reports: '+alt.n0+' on current layout, '+alt.n1+' on alternative. Median matched-weekday difference '+money(alt.delta)+' per day. This is an association, not the value of moving employees.');table(panel,['Employee','From','To','Modeled work gain'],alt.moves.map(x=>[x.name,x.from,x.to,x.after-x.before]));}else note(box,'Role mix: no verified, safer alternative supported by matched-weekday results. Do not copy a generic industry lineup.');
 const d=section(body,'Train after covering buyers','TRAINING');const cap=tlCapacity(tlBook,model.trains,observedAt);if(!cap||!a.check.ok){note(d,'No train allocation: verified roster, model scores and buyer coverage are required.');return;}const tr=trainingPlan({...model,trains:cap.free},a);note(d,'Bank '+cap.bank+' · owed '+cap.owed+' · available for discretionary training '+cap.free+'. Trains are modeled in current roles; under three days or unknown tenure is excluded.');if(tr.allocations.length)table(d,['Employee','Role','Trains','Modeled gain'],tr.allocations.map(x=>[x.name,x.role,x.units,'+'+x.gain]));else note(d,'No verified immediate work-score improvement within the uncommitted bank. Do not spend trains just to follow a recommendation.');}
function stockScreen(){const box=section(body,'Stock and price decisions','SUPPLY');note(box,'Daily sales basis: '+model.ledgerStatus+'. Quantities are measured against reported daily company income. Price comparisons need matched weekdays and company-wide evidence.');const advice=decisions(model,history,cfg,trial),plan=planOrder(model,cfg),orders=new Map((plan.rows||[]).map(x=>[x.name,x.order]));if(!model.stock.length)note(box,'No stock lines returned. No product catalogue or purchase requirement is inferred.');table(box,['Item','On hand / on order','Verified sold','Current → suggested','Proposed order'],model.stock.map((x,i)=>[x.name,(x.stock??'?')+' / '+(x.ordered??'?'),x.sold??'Unknown',money(x.price)+' → '+(Number.isFinite(advice[i]?.target)?money(advice[i].target):'hold / check'),!own(P,x.name)?'Unknown item':!(P[x.name][0]>0)?'Not orderable':orders.get(x.name)??'Not verified']));const sim=disclosure(box,'What would a different price need to achieve?');const pick=select(sim,'Product',model.stock.map(s=>s.name),model.stock[0]?.name),val=input(sim,'Trial price (not applied)','');action(sim,'Calculate break-even units',()=>{const it=model.stock.find(s=>s.name===pick.value);status.textContent=priceHurdle(it,number(val.value),cfg.mode)||'Need verified units, unchanged realized price and a different valid price; Profit mode also needs a known unit cost.';});for(const p of advice.filter(x=>x.kind==='Best observed'||x.kind==='Review margin'))note(box,p.name+': '+p.reason);note(box,plan.error||('Order cost '+money(plan.total)+' · spendable '+money(plan.budget)+' · operating reserve '+money(plan.reserve)+'. No future production assumed.'));if(!plan.error&&plan.total>0){action(box,'Copy order list',()=>copyText(plan.rows.filter(x=>x.order>0).map(x=>x.name+': '+x.order).join('\n')));action(box,'Fill verified native order fields',fillNative);note(box,'Autofill requires a fresh report, one visible native order form explicitly identifying your company, and all fields unambiguous. Otherwise use Copy order list. You submit the order in Torn.');}}
function peerBox(parent){const box=disclosure(parent,'Compare same-type companies');note(box,'Uses Torn\'s daily company snapshot. Excludes your company. Fewer than five peers: median withheld. Neither a promotion threshold nor an ETA.');action(box,'Load same-type benchmarks',peers).disabled=busy;if(bench)table(box,['Stars','Other companies','Median weekly sales'],bench.flatMap((r,i)=>r.n?[[i,r.n,r.n>=5?money(r.median):'Small sample']]:[]));}
function reports(){const box=section(body,'Operating picture','REPORTS');const ads=advertisingAdvice(model,history,cfg,pricingAdvice(model,history,cfg,trial),trial);table(box,['Metric','Amount'],[['Reported daily company income',money(model.revenue)],['Current daily payroll',money(model.payroll)],['Daily advertising',money(model.ad)],['Estimated stock replacement cost',money(model.cost)],['Estimated net after listed costs',money(model.profit)],['Current environment / efficiency',(model.environment??'?')+' / '+(model.efficiency??'?')]]);note(box,'Net is not cash profit. Manufactured/service costs may be unknown. Train receipts are separate.');note(box,'Advertising: '+ads.reason);peerBox(box);trialsUI(box);
 const h=disclosure(box,'Closed reports (up to 90)');table(h,['Close date (TCT)','Stars','Sales','Est. net'],history.slice(-30).reverse().map(r=>[r.reportDay,r.rating,money(r.revenue),money(r.profit)]));action(h,'Export report history CSV',()=>downloadText('Close TCT,Stars,Sales,Est Net\r\n'+history.map(r=>[r.reportDay,r.rating,r.revenue,r.profit].map(v=>v??'').join(',')).join('\r\n'),'gk-company-'+companyId+'-reports.csv','text/csv'));const d=disclosure(box,'Planning preferences');const mode=select(d,'Objective',['Growth','Profit'],cfg.mode),days=input(d,'Stock coverage in days',cfg.days),reserve=input(d,'Payroll / ad reserve in days',cfg.reserve);action(d,'Save preferences',async()=>{const t=session;const x=number(days.value),y=number(reserve.value);if(!Number.isInteger(x)||x<1||x>14||!Number.isInteger(y)||y<1||y>30){status.textContent='Use 1–14 stock days and 1–30 reserve days.';return;}const next=preferences({mode:mode.value,days:x,reserve:y});await records(t,'settings',()=>next);if(session!==t)return;cfg=next;for(const x of model.stock)x.order=Number.isFinite(x.demand)&&x.stock!==null&&x.ordered!==null?Math.max(0,Math.ceil(cfg.days*x.demand-x.stock-x.ordered)):null;draw();status.textContent='Preferences saved for this director and company.';});
 note(box,'Private local data: ledger and observations use this Torn browser\'s IndexedDB, not faction HQ. Back up the ledger before clearing browser data.');}
function downloadText(text,name,type='application/json'){assertDirector(session,companyId);const url=URL.createObjectURL(new Blob([text],{type})),a=el('a',null,document.body);a.href=url;a.download=name;a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
async function copyText(text){try{await navigator.clipboard.writeText(text);status.textContent='Copied.';}catch{const f=el('textarea',null,body);f.readOnly=true;f.value=text;f.focus();f.select();status.textContent='Select and copy the text.';}}
// Never submit a form, trigger change/input events, call an internal game URL, or click native buttons.
function fillNative(ev){try{assertDirector(session,companyId);if(!ev.isTrusted||!active()||Date.now()-observedAt<0||Date.now()-observedAt>120000||location.pathname!=='/companies.php')throw Error('Open your company stock page and refresh first.');const p=planOrder(model,cfg);if(p.error||!p.total)throw Error('No verified order.');const visible=n=>n.getClientRects().length>0&&getComputedStyle(n).visibility!=='hidden';const forms=[...document.forms].filter(f=>visible(f)&&!f.closest('#gk-company-desk')&&idOf(f.getAttribute('data-company-id')||f.querySelector('input[type=hidden][name=companyID i],input[type=hidden][name=company_id]')?.value)===companyId&&[...f.querySelectorAll('button,input[type=submit]')].some(n=>visible(n)&&/^(place order|order stock|purchase stock)$/i.test((n.value||n.textContent||'').trim())));if(forms.length!==1)throw Error('Cannot verify one native order form for your company. Use Copy order list. No fields changed.');const f=forms[0],fields=[];for(const r of p.rows){const rows=[...f.querySelectorAll('tr,[data-product-name]')].filter(n=>visible(n)&&(norm(n.dataset.productName)===norm(r.name)||[...n.querySelectorAll('td,th,label,span')].some(x=>norm(x.textContent)===norm(r.name))));if(rows.length!==1)throw Error('Product row ambiguous. No fields changed.');const inputs=[...rows[0].querySelectorAll('input')].filter(n=>visible(n)&&!n.disabled&&!n.readOnly&&['number','text'].includes(n.type)&&/order|quantity|units/.test(norm(n.name+' '+n.getAttribute('aria-label')))&&!/price|wage|salary/.test(norm(n.name+' '+n.getAttribute('aria-label'))));if(inputs.length!==1)throw Error('Order field ambiguous. No fields changed.');const n=inputs[0];if((n.min!==''&&r.order<Number(n.min))||(n.max!==''&&r.order>Number(n.max)))throw Error('Quantity outside native limits. No fields changed.');fields.push([n,r.order]);}const matched=new Set(fields.map(x=>x[0]));if([...f.querySelectorAll('input')].some(n=>!matched.has(n)&&visible(n)&&!n.disabled&&!n.readOnly&&['number','text'].includes(n.type)&&number(n.value)>0))throw Error('Additional populated native fields found; review manually. No fields changed.');if(matched.size!==fields.length)throw Error('Overlapping order fields. No fields changed.');for(const [n,v] of fields)n.value=String(v);closeDesk();}catch(e){status.textContent=e.message;}}
function closeDesk(){clearSession();if(root?.isConnected){root.replaceChildren();root.remove();}root=null;body=null;status=null;showLauncher();}
function open(){if(root?.isConnected){root.focus();return;}injectCss();root=el('section',null,document.body);root.id='gk-company-desk';root.setAttribute('role','dialog');root.setAttribute('aria-label','Grassy Knoll Company Desk');root.tabIndex=-1;
 const head=cls('header','gkc-header',null,root),brand=cls('div','gkc-brand',null,head);cls('span','gkc-emblem','GK',brand);const mark=el('div',null,brand);cls('span','gkc-eyebrow','GRASSY KNOLL  /  DIRECTOR TOOLS',mark);cls('strong','gkc-wordmark','Company Desk',mark);action(head,'Close',closeDesk,'icon');
 const bar=cls('div','gkc-toolbar',null,root);viewHeading=cls('strong','gkc-freshness','',bar);refreshButton=action(bar,'Refresh',()=>connect(key),'primary');body=cls('main','gkc-body',null,root);status=cls('p','gkc-status','Official API only · no automatic game actions.',root);status.id='gk-company-status';status.setAttribute('role','status');nav=cls('nav','gkc-nav',null,root);for(const t of sections)action(nav,t,async()=>{if(session?.expires<=Date.now()){lock('Session expired.');return;}tab=t;tlDraftSale=false;draw();if(isDirector()&&['Today','Team','Trains'].includes(t)){const token=session,rev=tlBook?.rev;await tlLoad(companyId);if(token===session&&tab===t&&rev!==tlBook?.rev&&!tlDraftSale)draw();}},'tab');action(bar,'Forget key',()=>{key='';lock('Signed out. The key was removed from memory.');});root.addEventListener('keydown',e=>{if(e.key==='Escape')closeDesk();});hideLauncher();draw();root.focus();}

return {open,guard:function(){if(session&&session.expires<=Date.now()){lock("Session expired. Verify again.");return false;}return true;},test:{number,identity,loadCatalog,assign,staffing,roleStatScore,trainingPlan,statComponent,planOrder,normalize,tlEmpty,tlAmount,tlPeriod,tlValidate,tlTotals,tlSummary,tlCapacity,tlGain,tlCsv,pricingAdvice,snapshotCohorts,reportWindow,makeObservation,decisions,captureMix,layoutEvidence,appendReport,inspectTest,firstFullReportDay,shopEvidence,reconcileLedger,completeProducts,profileFor,selectTier}};
}  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    Object.entries(attrs || {}).forEach(function(entry) { if(entry[0]==='text')n.textContent=entry[1];else n.setAttribute(entry[0],entry[1]); });
    (children || []).forEach(function(c){n.appendChild(typeof c==='string'?document.createTextNode(c):c);});
    return n;
  }
  // Only non-sensitive button coordinates are stored here; keys remain in the advisor.
  var position = null, suppressClickUntil = 0, layoutFrame = 0;
  var positionKey = 'gk-desk:launcher-position-v1';
  function validPosition(value) {
    return value && Number.isFinite(value.x) && Number.isFinite(value.y) && value.x>=0 && value.x<=1 && value.y>=0 && value.y<=1;
  }
  function readPosition() {
    
    try {
      var value = typeof GM_getValue==='function' ? GM_getValue(positionKey,null) : null;
      if(validPosition(value))return value;
      value=JSON.parse(window.localStorage.getItem(positionKey)||'null');
      if(validPosition(value))return value;
    }catch(_){}
    return null;
  }
  function savePosition(value) {
    position=value;
    
    try{if(typeof GM_setValue==='function'){var result=GM_setValue(positionKey,value);if(result&&typeof result.catch==='function')result.catch(function(){});}}catch(_){}
    try{window.localStorage.setItem(positionKey,JSON.stringify(value));}catch(_){}
  }
  function bounds() {
    var v=window.visualViewport;
    return {x:v?v.offsetLeft:0,y:v?v.offsetTop:0,w:v?v.width:window.innerWidth,h:v?v.height:window.innerHeight};
  }
  function placeButton(b,x,y) {
    var v=bounds(),r=b.getBoundingClientRect(),maxX=Math.max(v.x+8,v.x+v.w-r.width-8),maxY=Math.max(v.y+8,v.y+v.h-r.height-8);
    x=Math.max(v.x+8,Math.min(x,maxX));y=Math.max(v.y+8,Math.min(y,maxY));
    b.style.setProperty('left',x+'px','important');b.style.setProperty('top',y+'px','important');
    b.style.setProperty('right','auto','important');b.style.setProperty('bottom','auto','important');b.style.setProperty('transform','none','important');
  }
  function layoutLauncher() {
    var b=document.getElementById('gk-company-launch');if(!b||b.style.display==='none')return;
    var v=bounds(),r=b.getBoundingClientRect(),saved=validPosition(position)?position:{x:0.5,y:0.5};
    placeButton(b,v.x+saved.x*Math.max(0,v.w-r.width),v.y+saved.y*Math.max(0,v.h-r.height));
  }
  function queueLayout() {
    if(layoutFrame)return;layoutFrame=requestAnimationFrame(function(){layoutFrame=0;layoutLauncher();});
  }
  function resetLauncherPosition() {savePosition({x:0.5,y:0.5});layoutLauncher();}
  function hideLauncher(){var b=document.getElementById('gk-company-launch');if(b)b.style.setProperty('display','none','important');}
  function showLauncher(){ensureButton();var b=document.getElementById('gk-company-launch');if(b){b.style.setProperty('display','block','important');layoutLauncher();}}
  function openDirector() {
    try { if(!advisor)advisor=makeAdvisor();advisor.open(); }
    catch(error) {
      var partial=document.getElementById('gk-company-desk');if(partial)partial.remove();
      advisor=null;showLauncher();reportControlError(error);
    }
  }
  function wireDrag(button) {
    var drag=null;
    function begin(id,x,y){if(drag)return;var r=button.getBoundingClientRect();drag={id:id,x:x,y:y,left:r.left,top:r.top,moved:false};}
    function move(id,x,y,event){
      if(!drag||drag.id!==id)return;
      var dx=x-drag.x,dy=y-drag.y;
      if(!drag.moved&&Math.hypot(dx,dy)<8)return;
      drag.moved=true;if(event.cancelable)event.preventDefault();event.stopPropagation();
      button.style.setProperty('cursor','grabbing','important');placeButton(button,drag.left+dx,drag.top+dy);
    }
    function end(id,event){
      if(!drag||drag.id!==id)return;
      var tapped=!drag.moved;
      if(drag.moved){
        var v=bounds(),r=button.getBoundingClientRect();
        savePosition({x:Math.max(0,Math.min(1,(r.left-v.x)/Math.max(1,v.w-r.width))),y:Math.max(0,Math.min(1,(r.top-v.y)/Math.max(1,v.h-r.height)))});
        suppressClickUntil=Date.now()+500;
        if(event&&event.cancelable)event.preventDefault();
      }
      drag=null;button.style.setProperty('cursor','grab','important');
      // Some WebViews omit the compatibility click after a drag. Activate a real
      // touch tap on release and consume its later click, never on cancel/drag.
      if(tapped&&event&&(event.type==='touchend'||(event.type==='pointerup'&&event.pointerType!=='mouse'))){
        suppressClickUntil=Date.now()+600;
        if(event.cancelable)event.preventDefault();event.stopPropagation();openDirector();
      }
    }
    if(typeof window.PointerEvent==='function'){
      button.addEventListener('pointerdown',function(e){if(e.isPrimary===false||e.button!==0)return;begin(e.pointerId,e.clientX,e.clientY);try{button.setPointerCapture(e.pointerId);}catch(_){};});
      button.addEventListener('pointermove',function(e){move(e.pointerId,e.clientX,e.clientY,e);});
      button.addEventListener('pointerup',function(e){end(e.pointerId,e);});
      button.addEventListener('pointercancel',function(e){end(e.pointerId,e);});
      button.addEventListener('lostpointercapture',function(e){end(e.pointerId,e);});
    }else{
      button.addEventListener('touchstart',function(e){var t=e.changedTouches[0];if(t)begin(t.identifier,t.clientX,t.clientY);},{passive:true});
      button.addEventListener('touchmove',function(e){Array.from(e.changedTouches).forEach(function(t){move(t.identifier,t.clientX,t.clientY,e);});},{passive:false});
      ['touchend','touchcancel'].forEach(function(name){button.addEventListener(name,function(e){Array.from(e.changedTouches).forEach(function(t){end(t.identifier,e);});},{passive:false});});
      button.addEventListener('mousedown',function(e){if(e.button===0)begin('mouse',e.clientX,e.clientY);});
      document.addEventListener('mousemove',function(e){move('mouse',e.clientX,e.clientY,e);});
      document.addEventListener('mouseup',function(e){end('mouse',e);});
    }
    wireControl(button,function(){if(Date.now()<suppressClickUntil)return;openDirector();});
  }
  function ensureButton() {
    if(!document.body||document.getElementById('gk-company-launch'))return;
    var b=el('button',{id:'gk-company-launch',type:'button',title:'Tap to open; drag to move. GK Company Desk v4.0.0','aria-label':'Open Company Desk. Drag to reposition.',text:'GK Co.'});
    b.style.cssText='position:fixed!important;left:50%!important;top:50%!important;right:auto!important;bottom:auto!important;transform:translate(-50%,-50%)!important;z-index:2147483645!important;display:block!important;visibility:visible!important;opacity:1!important;pointer-events:auto!important;touch-action:none!important;user-select:none!important;-webkit-user-select:none!important;-webkit-touch-callout:none!important;cursor:grab!important;background:#102b2b!important;color:#eef8f4!important;padding:11px 16px!important;min-height:44px!important;max-width:90vw!important;box-sizing:border-box!important;border:1px solid #4c8a5a!important;border-radius:8px!important;font:600 14px Arial,sans-serif!important;';
    wireDrag(b);document.body.appendChild(b);
    if(position===null)position=readPosition();
    if(document.getElementById('gk-company-desk'))hideLauncher();else layoutLauncher();
  }
  function start(){ensureButton();if(advisor)advisor.guard();}
  if(typeof document==='undefined'){if(typeof module!=='undefined'&&module.exports)module.exports=makeAdvisor().test;return;}
  try{rememberTabState(window.__tornpda&&window.__tornpda.tab&&window.__tornpda.tab.state);}catch(_){}
  window.addEventListener('tornpda:tabState',function(e){rememberTabState(e.detail);});
  if(document.body)start();else document.addEventListener('DOMContentLoaded',start,{once:true});
  window.addEventListener('pageshow',function(){if(document.body)start();queueLayout();});
  window.addEventListener('hashchange',function(){if(document.body)start();});
  window.addEventListener('resize',queueLayout);
  if(window.visualViewport){window.visualViewport.addEventListener('resize',queueLayout);window.visualViewport.addEventListener('scroll',queueLayout);}
  document.addEventListener('visibilitychange',function(){if(!document.hidden&&document.body){start();queueLayout();}});
  document.addEventListener('click',function(){if(!document.hidden&&document.body&&!document.getElementById('gk-company-launch'))start();},true);
})();
