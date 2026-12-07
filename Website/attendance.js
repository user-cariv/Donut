(function(){
'use strict';
if(window.navigator.standalone===true)document.documentElement.classList.add('ios-standalone');
var KEY='donut-attendance-v1';
var DAYN=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
var DAYL=['S','M','T','W','T','F','S'];
var COLORS=['#E64980','#7950F2','#228BE6','#12B886','#F59F00','#FA5252','#15AABF','#82C91E'];
var MONTHS=['January','February','March','April','May','June','July','August','September','October','November','December'];
var $main=document.getElementById('main'),$layer=document.getElementById('layer'),$toast=document.getElementById('toast');
var CHEV='<svg class="chev" viewBox="0 0 10 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 2l6 6-6 6"/></svg>';
var SPARK='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.900 5.100L19 10l-5.100 1.900L12 17l-1.900-5.100L5 10l5.100-1.900L12 3Z"/><path d="M19 15l.8 2.200L22 18l-2.200.8L19 21l-.8-2.200L16 18l2.200-.8L19 15Z"/></svg>';

function pad(n){return n<10?'0'+n:''+n}
function ymd(d){return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function uid(){return 's'+Math.random().toString(36).slice(2,9)}

/* ---------- storage ---------- */
function seed(){return {subjects:[],defaultTarget:75,theme:'auto',sample:false}}
function load(){try{var r=localStorage.getItem(KEY);if(r){var o=JSON.parse(r);if(o&&o.subjects)return o}}catch(e){}return null}
var S=load()||seed();
if(S.sample){S={subjects:[],defaultTarget:S.defaultTarget||75,theme:S.theme||'auto',sample:false,u:S.u,cloud:S.cloud}}
function save(){S.u=Date.now();try{localStorage.setItem(KEY,JSON.stringify(S))}catch(e){}schedulePush()}
var appearance=window.matchMedia('(prefers-color-scheme: dark)');
function applyTheme(){
  var theme=S.theme==='dark'||S.theme==='light'?S.theme:(appearance.matches?'dark':'light');
  document.getElementById('attendance-app').setAttribute('data-theme',theme);
  document.documentElement.setAttribute('data-theme',theme);
  document.querySelector('meta[name="theme-color"]').content=theme==='dark'?'#000000':'#F2F2F7';
}
appearance.addEventListener('change',applyTheme);

/* file store (IndexedDB) */
var dbp;
function idb(){if(!dbp)dbp=new Promise(function(res,rej){try{var r=indexedDB.open('donut-attendance',1);r.onupgradeneeded=function(){r.result.createObjectStore('files')};r.onsuccess=function(){res(r.result)};r.onerror=function(){rej(r.error)}}catch(e){rej(e)}});return dbp}
function fput(id,blob){return idb().then(function(db){return new Promise(function(res,rej){var t=db.transaction('files','readwrite');t.objectStore('files').put(blob,id);t.oncomplete=res;t.onerror=function(){rej(t.error)}})})}
function fget(id){return idb().then(function(db){return new Promise(function(res,rej){var q=db.transaction('files').objectStore('files').get(id);q.onsuccess=function(){res(q.result)};q.onerror=function(){rej(q.error)}})})}
function fdel(id){return idb().then(function(db){return new Promise(function(res){var t=db.transaction('files','readwrite');t.objectStore('files').delete(id);t.oncomplete=res;t.onerror=res})}).catch(function(){})}
var urls={};
function furl(id){if(urls[id])return Promise.resolve(urls[id]);return fget(id).then(function(b){if(!b)return null;urls[id]=URL.createObjectURL(b);return urls[id]})}

/* ---------- account sync (Claude account via the db and user capabilities) ---------- */
var CL={state:'checking',name:'',ref:null,last:0,err:'',ready:false,hold:false,pending:null};
var pushT=null;
function pack(){var c=JSON.parse(JSON.stringify(S));c.subjects.forEach(function(x){x.files=[]});return JSON.stringify(c)}
function ago(t){var s=Math.round((Date.now()-t)/1000);return s<10?'just now':s<60?s+' seconds ago':s<3600?Math.round(s/60)+' min ago':'earlier'}
function acctHtml(){
  var st=CL.state;
  if(st==='checking')return '<p class="meta">Checking your Claude sign-in…</p>';
  if(st==='off')return '<p class="meta">Attendance is saved in this browser. You can export or import a backup in Settings.</p>';
  if(CL.hold)return '<p class="meta" style="margin-bottom:10px">Your account already has saved attendance. Choose which data to keep before syncing.</p><button class="btn sm tint" data-act="cloud-ask">Choose</button>';
  var line=st==='synced'?'Synced '+ago(CL.last):st==='syncing'?'Syncing…':esc(CL.err||'Sync failed');
  return '<div class="item"><span class="t"><b>Sync</b><br><span class="meta'+(st==='error'?' tone-bad':'')+'">'+line+'</span></span><button class="btn sm tint" data-act="syncnow">Sync now</button></div><p class="meta" style="margin-top:10px">Open this page signed in to the same Claude account on any device to see your subjects and attendance. Attached files stay on the device where you added them.</p>';
}
function acctCard(){
  var on=CL.state!=='off'&&CL.state!=='checking',nm=(CL.name||'').trim();
  var av=on&&nm?esc(nm.charAt(0).toUpperCase()):'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8.5" r="3.6"/><path d="M4.5 20c.8-3.6 3.8-5.5 7.5-5.5s6.7 1.9 7.5 5.5"/></svg>';
  return '<div class="acct-head"><div class="avatar" aria-hidden="true">'+av+'</div><div class="acct-t"><b>'+(on?(nm?esc(nm):'Claude account'):(CL.state==='checking'?'Checking…':'Saved on this device'))+'</b><span class="meta">'+(on?'Signed in with Claude':'Browser storage')+'</span></div></div>'+acctHtml();
}
function refreshAcct(){var el=document.getElementById('acct');if(el)el.innerHTML=acctCard()}
function viewAccount(){
  var rec=0,P=0,A=0;S.subjects.forEach(function(x){var t=stats(x);P+=t.p;A+=t.a;rec+=t.p+t.a+t.c});
  var ov=P+A?Math.round(P/(P+A)*100)+'%':'–';
  function row(l,v){return '<div class="li" style="display:flex;justify-content:space-between;gap:12px"><span>'+l+'</span><b style="font-variant-numeric:tabular-nums">'+v+'</b></div>'}
  return '<div><h1>Account</h1></div>'+
  '<section><div class="group"><div class="li seg-row">'+
  '<button type="button" class="btn primary" data-donut-account="create" aria-haspopup="dialog">Create account</button>'+
  '<button type="button" class="btn tint" data-donut-account="signin" aria-haspopup="dialog">Log in</button>'+
  '</div></div></section>'+
  '<section><div class="group"><div class="li" id="acct">'+acctCard()+'</div></div></section>'+
  '<section><div class="ghead">Your data</div><div class="group">'+row('Subjects',S.subjects.length)+row('Classes marked',rec)+row('Overall attendance',ov)+'</div></section>';
}
function schedulePush(){if(!CL.ref||!CL.ready||CL.hold)return;clearTimeout(pushT);pushT=setTimeout(pushNow,800)}
function pushNow(){
  if(!CL.ref||CL.hold)return Promise.resolve();
  var j=pack();
  if(j.length>240000){CL.state='error';CL.err='Your data is too large to sync.';refreshAcct();return Promise.resolve()}
  if(!S.u)S.u=Date.now();
  CL.state='syncing';refreshAcct();
  return CL.ref.set({u:S.u,json:j}).then(function(){S.cloud=true;try{localStorage.setItem(KEY,JSON.stringify(S))}catch(e){}CL.state='synced';CL.last=Date.now();CL.ready=true;refreshAcct()},function(){CL.state='error';CL.err='Couldn’t reach your account. Press Sync now to try again.';refreshAcct()});
}
function adoptRemote(d){
  try{
    var o=JSON.parse(d.json);if(!o||!Array.isArray(o.subjects))return;
    if(o.sample){o.subjects=[];o.sample=false}
    var local={};S.subjects.forEach(function(x){local[x.id]=x.files||[]});
    o.subjects.forEach(function(x){x.files=local[x.id]||[];x.links=x.links||[];x.records=x.records||{};x.days=x.days||[];x.slots=x.slots||{}});
    o.theme=o.theme||'auto';o.defaultTarget=o.defaultTarget||75;o.cloud=true;o.u=+d.u||0;
    S=o;try{localStorage.setItem(KEY,JSON.stringify(S))}catch(e){}
    applyTheme();CL.state='synced';CL.last=Date.now();render();refreshAcct();
  }catch(e){}
}
function askChoice(){
  showLayer('<div class="overlay"><div class="modal" role="dialog" aria-modal="true" aria-label="Account data found"><h2 style="margin-bottom:6px">Data found in your account</h2><p class="meta" style="margin-bottom:14px">This device already has subjects, and your Claude account has attendance saved from another device. Which should you keep?</p><div class="acts" style="flex-direction:column"><button class="btn primary" data-act="cloud-use">Use account data</button><button class="btn" data-act="cloud-keep">Keep this device’s data</button></div></div></div>');
}
function onRemote(snap){
  var meta=snap.metadata||{};
  if(!snap.exists){
    if(meta.fromCache)return;
    if(!CL.ready){CL.ready=true;if(S.sample&&!S.u){CL.state='synced';CL.last=Date.now();refreshAcct()}else pushNow()}
    return;
  }
  if(meta.hasPendingWrites)return;
  var d=snap.data()||{};if(typeof d.json!=='string')return;
  var ru=+d.u||0,lu=S.u||0,first=!CL.ready;CL.ready=true;
  if(CL.hold){CL.pending=d;return}
  if(ru===lu){CL.state='synced';CL.last=Date.now();refreshAcct();return}
  if(first&&!S.cloud&&!S.sample&&S.subjects.length){CL.hold=true;CL.pending=d;askChoice();refreshAcct();return}
  if(ru>lu||(first&&!S.cloud&&S.sample))adoptRemote(d);
  else pushNow();
}
function initCloud(){
  try{
    if(!window.claude||!window.claude.use){CL.state='off';return}
    Promise.all([window.claude.use('db'),window.claude.use('user')]).then(function(r){
      var db=r[0],user=r[1];
      if(!db||!user){CL.state='off';refreshAcct();return}
      return user.me().then(function(me){
        if(!me||!me.id){CL.state='off';refreshAcct();return}
        CL.name=me.name||'';
        CL.ref=db.doc('data/users/'+me.id+'/profile');
        CL.state='syncing';refreshAcct();
        CL.ref.onSnapshot(onRemote,function(){CL.state='error';CL.err='Sync stopped. Reload the page to try again.';refreshAcct()});
      });
    }).catch(function(){CL.state='off';refreshAcct()});
  }catch(e){CL.state='off'}
}

/* ---------- maths ---------- */
function stats(s){var p=0,a=0,c=0;for(var k in s.records){var v=s.records[k];if(v==='p')p++;else if(v==='a')a++;else if(v==='c')c++}var t=p+a;return {p:p,a:a,c:c,total:t,pct:t?p/t*100:null}}
function advice(s){
  var x=stats(s),T=s.target;
  if(x.pct==null)return {text:'No classes marked yet',tone:'none'};
  if(x.pct>=T){var skip=Math.floor(x.p*100/T-x.total+1e-9);return {text:skip>0?'On track. You can miss '+skip+' more class'+(skip===1?'':'es'):'On track. Don’t miss the next one',tone:'good'}}
  if(T>=100)return {text:'Goal can’t be reached',tone:'bad'};
  var need=Math.ceil((T*x.total-x.p*100)/(100-T)-1e-9);
  return {text:'Attend the next '+need+' class'+(need===1?'':'es')+' to reach '+T+'%',tone:x.pct>=T-10?'warn':'bad'};
}
function tone(pct,T){if(pct==null)return 'none';if(pct>=T)return 'good';return pct>=T-10?'warn':'bad'}
function ring(pct,size,stroke,t,label){
  var r=42,c=2*Math.PI*r,v=pct==null?0:Math.max(0,Math.min(100,pct)),col=t==='none'?'var(--muted)':'var(--'+t+')';
  return '<div class="ring" style="width:'+size+'px;height:'+size+'px"><svg viewBox="0 0 100 100" width="'+size+'" height="'+size+'" aria-hidden="true"><circle cx="50" cy="50" r="'+r+'" fill="none" stroke="var(--track)" stroke-width="'+stroke+'"/>'+
    '<circle class="prog" cx="50" cy="50" r="'+r+'" fill="none" stroke-width="'+stroke+'" stroke-linecap="round" style="stroke:'+col+';stroke-dasharray:'+(c*v/100).toFixed(2)+' '+c.toFixed(2)+';opacity:'+(v>0?1:0)+'" transform="rotate(-90 50 50)"/>'+
    '</svg><div class="txt" style="font-size:'+Math.round(size/4.2)+'px">'+(pct==null?'–':Math.round(pct)+'%')+(label?'<small>'+label+'</small>':'')+'</div></div>';
}
function byId(id){for(var i=0;i<S.subjects.length;i++)if(S.subjects[i].id===id)return S.subjects[i];return null}
function toast(m){clearTimeout(toast.t);clearTimeout(toast.t2);$toast.classList.remove('out');$toast.textContent=m;$toast.hidden=true;void $toast.offsetWidth;$toast.hidden=false;toast.t=setTimeout(function(){$toast.classList.add('out');toast.t2=setTimeout(function(){$toast.hidden=true;$toast.classList.remove('out')},260)},2200)}
function size(n){return n>1048576?(n/1048576).toFixed(1)+' MB':Math.max(1,Math.round(n/1024))+' KB'}
function toMin(h,m,ap){if(ap==='pm'&&h<12)h+=12;if(ap==='am'&&h===12)h=0;return h*60+m}
function guessMin(h,m){if(h>=13||h===0)return h*60+m;if(h>=7&&h<=11)return h*60+m;return (h===12?12:h+12)*60+m}
function fmt12(min){var h=Math.floor(min/60)%24,m=min%60,ap=h>=12?'PM':'AM',hh=h%12||12;return hh+':'+(m<10?'0'+m:m)+' '+ap}
function parseTimes(str){var re=/(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?/gi,out=[],m;while(out.length<2&&(m=re.exec(str||''))){var h=+m[1],mi=m[2]?+m[2]:0;if(h>24||mi>59)continue;out.push({h:h,m:mi,ap:(m[3]||'').toLowerCase()})}return out}
function slotTimes(str){
  var p=parseTimes(str);if(!p.length)return null;
  var a=p[0],b=p[1],sa=a.ap?toMin(a.h,a.m,a.ap):null,sb=(b&&b.ap)?toMin(b.h,b.m,b.ap):null;
  if(sa==null){
    if(sb!=null){var c=[toMin(a.h,a.m,'am'),toMin(a.h,a.m,'pm')].filter(function(x){return sb-x>0&&sb-x<=480});sa=c.length?Math.max.apply(null,c):guessMin(a.h,a.m)}
    else sa=guessMin(a.h,a.m);
  }
  if(b&&sb==null){var c2=[toMin(b.h,b.m,'am'),toMin(b.h,b.m,'pm')].filter(function(x){return x-sa>0&&x-sa<=480});sb=c2.length?Math.min.apply(null,c2):guessMin(b.h,b.m)}
  return [sa,sb];
}
function startMin(t){if(Array.isArray(t))return Math.min.apply(null,t.map(startMin).concat(9999));var x=slotTimes(t);return x?x[0]:9999}
function fmtSlot(t){if(Array.isArray(t))return t.slice().sort(function(a,b){return startMin(a)-startMin(b)}).map(fmtSlot).join(", ");var x=slotTimes(t);if(!x)return t||'';return x[1]!=null?fmt12(x[0])+' - '+fmt12(x[1]):fmt12(x[0])}
function slotOf(s,d){return (s.slots&&s.slots[d])||''}
function scheduleText(s){
  return s.days.slice().sort(function(a,b){return a-b}).map(function(d){
    var time=fmtSlot(slotOf(s,d));return DAYN[d]+(time?' '+time:'');
  }).join(' · ');
}
function lectureTimeField(day,value,hidden){
  return '<label class="field lecture-time"'+(hidden?' hidden':'')+'><span>'+DAYN[day]+'</span><input type="text" data-lecture-day="'+day+'" value="'+esc(fmtSlot(value))+'" placeholder="1:00 PM - 2:00 PM"></label>';
}
function readLectureTimes(container){
  var times={};
  var clock='(?:(?:[01]?\\d|2[0-3]):[0-5]\\d|(?:0?[1-9]|1[0-2]):[0-5]\\d\\s*[AP]M)';
  var valid=new RegExp('^'+clock+'(?:\\s*[-–—]\\s*'+clock+')?$','i');
  for(var input of container.querySelectorAll('[data-lecture-day]')){
    if(input.closest('[hidden]'))continue;
    var day=+input.getAttribute('data-lecture-day'),value=input.value.trim();
    var sessions=value?value.split(',').map(function(time){return time.trim()}):[];
    if(sessions.some(function(time){return !valid.test(time)})){
      var details=input.closest('details');if(details)details.open=true;
      toast('Use a time like 1:00 PM - 2:00 PM for '+DAYN[day]);input.focus();return null;
    }
    times[day]=Array.from(new Set(sessions.map(function(time){
      return parseTimes(time).map(function(part){return fmt12(toMin(part.h,part.m,part.ap))}).join(' - ');
    })));
  }
  return times;
}

/* ---------- AI timetable import ---------- */
var imp={status:'idle',file:null,items:[],err:'',ctl:null};
function cleanItems(arr){
  var out=[],map=new Map();
  if(!Array.isArray(arr))return out;
  arr.forEach(function(it){
    if(!it||typeof it.name!=='string')return;
    var name=it.name.replace(/\s+/g,' ').trim().slice(0,60);if(!name)return;
    var key=name.toLowerCase(),o=map.get(key);
    if(!o){o={name:name,slots:{},keep:true};map.set(key,o);out.push(o)}
    (Array.isArray(it.slots)?it.slots:[]).forEach(function(sl){
      if(!sl||!Number.isInteger(sl.day)||sl.day<0||sl.day>6)return;
      var d=sl.day;
      var tm=typeof sl.time==='string'?sl.time.trim().slice(0,24):'';
      var slots=o.slots[d]||(o.slots[d]=[]);
      if(tm&&!slots.includes(tm))slots.push(tm);
    });
  });
  return out.filter(function(o){return Object.keys(o.slots).length});
}
async function readTimetable(){
  if(!imp.file||imp.status==='reading')return;
  var request=new AbortController();
  imp.status='reading';imp.err='';imp.ctl=request;renderImport();
  try{
    var reader=await import('./attendance-timetable.mjs?v=2');
    var result=await reader.readTimetableFile(imp.file,request.signal);
    if(imp.ctl!==request||request.signal.aborted)return;
    imp.items=cleanItems(result);imp.status='review';
  }catch(error){
    if(imp.ctl!==request||request.signal.aborted)return;
    imp.status='error';
    imp.err=/^(Choose a PDF|Unlock the PDF)/.test(error.message||'')?error.message:'Could not read this file. Check that it opens and try a clearer copy.';
  }
  imp.ctl=null;
  renderImport();
}
function resetImport(){
  if(imp.ctl)imp.ctl.abort();
  imp={status:'idle',file:null,items:[],err:'',ctl:null};
}
function renderImport(){
  var h='<div class="overlay" data-act="closemodal-bg"><div class="modal" role="dialog" aria-modal="true" aria-label="Import timetable"><h2 style="margin-bottom:4px">Import timetable</h2>';
  if(imp.status==='idle'||imp.status==='error'){
    h+='<p class="meta" style="margin-bottom:14px">Upload a screenshot or photo of your weekly timetable. Claude reads it and creates your subjects with their days and times. You can review everything before it’s added.</p>';
    if(imp.status==='error')h+='<p class="tone-bad" style="margin-bottom:12px;font-weight:600">'+esc(imp.err)+'</p>';
    h+='<div class="card"><label class="lbl" for="imp-file">Timetable file</label><div style="margin-top:8px"><input id="imp-file" type="file" accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"></div></div>';
    h+='<div class="acts" style="margin-top:14px"><button class="btn" data-act="closemodal">Cancel</button></div>';
  }else if(imp.status==='reading'){
    h+='<div class="empty"><div class="spin" role="status" aria-label="Reading"></div><h2>Reading your timetable…</h2><p class="meta">Reading '+esc(imp.file.name)+'</p><button class="btn" data-act="stopread">Stop</button></div>';
  }else{
    var n=imp.items.filter(function(i){return i.keep}).length;
    if(!imp.items.length){
      h+='<div class="empty"><h2>No subjects found</h2><p class="meta">Try a clear copy of the full timetable with the day and time labels visible.</p><button class="btn primary" data-act="impreset">Try another file</button></div>';
    }else{
      h+='<p class="meta" style="margin-bottom:12px">Found '+imp.items.length+' subject'+(imp.items.length===1?'':'s')+'. Open a schedule to edit its lecture times before adding it.</p><div class="group">';
      imp.items.forEach(function(it,i){
        var days=Object.keys(it.slots).map(Number).sort(function(a,b){return a-b});
        h+='<div class="li" data-import-subject="'+i+'"><div class="imp-row"><input class="imp-keep" type="checkbox" data-i="'+i+'" aria-label="Include '+esc(it.name)+'"'+(it.keep?' checked':'')+'><div class="col"><input class="imp-name" type="text" data-i="'+i+'" value="'+esc(it.name)+'" maxlength="60" aria-label="Subject name"><details><summary class="meta">'+esc(scheduleText({days:days,slots:it.slots}))+'</summary>'+days.map(function(d){return lectureTimeField(d,it.slots[d],false)}).join('')+'</details></div></div></div>';
      });
      h+='</div><div class="acts" style="margin-top:14px"><button class="btn" data-act="impreset">Start over</button><button class="btn primary" id="imp-add" data-act="impadd"'+(n?'':' disabled')+'>Add '+n+' subject'+(n===1?'':'s')+'</button></div>';
    }
  }
  h+='</div></div>';
  showLayer(h);
}
function openImport(){resetImport();renderImport()}
function addImported(){
  for(var row of $layer.querySelectorAll('[data-import-subject]')){
    var item=imp.items[+row.getAttribute('data-import-subject')];
    if(!item.keep||!item.name.trim())continue;
    var times=readLectureTimes(row);
    if(!times)return;
    item.slots=times;
  }
  var kept=imp.items.filter(function(i){return i.keep&&i.name.trim()});
  if(!kept.length)return;
  if(S.sample){S.subjects=[];S.sample=false}
  var added=0,merged=0;
  kept.forEach(function(it){
    var ex=null,nm=it.name.trim().toLowerCase();
    S.subjects.forEach(function(s){if(s.name.trim().toLowerCase()===nm)ex=s});
    var days=Object.keys(it.slots).map(Number);
    if(ex){
      ex.slots=ex.slots||{};
      days.forEach(function(d){if(ex.days.indexOf(d)<0)ex.days.push(d);if(it.slots[d].length)ex.slots[d]=it.slots[d]});
      merged++;
    }else{
      var sl={};days.forEach(function(d){sl[d]=it.slots[d]});
      S.subjects.push({id:uid(),name:it.name.trim(),color:COLORS[S.subjects.length%COLORS.length],target:S.defaultTarget,days:days.sort(function(a,b){return a-b}),slots:sl,records:{},links:[],files:[]});
      added++;
    }
  });
  save();closeLayer();
  location.hash==='#subjects'?render():(location.hash='#subjects');
  toast(added+' added'+(merged?', '+merged+' updated':''));
}
function importCard(){
  return '<div class="group"><button class="sr" data-act="import" style="align-items:center"><span class="ai" style="padding:0">'+SPARK+'<span class="tx"><b>Import timetable with AI</b><span class="meta">Detect subjects and class times from a JPG, PNG, or PDF.</span></span></span>'+CHEV+'</button></div>';
}

/* ---------- views ---------- */
var cal={y:new Date().getFullYear(),m:new Date().getMonth()};
var tab='attendance';

function banner(){return S.sample?'<div class="group"><div class="li item"><span class="meta" style="color:var(--ink)">These are sample subjects so you can try the app.</span><button class="btn sm tint" data-act="clearsample">Clear samples</button></div></div>':''}

var homeTab='today';
function syncHome(r){if(r.name==='subjects')homeTab='all';else if(r.name==='today')homeTab='today'}

function subjectList(){
  var order=S.subjects.slice().sort(function(a,b){var pa=stats(a).pct,pb=stats(b).pct;return (pa==null?101:pa-a.target)-(pb==null?101:pb-b.target)});
  return '<div class="group">'+order.map(function(s){
    var x=stats(s),ad=advice(s),tn=tone(x.pct,s.target);
    return '<div class="li" style="padding:0"><button class="sr" data-act="open" data-id="'+s.id+'">'+ring(x.pct,52,11,tn)+'<span class="info"><b>'+esc(s.name)+'</b>'+(s.days.length?'<span class="meta">'+esc(scheduleText(s))+'</span>':'')+'<span class="meta">'+x.p+' of '+x.total+' attended · goal '+s.target+'%</span><span class="meta tone-'+ad.tone+'">'+esc(ad.text)+'</span></span>'+CHEV+'</button></div>';
  }).join('')+'</div>';
}

function viewHome(){
  var now=new Date(),t=ymd(now),wd=now.getDay(),P=0,A=0;
  S.subjects.forEach(function(s){var x=stats(s);P+=x.p;A+=x.a});
  var ov=P+A?P/(P+A)*100:null,T=S.defaultTarget,ot=tone(ov,T);
  var date='<p class="sub">'+DAYN[wd]+', '+now.getDate()+' '+MONTHS[now.getMonth()]+' '+now.getFullYear()+'</p>';
  var heading=homeTab==='all'?'<div><h1>Subjects</h1>'+date+'</div>':
    '<div class="attendance-heading"><h1>Donut Attendance</h1>'+
    '<a class="attendance-website" href="index.html">Website <span aria-hidden="true">↗</span></a>'+date+'</div>';
  var h=heading+banner();
  if(!S.subjects.length){return h+importCard()+'<div class="group"><div class="empty"><h2>No subjects yet</h2><p>Add your first subject to start tracking attendance.</p><button class="btn primary" data-act="addsub">Add subject</button></div></div>'}
  var sch=S.subjects.filter(function(s){return s.days.indexOf(wd)>=0}).sort(function(a,b){return startMin(slotOf(a,wd))-startMin(slotOf(b,wd))});
  var marked=sch.filter(function(s){return s.records[t]}).length;
  h+='<div class="group hero">'+ring(ov,124,9,ot,'overall')+'<div class="stats"><h2>'+(ov==null?'Nothing marked yet':Math.round(ov)+'% attendance')+'</h2><p class="meta">Across '+S.subjects.length+' subject'+(S.subjects.length===1?'':'s')+'. Goal '+T+'%.</p><div class="pills"><span class="pill"><span class="dot" style="background:var(--good)"></span>'+P+' present</span><span class="pill"><span class="dot" style="background:var(--bad)"></span>'+A+' absent</span>'+(sch.length?'<span class="pill">'+marked+' of '+sch.length+' marked today</span>':'')+'</div></div></div>';
  function row(s){
      var st=s.records[t],x=stats(s),tm=slotOf(s,wd);
      return '<div class="li cls"><div class="top"><span class="dot" style="background:'+s.color+'"></span><b>'+esc(s.name)+'</b>'+(tm?'<span class="t">'+esc(fmtSlot(tm))+'</span>':'')+'</div>'+
        '<div class="segc m" style="--i:'+(st?{p:0,a:1,c:2}[st]:0)+';--ic:'+(st?{p:'var(--good)',a:'var(--bad)',c:'var(--muted)'}[st]:'var(--good)')+';--o:'+(st?1:0)+'" role="group" aria-label="Mark '+esc(s.name)+'">'+
        ['p','a','c'].map(function(k){return '<button class="'+k+(st===k?' on':'')+'" aria-pressed="'+(st===k)+'" data-act="mark" data-id="'+s.id+'" data-st="'+k+'">'+{p:'Present',a:'Absent',c:'Cancelled'}[k]+'</button>'}).join('')+'</div>'+
        '<span class="meta">'+(x.pct==null?'No classes marked':Math.round(x.pct)+'% · '+x.p+' of '+x.total+' attended')+'</span></div>';
  }
  if(homeTab==='today'){
    h+=sch.length?'<section><div class="ghead">Today’s Class</div><div class="group">'+sch.map(row).join('')+'</div><p class="gfoot">Had an extra class? Open the subject and tap today’s date.</p></section>':'<div class="group"><div class="empty"><h2>No classes today</h2><p>Nothing is scheduled for '+DAYN[wd]+'. Open Subjects to see your attendance.</p></div></div>';
    h+=importCard();
  }else{
    h+=importCard()+'<section><div class="head" style="margin:0 0 7px 16px;align-items:center"><div class="ghead" style="margin:0">All subjects</div><button class="btn sm" data-act="addsub">Add</button></div>'+subjectList()+'</section>';
  }
  return h;
}

function viewSubject(id){
  var s=byId(id);if(!s)return '<div class="group"><div class="empty"><p>Subject not found.</p><a class="btn" href="#subjects">Back to subjects</a></div></div>';
  var x=stats(s),ad=advice(s),t=tone(x.pct,s.target);
  var days=scheduleText(s);
  var h='<a class="back" href="#subjects">‹ Subjects</a>'+
    '<div class="group hero">'+ring(x.pct,124,9,t)+'<div class="stats"><div style="display:flex;gap:8px;align-items:center"><span class="dot" style="background:'+s.color+'"></span><h1 style="font-size:1.6rem;overflow-wrap:anywhere">'+esc(s.name)+'</h1></div><p class="tone-'+ad.tone+'" style="font-weight:600">'+esc(ad.text)+'</p><p class="meta">Goal '+s.target+'% · '+(days?esc(days):'No fixed days')+'</p><div><button class="btn sm tint" data-act="editsub" data-id="'+s.id+'">Edit subject</button></div></div></div>'+
    '<div class="facts"><div class="fact"><b>'+x.p+'</b><span>Present</span></div><div class="fact"><b>'+x.a+'</b><span>Absent</span></div><div class="fact"><b>'+x.c+'</b><span>Cancelled</span></div><div class="fact"><b>'+x.total+'</b><span>Counted</span></div></div>'+
    '<div class="segc two pill" style="--i:'+(tab==='attendance'?0:1)+';--ic:var(--surface);--ish:0 1px 3px rgba(0,0,0,.18)" role="tablist"><button role="tab" aria-selected="'+(tab==='attendance')+'" data-act="tab" data-tab="attendance">Attendance</button><button role="tab" aria-selected="'+(tab==='files')+'" data-act="tab" data-tab="files">Files and links</button></div>';
  h+=tab==='attendance'?calendar(s):filesPane(s);
  return h;
}

function calendar(s){
  var first=new Date(cal.y,cal.m,1),days=new Date(cal.y,cal.m+1,0).getDate(),ts=ymd(new Date());
  var h='<div class="group" style="padding:16px"><div class="cal-h"><button class="btn sm tint" data-act="calprev" aria-label="Previous month">‹</button><h2>'+MONTHS[cal.m]+' '+cal.y+'</h2><button class="btn sm tint" data-act="calnext" aria-label="Next month">›</button></div><div class="cal">';
  DAYL.forEach(function(d,i){h+='<div class="wd" aria-label="'+DAYN[i]+'">'+d+'</div>'});
  for(var i=0;i<first.getDay();i++)h+='<button class="day blank" tabindex="-1" aria-hidden="true"></button>';
  for(var d=1;d<=days;d++){
    var dt=new Date(cal.y,cal.m,d),k=ymd(dt),st=s.records[k],fut=k>ts;
    h+='<button class="day'+(st?' '+st:'')+(s.days.indexOf(dt.getDay())>=0?' sch':'')+(k===ts?' today':'')+'"'+(fut?' disabled':'')+' data-act="cal" data-id="'+s.id+'" data-date="'+k+'" aria-label="'+d+' '+MONTHS[cal.m]+(st?', '+{p:'present',a:'absent',c:'cancelled'}[st]:', not marked')+'">'+d+'</button>';
  }
  h+='</div><div class="legend"><span><span class="dot" style="background:var(--good)"></span>Present</span><span><span class="dot" style="background:var(--bad)"></span>Absent</span><span><span class="dot" style="background:var(--muted)"></span>Cancelled</span><span><span class="dot" style="background:var(--surface2)"></span>Class day</span></div></div><p class="gfoot" style="margin-top:-12px">Tap a date to cycle present, absent, cancelled, then clear. Cancelled classes don’t count.</p>';
  return h;
}

function filesPane(s){
  var imgs=s.files.filter(function(f){return /^image\//.test(f.type)}),docs=s.files.filter(function(f){return !/^image\//.test(f.type)});
  var h='<section><div class="ghead">Photos and documents</div><div class="group"><div class="li"><label class="lbl" for="f-file">Add files from this device</label><div style="margin-top:8px"><input id="f-file" type="file" multiple data-id="'+s.id+'"></div></div>';
  if(imgs.length)h+='<div class="thumbs">'+imgs.map(function(f){return '<div class="thumb"><button class="thumb" style="width:100%;height:100%" data-act="openimg" data-fid="'+f.id+'" aria-label="View '+esc(f.name)+'"><img data-fid="'+f.id+'" alt="'+esc(f.name)+'"></button><button class="x" data-act="delfile" data-id="'+s.id+'" data-fid="'+f.id+'" aria-label="Remove '+esc(f.name)+'">×</button></div>'}).join('')+'</div>';
  docs.forEach(function(f){h+='<div class="li item"><span class="t"><a data-fa="'+f.id+'" href="#subject-'+s.id+'" target="_blank" rel="noopener">'+esc(f.name)+'</a> <span class="meta">'+size(f.size)+'</span></span><button class="btn sm danger tint" data-act="delfile" data-id="'+s.id+'" data-fid="'+f.id+'">Remove</button></div>'});
  if(!s.files.length)h+='<div class="li meta">Nothing attached yet. Files stay in this browser on this device.</div>';
  h+='</div></section><section><div class="ghead">Links</div><div class="group"><div class="li"><div class="form-inline"><input id="l-title" type="text" placeholder="Title (optional)" aria-label="Link title"><input id="l-url" type="url" placeholder="https://…" aria-label="Link address"><button class="btn primary" data-act="addlink" data-id="'+s.id+'">Add link</button></div></div>';
  s.links.forEach(function(l){h+='<div class="li item"><span class="t"><a href="'+esc(l.url)+'" target="_blank" rel="noopener">'+esc(l.title||l.url)+'</a></span><button class="btn sm danger tint" data-act="dellink" data-id="'+s.id+'" data-lid="'+l.id+'">Remove</button></div>'});
  if(!s.links.length)h+='<div class="li meta">No links yet. Add notes, videos or portals for this subject.</div>';
  return h+'</div></section>';
}

function viewPrefs(){
  return '<div><h1>Settings</h1><p class="sub">Everything is stored in this browser on this device.</p></div>'+

  '<section><div class="ghead">Timetable</div>'+importCard()+'</section>'+'<section><div class="ghead">Defaults</div><div class="group"><div class="li"><div class="field" style="margin:0"><label for="p-target">Attendance goal for new subjects: <span id="p-tv">'+S.defaultTarget+'</span>%</label><input id="p-target" type="range" min="50" max="100" step="5" value="'+S.defaultTarget+'"></div></div>'+
  '<div class="li"><div class="lbl" style="margin-bottom:8px">Appearance</div><div class="segc pill" style="--i:'+['auto','light','dark'].indexOf(S.theme)+';--ic:var(--surface);--ish:0 1px 3px rgba(0,0,0,.18)" role="group" aria-label="Appearance">'+['auto','light','dark'].map(function(k){return '<button aria-selected="'+(S.theme===k)+'" data-act="theme" data-v="'+k+'">'+{auto:'Auto',light:'Light',dark:'Dark'}[k]+'</button>'}).join('')+'</div></div></div></section>'+
  '<section><div class="ghead">Backup</div><div class="group"><div class="li"><p class="meta" style="margin-bottom:12px">Copy your data as text to move it to another browser or phone. Attached files are not included.</p><div class="seg-row" style="margin-bottom:12px"><button class="btn tint" data-act="backup">Copy backup</button><button class="btn tint" data-act="restore">Restore from text</button></div><textarea id="p-text" placeholder="Backup text appears here. To restore, paste it here and press Restore from text." aria-label="Backup text"></textarea></div></div></section>'+
  '<section><div class="group"><div class="li"><button class="btn danger" data-act="reset" style="width:100%;background:transparent">Delete all data</button></div></div><p class="gfoot">Removes every subject, record, link and file from this browser.</p></section>';
}

function subjectForm(s){
  var d=s||{name:'',color:COLORS[S.subjects.length%COLORS.length],target:S.defaultTarget,days:[1,2,3,4,5]};
  return '<div class="overlay" data-act="closemodal-bg"><div class="modal" role="dialog" aria-modal="true" aria-label="'+(s?'Edit subject':'New subject')+'"><h2 style="margin-bottom:14px">'+(s?'Edit subject':'New subject')+'</h2><div class="card">'+
  '<div class="field"><label for="f-name">Subject name</label><input id="f-name" type="text" value="'+esc(d.name)+'" maxlength="60" placeholder="e.g. Data Structures"></div>'+
  '<div class="field"><span class="lbl">Colour</span><div class="swatches" id="f-colors">'+COLORS.map(function(c){return '<button class="sw" style="background:'+c+'" data-act="pickcolor" data-c="'+c+'" aria-pressed="'+(c===d.color)+'" aria-label="Colour '+c+'"></button>'}).join('')+'</div></div>'+
  '<div class="field"><label for="f-target">Attendance goal: <span id="f-tv">'+d.target+'</span>%</label><input id="f-target" type="range" min="50" max="100" step="5" value="'+d.target+'"></div>'+
  '<div class="field"><span class="lbl">Class days</span><div class="daychips" id="f-days">'+DAYN.map(function(n,i){return '<button class="chip" data-act="pickday" data-d="'+i+'" aria-pressed="'+(d.days.indexOf(i)>=0)+'">'+n+'</button>'}).join('')+'</div></div>'+
  '<div id="f-times"><p class="lbl">Lecture times</p><p class="meta">Enter a time range. Use commas for multiple lectures on the same day.</p>'+DAYN.map(function(_,i){return lectureTimeField(i,slotOf(d,i),!d.days.includes(i))}).join('')+'</div></div>'+
  '<div class="acts" style="margin-top:14px"><div>'+(s?'<button class="btn danger" data-act="delsub" data-id="'+s.id+'" id="f-del">Delete</button>':'')+'</div><div class="seg-row"><button class="btn" data-act="closemodal">Cancel</button><button class="btn primary" data-act="savesub" data-id="'+(s?s.id:'')+'">Save</button></div></div></div></div>';
}

/* ---------- render / routing ---------- */
function route(){var h=location.hash.replace('#','');if(h.indexOf('subject-')===0)return {name:'subject',id:h.slice(8)};if(h==='subjects'||h==='prefs'||h==='account')return {name:h};return {name:'today'}}
var lastRoute=route();
function reduced(){try{return window.matchMedia('(prefers-reduced-motion: reduce)').matches}catch(e){return false}}
var vtSeq=0;
function go(fn,mode){
  if(!document.startViewTransition||reduced()){fn();return}
  var root=document.documentElement,my=++vtSeq;
  root.setAttribute('data-vt',mode);
  var clear=function(){if(my===vtSeq)root.removeAttribute('data-vt')};
  try{var t=document.startViewTransition(fn);t.finished.then(clear,clear)}catch(e){clear();fn()}
}
function render(){go(function(){draw()},'fade')}
function closeLayer(now){
  resetImport();
  var o=$layer.firstElementChild;
  if(!o||now||reduced()){$layer.innerHTML='';return}
  if(o.classList.contains('out'))return;
  o.classList.add('out');
  setTimeout(function(){if(o.parentNode===$layer&&o.classList.contains('out'))$layer.innerHTML=''},300);
}
function showLayer(h){
  var cur=$layer.firstElementChild,was=!!cur&&!cur.classList.contains('out');
  $layer.innerHTML=h;
  var o=$layer.firstElementChild;if(o&&!was)o.classList.add('enter');
  else if(o&&!reduced()){var mm=o.querySelector('.modal');if(mm)mm.classList.add('swap')}
}
function draw(mode){
  var r=route();
  if(mode!=='morph'){$main.classList.toggle('enter',mode==='rise');$main.classList.toggle('enter-ring',mode==='ring')}
  document.querySelectorAll('.tabbar a').forEach(function(a){var cur=r.name==='account'?'account':r.name==='prefs'?'prefs':r.name==='subjects'?'subjects':r.name==='subject'?(homeTab==='all'?'subjects':'today'):'today';var on=a.getAttribute('data-tab')===cur;if(on)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
  var html=r.name==='subject'?viewSubject(r.id):r.name==='prefs'?viewPrefs():r.name==='account'?viewAccount():viewHome();
  if(mode==='morph'){var tmp=document.createElement('main');tmp.innerHTML=html;morph($main,tmp);hydrate();return}
  $main.innerHTML=html;
  hydrate();
}

/* ---------- smooth in-place updates (morphing) ---------- */
function tweenNum(node,from,to,rest){
  if(node.__tw)cancelAnimationFrame(node.__tw);
  if(reduced()){node.nodeValue=to+rest;return}
  var t0=null,dur=650;
  function step(t){
    if(t0===null)t0=t;
    var k=Math.min(1,(t-t0)/dur),e=1-Math.pow(1-k,3);
    node.nodeValue=Math.round(from+(to-from)*e)+rest;
    if(k<1)node.__tw=requestAnimationFrame(step);else node.__tw=0;
  }
  node.__tw=requestAnimationFrame(step);
}
function setText(o,v){
  var a=/^(\d+)(\D.*)?$/.exec(o.__tv!=null?o.__tv:o.nodeValue),b=/^(\d+)(\D.*)?$/.exec(v);
  o.__tv=v;
  if(a&&b&&(a[2]||'')===(b[2]||'')&&a[1]!==b[1]){tweenNum(o,+a[1],+b[1],b[2]||'');return}
  if(o.__tw){cancelAnimationFrame(o.__tw);o.__tw=0}
  o.nodeValue=v;
}
function syncAttrs(o,n){
  var keep=o.hasAttribute('data-fid')||o.hasAttribute('data-fa');
  for(var i=o.attributes.length-1;i>=0;i--){
    var nm=o.attributes[i].name;
    if(!n.hasAttribute(nm)&&!(keep&&(nm==='src'||nm==='href')))o.removeAttribute(nm);
  }
  for(var j=0;j<n.attributes.length;j++){
    var a=n.attributes[j],cur=o.getAttribute(a.name);
    if(a.name==='class'){
      var oc=(cur||'').replace(/\s*\bpop\b/,'');
      if(oc!==a.value){
        o.setAttribute('class',a.value);
        if(/(^|\s)day(\s|$)/.test(a.value)&&!reduced()){o.classList.remove('pop');void o.offsetWidth;o.classList.add('pop')}
      }
    }else if(cur!==a.value)o.setAttribute(a.name,a.value);
  }
}
function ins(n){
  if(n.nodeType!==1||reduced())return;
  var par=n.parentNode;if(par&&par.classList&&par.classList.contains('cal'))return;
  n.classList.add('ins');
  n.addEventListener('animationend',function f(ev){if(ev.target===n&&ev.animationName==='ins'){n.classList.remove('ins');n.removeEventListener('animationend',f)}});
}
function morph(from,to){
  var fa=[].slice.call(from.childNodes),tb=[].slice.call(to.childNodes),i;
  for(i=0;i<tb.length;i++){
    var n=tb[i],o=fa[i];
    if(!o){from.appendChild(n);ins(n);continue}
    if(o.nodeType!==n.nodeType||o.nodeName!==n.nodeName){from.replaceChild(n,o);ins(n);continue}
    if(n.nodeType===3){if((o.__tv!=null?o.__tv:o.nodeValue)!==n.nodeValue)setText(o,n.nodeValue);continue}
    if(n.nodeType!==1)continue;
    if(o.getAttribute('data-id')!==n.getAttribute('data-id')||o.getAttribute('data-date')!==n.getAttribute('data-date')){from.replaceChild(n,o);ins(n);continue}
    syncAttrs(o,n);
    if(o.nodeName==='INPUT'||o.nodeName==='TEXTAREA'||o.nodeName==='SELECT')continue;
    morph(o,n);
  }
  while(from.childNodes.length>tb.length)from.removeChild(from.lastChild);
}
function refresh(){draw('morph')}
function calSlide(c){if(reduced())return;var e=$main.querySelector('.cal');if(!e)return;e.classList.remove('s-next','s-prev');void e.offsetWidth;e.classList.add(c)}
function hydrate(){
  $main.querySelectorAll('img[data-fid]').forEach(function(im){furl(im.getAttribute('data-fid')).then(function(u){if(u)im.src=u})});
  $main.querySelectorAll('a[data-fa]').forEach(function(a){furl(a.getAttribute('data-fa')).then(function(u){if(u)a.href=u})});
}
function cycle(v){return v===undefined?'p':v==='p'?'a':v==='a'?'c':undefined}

/* ---------- events ---------- */
document.addEventListener('click',function(e){
  var el=e.target.closest('[data-act]');if(!el)return;
  var act=el.getAttribute('data-act'),id=el.getAttribute('data-id'),s=id?byId(id):null;
  if(act==='closemodal-bg'){if(e.target===el)closeLayer();return}
  if(act==='mark'){var k=ymd(new Date()),v=el.getAttribute('data-st');if(s.records[k]===v)delete s.records[k];else s.records[k]=v;save();refresh();return}
  if(act==='cal'){var d=el.getAttribute('data-date'),n=cycle(s.records[d]);if(n)s.records[d]=n;else delete s.records[d];save();refresh();return}
  if(act==='calprev'){cal.m--;if(cal.m<0){cal.m=11;cal.y--}refresh();calSlide('s-prev');return}
  if(act==='calnext'){cal.m++;if(cal.m>11){cal.m=0;cal.y++}refresh();calSlide('s-next');return}
  if(act==='hometab'){var hv=el.getAttribute('data-v');homeTab=hv;var hh=hv==='all'?'#subjects':'#today';if(location.hash===hh||(hh==='#today'&&!location.hash))render();else location.hash=hh;return}
  if(act==='open'){location.hash='#subject-'+id;return}
  if(act==='tab'){tab=el.getAttribute('data-tab');render();return}
  if(act==='addsub'){showLayer(subjectForm(null));return}
  if(act==='editsub'){showLayer(subjectForm(s));return}
  if(act==='closemodal'){closeLayer();return}
  if(act==='pickcolor'){document.querySelectorAll('#f-colors .sw').forEach(function(b){b.setAttribute('aria-pressed',b===el)});return}
  if(act==='pickday'){
    var selected=el.getAttribute('aria-pressed')!=='true';
    el.setAttribute('aria-pressed',selected);
    $layer.querySelector('#f-times [data-lecture-day="'+el.getAttribute('data-d')+'"]').parentElement.hidden=!selected;
    return;
  }
  if(act==='savesub'){
    var name=document.getElementById('f-name').value.trim();
    if(!name){toast('Give the subject a name');document.getElementById('f-name').focus();return}
    var col=(document.querySelector('#f-colors .sw[aria-pressed="true"]')||{getAttribute:function(){return COLORS[0]}}).getAttribute('data-c')||COLORS[0];
    var tg=parseInt(document.getElementById('f-target').value,10);
    var days=[].slice.call(document.querySelectorAll('#f-days .chip[aria-pressed="true"]')).map(function(b){return +b.getAttribute('data-d')});
    var slots=readLectureTimes(document.getElementById('f-times'));if(!slots)return;
    if(s){s.name=name;s.color=col;s.target=tg;s.days=days;s.slots=slots}
    else{if(S.sample){S.subjects=[];S.sample=false}S.subjects.push({id:uid(),name:name,color:col,target:tg,days:days,slots:slots,records:{},links:[],files:[]})}
    save();closeLayer();render();toast('Saved');return}
  if(act==='delsub'){
    if(el.getAttribute('data-sure')!=='1'){el.setAttribute('data-sure','1');el.textContent='Tap again to delete';return}
    s.files.forEach(function(f){fdel(f.id)});
    S.subjects=S.subjects.filter(function(x){return x.id!==id});save();closeLayer();location.hash='#subjects';toast('Subject deleted');return}
  if(act==='addlink'){
    var u=document.getElementById('l-url').value.trim(),ti=document.getElementById('l-title').value.trim();
    if(!u){toast('Paste a link first');return}
    if(!/^https?:\/\//i.test(u))u='https://'+u;
    try{new URL(u)}catch(err){toast('That link doesn’t look right');return}
    s.links.push({id:uid(),title:ti,url:u});save();render();return}
  if(act==='dellink'){var lid=el.getAttribute('data-lid');s.links=s.links.filter(function(l){return l.id!==lid});save();render();return}
  if(act==='delfile'){var fid=el.getAttribute('data-fid');s.files=s.files.filter(function(f){return f.id!==fid});fdel(fid);delete urls[fid];save();render();return}
  if(act==='openimg'){furl(el.getAttribute('data-fid')).then(function(u){if(u)showLayer('<div class="lb" data-act="closelb" role="dialog" aria-label="Image preview"><img src="'+u+'" alt=""></div>')});return}
  if(act==='closelb'){closeLayer();return}
  if(act==='clearsample'){S.subjects=[];S.sample=false;save();render();return}
  if(act==='theme'){S.theme=el.getAttribute('data-v');applyTheme();save();refresh();return}
  if(act==='syncnow'){if(!CL.ref)return;if(CL.hold){askChoice();return}pushNow().then(function(){toast(CL.state==='synced'?'Synced':'Sync failed')});return}
  if(act==='cloud-ask'){askChoice();return}
  if(act==='cloud-use'){CL.hold=false;var pd=CL.pending;CL.pending=null;closeLayer();if(pd)adoptRemote(pd);return}
  if(act==='cloud-keep'){CL.hold=false;CL.pending=null;S.u=Date.now();closeLayer();pushNow();return}
  if(act==='import'){openImport();return}
  if(act==='stopread'){resetImport();renderImport();return}
  if(act==='impreset'){openImport();return}
  if(act==='impadd'){addImported();return}
  if(act==='backup'){
    var copy=JSON.parse(JSON.stringify(S));copy.subjects.forEach(function(x){x.files=[]});
    var txt=JSON.stringify(copy),ta=document.getElementById('p-text');ta.value=txt;ta.focus();ta.select();
    try{navigator.clipboard.writeText(txt).then(function(){toast('Backup copied')},function(){toast('Select the text and copy it')})}catch(err){toast('Select the text and copy it')}
    return}
  if(act==='restore'){
    var raw=document.getElementById('p-text').value.trim();
    try{var o=JSON.parse(raw);if(!o||!Array.isArray(o.subjects))throw 0;o.subjects.forEach(function(x){x.files=[];x.links=x.links||[];x.records=x.records||{};x.days=x.days||[];x.slots=x.slots||{}});o.sample=false;o.cloud=S.cloud;o.defaultTarget=o.defaultTarget||75;o.theme=o.theme||'auto';S=o;save();applyTheme();render();toast('Backup restored')}
    catch(err){toast('That text isn’t a valid backup')}return}
  if(act==='reset'){
    if(el.getAttribute('data-sure')!=='1'){el.setAttribute('data-sure','1');el.textContent='Tap again to delete everything';return}
    S.subjects.forEach(function(x){x.files.forEach(function(f){fdel(f.id)})});
    S={subjects:[],defaultTarget:75,theme:S.theme,sample:false,cloud:S.cloud};save();render();toast('All data deleted');return}
});
document.addEventListener('input',function(e){
  var t=e.target;
  if(t.id==='f-target')document.getElementById('f-tv').textContent=t.value;
  if(t.id==='p-target'){S.defaultTarget=parseInt(t.value,10);document.getElementById('p-tv').textContent=t.value;save()}
  if(t.classList&&t.classList.contains('imp-name')){var it=imp.items[+t.getAttribute('data-i')];if(it)it.name=t.value}
});
document.addEventListener('change',function(e){
  var t=e.target;
  if(t.classList&&t.classList.contains('imp-keep')){
    var it=imp.items[+t.getAttribute('data-i')];if(it)it.keep=t.checked;
    var n=imp.items.filter(function(i){return i.keep}).length,b=document.getElementById('imp-add');
    if(b){b.textContent='Add '+n+' subject'+(n===1?'':'s');b.disabled=!n}
    return}
  if(t.id==='imp-file'){
    var f=t.files&&t.files[0];if(!f)return;
    if(!/\.(jpe?g|png|pdf)$/i.test(f.name)||!f.size||f.size>20*1048576){
      imp.status='error';imp.err='Choose a JPG, PNG, or PDF file up to 20 MB.';renderImport();return;
    }
    imp.file=f;readTimetable();return}
  if(t.id!=='f-file')return;
  var s=byId(t.getAttribute('data-id')),files=[].slice.call(t.files||[]);if(!s||!files.length)return;
  var n=0;
  Promise.all(files.map(function(f){
    if(f.size>25*1048576){toast(f.name+' is over 25 MB');return null}
    var id=uid();return fput(id,f).then(function(){s.files.push({id:id,name:f.name,type:f.type||'application/octet-stream',size:f.size});n++},function(){toast('This browser can’t store files here')});
  })).then(function(){save();render();if(n)toast(n+' file'+(n===1?'':'s')+' added')});
});
document.addEventListener('keydown',function(e){if(e.key==='Escape')closeLayer()});
window.addEventListener('hashchange',function(){
  var r=route(),mode='rise';
  if(r.name==='subject'&&lastRoute.name!=='subject')mode='fwd';
  else if(r.name!=='subject'&&lastRoute.name==='subject')mode='back';
  lastRoute=r;syncHome(r);tab='attendance';closeLayer(true);
  var run=function(){draw(mode==='rise'?'rise':'ring');window.scrollTo(0,0)};
  if(mode==='rise')run();else go(run,mode);
});

var lastDay=ymd(new Date());
function dayCheck(){var t=ymd(new Date());if(t!==lastDay){lastDay=t;render()}}
document.addEventListener('visibilitychange',function(){if(!document.hidden)dayCheck()});
window.addEventListener('focus',dayCheck);
setInterval(dayCheck,30000);

syncHome(route());applyTheme();draw('rise');initCloud();
})();
