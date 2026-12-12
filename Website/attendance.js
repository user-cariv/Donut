(function(){
'use strict';
if(window.navigator.standalone===true)document.documentElement.classList.add('ios-standalone');
if('serviceWorker' in navigator&&(location.protocol==='https:'||location.hostname==='localhost'||location.hostname==='127.0.0.1')){
  navigator.serviceWorker.register('./attendance-sw.js?v=16',{scope:'./attendance/'}).catch(function(){});
}
var deferredInstallPrompt=null,installDismissed=false;
var desktopMedia=window.matchMedia?window.matchMedia('(min-width: 1024px) and (hover: hover) and (pointer: fine)'):null;
window.addEventListener('beforeinstallprompt',function(e){
  if(isDesktopDevice())return;
  e.preventDefault();
  deferredInstallPrompt=e;
});
window.addEventListener('appinstalled',function(){
  deferredInstallPrompt=null;
  installDismissed=true;
  if(route().name==='today'&&!$layer.firstElementChild)render();
});
if(desktopMedia&&desktopMedia.addEventListener){
  desktopMedia.addEventListener('change',function(){
    if(route().name==='today'&&!$layer.firstElementChild)draw();
  });
}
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

/* ---------- storage (memory-only; synced to Donut account) ---------- */
function seed(){return {subjects:[],defaultTarget:75,theme:'auto',sample:false}}
var attendanceKey=null,signedInAccountId=null,activeClient=null;
try{
  Object.keys(localStorage).forEach(function(k){
    if(k.indexOf('donut-attendance-')===0)localStorage.removeItem(k);
  });
}catch(e){}
try{
  if(typeof indexedDB!=='undefined'&&indexedDB.deleteDatabase){
    indexedDB.deleteDatabase('donut-attendance-state');
    indexedDB.deleteDatabase('donut-attendance');
  }
}catch(e){}
var S=seed();
function save(){
  var session=deviceSession;
  if(!session)return Promise.resolve(false);
  if(signedInAccountId)void window.DonutAccount?.trackApp?.('attendance',isDesktopDevice()?'web':'mobile-web','active','1.0');
  cloudSync.changed();
  return cloudSync.flush().then(function(saved){
    if(session!==deviceSession)return false;
    return Boolean(saved);
  });
}
var themePreference=window.DonutTheme;
function syncAttendanceTheme(){
  var theme=document.documentElement.getAttribute('data-theme');
  document.getElementById('attendance-app').setAttribute('data-theme',theme);
  var selected=themePreference.getPreference();
  var control=$main.querySelector('[aria-label="Appearance"]');
  if(control){
    control.style.setProperty('--i',['auto','light','dark'].indexOf(selected));
    control.querySelectorAll('[data-act="theme"]').forEach(function(button){
      button.setAttribute('aria-selected',button.getAttribute('data-v')===selected);
    });
  }
}
function adoptAttendanceTheme(){
  if(!themePreference.hasPreference()&&(S.theme==='dark'||S.theme==='light'))themePreference.setPreference(S.theme);
  else syncAttendanceTheme();
}
window.addEventListener('donut-theme-change',syncAttendanceTheme);

/* file store (Supabase Storage in user's Donut account) */
var urls={},urlPromises={};
function revokeFileUrls(){
  Object.values(urls).forEach(function(u){try{URL.revokeObjectURL(u)}catch(e){}});
  urls={};urlPromises={};
}
function storagePath(id){return signedInAccountId?signedInAccountId+'/'+id:null}
function fput(id,blob){
  var path=storagePath(id);
  if(!activeClient||!path)return Promise.reject(new Error('Sign in required'));
  return activeClient.storage.from('attendance-files').upload(path,blob,{
    upsert:true,contentType:blob.type||'application/octet-stream'
  }).then(function(res){
    if(res.error)throw res.error;
    urls[id]=URL.createObjectURL(blob);
  });
}
function fdel(id){
  if(urls[id]){try{URL.revokeObjectURL(urls[id])}catch(e){}delete urls[id]}
  delete urlPromises[id];
  var path=storagePath(id);
  if(!activeClient||!path)return Promise.resolve();
  return activeClient.storage.from('attendance-files').remove([path]).catch(function(){});
}
function furl(id){
  if(urls[id])return Promise.resolve(urls[id]);
  if(urlPromises[id])return urlPromises[id];
  var path=storagePath(id);
  if(!activeClient||!path)return Promise.resolve(null);
  var accountId=signedInAccountId;
  urlPromises[id]=activeClient.storage.from('attendance-files').download(path).then(function(res){
    delete urlPromises[id];
    if(res.error||!res.data||signedInAccountId!==accountId)return null;
    urls[id]=URL.createObjectURL(res.data);
    return urls[id];
  },function(){
    delete urlPromises[id];
    return null;
  });
  return urlPromises[id];
}

/* ---------- Donut account sync ---------- */
var syncStatus='off',signedInUser=null,syncConflicts=[];
var deviceSession=null;
var attendanceChannel=typeof BroadcastChannel==='function'?new BroadcastChannel('donut-attendance-changes'):null;
if(attendanceChannel)attendanceChannel.onmessage=function(event){
  if(event.data&&event.data===signedInAccountId)cloudSync.sync();
};
var reminderBannerDismissed=false;
var reminderState={checked:false,supported:false,permission:'default',subscribed:false,endpoint:'',busy:false};
function currentTimeZone(){
  try{return Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'}catch(e){return 'UTC'}
}
function urlBase64ToUint8Array(base64String){
  var padding='='.repeat((4-base64String.length%4)%4);
  var base64=(base64String+padding).replace(/-/g,'+').replace(/_/g,'/');
  var raw=atob(base64),output=new Uint8Array(raw.length);
  for(var i=0;i<raw.length;i++)output[i]=raw.charCodeAt(i);
  return output;
}
function refreshReminderCard(){
  var el=document.getElementById('attendance-reminders-settings');
  if(el)el.innerHTML=reminderCard();
  if(route().name==='today'&&!$layer.firstElementChild)refresh();
}
async function ensureSavedPushSubscription(sub){
  if(!sub||Notification.permission!=='granted'||!activeClient||!signedInAccountId)return false;
  var json=sub.toJSON();
  if(!json.keys?.p256dh||!json.keys?.auth)throw new Error('Missing push keys');
  var res=await activeClient.from('attendance_push_subscriptions').upsert({
    user_id:signedInAccountId,endpoint:sub.endpoint,p256dh:json.keys.p256dh,auth:json.keys.auth,
    timezone:currentTimeZone(),enabled:true,updated_at:new Date().toISOString()
  },{onConflict:'user_id,endpoint'});
  if(res.error)throw res.error;
  reminderState.endpoint=sub.endpoint;
  reminderState.subscribed=true;
  return true;
}
async function syncPushSubscription(){
  var vapid=window.DONUT_SUPABASE_CONFIG?.vapidPublicKey;
  var supported=Boolean('Notification' in window&&'serviceWorker' in navigator&&'PushManager' in window&&vapid);
  reminderState.supported=supported;
  reminderState.permission=supported?Notification.permission:'default';
  reminderState.checked=true;
  if(!supported){reminderState.subscribed=false;reminderState.endpoint='';refreshReminderCard();return}
  try{
    var reg=await navigator.serviceWorker.ready;
    var sub=await reg.pushManager.getSubscription();
    reminderState.subscribed=Boolean(sub&&Notification.permission==='granted');
    reminderState.endpoint=sub?.endpoint||'';
    if(sub&&Notification.permission==='granted'&&activeClient&&signedInAccountId){
      await ensureSavedPushSubscription(sub);
    }
  }catch(e){}
  refreshReminderCard();
}
async function enableClassReminders(){
  if(!canEditAttendance()){window.DonutAccount?.open('signin');return}
  var vapid=window.DONUT_SUPABASE_CONFIG?.vapidPublicKey;
  if(!('Notification' in window&&'serviceWorker' in navigator&&'PushManager' in window&&vapid)){
    toast('Notifications are not supported in this browser');return;
  }
  reminderState.busy=true;refreshReminderCard();
  try{
    var perm=await Notification.requestPermission();
    reminderState.permission=perm;
    if(perm!=='granted'){
      toast(perm==='denied'?'Notifications blocked in device settings':'Notification permission not granted');
      return;
    }
    var reg=await navigator.serviceWorker.ready;
    var sub=await reg.pushManager.getSubscription();
    if(!sub){
      sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlBase64ToUint8Array(vapid)});
    }
    var json=sub.toJSON();
    if(!json.keys?.p256dh||!json.keys?.auth)throw new Error('Missing push keys');
    var res=await activeClient.from('attendance_push_subscriptions').upsert({
      user_id:signedInAccountId,endpoint:sub.endpoint,p256dh:json.keys.p256dh,auth:json.keys.auth,
      timezone:currentTimeZone(),enabled:true,updated_at:new Date().toISOString()
    },{onConflict:'user_id,endpoint'});
    if(res.error)throw res.error;
    reminderState.subscribed=true;
    reminderState.endpoint=sub.endpoint;
    toast('Class reminders enabled');
  }catch(e){
    toast('Could not enable class reminders');
  }finally{
    reminderState.busy=false;
    refreshReminderCard();
  }
}
async function disableClassReminders(){
  if(!canEditAttendance())return;
  reminderState.busy=true;refreshReminderCard();
  try{
    var reg=await navigator.serviceWorker.ready;
    var sub=await reg.pushManager.getSubscription();
    if(sub){
      if(activeClient&&signedInAccountId){
        await activeClient.from('attendance_push_subscriptions').delete().eq('user_id',signedInAccountId).eq('endpoint',sub.endpoint);
      }
      await sub.unsubscribe().catch(function(){});
    }
    reminderState.subscribed=false;
    reminderState.endpoint='';
    toast('Class reminders turned off');
  }catch(e){
    toast('Could not update reminder settings');
  }finally{
    reminderState.busy=false;
    refreshReminderCard();
  }
}
async function sendTestReminder(){
  if(!activeClient||!signedInAccountId)return;
  reminderState.busy=true;refreshReminderCard();
  try{
    var reg=await navigator.serviceWorker.ready;
    var sub=await reg.pushManager.getSubscription();
    if(!sub||Notification.permission!=='granted'){
      toast('Enable class reminders first');
      return;
    }
    await ensureSavedPushSubscription(sub);
    var res=await activeClient.functions.invoke('attendance-reminders',{body:{action:'test',endpoint:sub.endpoint}});
    if(res.error){
      var detail='';
      try{
        var body=await res.error.context?.json?.();
        detail=body?.error||'';
      }catch(parseErr){}
      throw new Error(detail||res.error.message||'Could not send test notification');
    }
    toast('Test notification sent');
  }catch(e){
    toast(e&&e.message?e.message:'Could not send test notification');
  }finally{
    reminderState.busy=false;
    refreshReminderCard();
  }
}
async function switchAttendanceUser(user,client){
  closeLayer(true);
  revokeFileUrls();
  var key=user?KEY+':'+user.id:null;
  attendanceKey=key;
  signedInAccountId=user?user.id:null;
  activeClient=client||null;
  deviceSession=user?{key:key}:null;
  S=seed();
  adoptAttendanceTheme();draw();
  if(user?.id)void window.DonutAccount?.trackApp?.('attendance',isDesktopDevice()?'web':'mobile-web','active','1.0');
  void syncPushSubscription();
}
function canEditAttendance(){return Boolean(attendanceKey&&window.DonutAccount?.getUser())}
function snapshot(state){
  return JSON.parse(JSON.stringify({
    subjects:Object.fromEntries(state.subjects.map(function(s){
      return [s.id,{id:s.id,name:s.name,color:s.color,target:s.target,days:s.days,slots:s.slots,records:s.records,links:s.links,files:s.files||[]}];
    })),
    defaultTarget:state.defaultTarget
  }));
}
function normalizeSubject(id,subject){
  if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(id)||typeof subject?.name!=='string')return null;
  var files=Array.isArray(subject.files)?subject.files.filter(function(f){
    return f&&/^[a-zA-Z0-9_-]{1,80}$/.test(f.id)&&typeof f.name==='string'&&f.name.length<=200;
  }).map(function(f){
    return {
      id:f.id,name:f.name.slice(0,200),
      type:typeof f.type==='string'?f.type.slice(0,120):'application/octet-stream',
      size:Number.isFinite(Number(f.size))?Math.max(0,Number(f.size)):0
    };
  }):[];
  return {
      id:id,name:subject.name.slice(0,60),color:/^#[0-9a-f]{6}$/i.test(subject.color)?subject.color:COLORS[0],
      target:attendanceGoal(subject.target),days:Array.isArray(subject.days)?subject.days.filter(function(d){return Number.isInteger(d)&&d>=0&&d<=6}):[],
      slots:subject.slots||{},records:validAttendanceRecords(subject.records),files:files,
      links:Array.isArray(subject.links)?subject.links.filter(function(link){return /^https?:\/\//i.test(link?.url)&&/^[a-zA-Z0-9_-]{1,80}$/.test(link?.id)}):[]
  };
}
function validAttendanceRecords(records,strict){
  if(records===undefined)return {};
  if(!records||typeof records!=='object'||Array.isArray(records)){
    if(strict)throw new Error('Invalid attendance records');
    return {};
  }
  return Object.fromEntries(Object.entries(records).filter(function(entry){
    var key=entry[0],status=entry[1];
    var validKey=/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d)?$/.test(key);
    if(validKey){
      var day=key.slice(0,10),date=new Date(day+'T00:00:00Z');
      validKey=Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===day;
    }
    var valid=validKey&&(status==='p'||status==='a'||status==='c');
    if(!valid&&strict)throw new Error('Invalid attendance mark');
    return valid;
  }));
}
function applySnapshot(data){
  S.subjects=Object.entries(data.subjects).map(function(entry){
    return normalizeSubject(entry[0],entry[1]);
  }).filter(Boolean);
  S.defaultTarget=attendanceGoal(data.defaultTarget);
  refresh();
}
function restoreAttendance(backup){
  if(!Array.isArray(backup?.subjects))throw new Error('Invalid attendance backup');
  var restored=new Map();
  backup.subjects.forEach(function(subject){
    var records=validAttendanceRecords(subject?.records,true);
    var normalized=normalizeSubject(subject?.id,{...subject,records});
    if(!normalized||restored.has(normalized.id))throw new Error('Invalid attendance subject');
    restored.set(normalized.id,normalized);
  });
  if(!S.subjects.length)S.defaultTarget=attendanceGoal(backup.defaultTarget);
  S.subjects.forEach(function(subject){
    var previous=restored.get(subject.id);
    restored.set(subject.id,previous?Object.assign({},subject,{records:{...previous.records,...subject.records}}):subject);
  });
  S.subjects=Array.from(restored.values());
  S.sample=false;
}
function acctActions(){
  var user=window.DonutAccount?.getUser();
  if(user){
    var fields=[['username','Username','text','username','Save username'],['name','Full name','text','name','Save name'],['email','Email address','email','email','Change email']];
    return '<div class="group">'+fields.map(function(field){
      var key=field[0],id='attendance-profile-'+key;
      var pendingNote=key==='email'&&user.pendingEmail?'<p class="meta attendance-profile-pending" data-pending-email>Pending confirmation: '+esc(user.pendingEmail)+'</p>':(key==='email'?'<p class="meta attendance-profile-pending" data-pending-email hidden></p>':'');
      return '<form class="li attendance-profile-form" data-profile-field="'+key+'"><label class="lbl" for="'+id+'">'+field[1]+'</label>'+
        '<div class="attendance-profile-row"><input id="'+id+'" name="value" type="'+field[2]+'" autocomplete="'+field[3]+'" value="'+esc(user[key])+'" required>'+
        '<button class="btn tint sm" type="submit">'+field[4]+'</button></div>'+pendingNote+'<p class="meta attendance-profile-message" role="status"></p></form>';
    }).join('')+'</div><form class="attendance-profile-footer" data-profile-field="signout">'+
      '<button class="btn" type="submit">Sign out</button><p class="meta attendance-profile-message" role="status"></p></form>';
  }
  return '<div class="attendance-account-intro"><img src="donut-attendance-icon-192.png" alt="" width="52" height="52">'+
    '<div><h2>Your Donut account</h2><p class="meta">Save your timetable and sync attendance across devices.</p></div></div>'+
    '<div class="attendance-account-buttons"><button type="button" class="btn primary" data-donut-account="create" aria-haspopup="dialog">Create account</button>'+
    '<button type="button" class="btn tint" data-donut-account="signin" aria-haspopup="dialog">Log in</button></div>';
}
function acctCard(){
  if(!signedInUser)return '<p><b>Sign in to save attendance</b></p><p class="meta">Your subjects, lecture times, and attendance will sync across devices.</p>'+
    '<button type="button" class="btn tint sm" data-donut-account="signin">Log in</button>';
  var messages={pending:'Pending sync',syncing:'Syncing…',synced:'Synced',offline:'Offline. Sync will resume when you reconnect.',error:'Could not sync. Try again when you are connected.'};
  var content='<p><b>'+esc(signedInUser.email||'Donut Studio account')+'</b></p>';
  if(syncStatus==='conflict'){
    var dates=syncConflicts.filter(function(path){return path[2]==='records'&&path[3]}).map(function(path){
      var subject=byId(path[1]);return '<li>'+esc((subject?subject.name+' · ':'')+path[3])+'</li>';
    });
    return content+'<p class="meta">Some entries were edited on both devices. Choose which version to use for those entries.</p>'+
      (dates.length?'<ul class="meta">'+dates.join('')+'</ul>':'')+
      '<div class="seg-row"><button type="button" class="btn primary sm" data-act="sync-local">Use this device’s changes</button>'+
      '<button type="button" class="btn tint sm" data-act="sync-cloud">Use cloud changes</button></div>';
  }
  return content+'<p class="meta" role="status">'+esc(messages[syncStatus]||messages.pending)+'</p>'+
    '<p class="meta">Subjects, lecture times, attendance, links, and attached files sync live with your account.</p>'+
    '<button type="button" class="btn sm tint" data-act="syncnow"'+(syncStatus==='syncing'?' disabled':'')+'>Sync now</button>';
}
function refreshAcct(){
  var el=document.getElementById('attendance-sync-settings');if(el)el.innerHTML=acctCard();
}
var cloudSync=window.createAttendanceSync({
  read:function(){return snapshot(S)},
  apply:applySnapshot,
  switchUser:switchAttendanceUser,
  onSynced:function(userId){attendanceChannel?.postMessage(userId)},
  onStatus:function(status,user,conflicts){
    var previous=syncStatus;
    syncStatus=status;signedInUser=user;syncConflicts=conflicts;refreshAcct();
    if(route().name!=='prefs'&&status!==previous&&status==='conflict'){
      toast('Open Settings to review your attendance sync.');
    }
  }
});
window.addEventListener('donut-attendance-session',function(event){
  var sameUser=signedInUser&&event.detail.user&&signedInUser.id===event.detail.user.id;
  if(sameUser){signedInUser=event.detail.user;refreshAcct();}
  cloudSync.setUser(event.detail.client,event.detail.user);
});
window.addEventListener('donut-account-change',function(){
  var actions=document.getElementById('acct-actions');
  if(!actions)return;
  var user=window.DonutAccount.getUser(),mode=user?'signed-in':'guest';
  if(user&&isDesktopDevice()){location.replace(window.DonutAccount.getSettingsUrl());return}
  if(actions.dataset.mode!==mode){actions.dataset.mode=mode;actions.innerHTML=acctActions();return}
  if(user){
    actions.querySelectorAll('input').forEach(function(input){
      var field=input.form.dataset.profileField,next=user[field]||'';
      if((input.value===input.defaultValue||input.defaultValue!==next)&&input!==document.activeElement)input.value=next;
      input.defaultValue=next;
    });
    var pendingEl=actions.querySelector('[data-pending-email]');
    if(pendingEl){
      pendingEl.hidden=!user.pendingEmail;
      pendingEl.textContent=user.pendingEmail?'Pending confirmation: '+user.pendingEmail:'';
    }
  }
});

$main.addEventListener('submit',async function(event){
  var form=event.target.closest('#acct-actions form[data-profile-field]');
  if(!form)return;
  event.preventDefault();
  var api=window.DonutAccount;
  var method={username:'updateUsername',name:'updateName',email:'updateEmail',signout:'signOut'}[form.dataset.profileField];
  var button=form.querySelector('button'),message=form.querySelector('[role="status"]');
  button.disabled=true;
  message.textContent='';
  try{
    if(form.dataset.profileField==='signout'&&reminderState.endpoint&&activeClient&&signedInAccountId){
      await activeClient.from('attendance_push_subscriptions').delete().eq('user_id',signedInAccountId).eq('endpoint',reminderState.endpoint).catch(function(){});
    }
    var result=form.dataset.profileField==='signout'
      ?await api.signOut({redirect:false})
      :await api[method](form.elements.value?.value);
    message.className='meta attendance-profile-message'+(result.ok===false?' tone-bad':'');
    message.textContent=result.message||'';
  }catch(error){
    message.className='meta attendance-profile-message tone-bad';
    message.textContent='Could not connect. Try again.';
  }
  finally{button.disabled=false}
});

function attendanceDataSummary(){
  var total=overallAttendance();
  var rec=total.total+total.c,ov=attendancePercent(total);
  function row(l,v){return '<div class="li" style="display:flex;justify-content:space-between;gap:12px"><span>'+l+'</span><b style="font-variant-numeric:tabular-nums">'+v+'</b></div>'}
  return '<section><div class="ghead">Your data</div><div class="group">'+row('Subjects',S.subjects.length)+row('Classes marked',rec)+row('Overall attendance',ov)+'</div></section>';
}
function viewAccount(){
  var user=window.DonutAccount?.getUser();
  return '<div><h1>Account</h1></div>'+
    '<section id="acct-actions" data-mode="'+(user?'signed-in':'guest')+'">'+acctActions()+'</section>';
}

/* ---------- maths ---------- */
function attendanceGoal(value){
  return Math.min(100,Math.max(50,Math.round(Number(value)||75)));
}
function attendanceTotals(p,a,c){
  return {p:p,a:a,c:c,total:p+a,pct:p+a?100*p/(p+a):null};
}
function attendancePercent(x){
  return x.total?Math.floor(10000*x.p/x.total)/100+'%':'–';
}
function stats(s){
  var p=0,a=0,c=0;
  Object.values(s.records).forEach(function(v){if(v==='p')p++;else if(v==='a')a++;else if(v==='c')c++});
  return attendanceTotals(p,a,c);
}
function attendanceAdvice(x,T){
  if(!x.total)return {text:'No classes marked yet',tone:'none'};
  var margin=100*x.p-T*x.total;
  if(margin>=0){
    var skip=Math.floor(margin/T);
    return {text:skip>0?'On track. You can miss '+skip+' more class'+(skip===1?'':'es'):'On track. Don’t miss the next one',tone:'good'};
  }
  if(T===100)return {text:'Goal can’t be reached',tone:'bad'};
  var need=Math.ceil(-margin/(100-T));
  return {text:'Attend the next '+need+' class'+(need===1?'':'es')+' to reach '+T+'%',tone:tone(x,T)};
}
function tone(x,T){
  if(!x.total)return 'none';
  if(100*x.p>=T*x.total)return 'good';
  return 100*x.p>=(T-10)*x.total?'warn':'bad';
}
function ring(x,size,stroke,t,label){
  var pct=x.pct;
  var r=42,c=2*Math.PI*r,v=pct==null?0:Math.max(0,Math.min(100,pct)),col=t==='none'?'var(--muted)':'var(--'+t+')';
  return '<div class="ring" style="width:'+size+'px;height:'+size+'px"><svg viewBox="0 0 100 100" width="'+size+'" height="'+size+'" aria-hidden="true"><circle cx="50" cy="50" r="'+r+'" fill="none" stroke="var(--track)" stroke-width="'+stroke+'"/>'+
    '<circle class="prog" cx="50" cy="50" r="'+r+'" fill="none" stroke-width="'+stroke+'" stroke-linecap="round" style="stroke:'+col+';stroke-dasharray:'+(c*v/100).toFixed(2)+' '+c.toFixed(2)+';opacity:'+(v>0?1:0)+'" transform="rotate(-90 50 50)"/>'+
    '</svg><div class="txt" style="font-size:'+Math.round(size/4.2)+'px">'+attendancePercent(x)+(label?'<small>'+label+'</small>':'')+'</div></div>';
}
function byId(id){for(var i=0;i<S.subjects.length;i++)if(S.subjects[i].id===id)return S.subjects[i];return null}
function toast(m){clearTimeout(toast.t);clearTimeout(toast.t2);$toast.classList.remove('out');$toast.textContent=m;$toast.hidden=true;void $toast.offsetWidth;$toast.hidden=false;toast.t=setTimeout(function(){$toast.classList.add('out');toast.t2=setTimeout(function(){$toast.hidden=true;$toast.classList.remove('out')},260)},2200)}
function size(n){return n>1048576?(n/1048576).toFixed(1)+' MB':Math.max(1,Math.round(n/1024))+' KB'}
function toMin(h,m,ap){if(ap==='pm'&&h<12)h+=12;if(ap==='am'&&h===12)h=0;return h*60+m}
function guessMin(h,m){if(h>=13||h===0)return h*60+m;if(h>=7&&h<=11)return h*60+m;return (h===12?12:h+12)*60+m}
function fmt12(min){var h=Math.floor(min/60)%24,m=min%60,ap=h>=12?'PM':'AM',hh=h%12||12;return hh+':'+(m<10?'0'+m:m)+' '+ap}
function parseTimes(str){
  var parts=String(str||'').trim().split(/\s*[-–—]\s*/);
  if(parts.length>2)return [];
  var times=parts.map(function(part){
    var m=/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i.exec(part);
    if(!m)return null;
    var h=Number(m[1]),minute=Number(m[2]||0),ap=(m[3]||'').toLowerCase();
    if(h>23||minute>59||(ap&&(h<1||h>12)))return null;
    return {h:h,m:minute,ap:ap,military:!ap&&(h===0||h>12||m[1].startsWith('0'))};
  });
  return times.every(Boolean)?times:[];
}
function slotTimes(str){
  var p=parseTimes(str);if(!p.length)return null;
  if(p.some(function(time){return time.military})&&!p.some(function(time){return time.ap})){
    return [p[0].h*60+p[0].m,p[1]?p[1].h*60+p[1].m:null];
  }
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
function scheduledLectures(s,date){
  var day=ymd(date),slot=slotOf(s,date.getDay());
  var times=(Array.isArray(slot)?slot:[slot]).slice().sort(function(a,b){return startMin(a)-startMin(b)});
  var seen=new Set();
  return times.flatMap(function(time,i){
    var minute=startMin(time);
    if(seen.has(minute))return [];
    seen.add(minute);
    // Older records tracked one lecture per date. Associate that entry with the first slot.
    var timedKey=lectureRecordKey(day,minute);
    var key=minute===9999||(i===0&&s.records[day]&&!s.records[timedKey])?day:timedKey;
    return [{key:key,time:time}];
  });
}
function lectureRecordKey(day,minute){
  return day+'T'+pad(Math.floor(minute/60))+':'+pad(minute%60);
}
function updateSubjectSchedule(subject,days,slots){
  var now=new Date(),weekday=now.getDay();
  var before=subject.days.includes(weekday)?scheduledLectures(subject,now):[];
  var day=ymd(now),first=before[0];
  if(first?.key===day&&subject.records[day]&&startMin(first.time)!==9999){
    var timedKey=lectureRecordKey(day,startMin(first.time));
    subject.records[timedKey]=subject.records[day];
    delete subject.records[day];
    first.key=timedKey;
  }
  subject.days=days;
  subject.slots=slots;
  if(!days.includes(weekday))return;
  var after=scheduledLectures(subject,now);
  var removed=before.filter(function(old){return !after.some(function(next){return next.key===old.key})});
  var added=after.filter(function(next){return !before.some(function(old){return old.key===next.key})});
  // After keeping unchanged slots, pair the remaining time corrections in schedule order.
  removed.forEach(function(previous,index){
    var next=added[index];
    if(!next||!subject.records[previous.key]||subject.records[next.key])return;
    subject.records[next.key]=subject.records[previous.key];
    delete subject.records[previous.key];
  });
}
function calendarLectures(s,date,recordKeys){
  var lectures=scheduledLectures(s,date);
  var scheduledKeys=new Set(lectures.map(function(lecture){return lecture.key}));
  if(ymd(date)<ymd(new Date())&&recordKeys.some(function(key){return !scheduledKeys.has(key)}))lectures=[];
  recordKeys.forEach(function(key){
    if(lectures.some(function(lecture){return lecture.key===key}))return;
    var minute=key.length===16?Number(key.slice(11,13))*60+Number(key.slice(14)):null;
    lectures.push({key:key,time:minute===null?'':fmt12(minute)});
  });
  return lectures;
}
function recordsByDay(s){
  var days=new Map();
  Object.keys(s.records).forEach(function(key){
    var day=key.slice(0,10);
    if(!days.has(day))days.set(day,[]);
    days.get(day).push(key);
  });
  return days;
}
function scheduleText(s){
  return s.days.slice().sort(function(a,b){return a-b}).map(function(d){
    var time=fmtSlot(slotOf(s,d));return DAYN[d]+(time?' '+time:'');
  }).join(' · ');
}
function lectureTimeField(day,value,hidden){
  var times=fmtSlot(value);
  return '<div class="field lecture-time"'+(hidden?' hidden':'')+'><span>'+DAYN[day]+'</span>'+
    '<input type="hidden" data-lecture-day="'+day+'" value="'+esc(times)+'"><div class="lecture-time-buttons">'+lectureTimeButtons(day,times)+'</div></div>';
}
function lectureSessions(value){return value.split(',').map(function(time){return time.trim()}).filter(Boolean)}
function lectureTimeButtons(day,value){
  return lectureSessions(value).map(function(time,index){
    return '<button type="button" class="btn tint" data-act="lecture-clock" data-session="'+index+'" aria-label="Edit '+DAYN[day]+' '+esc(time)+'">'+esc(time)+'</button>';
  }).join('')+'<button type="button" class="btn tint" data-act="lecture-clock" aria-label="Add time for '+DAYN[day]+'">+ Add time</button>';
}
function readLectureTimes(container){
  var times={};
  for(var input of container.querySelectorAll('.lecture-time:not([hidden]) [data-lecture-day]'))
    times[input.dataset.lectureDay]=Array.from(new Set(lectureSessions(input.value)));
  return times;
}

var lectureClock=document.getElementById('lecture-clock');
var clockColumns=[
  {name:'hour',values:Array.from({length:12},function(_,i){return String(i+1)})},
  {name:'minute',values:Array.from({length:60},function(_,i){return pad(i)})},
  {name:'period',values:['AM','PM']}
];
function clockWheels(label,minute){
  var hour=Math.floor(minute/60),selected=[(hour%12||12)-1,minute%60,Math.floor(hour/12)];
  return '<fieldset class="clock-group"><legend>'+label+'</legend><div class="clock-wheels">'+clockColumns.map(function(column,i){
    return '<div class="clock-wheel" tabindex="0" role="spinbutton" aria-label="'+label+' '+column.name+'" aria-valuemin="0" aria-valuemax="'+(column.values.length-1)+'" data-column="'+i+'" data-initial="'+selected[i]+'">'+
      column.values.map(function(value,index){return '<span aria-hidden="true" data-clock-index="'+index+'">'+value+'</span>'}).join('')+'</div>';
  }).join('')+'</div></fieldset>';
}
function wheelIndex(wheel){
  return Math.max(0,Math.min(wheel.children.length-1,Math.round(wheel.scrollTop/wheel.firstElementChild.offsetHeight)));
}
function updateWheel(wheel){
  var index=wheelIndex(wheel),selected=wheel.children[index];
  if(!selected||wheel.selectedClockOption===selected)return;
  if(wheel.selectedClockOption)wheel.selectedClockOption.removeAttribute('data-selected');
  wheel.selectedClockOption=selected;
  selected.setAttribute('data-selected','');
  wheel.setAttribute('aria-valuenow',index);
  wheel.setAttribute('aria-valuetext',selected.textContent);
}
function setWheel(wheel,index,smooth){
  index=Math.max(0,Math.min(wheel.children.length-1,index));
  var top=index*wheel.firstElementChild.offsetHeight;
  if(smooth&&!reduced())wheel.scrollTo({top:top,behavior:'smooth'});
  else{wheel.scrollTop=top;updateWheel(wheel)}
}
function readClock(group){
  var values=Array.from(group.querySelectorAll('.clock-wheel'),wheelIndex);
  return ((values[0]+1)%12+values[2]*12)*60+values[1];
}
function openLectureClock(button){
  var field=button.closest('.lecture-time'),input=field.querySelector('[data-lecture-day]'),day=+input.dataset.lectureDay;
  var sessions=lectureSessions(input.value),index=button.hasAttribute('data-session')?+button.dataset.session:sessions.length;
  var existing=slotTimes(sessions[index]),start=existing?existing[0]%1440:13*60;
  var end=existing&&existing[1]!=null?existing[1]%1440:(start+60)%1440;
  lectureClock.innerHTML='<form><h2 id="lecture-clock-title">'+DAYN[day]+' lecture time</h2>'+
    clockWheels('Start',start)+clockWheels('End',end)+
    '<label class="clock-end-option"><input type="checkbox" name="start-only"'+(existing&&existing[1]==null?' checked':'')+'> Start time only</label>'+
    '<p class="clock-error tone-bad" role="status"></p><div class="clock-actions">'+
    (index<sessions.length?'<button type="button" class="btn danger" data-clock-action="remove">Remove</button>':'')+
    '<button type="button" class="btn tint" data-clock-action="cancel">Cancel</button><button type="submit" class="btn primary">Set time</button></div></form>';
  var form=lectureClock.querySelector('form'),groups=form.querySelectorAll('.clock-group'),startOnly=form.elements['start-only'];
  function toggleEnd(){groups[1].hidden=startOnly.checked}
  function apply(){
    input.value=sessions.join(', ');
    lectureClock.close();
    var controls=field.querySelector('.lecture-time-buttons');
    controls.innerHTML=lectureTimeButtons(day,input.value);
    controls.children[Math.min(index,controls.children.length-1)].focus({preventScroll:true});
    var row=field.closest('[data-import-subject]');if(row)updateImportSchedule(row);
  }
  form.addEventListener('submit',function(event){
    event.preventDefault();
    var from=readClock(groups[0]),to=startOnly.checked?null:readClock(groups[1]);
    if(to===from){form.querySelector('.clock-error').textContent='Choose a different end time.';return}
    sessions[index]=fmt12(from)+(to==null?'':' - '+fmt12(to));apply();
  });
  form.querySelector('[data-clock-action="cancel"]').onclick=function(){lectureClock.close()};
  var remove=form.querySelector('[data-clock-action="remove"]');
  if(remove)remove.onclick=function(){sessions.splice(index,1);apply()};
  lectureClock.showModal();
  for(var wheel of form.querySelectorAll('.clock-wheel')){
    setWheel(wheel,+wheel.dataset.initial,false);
    wheel.addEventListener('scroll',function(event){updateWheel(event.currentTarget)},{passive:true});
    wheel.addEventListener('click',function(event){
      if(event.target.hasAttribute('data-clock-index'))setWheel(event.currentTarget,+event.target.dataset.clockIndex,true);
    });
    wheel.addEventListener('keydown',function(event){
      var control=event.currentTarget,index=wheelIndex(control);
      if(event.key==='ArrowUp')index++;
      else if(event.key==='ArrowDown')index--;
      else if(event.key==='Home')index=0;
      else if(event.key==='End')index=control.children.length-1;
      else return;
      event.preventDefault();setWheel(control,index,false);
    });
  }
  toggleEnd();
  startOnly.addEventListener('change',function(){
    toggleEnd();
    if(!startOnly.checked)for(var wheel of groups[1].querySelectorAll('.clock-wheel'))
      if(!wheel.hasAttribute('aria-valuenow'))setWheel(wheel,+wheel.dataset.initial,false);
  });
}

/* ---------- AI timetable import ---------- */
var imp={status:'idle',files:[],items:[],err:'',ctl:null};
function cleanItems(arr){
  var out=[],map=new Map();
  if(!Array.isArray(arr))return out;
  arr.forEach(function(it){
    if(!it||typeof it.name!=='string')return;
    var name=it.name.replace(/\s+/g,' ').trim().slice(0,60);if(!name)return;
    var key=name.toLowerCase(),o=map.get(key);
    if(!o){o={name:name,recognizedName:name,sourceLabels:[],slots:{},batch:it.batch===true,needsReview:false,keep:false};map.set(key,o);out.push(o)}
    o.needsReview=o.needsReview||Boolean(it.needsReview);
    o.keep=!o.batch&&!o.needsReview;
    if(typeof it.sourceLabel==='string'&&!o.sourceLabels.includes(it.sourceLabel))o.sourceLabels.push(it.sourceLabel);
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
  if(!imp.files.length||imp.status==='reading')return;
  var request=new AbortController();
  imp.status='reading';imp.err='';imp.ctl=request;renderImport();
  try{
    var result=await parseTimetableUpload(imp.files,request.signal);
    if(imp.ctl!==request||request.signal.aborted)return;
    imp.items=result;imp.status='review';
  }catch(error){
    if(imp.ctl!==request||request.signal.aborted)return;
    imp.status='error';
    imp.err=timetableError(error);
  }
  imp.ctl=null;
  renderImport();
}
async function parseTimetableUpload(files,signal,retry){
  var list=Array.isArray(files)?files:[files];
  if(list.some(function(file){return !file.size||file.size>20*1048576}))throw new Error('Choose PDF, JPG, PNG, WebP or CSV files up to 20 MB each.');
  var reader=await import('./attendance-timetable.mjs?v=11');
  var results=[];
  for(var file of list){
    signal.throwIfAborted();
    try{
      var detected=await reader.readTimetableFile(file,signal,{retry:retry});
      if(!detected.length&&list.length>1)throw new Error('Could not read this file. Try a clearer copy or upload it separately.');
      for(var subject of detected)results.push(subject);
    }catch(error){
      signal.throwIfAborted();
      if(list.length===1)throw error;
      throw new Error(timetableError(error)+' File: '+file.name,{cause:error});
    }
  }
  return cleanItems(results);
}
function timetableError(error){
  return /^(Choose|Unlock the PDF|Could not read this file)/.test(error.message||'')?error.message:'Could not read this file. Try the original PDF or a clearer photo.';
}
function resetImport(){
  if(imp.ctl)imp.ctl.abort();
  imp={status:'idle',files:[],items:[],err:'',ctl:null};
}
function importSubjectRow(it,i,expanded){
  var days=Object.keys(it.slots).map(Number);
  return '<div class="li" data-import-subject="'+i+'"><div class="imp-row"><input class="imp-keep" type="checkbox" data-i="'+i+'" aria-label="Include '+esc(it.name||'new subject')+'"'+(it.keep?' checked':'')+'><div class="col">'+
    '<input class="imp-name" type="text" data-i="'+i+'" value="'+esc(it.name)+'" maxlength="60" placeholder="Subject name" aria-label="Subject name">'+
    (it.needsReview?'<span class="meta tone-warn">Check the subject name before including it.</span>':'')+
    '<details'+(expanded?' open':'')+'><summary class="meta">'+esc(scheduleText({days:days,slots:it.slots})||'Set days and times')+'</summary>'+
    '<div class="daychips lecture-time" role="group" aria-label="Class days">'+DAYN.map(function(name,d){
      return '<button type="button" class="chip" data-act="impday" data-d="'+d+'" aria-pressed="'+days.includes(d)+'">'+name+'</button>';
    }).join('')+'</div>'+DAYN.map(function(_,d){return lectureTimeField(d,it.slots[d],!days.includes(d))}).join('')+
    '</details></div></div></div>';
}
function importCount(){return imp.items.filter(function(item){return item.keep&&item.name.trim()}).length}
function importCountLabel(n){return 'Add '+n+' subject'+(n===1?'':'s')}
function updateImportCount(){
  var button=$layer.querySelector('#imp-add'),n=importCount();
  if(button){button.textContent=importCountLabel(n);button.disabled=!n}
}
function updateImportSchedule(row){
  var schedule=Array.from(row.querySelectorAll('.lecture-time:not([hidden]) [data-lecture-day]')).map(function(input){
    return DAYN[+input.getAttribute('data-lecture-day')]+(input.value.trim()?' '+input.value.trim():'');
  });
  row.querySelector('summary').textContent=schedule.join(' · ')||'Set days and times';
}
function renderImport(){
  var h='<div class="overlay" data-act="closemodal-bg"><div class="modal import-modal" role="dialog" aria-modal="true" aria-label="Import timetable"><h2 style="margin-bottom:4px">Import timetable</h2>';
  var help='<p class="meta import-help">Having trouble importing your timetable? <a href="mailto:meetdonutsupport@gmail.com?subject=Donut%20Attendance%20timetable%20import">Send me your timetable</a> and I’ll help set it up. Attach the original file to your email.</p>';
  if(imp.files.length&&(imp.status==='error'||(imp.status==='review'&&(!imp.items.length||imp.items.some(function(item){return item.needsReview}))))){
    help='<p class="import-help"><button type="button" class="btn tint" data-act="impchat">Retry in Donut AI</button></p>'+help;
  }
  if(imp.status==='idle'||imp.status==='error'){
    h+='<p class="meta" style="margin-bottom:14px">Upload the original timetable PDF if you have it, or use a clear JPG, PNG or WebP image. You can also upload a CSV with Day, Subject and Time columns. Review the detected subjects, days, and times before adding them.</p>';
    if(imp.status==='error')h+='<p class="tone-bad" style="margin-bottom:12px;font-weight:600">'+esc(imp.err)+'</p>';
    h+='<div class="card"><label class="lbl" for="imp-file">Timetable files</label><div style="margin-top:8px"><input id="imp-file" type="file" multiple accept=".jpg,.jpeg,.png,.webp,.pdf,.csv,image/jpeg,image/png,image/webp,application/pdf,text/csv"></div></div>'+help;
    h+='<div class="acts" style="margin-top:14px"><button class="btn" data-act="closemodal">Cancel</button></div>';
  }else if(imp.status==='reading'){
    h+='<div class="empty"><div class="spin" role="status" aria-label="Reading"></div><h2>Reading your timetable…</h2><p class="meta">'+(imp.files.length===1?esc(imp.files[0].name):imp.files.length+' files')+'</p><button class="btn" data-act="stopread">Stop</button></div>';
  }else{
    var n=importCount();
    var hasUntimedDays=imp.items.some(function(item){return Object.values(item.slots).some(function(times){return !times.length})});
    h+='<p class="meta" style="margin-bottom:12px">'+(!imp.items.length?'No subjects detected. Try a clearer file or enter the subjects below.':
      (imp.items.some(function(item){return item.batch})?'Tick the practicals for your batch. ':'')+'Open a schedule to correct its days and times. Imported schedules replace the schedule for matching subjects and keep attendance marks.')+'</p>'+
      (imp.items.some(function(item){return item.needsReview})?'<p class="meta tone-warn" style="margin-bottom:12px">Unclear subjects are unchecked. Correct their names before selecting them.</p>':'')+
      (hasUntimedDays?'<p class="meta" style="margin-bottom:12px">Some classes are missing times. You can add their times before saving.</p>':'')+
      '<div class="group" id="imp-subjects">'+imp.items.map(function(item,i){return importSubjectRow(item,i,false)}).join('')+'</div>'+
      help+
      '<div class="acts import-actions"><div class="seg-row"><button class="btn" data-act="impreset">Try another file</button>'+
      '<button class="btn tint" data-act="impnew">Add missing subject</button></div><button class="btn primary" id="imp-add" data-act="impadd"'+(n?'':' disabled')+'>'+importCountLabel(n)+'</button></div>';
  }
  h+='</div></div>';
  showLayer(h);
}
function openImport(){resetImport();renderImport()}
function matchingSubject(item){
  var name=item.name.trim().toLowerCase();
  var exact=S.subjects.find(function(s){return s.name.trim().toLowerCase()===name});
  if(exact||item.name.trim()!==item.recognizedName)return exact;
  var matchKey=function(text){return text.toLowerCase().replace(/0/g,'o').replace(/1/g,'i').replace(/[^a-z0-9]/g,'')};
  var codes=new Set(item.sourceLabels.filter(function(label){return /^[a-z0-9 ]{2,12}$/i.test(label)}).map(matchKey));
  var matches=S.subjects.filter(function(s){return codes.has(matchKey(s.name))});
  if(matches.length===1)return matches[0];
}
function applyTimetable(kept){
  if(S.sample){S.subjects=[];S.sample=false}
  var added=0,merged=0;
  kept.forEach(function(item){
    var existing=matchingSubject(item),days=Object.keys(item.slots).map(Number).sort(function(a,b){return a-b});
    if(existing){
      if(days.length)updateSubjectSchedule(existing,days,item.slots);
      merged++;
    }else{
      S.subjects.push({id:uid(),name:item.name.trim(),color:COLORS[S.subjects.length%COLORS.length],target:S.defaultTarget,days:days,slots:item.slots,records:{},links:[],files:[]});
      added++;
    }
  });
  return {added:added,merged:merged};
}
function addImported(){
  for(var row of $layer.querySelectorAll('[data-import-subject]')){
    var item=imp.items[+row.getAttribute('data-import-subject')];
    if(!item.keep||!item.name.trim())continue;
    item.slots=readLectureTimes(row);
  }
  var kept=imp.items.filter(function(i){return i.keep&&i.name.trim()});
  if(!kept.length)return;
  var result=applyTimetable(kept);
  save();closeLayer();
  location.hash==='#subjects'?render():(location.hash='#subjects');
  toast(result.added+' added'+(result.merged?', '+result.merged+' updated':''));
}
window.DonutAttendanceTimetable={
  canImport:canEditAttendance,
  async upload(files,signal){
    var session=deviceSession;
    if(!canEditAttendance())return {message:'Sign in to add timetable subjects to Attendance.'};
    try{
      var items=await parseTimetableUpload(files,signal,true);
      signal.throwIfAborted();
      if(session!==deviceSession||!canEditAttendance())return {message:'Your Attendance account changed. Upload the timetable again.'};
      if(!items.length)return {message:'I couldn’t detect subjects in this timetable. Try the original PDF or a clearer photo.',support:true};
      var hasScannedFile=Array.from(Array.isArray(files)?files:[files]).some(function(file){
        return !/\.csv$/i.test(file.name);
      });
      var requiresReview=hasScannedFile||items.some(function(item){
        return !item.keep||matchingSubject(item)||Object.values(item.slots).some(function(times){
          return !times.length||times.some(function(time){return !slotTimes(time)});
        });
      });
      if(requiresReview){
        return {
          message:'I found '+items.length+' subject'+(items.length===1?'':'s')+'. Compare the subject names, days, and times with your timetable before saving.',
          review:function(){
            if(session!==deviceSession||!canEditAttendance())return false;
            resetImport();
            imp.items=items;imp.status='review';renderImport();
            return true;
          }
        };
      }
      var count=applyTimetable(items).added;
      refresh();
      var saved=await save();
      return saved
        ? {message:'Added '+count+' subject'+(count===1?'':'s')+' with days and times to Donut Attendance.',added:true}
        : {message:'Added the subjects on this page, but could not sync to your account yet. Check your connection to save them.'};
    }catch(error){
      signal.throwIfAborted();
      return {message:timetableError(error),support:true};
    }
  }
};
function importCard(onToday){
  return '<div class="group'+(onToday?' today-import':'')+'"><button class="sr" data-act="import" style="align-items:center"><span class="ai" style="padding:0">'+SPARK+'<span class="tx"><b>Import timetable with AI</b><span class="meta">Detect subjects and class times from a PDF, image or CSV.</span></span></span><span class="desktop-only attendance-import-formats" aria-hidden="true"><span>PDF</span><span>JPG</span><span>PNG</span><span>WebP</span></span>'+CHEV+'</button></div>';
}

/* ---------- views ---------- */
var cal={y:new Date().getFullYear(),m:new Date().getMonth()};
var tab='attendance';

function banner(){return S.sample?'<div class="group"><div class="li item"><span class="meta" style="color:var(--ink)">These are sample subjects so you can try the app.</span><button class="btn sm tint" data-act="clearsample">Clear samples</button></div></div>':''}
function isStandaloneApp(){
  try{
    if(window.navigator.standalone===true)return true;
    if(window.matchMedia('(display-mode: standalone)').matches||window.matchMedia('(display-mode: fullscreen)').matches||window.matchMedia('(display-mode: minimal-ui)').matches||window.matchMedia('(display-mode: window-controls-overlay)').matches)return true;
  }catch(e){}
  return false;
}
function isDesktopDevice(){return !!(desktopMedia&&desktopMedia.matches)}
function shouldShowInstallBanner(){return !installDismissed&&!isStandaloneApp()&&!isDesktopDevice()}
function installBanner(onToday){
  if(!onToday||!shouldShowInstallBanner())return '';
  return '<div class="group attendance-install" id="attendance-install">'+
    '<img class="attendance-install-icon" src="donut-attendance-icon-192.png" alt="" width="44" height="44">'+
    '<div class="attendance-install-copy"><b>Install Donut Attendance</b><span class="meta">Add to your home screen for quick access</span></div>'+
    '<button type="button" class="btn primary sm attendance-install-btn" data-act="installapp">Install</button>'+
    '<button type="button" class="attendance-install-close" data-act="dismissinstall" aria-label="Dismiss install prompt"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg></button>'+
    '</div>';
}
function showInstallGuide(){
  var ua=navigator.userAgent||'';
  var isIPad=/iPad/i.test(ua)||(/Macintosh/i.test(ua)&&(navigator.maxTouchPoints||0)>1);
  var isIPhone=/iPhone|iPod/i.test(ua);
  var isApple=isIPad||isIPhone;
  var shareIcon='<span class="attendance-install-share" aria-label="Share icon"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5"/><path d="M6 12.5v6A2.5 2.5 0 0 0 8.5 21h7a2.5 2.5 0 0 0 2.5-2.5v-6"/></svg></span>';
  var steps=isApple?[
    'Tap the <b>Share</b> button '+shareIcon+(isIPad?' at the top-right of Safari':' in your browser toolbar')+'.',
    'Scroll down and choose <b>Add to Home Screen</b>.',
    'Turn on <b>Open as Web App</b> if shown, then tap <b>Add</b>.'
  ]:[
    'Open your browser menu (<b>⋮</b> in the top corner).',
    'Tap <b>Add to Home screen</b> or <b>Install app</b>.',
    'Tap <b>Install</b> to open Donut Attendance in full screen.'
  ];
  showLayer('<div class="overlay" data-act="closemodal-bg"><div class="modal" role="dialog" aria-modal="true" aria-label="Install Donut Attendance">'+
    '<div class="attendance-install-head"><img class="attendance-install-icon" src="donut-attendance-icon-192.png" alt="" width="44" height="44"><div><h2 style="margin-bottom:2px">Install Donut Attendance</h2><p class="meta">Run full screen from your '+(isIPad?'iPad':'home')+' screen</p></div></div>'+
    '<div class="card"><ol class="attendance-install-steps">'+steps.map(function(step,i){
      return '<li><span class="attendance-install-step-num" aria-hidden="true">'+(i+1)+'</span><span>'+step+'</span></li>';
    }).join('')+'</ol>'+(isApple?'<p class="meta" style="margin-top:12px">If Add to Home Screen is missing, open Attendance in Safari and try again.</p>':'')+'</div>'+
    '<div class="acts" style="margin-top:14px;justify-content:flex-end"><button type="button" class="btn primary" data-act="closemodal">Got it</button></div>'+
    '</div></div>');
}
async function triggerInstall(){
  if(deferredInstallPrompt){
    var ev=deferredInstallPrompt;
    deferredInstallPrompt=null;
    try{
      var choice=await ev.prompt();
      if(!choice&&ev.userChoice)choice=await ev.userChoice;
      if(choice&&choice.outcome==='accepted'){installDismissed=true;if(route().name==='today')render()}
      return;
    }catch(e){}
  }
  showInstallGuide();
}

var homeTab='today';
function syncHome(r){if(r.name==='subjects')homeTab='all';else if(r.name==='today')homeTab='today'}

function subjectList(){
  var order=S.subjects.map(function(s){
    var x=stats(s);
    return {subject:s,stats:x,margin:x.total?x.pct-s.target:101};
  }).sort(function(a,b){return a.margin-b.margin});
  return '<div class="group">'+order.map(function(item){
    var s=item.subject,x=item.stats,ad=attendanceAdvice(x,s.target),tn=ad.tone;
    return '<div class="li" data-id="'+s.id+'" style="padding:0"><button class="sr" data-act="open" data-id="'+s.id+'">'+ring(x,52,11,tn)+'<span class="info"><b>'+esc(s.name)+'</b>'+(s.days.length?'<span class="meta">'+esc(scheduleText(s))+'</span>':'')+'<span class="meta">'+x.p+' of '+x.total+' attended · Goal '+s.target+'%</span><span class="meta tone-'+ad.tone+'">'+esc(ad.text)+'</span></span>'+CHEV+'</button></div>';
  }).join('')+'</div>';
}
function desktopSubjectGrid(){
  var order=S.subjects.map(function(s){
    var x=stats(s);
    return {subject:s,stats:x,margin:x.total?x.pct-s.target:101};
  }).sort(function(a,b){return a.margin-b.margin});
  return '<div class="attendance-subject-grid">'+order.map(function(item){
    var s=item.subject,x=item.stats,ad=attendanceAdvice(x,s.target),tn=ad.tone;
    return '<button type="button" class="attendance-subject-card" data-act="open" data-id="'+s.id+'">'+
      '<div class="attendance-subject-card-top"><span class="dot" style="background:'+s.color+'"></span><b>'+esc(s.name)+'</b><span class="pill attendance-goal-pill">Goal '+s.target+'%</span></div>'+
      '<div class="attendance-subject-card-body">'+ring(x,56,10,tn)+'<div class="attendance-subject-card-meta">'+
      '<span class="meta">'+x.p+' of '+x.total+' attended</span>'+
      '<span class="meta tone-'+ad.tone+'">'+esc(ad.text)+'</span>'+
      (s.days.length?'<span class="meta">'+esc(scheduleText(s))+'</span>':'')+
      '</div></div></button>';
  }).join('')+'</div>';
}

function overallAttendance(){
  var p=0,a=0,c=0;
  S.subjects.forEach(function(s){var x=stats(s);p+=x.p;a+=x.a;c+=x.c});
  return attendanceTotals(p,a,c);
}
function attendanceGauge(total){
  var pct=total.pct,target=S.defaultTarget;
  var label=pct==null?'No attendance recorded':tone(total,target)==='good'?'At or above your '+target+'% goal':'Below your '+target+'% goal';
  var note=pct==null?'Mark a class to see your progress.':attendanceAdvice(total,target).text;
  return '<section class="group attendance-dashboard-card"><h2>Overall Attendance</h2>'+
    '<p class="tone-'+tone(total,target)+' attendance-gauge-status">'+label+'</p>'+
    '<div class="attendance-gauge"><svg viewBox="0 0 160 92" aria-hidden="true">'+
    '<path class="attendance-gauge-track" d="M 15 80 A 65 65 0 0 1 145 80" pathLength="100"/>'+
    (pct===null?'':'<path class="attendance-gauge-value" d="M 15 80 A 65 65 0 0 1 145 80" pathLength="100" stroke-dasharray="'+pct+' 100"/>')+
    '</svg><strong>'+attendancePercent(total)+'</strong></div>'+
    '<p class="meta">'+note+'</p>'+(pct==null?'':'<p class="meta">'+total.p+' present · '+total.a+' absent</p>')+'</section>';
}
function attendanceWeek(now){
  var today=ymd(now),monday=new Date(now);
  var records=S.subjects.map(function(s){return {subject:s,days:recordsByDay(s)}});
  monday.setDate(now.getDate()-(now.getDay()+6)%7);
  var days=Array.from({length:7},function(_,i){
    var date=new Date(monday);date.setDate(monday.getDate()+i);
    var key=ymd(date),p=0,a=0;
    records.forEach(function(item){
      (item.days.get(key)||[]).forEach(function(recordKey){
        var status=item.subject.records[recordKey];
        if(status==='p')p++;
        if(status==='a')a++;
      });
    });
    var label=DAYN[date.getDay()]+' '+date.getDate()+' '+MONTHS[date.getMonth()]+': '+p+' present, '+a+' absent';
    return '<li title="'+label+'" aria-label="'+label+'"'+(key===today?' aria-current="date"':'')+'><span aria-hidden="true">'+DAYN[date.getDay()][0]+'</span>'+
      '<span class="attendance-week-dots" aria-hidden="true">'+(p?'<i class="present"></i>':'')+(a?'<i class="absent"></i>':'')+'</span></li>';
  });
  return '<section class="group attendance-dashboard-card"><h2>Weekly Overview</h2><ol class="attendance-week">'+days.join('')+
    '</ol><p class="meta attendance-week-legend"><span><i class="present"></i> Present</span><span><i class="absent"></i> Absent</span></p></section>';
}
function viewAnalytics(){
  return '<h1>Analytics</h1><div class="attendance-analytics-grid">'+attendanceGauge(overallAttendance())+attendanceWeek(new Date())+'</div>'+
    '<section><div class="ghead">Individual subject attendance</div>'+(S.subjects.length?'<div class="desktop-only">'+desktopSubjectGrid()+'</div><div class="attendance-mobile-only">'+subjectList()+'</div>':'<div class="group empty"><p>No subjects yet.</p><button class="btn primary" data-act="addsub">Add subject</button></div>')+'</section>';
}

function reminderBanner(onToday){
  if(!onToday||isDesktopDevice()||reminderBannerDismissed||!canEditAttendance()||!reminderState.checked||!reminderState.supported||reminderState.subscribed||reminderState.permission==='denied')return '';
  if(!S.subjects.some(function(s){return s.days.length}))return '';
  return '<div class="group attendance-install attendance-mobile-only" id="attendance-reminder-banner">'+
    '<img class="attendance-install-icon" src="donut-attendance-icon-192.png" alt="" width="44" height="44">'+
    '<div class="attendance-install-copy"><b>Class-time reminders</b><span class="meta">Get notified when a class starts so you can tap to mark attendance</span></div>'+
    '<button type="button" class="btn primary sm attendance-install-btn" data-act="enablereminders"'+(reminderState.busy?' disabled':'')+'>Enable</button>'+
    '<button type="button" class="attendance-install-close" data-act="dismissreminders" aria-label="Dismiss reminder prompt"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg></button>'+
    '</div>';
}
function reminderCard(){
  if(!signedInUser)return '<p><b>Sign in for class reminders</b></p><p class="meta">Receive a mobile notification at class start time and tap to mark attendance.</p>';
  var ua=navigator.userAgent||'';
  var isApple=/iPhone|iPad|iPod/i.test(ua)||(/Macintosh/i.test(ua)&&(navigator.maxTouchPoints||0)>1);
  if(isApple&&!isStandaloneApp()){
    return '<p><b>Open from your Home Screen</b></p><p class="meta">On iPhone and iPad, class notifications work when you open Donut Attendance from your Home Screen icon.</p>';
  }
  if(!reminderState.supported){
    return '<p><b>Notifications unavailable</b></p><p class="meta">This browser does not support mobile push notifications.</p>';
  }
  if(reminderState.permission==='denied'){
    return '<p><b>Notifications are blocked</b></p><p class="meta">Allow notifications for Donut Attendance in your phone Settings, then reload this app.</p>';
  }
  if(reminderState.subscribed){
    return '<p><b>Class reminders enabled</b></p><p class="meta">Active for '+esc(currentTimeZone())+'. You’ll be notified when scheduled classes start if not yet marked.</p>'+
      '<div class="seg-row"><button type="button" class="btn tint sm" data-act="testreminder"'+(reminderState.busy?' disabled':'')+'>Send test notification</button>'+
      '<button type="button" class="btn danger sm" data-act="disablereminders"'+(reminderState.busy?' disabled':'')+'>Turn off</button></div>';
  }
  return '<p><b>Class-time notifications</b></p><p class="meta">Get a push notification when each class starts so you can tap to mark attendance.</p>'+
    '<button type="button" class="btn primary sm" data-act="enablereminders"'+(reminderState.busy?' disabled':'')+'>Enable class reminders</button>';
}
function viewHome(){
  var now=new Date(),wd=now.getDay(),total=overallAttendance();
  var P=total.p,A=total.a,ov=total.pct,T=S.defaultTarget,ot=tone(total,T),isToday=homeTab==='today';
  var date='<p class="sub">'+DAYN[wd]+', '+now.getDate()+' '+MONTHS[now.getMonth()]+' '+now.getFullYear()+'</p>';
  var heading=!isToday?'<div><h1>Subjects</h1>'+date+'</div>':
    '<div class="attendance-heading"><h1><span class="attendance-mobile-title">Donut Attendance</span><span class="desktop-only attendance-desktop-title">Today’s Class</span></h1>'+
    '<a class="attendance-website" href="./">Website <span aria-hidden="true">↗</span></a>'+date+'</div>';
  var h=heading+banner()+installBanner(isToday)+reminderBanner(isToday);
  var overview=isToday?'<aside class="attendance-rail" aria-label="Attendance overview">'+attendanceGauge(total)+attendanceWeek(now)+'</aside>':'';
  if(!S.subjects.length){return h+importCard(isToday)+'<div class="group today-schedule"><div class="empty"><h2>No subjects yet</h2><p>'+
    (attendanceKey?'Add your first subject to start tracking attendance.':'Sign in to save your timetable and attendance.')+
    '</p><button class="btn primary" data-act="addsub">Add subject</button></div></div>'+overview}
  var sch=S.subjects.filter(function(s){return s.days.includes(wd)}).flatMap(function(s){
    var summary=stats(s);
    return scheduledLectures(s,now).map(function(lecture){return {subject:s,summary:summary,lecture:lecture}});
  }).sort(function(a,b){return startMin(a.lecture.time)-startMin(b.lecture.time)});
  var marked=sch.filter(function(item){return item.subject.records[item.lecture.key]}).length;
  h+='<div class="group hero'+(isToday?' today-summary':'')+'">'+ring(total,124,9,ot,'overall')+'<div class="stats"><h2>'+(ov==null?'Nothing marked yet':attendancePercent(total)+' overall')+'</h2><p class="meta">Across '+S.subjects.length+' subject'+(S.subjects.length===1?'':'s')+' · Overall goal '+T+'%.</p><div class="pills"><span class="pill"><span class="dot" style="background:var(--good)"></span>'+P+' present</span><span class="pill"><span class="dot" style="background:var(--bad)"></span>'+A+' absent</span>'+(sch.length?'<span class="pill">'+marked+' of '+sch.length+' marked today</span>':'')+'</div></div></div>';
  function row(item){
      var s=item.subject,x=item.summary,tm=item.lecture.time,key=item.lecture.key,st=s.records[key],tn=tone(x,s.target);
      return '<div class="li cls"><div class="top"><span class="dot" style="background:'+s.color+'"></span><b>'+esc(s.name)+'</b>'+(tm?'<span class="t">'+esc(fmtSlot(tm))+'</span>':'')+'</div>'+
        '<div class="segc m" style="--i:'+(st?{p:0,a:1,c:2}[st]:0)+';--ic:'+(st?{p:'var(--good)',a:'var(--bad)',c:'var(--muted)'}[st]:'var(--good)')+';--o:'+(st?1:0)+'" role="group" aria-label="Mark '+esc(s.name+(tm?' '+fmtSlot(tm):''))+'">'+
        ['p','a','c'].map(function(k){return '<button class="'+k+(st===k?' on':'')+'" aria-pressed="'+(st===k)+'" data-act="mark" data-id="'+s.id+'" data-date="'+key+'" data-st="'+k+'">'+{p:'Present',a:'Absent',c:'Cancelled'}[k]+'</button>'}).join('')+'</div>'+
        '<span class="meta'+(x.pct==null?'':' tone-'+tn)+'">'+(x.pct==null?'No classes marked · Goal '+s.target+'%':attendancePercent(x)+' · '+x.p+' of '+x.total+' attended · Goal '+s.target+'%')+'</span></div>';
  }
  if(isToday){
    h+=sch.length?'<section class="today-schedule"><div class="ghead"><span class="attendance-mobile-title">Today’s Class</span><span class="desktop-only attendance-desktop-title">Subject Schedule</span></div><div class="group attendance-schedule-grid">'+sch.map(row).join('')+'<button class="desktop-only attendance-add-card" data-act="addsub">+ Add subject</button></div><p class="gfoot">Had an extra class? Open the subject and tap today’s date.</p></section>':'<div class="group today-schedule"><div class="empty"><h2>No classes today</h2><p>Nothing is scheduled for '+DAYN[wd]+'. Open Subjects to see your attendance.</p><button class="desktop-only btn primary" data-act="addsub">Add subject</button></div></div>';
    h+='<section class="desktop-only attendance-subjects-section"><div class="ghead">Subject Attendance</div>'+desktopSubjectGrid()+'</section>';
    h+='<section class="attendance-mobile-only"><div class="attendance-section-head"><div class="ghead">Subject Attendance</div><a class="attendance-section-link" href="#subjects">All subjects ›</a></div>'+subjectList()+'</section>';
    h+=importCard(true)+overview;
  }else{
    h+=importCard()+'<section><div class="head" style="margin:0 0 7px 16px;align-items:center"><div class="ghead" style="margin:0">All subjects</div><button class="btn sm" data-act="addsub">Add</button></div><div class="desktop-only">'+desktopSubjectGrid()+'</div><div class="attendance-mobile-only">'+subjectList()+'</div></section>';
  }
  return h;
}

function viewSubject(id){
  var s=byId(id);if(!s)return '<div class="group"><div class="empty"><p>Subject not found.</p><a class="btn" href="#subjects">Back to subjects</a></div></div>';
  var x=stats(s),ad=attendanceAdvice(x,s.target),t=tone(x,s.target);
  var days=scheduleText(s);
  var h='<a class="back" href="#subjects">‹ Subjects</a>'+
    '<div class="group hero">'+ring(x,124,9,t)+'<div class="stats"><div style="display:flex;gap:8px;align-items:center"><span class="dot" style="background:'+s.color+'"></span><h1 style="font-size:1.6rem;overflow-wrap:anywhere">'+esc(s.name)+'</h1></div><p class="tone-'+ad.tone+'" style="font-weight:600">'+esc(ad.text)+'</p><p class="meta">Goal '+s.target+'% · '+(days?esc(days):'No fixed days')+'</p><div><button class="btn sm tint" data-act="editsub" data-id="'+s.id+'">Edit subject</button></div></div></div>'+
    '<div class="facts"><div class="fact"><b>'+x.p+'</b><span>Present</span></div><div class="fact"><b>'+x.a+'</b><span>Absent</span></div><div class="fact"><b>'+x.c+'</b><span>Cancelled</span></div><div class="fact"><b>'+x.total+'</b><span>Counted</span></div></div>'+
    '<div class="segc two pill" style="--i:'+(tab==='attendance'?0:1)+';--ic:var(--surface);--ish:0 1px 3px rgba(0,0,0,.18)" role="tablist"><button role="tab" aria-selected="'+(tab==='attendance')+'" data-act="tab" data-tab="attendance">Attendance</button><button role="tab" aria-selected="'+(tab==='files')+'" data-act="tab" data-tab="files">Files and links</button></div>';
  h+=tab==='attendance'?calendar(s):filesPane(s);
  return h;
}

function calendar(s){
  var first=new Date(cal.y,cal.m,1),days=new Date(cal.y,cal.m+1,0).getDate(),ts=ymd(new Date());
  var records=recordsByDay(s);
  var h='<div class="group" style="padding:16px"><div class="cal-h"><button class="btn sm tint" data-act="calprev" aria-label="Previous month">‹</button><h2>'+MONTHS[cal.m]+' '+cal.y+'</h2><button class="btn sm tint" data-act="calnext" aria-label="Next month">›</button></div><div class="cal">';
  DAYL.forEach(function(d,i){h+='<div class="wd" aria-label="'+DAYN[i]+'">'+d+'</div>'});
  for(var i=0;i<first.getDay();i++)h+='<button class="day blank" tabindex="-1" aria-hidden="true"></button>';
  for(var d=1;d<=days;d++){
    var dt=new Date(cal.y,cal.m,d),k=ymd(dt),fut=k>ts;
    var lectures=calendarLectures(s,dt,records.get(k)||[]);
    var statuses=lectures.map(function(lecture){return s.records[lecture.key]}).filter(Boolean);
    var st=statuses.length===lectures.length&&statuses.every(function(status){return status===statuses[0]})?statuses[0]:null;
    var label=lectures.length>1?', '+statuses.length+' of '+lectures.length+' marked':st?', '+{p:'present',a:'absent',c:'cancelled'}[st]:', not marked';
    h+='<button class="day'+(st?' '+st:'')+(s.days.includes(dt.getDay())?' sch':'')+(k===ts?' today':'')+'"'+(fut?' disabled':'')+' data-act="cal" data-id="'+s.id+'" data-date="'+k+'" aria-label="'+d+' '+MONTHS[cal.m]+label+'">'+d+'</button>';
  }
  h+='</div><div class="legend"><span><span class="dot" style="background:var(--good)"></span>Present</span><span><span class="dot" style="background:var(--bad)"></span>Absent</span><span><span class="dot" style="background:var(--muted)"></span>Cancelled</span><span><span class="dot" style="background:var(--surface2)"></span>Class day</span></div></div><p class="gfoot" style="margin-top:-12px">Tap a date to cycle its status or edit multiple lectures. Cancelled classes don’t count.</p>';
  return h;
}

function editDayAttendance(s,day,lectures){
  var rows=lectures.map(function(lecture){
    var options=[['','Not marked'],['p','Present'],['a','Absent'],['c','Cancelled']];
    return '<label class="li item"><span>'+esc(fmtSlot(lecture.time)||'Class without a time')+'</span>'+
      '<select data-attendance-record="'+esc(lecture.key)+'" data-id="'+s.id+'">'+options.map(function(option){
        return '<option value="'+option[0]+'"'+((s.records[lecture.key]||'')===option[0]?' selected':'')+'>'+option[1]+'</option>';
      }).join('')+'</select></label>';
  }).join('');
  showLayer('<div class="overlay" data-act="closemodal-bg"><div class="modal" role="dialog" aria-modal="true" aria-label="Edit attendance">'+
    '<h2>'+day+'</h2><div class="group">'+rows+'</div><div class="acts"><button class="btn primary" data-act="closemodal">Done</button></div></div></div>');
}

function filesPane(s){
  var imgs=s.files.filter(function(f){return /^image\//.test(f.type)}),docs=s.files.filter(function(f){return !/^image\//.test(f.type)});
  var h='<section><div class="ghead">Photos and documents</div><div class="group"><div class="li"><label class="lbl" for="f-file">Add files to your account</label><div style="margin-top:8px"><input id="f-file" type="file" multiple data-id="'+s.id+'"></div></div>';
  if(imgs.length)h+='<div class="thumbs">'+imgs.map(function(f){return '<div class="thumb"><button class="thumb" style="width:100%;height:100%" data-act="openimg" data-fid="'+f.id+'" aria-label="View '+esc(f.name)+'"><img data-fid="'+f.id+'" alt="'+esc(f.name)+'"></button><button class="x" data-act="delfile" data-id="'+s.id+'" data-fid="'+f.id+'" aria-label="Remove '+esc(f.name)+'">×</button></div>'}).join('')+'</div>';
  docs.forEach(function(f){h+='<div class="li item"><span class="t"><a data-fa="'+f.id+'" href="#subject-'+s.id+'" target="_blank" rel="noopener">'+esc(f.name)+'</a> <span class="meta">'+size(f.size)+'</span></span><button class="btn sm danger tint" data-act="delfile" data-id="'+s.id+'" data-fid="'+f.id+'">Remove</button></div>'});
  if(!s.files.length)h+='<div class="li meta">Nothing attached yet. Attached files sync across your signed-in devices.</div>';
  h+='</div></section><section><div class="ghead">Links</div><div class="group"><div class="li"><div class="form-inline"><input id="l-title" type="text" placeholder="Title (optional)" aria-label="Link title"><input id="l-url" type="url" placeholder="https://…" aria-label="Link address"><button class="btn primary" data-act="addlink" data-id="'+s.id+'">Add link</button></div></div>';
  s.links.forEach(function(l){h+='<div class="li item"><span class="t"><a href="'+esc(l.url)+'" target="_blank" rel="noopener">'+esc(l.title||l.url)+'</a></span><button class="btn sm danger tint" data-act="dellink" data-id="'+s.id+'" data-lid="'+l.id+'">Remove</button></div>'});
  if(!s.links.length)h+='<div class="li meta">No links yet. Add notes, videos or portals for this subject.</div>';
  return h+'</div></section>';
}

function goalSlider(id,value,subjectId){
  value=attendanceGoal(value);
  return '<input '+(id?'id="'+id+'" ':'')+'class="goal-range" type="range" min="50" max="100" step="0.1" value="'+value+'" style="--goal-progress:'+((value-50)*2)+'%" aria-valuetext="'+value+'%"'+(subjectId?' data-subject-goal="'+subjectId+'"':'')+(!attendanceKey?' disabled':'')+'>';
}
function showGoalValue(slider){
  var value=Math.round(+slider.value);
  slider.style.setProperty('--goal-progress',((slider.value-50)*2)+'%');
  slider.setAttribute('aria-valuetext',value+'%');
  var targetEl=slider.closest('.field')?.querySelector('[data-goal-value]')||document.getElementById(slider.id==='p-target'?'p-tv':'f-tv');
  if(targetEl)targetEl.textContent=value;
}
function viewPrefs(){
  var selectedTheme=themePreference.getPreference();
  var subjectGoals=S.subjects.length?'<section><div class="ghead">Individual subject goals</div><div class="group">'+S.subjects.map(function(s){
    var x=stats(s),gid='p-sub-goal-'+s.id;
    return '<div class="li" data-id="'+s.id+'"><div class="field" style="margin:0"><div class="attendance-subject-goal-head"><label for="'+gid+'">'+esc(s.name)+' · <span data-goal-value>'+s.target+'</span>%</label><span class="meta tone-'+tone(x,s.target)+'">'+attendancePercent(x)+'</span></div>'+goalSlider(gid,s.target,s.id)+'</div></div>';
  }).join('')+'</div><p class="gfoot">Each subject starts at 75% and tracks independently from your overall goal.</p></section>':'';
  return '<div><h1>Settings</h1><p class="sub">Manage your timetable, appearance, and attendance data.</p></div>'+
  '<section><div class="ghead">Attendance sync</div><div class="group"><div class="li" id="attendance-sync-settings">'+acctCard()+'</div></div></section>'+
  '<section class="attendance-mobile-only"><div class="ghead">Class reminders</div><div class="group"><div class="li attendance-reminder-card" id="attendance-reminders-settings">'+reminderCard()+'</div></div></section>'+attendanceDataSummary()+

  '<section><div class="ghead">Timetable</div>'+importCard()+'</section>'+'<section><div class="ghead">Defaults</div><div class="group"><div class="li"><div class="field" style="margin:0"><label for="p-target">Overall attendance goal and default for new subjects: <span id="p-tv" data-goal-value>'+S.defaultTarget+'</span>%</label>'+goalSlider('p-target',S.defaultTarget)+'</div></div>'+
  '<div class="li"><div class="lbl" style="margin-bottom:8px">Appearance</div><div class="segc pill" style="--i:'+['auto','light','dark'].indexOf(selectedTheme)+';--ic:var(--surface);--ish:0 1px 3px rgba(0,0,0,.18)" role="group" aria-label="Appearance">'+['auto','light','dark'].map(function(k){return '<button aria-selected="'+(selectedTheme===k)+'" data-act="theme" data-v="'+k+'">'+{auto:'Auto',light:'Light',dark:'Dark'}[k]+'</button>'}).join('')+'</div></div></div></section>'+subjectGoals+
  '<section><div class="ghead">Backup</div><div class="group"><div class="li"><p class="meta" style="margin-bottom:12px">Copy your attendance as text to move it to another browser or phone. Restoring adds missing records and keeps current marks. Attached files are not included.</p><div class="seg-row" style="margin-bottom:12px"><button class="btn tint" data-act="backup">Copy backup</button><button class="btn tint" data-act="restore">Restore from text</button></div><textarea id="p-text" placeholder="Backup text appears here. To restore, paste it here and press Restore from text." aria-label="Backup text"></textarea></div></div></section>'+
  '<section><div class="group"><div class="li"><button class="btn danger" data-act="reset" style="width:100%;background:transparent">Delete all data</button></div></div><p class="gfoot">Deletes all subjects, attendance records, links, and attached files from your Donut account.</p></section>';
}

function subjectForm(s){
  var d=s||{name:'',color:COLORS[S.subjects.length%COLORS.length],target:S.defaultTarget,days:[1,2,3,4,5]};
  return '<div class="overlay" data-act="closemodal-bg"><div class="modal" role="dialog" aria-modal="true" aria-label="'+(s?'Edit subject':'New subject')+'"><h2 style="margin-bottom:14px">'+(s?'Edit subject':'New subject')+'</h2><div class="card">'+
  '<div class="field"><label for="f-name">Subject name</label><input id="f-name" type="text" value="'+esc(d.name)+'" maxlength="60" placeholder="e.g. Data Structures"></div>'+
  '<div class="field"><span class="lbl">Colour</span><div class="swatches" id="f-colors">'+COLORS.map(function(c){return '<button class="sw" style="background:'+c+'" data-act="pickcolor" data-c="'+c+'" aria-pressed="'+(c===d.color)+'" aria-label="Colour '+c+'"></button>'}).join('')+'</div></div>'+
  '<div class="field"><label for="f-target">Attendance goal: <span id="f-tv">'+d.target+'</span>%</label>'+goalSlider('f-target',d.target)+'</div>'+
  '<div class="field"><span class="lbl">Class days</span><div class="daychips" id="f-days">'+DAYN.map(function(n,i){return '<button class="chip" data-act="pickday" data-d="'+i+'" aria-pressed="'+(d.days.indexOf(i)>=0)+'">'+n+'</button>'}).join('')+'</div></div>'+
  '<div id="f-times"><p class="lbl">Lecture times</p><p class="meta">Add one or more time slots for each class day.</p>'+DAYN.map(function(_,i){return lectureTimeField(i,slotOf(d,i),!d.days.includes(i))}).join('')+'</div></div>'+
  '<div class="acts" style="margin-top:14px"><div>'+(s?'<button class="btn danger" data-act="delsub" data-id="'+s.id+'" id="f-del">Delete</button>':'')+'</div><div class="seg-row"><button class="btn" data-act="closemodal">Cancel</button><button class="btn primary" data-act="savesub" data-id="'+(s?s.id:'')+'">Save</button></div></div></div></div>';
}

/* ---------- render / routing ---------- */
function route(){var h=location.hash.replace('#','');if(h.indexOf('subject-')===0)return {name:'subject',id:h.slice(8)};if(['subjects','analytics','prefs','account'].includes(h))return {name:h};return {name:'today'}}
var lastRoute=route();
function reduced(){try{return window.matchMedia('(prefers-reduced-motion: reduce)').matches}catch(e){return false}}
var vtSeq=0,activeTransition=null;
function go(fn,mode){
  if(!document.startViewTransition||reduced()){fn();return}
  if(activeTransition)activeTransition.skipTransition();
  var root=document.documentElement,my=++vtSeq;
  root.setAttribute('data-vt',mode);
  var clear=function(){if(my===vtSeq){root.removeAttribute('data-vt');activeTransition=null}};
  try{activeTransition=document.startViewTransition(fn);activeTransition.finished.then(clear,clear)}catch(e){clear();fn()}
}
function render(){go(function(){draw()},'fade')}
var layerOpener=null;
var layerBackground=$layer.previousElementSibling;
function closeLayer(now){
  if(lectureClock.open)lectureClock.close();
  resetImport();
  var o=$layer.firstElementChild;
  if(layerOpener){
    layerBackground.inert=false;
    if(layerOpener.isConnected)layerOpener.focus({preventScroll:true});
    layerOpener=null;
  }
  if(!o||now||reduced()){$layer.innerHTML='';return}
  if(o.classList.contains('out'))return;
  o.classList.add('out');
  setTimeout(function(){if(o.parentNode===$layer&&o.classList.contains('out'))$layer.innerHTML=''},300);
}
function showLayer(h){
  var cur=$layer.firstElementChild,was=!!cur&&!cur.classList.contains('out');
  if(!was)layerOpener=document.activeElement;
  $layer.innerHTML=h;
  var o=$layer.firstElementChild;if(o&&!was)o.classList.add('enter');
  else if(o&&!reduced()){var mm=o.querySelector('.modal');if(mm)mm.classList.add('swap')}
  var dialog=o.querySelector('[role="dialog"]')||o;
  dialog.tabIndex=-1;
  layerBackground.inert=true;
  dialog.focus({preventScroll:true});
}
var desktopTabs=document.querySelector('.attendance-tab-group');
function positionDesktopTab(){
  var active=desktopTabs?.querySelector('a[aria-current="page"]');
  if(!active||!active.offsetWidth)return;
  desktopTabs.style.setProperty('--tab-offset',active.offsetLeft+'px');
  desktopTabs.style.setProperty('--tab-width',active.offsetWidth+'px');
}
if(desktopTabs){
  var desktopTabObserver=new ResizeObserver(positionDesktopTab);
  desktopTabs.querySelectorAll('a').forEach(function(a){desktopTabObserver.observe(a)});
}
function draw(mode){
  var r=route();
  if(r.name==='account'&&isDesktopDevice()&&window.DonutAccount?.getUser()){location.replace(window.DonutAccount.getSettingsUrl());return}
  if(mode!=='morph'){$main.classList.toggle('enter',mode==='rise');$main.classList.toggle('enter-ring',mode==='ring')}
  $main.classList.toggle('today-view',r.name==='today');
  var current=r.name==='subject'?(homeTab==='all'?'subjects':'today'):r.name;
  document.querySelectorAll('a[data-tab]').forEach(function(a){if(a.getAttribute('data-tab')===current)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
  positionDesktopTab();
  var html=r.name==='subject'?viewSubject(r.id):r.name==='prefs'?viewPrefs():r.name==='account'?viewAccount():r.name==='analytics'?viewAnalytics():viewHome();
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
    if(o.nodeName==='INPUT'||o.nodeName==='TEXTAREA'||o.nodeName==='SELECT'){
      if(o.classList.contains('goal-range')&&document.activeElement!==o&&o.value!==n.value){o.value=n.value;showGoalValue(o);}
      continue;
    }
    morph(o,n);
  }
  while(from.childNodes.length>tb.length)from.removeChild(from.lastChild);
}
function refresh(){draw('morph')}
function calSlide(c){if(reduced())return;var e=$main.querySelector('.cal');if(!e)return;e.classList.remove('s-next','s-prev');void e.offsetWidth;e.classList.add(c)}
function hydrate(){
  $main.querySelectorAll('a[href^="#"]').forEach(function(link){
    link.setAttribute('href',location.pathname+location.search+link.getAttribute('href'));
  });
  $main.querySelectorAll('img[data-fid]').forEach(function(im){furl(im.getAttribute('data-fid')).then(function(u){if(u)im.src=u})});
  $main.querySelectorAll('a[data-fa]').forEach(function(a){furl(a.getAttribute('data-fa')).then(function(u){if(u)a.href=u})});
}
function cycle(v){return v===undefined?'p':v==='p'?'a':v==='a'?'c':undefined}
function setAttendance(subject,key,status){
  if(status)subject.records[key]=status;
  else delete subject.records[key];
  save();
  refresh();
}

/* ---------- events ---------- */
var attendanceActions=new Set(['addsub','editsub','savesub','delsub','mark','cal','addlink','dellink','delfile','openimg','clearsample','import','impadd','impchat','backup','restore','reset','reset-confirm']);
document.addEventListener('click',function(e){
  var el=e.target.closest('[data-act]');if(!el)return;
  var act=el.getAttribute('data-act'),id=el.getAttribute('data-id'),s=id?byId(id):null;
  if(attendanceActions.has(act)&&!canEditAttendance()){window.DonutAccount?.open('signin');return}
  if(act==='closemodal-bg'){if(e.target===el)closeLayer();return}
  if(act==='mark'){
    var key=el.dataset.date,v=el.dataset.st;
    if(key.slice(0,10)!==ymd(new Date())){render();return}
    setAttendance(s,key,s.records[key]===v?'':v);return
  }
  if(act==='cal'){
    var day=el.dataset.date,date=new Date(day+'T00:00:00');
    var lectures=calendarLectures(s,date,recordsByDay(s).get(day)||[]);
    if(lectures.length>1)editDayAttendance(s,day,lectures);
    else{var key=lectures[0].key;setAttendance(s,key,cycle(s.records[key]))}
    return
  }
  if(act==='calprev'){cal.m--;if(cal.m<0){cal.m=11;cal.y--}refresh();calSlide('s-prev');return}
  if(act==='calnext'){cal.m++;if(cal.m>11){cal.m=0;cal.y++}refresh();calSlide('s-next');return}
  if(act==='hometab'){var hv=el.getAttribute('data-v');homeTab=hv;var hh=hv==='all'?'#subjects':'#today';if(location.hash===hh||(hh==='#today'&&!location.hash))render();else location.hash=hh;return}
  if(act==='open'){location.hash='#subject-'+id;return}
  if(act==='tab'){tab=el.getAttribute('data-tab');render();return}
  if(act==='addsub'){showLayer(subjectForm(null));return}
  if(act==='editsub'){showLayer(subjectForm(s));return}
  if(act==='lecture-clock'){openLectureClock(el);return}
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
    var tg=Math.round(+document.getElementById('f-target').value);
    var days=[].slice.call(document.querySelectorAll('#f-days .chip[aria-pressed="true"]')).map(function(b){return +b.getAttribute('data-d')});
    var slots=readLectureTimes(document.getElementById('f-times'));
    if(s){s.name=name;s.color=col;s.target=tg;updateSubjectSchedule(s,days,slots)}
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
  if(act==='dismissinstall'){installDismissed=true;render();return}
  if(act==='installapp'){triggerInstall();return}
  if(act==='dismissreminders'){reminderBannerDismissed=true;render();return}
  if(act==='enablereminders'){void enableClassReminders();return}
  if(act==='disablereminders'){void disableClassReminders();return}
  if(act==='testreminder'){void sendTestReminder();return}
  if(act==='clearsample'){S.subjects=[];S.sample=false;save();render();return}
  if(act==='theme'){themePreference.setPreference(el.getAttribute('data-v'));return}
  if(act==='syncnow'){cloudSync.sync();return}

  if(act==='sync-local'||act==='sync-cloud'){cloudSync.sync(act==='sync-local'?'local':'cloud');return}
  if(act==='import'){openImport();return}
  if(act==='stopread'){resetImport();renderImport();return}
  if(act==='impreset'){openImport();return}
  if(act==='impnew'){
    var added={name:'',recognizedName:'',sourceLabels:[],slots:{},keep:true};
    var list=$layer.querySelector('#imp-subjects');
    list.insertAdjacentHTML('beforeend',importSubjectRow(added,imp.items.length,true));
    imp.items.push(added);
    list.lastElementChild.querySelector('.imp-name').focus();
    return;
  }
  if(act==='impday'){
    var importRow=el.closest('[data-import-subject]'),d=el.getAttribute('data-d'),on=el.getAttribute('aria-pressed')!=='true';
    el.setAttribute('aria-pressed',on);
    importRow.querySelector('[data-lecture-day="'+d+'"]').parentElement.hidden=!on;
    updateImportSchedule(importRow);
    return;
  }
  if(act==='impadd'){addImported();return}
  if(act==='impchat'){
    var files=imp.files;
    if(files.length&&window.DonutAI?.openTimetable){
      closeLayer(true);
      window.DonutAI.openTimetable(files);
    }
    return;
  }
  if(act==='backup'){
    var copy=JSON.parse(JSON.stringify(S));copy.subjects.forEach(function(x){x.files=[]});
    var txt=JSON.stringify(copy),ta=document.getElementById('p-text');ta.value=txt;ta.focus();ta.select();
    try{navigator.clipboard.writeText(txt).then(function(){toast('Backup copied')},function(){toast('Select the text and copy it')})}catch(err){toast('Select the text and copy it')}
    return}
  if(act==='restore'){
    var raw=document.getElementById('p-text').value.trim();
    try{restoreAttendance(JSON.parse(raw));save();render();toast('Backup merged')}
    catch(err){toast('That text isn’t a valid backup')}return}
  if(act==='reset'){
    showLayer('<div class="overlay" data-act="closemodal-bg"><div class="modal" role="dialog" aria-modal="true" aria-label="Delete all attendance">'+
      '<h2>Delete all attendance?</h2><p>This deletes subjects, attendance, links, and attached files from your Donut account across all synced devices.</p>'+
      '<div class="acts"><button class="btn" data-act="closemodal">Cancel</button><button class="btn danger tint" data-act="reset-confirm">Delete all attendance</button></div></div></div>');
    return;
  }
  if(act==='reset-confirm'){
    closeLayer();
    S.subjects.forEach(function(x){x.files.forEach(function(f){fdel(f.id)})});
    S={subjects:[],defaultTarget:75,theme:S.theme,sample:false};save();render();toast('All data deleted');return}
});
document.addEventListener('input',function(e){
  var t=e.target;
  if(t.classList.contains('goal-range'))showGoalValue(t);
  if(t.classList&&t.classList.contains('imp-name')){
    var it=imp.items[+t.getAttribute('data-i')];if(it)it.name=t.value;
    t.closest('[data-import-subject]').querySelector('.imp-keep').setAttribute('aria-label','Include '+(t.value.trim()||'new subject'));
    updateImportCount();
  }
});
document.addEventListener('change',function(e){
  var t=e.target;
  if(t.hasAttribute('data-attendance-record')){
    var subject=byId(t.dataset.id);
    if(subject&&canEditAttendance())setAttendance(subject,t.dataset.attendanceRecord,t.value);
    return;
  }
  if(t.id==='p-target'){if(canEditAttendance()){S.defaultTarget=Math.round(+t.value);save();refresh()}return}
  if(t.hasAttribute('data-subject-goal')){
    var goalSubject=byId(t.getAttribute('data-subject-goal'));
    if(goalSubject&&canEditAttendance()){goalSubject.target=attendanceGoal(t.value);save();refresh()}
    return;
  }
  if(t.classList&&t.classList.contains('imp-keep')){
    var it=imp.items[+t.getAttribute('data-i')];if(it)it.keep=t.checked;
    updateImportCount();
    return}
  if(t.id==='imp-file'){
    if(!canEditAttendance())return;
    var timetableFiles=Array.from(t.files||[]);if(!timetableFiles.length)return;
    imp.files=timetableFiles;readTimetable();return}
  if(t.id!=='f-file'||!canEditAttendance())return;
  var s=byId(t.getAttribute('data-id')),files=[].slice.call(t.files||[]);if(!s||!files.length)return;
  var destination=attendanceKey,n=0;
  Promise.all(files.map(function(f){
    if(f.size>25*1048576){toast(f.name+' is over 25 MB');return null}
    var id=uid();return fput(id,f).then(function(){
      var subject=attendanceKey===destination&&canEditAttendance()?byId(s.id):null;
      if(!subject)return fdel(id);
      subject.files.push({id:id,name:f.name,type:f.type||'application/octet-stream',size:f.size});
      n++;
    },function(){toast('Could not upload '+f.name+' to your account')});
  })).then(function(){if(n&&attendanceKey===destination){save();render();toast(n+' file'+(n===1?'':'s')+' synced')}});
});
document.addEventListener('keydown',function(e){
  if(e.key==='Escape'&&!lectureClock.open)closeLayer();
  var dialog=$layer.querySelector('[role="dialog"]');
  if(e.key==='Tab'&&layerOpener&&dialog&&!lectureClock.open){
    var controls=Array.from(dialog.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],summary,[tabindex="0"]'))
      .filter(function(control){return control.getClientRects().length});
    var index=controls.indexOf(document.activeElement);
    if(index<0||(e.shiftKey?index===0:index===controls.length-1)){
      e.preventDefault();
      (controls[e.shiftKey?controls.length-1:0]||dialog).focus();
    }
    return;
  }
  if(!e.target.classList?.contains('goal-range')||!canEditAttendance())return;
  var step={ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1}[e.key];
  if(!step)return;
  e.preventDefault();
  e.target.value=Math.round(+e.target.value)+step;
  showGoalValue(e.target);
  if(e.target.id==='p-target'&&+e.target.value!==S.defaultTarget){S.defaultTarget=+e.target.value;save();refresh()}
  if(e.target.hasAttribute('data-subject-goal')){
    var keySubject=byId(e.target.getAttribute('data-subject-goal'));
    if(keySubject&&attendanceGoal(e.target.value)!==keySubject.target){keySubject.target=attendanceGoal(e.target.value);save();refresh()}
  }
});
window.addEventListener('hashchange',function(){
  var r=route(),mode='rise';
  if(r.name==='subject'&&lastRoute.name!=='subject')mode='fwd';
  else if(r.name!=='subject'&&lastRoute.name==='subject')mode='back';
  lastRoute=r;syncHome(r);tab='attendance';closeLayer(true);
  var run=function(){draw(mode==='rise'?'rise':'ring');window.scrollTo(0,0)};
  if(mode==='rise')run();else go(run,mode);
});

var lastDay=ymd(new Date());
function dayCheck(){
  var t=ymd(new Date());
  if(t!==lastDay){lastDay=t;render()}
  if(signedInAccountId&&!document.hidden){
    void window.DonutAccount?.trackApp?.('attendance',isDesktopDevice()?'web':'mobile-web','active','1.0');
  }
}
document.addEventListener('visibilitychange',function(){if(!document.hidden){dayCheck();void syncPushSubscription()}});
window.addEventListener('focus',dayCheck);
setInterval(dayCheck,30000);

syncHome(route());adoptAttendanceTheme();draw('rise');
void syncPushSubscription();
})();
