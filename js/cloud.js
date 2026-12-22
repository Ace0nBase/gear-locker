/* ---------- cloud sync (Firebase) ---------- */
var cloudUser=null,fsdb=null,cloudUnsubs=[],pushed={},pushTimer=null,kitsPushed="",cloudReady=new Set(),firstLoad=true,accountDeleting=false,accountDeleteError="",tombUnsub=null;
var CLOUD_COLS=["items",...COLS];
var clean=o=>JSON.parse(JSON.stringify(o));
var inflightWrites={}, kitsServerAt="";
function stampRow(r){var copy=clean(GearLogic.serverRow(r));var wid=GearLogic.newWriteId();copy.writeId=wid;copy.serverUpdatedAt=firebase.firestore.FieldValue.serverTimestamp();inflightWrites[r.id]={writeId:wid,updatedAt:r.updatedAt};return copy}
function adoptServerStamp(row){if(!row)return row;var iso=GearLogic.serverStampIso(row.serverUpdatedAt);if(iso)row.serverUpdatedAt=iso;return row}
function mergeCloudRows(local,remote){var m=new Map();(local||[]).forEach(i=>{if(i&&i.id)m.set(i.id,i)});(remote||[]).forEach(r=>{if(!r||!r.id)return;var p=m.get(r.id);m.set(r.id,p?GearLogic.mergeByServerTime(p,r,inflightWrites):r)});return [...m.values()]}
var arrOf=c=>c==="items"?all:db[c];
function setArr(c,a){if(c==="items")all=a;else db[c]=a}
function userRef(){return fsdb.collection("users").doc(cloudUser.uid)}
var cloudSnapMeta={},cloudSyncError="",cloudRetryTimer=null,cloudRetryAttempt=0,cloudReadyWaited=false,cloudReadyWaitTimer=null,cloudWatching=false,cloudListenRetry=null,cloudBannerTimer=null,cloudBannerSince=0,cloudStallReload=false;
function cloudCollections(){const out={items:all};COLS.forEach(c=>{out[c]=db[c]||[]});return out}
function kitsMetaReady(){return cloudReady.has("meta")}
function cloudHasLocalRows(){return CLOUD_COLS.some(c=>(arrOf(c)||[]).some(r=>r&&r.id))||Object.keys(kits||{}).length>0}
function cloudPendingWrites(){return Object.keys(cloudSnapMeta).some(k=>cloudSnapMeta[k]&&cloudSnapMeta[k].pending)}
function cloudFromCache(){const keys=Object.keys(cloudSnapMeta);return keys.length>0&&keys.some(k=>cloudSnapMeta[k]&&cloudSnapMeta[k].fromCache)}
function cloudUnsyncedNow(){return GearLogic.hasUnsyncedCloudChanges(cloudCollections(),pushed,kits,kitsPushed,kitsMetaReady())}
function cloudSyncState(){
  return {
    signedIn:!!cloudUser,
    accountDeleting:!!accountDeleting,
    signingOut:!!signingOut,
    ready:GearLogic.cloudIsReady(cloudReady.size,CLOUD_COLS.length),
    unsynced:cloudUnsyncedNow(),
    pendingWrites:cloudPendingWrites(),
    syncError:!!cloudSyncError,
    fromCache:cloudFromCache(),
    online:typeof navigator==="undefined"||navigator.onLine!==false,
    hasLocalRows:cloudHasLocalRows(),
    readyWaited:!!cloudReadyWaited
  };
}
function refreshSyncBanner(){
  const banner=$("syncBanner");
  if(!banner)return;
  const model=GearLogic.syncBannerModel(cloudSyncState());
  if($("syncBannerMsg")&&model.text)$("syncBannerMsg").textContent=model.text;
  if(!model.show){clearTimeout(cloudBannerTimer);cloudBannerTimer=null;cloudBannerSince=0;banner.hidden=true;return}
  if(!cloudBannerSince)cloudBannerSince=Date.now();
  const show=GearLogic.syncBannerShouldShow(model,Date.now()-cloudBannerSince);
  banner.hidden=!show;
  if(!show&&!cloudBannerTimer)cloudBannerTimer=setTimeout(()=>{cloudBannerTimer=null;refreshSyncBanner()},GearLogic.SYNC_BANNER_DELAY_MS);
}
function stashPendingCloud(){
  if(!cloudUser||signingOut||accountDeleting)return;
  const stash=GearLogic.pendingCloudStash(cloudUser.uid,cloudCollections(),pushed,kits,kitsPushed,kitsMetaReady(),inflightWrites);
  GearLogic.writePendingCloudStash(localStorage,cloudUser.uid,stash);
}
function stashUnsyncedReload(){stashPendingCloud()}
function restoreUnsyncedReload(){
  if(!cloudUser)return;
  const saved=GearLogic.readPendingCloudStash(localStorage,cloudUser.uid);
  try{sessionStorage.removeItem("gearLocker.unsyncedReload")}catch(e){}
  if(!saved)return;
  const merged=GearLogic.applyPendingCloudStash(cloudCollections(),saved);
  if(Array.isArray(merged.items))all=merged.items;
  COLS.forEach(c=>{if(Array.isArray(merged[c]))db[c]=merged[c]});
  if(saved.kits&&typeof saved.kits==="object")kits=mergeKits(kits,saved.kits);
  render();
  refreshCloudStatus();
}
function noteFirestoreStall(msg){
  if(!GearLogic.firestoreClientStalled(msg))return;
  cloudSyncError="Sync stalled. Retry sync to reconnect, or export a backup before clearing site data.";
  refreshCloudStatus();
  scheduleCloudRetry();
}
async function retryCloudSync(reloadIfStuck){
  if(!cloudUser||!fsdb||signingOut||accountDeleting)return;
  const stalled=!!cloudSyncError;
  cloudSyncError="";
  if(typeof fsdb.enableNetwork==="function")try{await fsdb.enableNetwork()}catch(e){}
  if(stalled||reloadIfStuck)try{subscribeCloud()}catch(e){}
  try{await flushCloudWrites()}catch(e){}
  refreshCloudStatus();
  if(!reloadIfStuck)return;
  await new Promise(r=>setTimeout(r,GearLogic.SIGN_OUT_PUSH_MS));
  if(!cloudUser||signingOut)return;
  const st=cloudSyncState();
  if(st.online&&(st.unsynced||st.pendingWrites||st.syncError)){
    if(cloudStallReload)return;
    cloudStallReload=true;
    stashUnsyncedReload();
    location.reload();
  }
}
function setSync(state,txt){if(accountDeleteError){state="off";txt=accountDeleteError}const d=$("syncDot");if(d){d.className="sync "+state;d.title=txt||"";}refreshSyncBanner();}
function refreshCloudStatus(){
  if(accountDeleteError){setSync("off",accountDeleteError);return}
  if(cloudSyncError){setSync("off",cloudSyncError);return}
  const st=cloudSyncState();
  if(!st.ready){setSync("","Connecting…");return}
  if(st.unsynced||st.pendingWrites){setSync(st.online?"":"off",st.online?"Saving changes…":"Offline – changes will sync");return}
  if(st.fromCache){setSync("",st.online?"Checking the locker…":"Offline – changes will sync");return}
  setSync("on","Synced");
}
function scheduleCloudRetry(){
  if(cloudRetryTimer||accountDeleting||signingOut||!cloudUser||!fsdb)return;
  if(!GearLogic.shouldRetryCloudPush(cloudSyncState())&&GearLogic.cloudIsReady(cloudReady.size,CLOUD_COLS.length))return;
  const delay=GearLogic.cloudRetryDelay(cloudRetryAttempt++);
  cloudRetryTimer=setTimeout(()=>{cloudRetryTimer=null;flushCloudWrites().catch(()=>{});if(GearLogic.shouldRetryCloudPush(cloudSyncState()))scheduleCloudRetry()},delay);
}
function clearCloudRetry(){clearTimeout(cloudRetryTimer);cloudRetryTimer=null;cloudRetryAttempt=0}
function watchCloudRecovery(){
  if(cloudWatching||typeof window==="undefined")return;
  cloudWatching=true;
  const recover=()=>{
    if(!cloudUser||!fsdb||accountDeleting||signingOut)return;
    retryCloudSync(false);
  };
  window.addEventListener("online",recover);
  window.addEventListener("offline",()=>refreshCloudStatus());
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)recover()});
  window.addEventListener("focus",recover);
  window.addEventListener("error",e=>noteFirestoreStall(e&& (e.message||e.error&&e.error.message)));
  window.addEventListener("unhandledrejection",e=>noteFirestoreStall(e&&e.reason&& (e.reason.message||e.reason)));
  window.addEventListener("pagehide",()=>stashPendingCloud());
  window.addEventListener("beforeunload",()=>stashPendingCloud());
}
function armCloudReadyWait(){
  clearTimeout(cloudReadyWaitTimer);
  cloudReadyWaited=false;
  cloudReadyWaitTimer=setTimeout(()=>{cloudReadyWaited=true;refreshCloudStatus();if(!GearLogic.cloudIsReady(cloudReady.size,CLOUD_COLS.length))scheduleCloudRetry()},GearLogic.CLOUD_READY_WAIT_MS);
}
function pushCloudSoon(){if(accountDeleting||signingOut||!cloudUser||!fsdb)return Promise.resolve();clearTimeout(pushTimer);refreshSyncBanner();var delay=GearLogic.cloudWriteDelay(typeof navigator!=="undefined"?navigator.onLine:true);if(delay===0)return pushCloud();pushTimer=setTimeout(pushCloud,delay);return Promise.resolve()}
function offlineNow(){return typeof navigator!=="undefined"&&navigator.onLine===false}
function seenLocal(pairs){
  var unsubs=[];
  var promise=new Promise(resolve=>{
    if(!pairs.length){resolve();return}
    var left=new Set(pairs.map(p=>p[0]+"/"+p[1]));
    var done=false;
    var finish=()=>{if(done)return;done=true;unsubs.splice(0).forEach(u=>{try{u()}catch(e){}});resolve()};
    pairs.forEach(function(p){
      var c=p[0],id=p[1],wid=p[2];
      unsubs.push(userRef().collection(c).doc(id).onSnapshot({includeMetadataChanges:true},function(snap){
        var data=snap.exists?snap.data():null;
        if(data&&data.writeId===wid&&(snap.metadata.hasPendingWrites||!snap.metadata.fromCache)){left.delete(c+"/"+id);if(!left.size)finish()}
      },finish));
    });
  });
  return {promise:promise,cancel:()=>unsubs.splice(0).forEach(u=>{try{u()}catch(e){}})};
}
function commitDurable(commit,pairs){if(!offlineNow())return commit;var watch=seenLocal(pairs);return Promise.race([commit,watch.promise]).finally(()=>watch.cancel())}
async function pushCloudBody(idList){
  if(accountDeleting||signingOut||!cloudUser)return;
  if(!GearLogic.cloudIsReady(cloudReady.size,CLOUD_COLS.length)){refreshCloudStatus();scheduleCloudRetry();return}
  const only=idList&&idList.length?new Set(idList):null;
  const ops=[];
  CLOUD_COLS.forEach(c=>arrOf(c).forEach(r=>{if(only&&!only.has(r.id))return;const k=c+"/"+r.id;if(r.id&&pushed[k]!==r.updatedAt){ops.push([c,r]);pushed[k]=r.updatedAt}}));
  const kj=JSON.stringify(kits);const kitsChanged=kj!==kitsPushed;
  if(!ops.length&&!kitsChanged){cloudSyncError="";clearCloudRetry();stashPendingCloud();refreshCloudStatus();return}
  var reported=false;
  var reportFail=e=>{if(reported)return;reported=true;ops.forEach(([c,r])=>delete pushed[c+"/"+r.id]);if(kitsChanged)kitsPushed="";cloudSyncError="Couldn't sync: "+((e&& (e.code||e.message))||"try again");setSync("off",cloudSyncError);scheduleCloudRetry()};
  try{
    for(let i=0;i<ops.length;i+=400){
      const slice=ops.slice(i,i+400);const b=fsdb.batch();const pairs=[];
      slice.forEach(([c,r])=>{const row=stampRow(r);b.set(userRef().collection(c).doc(r.id),row);pairs.push([c,r.id,row.writeId])});
      const commit=b.commit();commit.catch(reportFail);
      const finished=await GearLogic.settleOrTimeout(commitDurable(commit,pairs),GearLogic.CLOUD_COMMIT_MS);
      if(!finished){reportFail({message:"timed out"});return}
    }
    if(kitsChanged){
      var wid=GearLogic.newWriteId();inflightWrites.__kits={writeId:wid,snapshot:kj};kitsPushed=kj;
      var commit=userRef().collection("meta").doc("kits").set({kits:clean(kits),updatedAt:now(),writeId:wid,serverUpdatedAt:firebase.firestore.FieldValue.serverTimestamp()});
      commit.catch(reportFail);
      const kitsFinished=await GearLogic.settleOrTimeout(commitDurable(commit,[["meta","kits",wid]]),GearLogic.CLOUD_COMMIT_MS);
      if(!kitsFinished){reportFail({message:"timed out"});return}
    }
    cloudSyncError="";
    clearCloudRetry();
    stashPendingCloud();
    refreshCloudStatus();
  }catch(e){reportFail(e)}
}
var pushTail=Promise.resolve();
function pushCloud(idList){
  var run=pushTail.then(function(){return pushCloudBody(idList)});
  pushTail=run.then(function(){},function(){});
  return run;
}
function flushCloudWrites(idList){
  clearTimeout(pushTimer);
  pushTimer=null;
  return pushCloud(idList);
}
window.__warboxFlushCloud=flushCloudWrites;
function onCloudChange(){
  mirror();render();
  if(viewing&&!$("detail").hidden){const v=all.find(x=>x.id===viewing.id);if(v&&!v.deleted)openDetail(v,true)}
  if(dir)writeFile().catch(()=>{});
  if(editing){const fresh=all.find(i=>i.id===editing.id);if(fresh){editing=fresh;showPrice(fresh)}}
  if(typeof showDealBanner==="function")showDealBanner();
  refreshCloudStatus();
}
function noteSnapMeta(key,meta){cloudSnapMeta[key]={fromCache:!!(meta&&meta.fromCache),pending:!!(meta&&meta.hasPendingWrites)}}
function onCloudListenError(e){
  cloudSyncError="Sync error: "+((e&&(e.code||e.message))||"listener failed");
  setSync("off",cloudSyncError);
  scheduleCloudRetry();
  if(cloudListenRetry||!cloudUser)return;
  cloudListenRetry=setTimeout(()=>{cloudListenRetry=null;if(cloudUser&&fsdb&&!signingOut&&!accountDeleting)subscribeCloud()},GearLogic.cloudRetryDelay(cloudRetryAttempt));
}
function subscribeCloud(){
  window.__warboxCloudSeen=false;
  cloudUnsubs.forEach(u=>u());cloudUnsubs=[];cloudReady=new Set();cloudSnapMeta={};cloudSyncError="";
  kitsPushed=JSON.stringify(kits||{});
  armCloudReadyWait();
  watchCloudRecovery();
  const listen={includeMetadataChanges:true};
  CLOUD_COLS.forEach(c=>{
    cloudUnsubs.push(userRef().collection(c).onSnapshot(listen,snap=>{
      const recs=snap.docs.map(d=>adoptServerStamp(d.data())).filter(r=>r&&r.id);
      recs.forEach(r=>{if(inflightWrites[r.id]&&inflightWrites[r.id].writeId===r.writeId)delete inflightWrites[r.id]});
      const before=JSON.stringify(arrOf(c));setArr(c,mergeCloudRows(arrOf(c),recs));
      recs.forEach(r=>{
        const local=(arrOf(c)||[]).find(x=>x&&x.id===r.id);
        if(GearLogic.remoteMarksPushed(local&&local.updatedAt,r.updatedAt))pushed[c+"/"+r.id]=r.updatedAt;
      });
      const migrated=typeof applyCategoryMigration==="function"&&applyCategoryMigration();
      const first=!cloudReady.has(c);cloudReady.add(c);
      noteSnapMeta(c,snap.metadata);
      if(JSON.stringify(arrOf(c))!==before)onCloudChange();
      if(migrated)pushCloudSoon();
      if(first)maybeFirstPush();
      if(!snap.metadata.fromCache&&cloudUnsyncedNow())pushCloudSoon();
      stashPendingCloud();
      refreshCloudStatus();
    },onCloudListenError));
  });
  cloudUnsubs.push(userRef().collection("meta").doc("kits").onSnapshot(listen,d=>{
    const data=d.exists?d.data():{};const k=data.kits||{};const flight=inflightWrites.__kits||null;const localPending=!!(flight&&JSON.stringify(kits)!==flight.snapshot);
    const merged=GearLogic.mergeKitsByServerTime(kits,k,{localStamp:kitsServerAt,remoteStamp:data.serverUpdatedAt,localPending:localPending,inflightWriteId:flight?flight.writeId:"",remoteWriteId:data.writeId||""});
    if(merged.serverUpdatedAt)kitsServerAt=merged.serverUpdatedAt;if(flight&&data.writeId===flight.writeId&&!localPending)delete inflightWrites.__kits;
    const before=JSON.stringify(kits);kits=merged.kits||{};
    if(JSON.stringify(kits)===JSON.stringify(k))kitsPushed=JSON.stringify(k);
    const first=!cloudReady.has("meta");cloudReady.add("meta");
    noteSnapMeta("meta",d.metadata);
    if(JSON.stringify(kits)!==before)onCloudChange();
    if(first)maybeFirstPush();
    if(d.metadata&&!d.metadata.fromCache&&cloudUnsyncedNow())pushCloudSoon();
    stashPendingCloud();
    refreshCloudStatus();
  },onCloudListenError));
  cloudUnsubs.push(userRef().collection("meta").doc("categoryAnswers").onSnapshot(listen,d=>{
    const remote=(d.exists&&d.data()&&d.data().answers)||{};
    const merged=GearLogic.mergeCategoryAnswers(categoryAnswers,remote);
    const same=JSON.stringify(merged)===JSON.stringify(categoryAnswers);
    const wasReady=!!categoryAnswersReady;
    categoryAnswers=merged;
    try{localStorage.setItem("gearLocker.categoryAnswers",JSON.stringify(categoryAnswers))}catch{}
    categoryAnswersReady=true;
    if((!wasReady||!same)&&typeof applyCategoryMigration==="function"){
      const migrated=applyCategoryMigration();
      if(migrated&&typeof persist==="function")persist();
    }
    if(JSON.stringify(categoryAnswers)!==JSON.stringify(remote)&&typeof pushCategoryAnswers==="function")pushCategoryAnswers();
  },onCloudListenError));
}
function pushCategoryAnswers(){
  if(!cloudUser||!fsdb||!categoryAnswers||!Object.keys(categoryAnswers).length)return;
  userRef().collection("meta").doc("categoryAnswers").set({answers:categoryAnswers,updatedAt:now()},{merge:true}).catch(()=>{});
}
function maybeFirstPush(){if(GearLogic.cloudIsReady(cloudReady.size,CLOUD_COLS.length)){window.__warboxCloudSeen=true;clearTimeout(cloudReadyWaitTimer);cloudReadyWaited=false;if(typeof window.__warboxResumeRollback==="function")window.__warboxResumeRollback();pushCloud();refreshCloudStatus();if(firstLoad){firstLoad=false;render();if(window.LOOKUP_URL)setTimeout(()=>{const q=live().filter(i=>i.marketCheck==="requested"&&!GearLogic.importSkipsLookup(i)).map(i=>i.id);if(q.length)runLookups(q,true)},800)}}}
function gateErr(t){$("gErr").textContent=t||""}
var AUTH_MSG={"auth/invalid-credential":"Email or password is wrong.","auth/wrong-password":"Email or password is wrong.","auth/user-not-found":"No account with that email.","auth/email-already-in-use":"That email already has an account. Sign in instead.","auth/weak-password":"Use at least 12 characters.","auth/invalid-email":"That email doesn't look right.","auth/too-many-requests":"Too many tries. Wait a few minutes.","auth/network-request-failed":"No connection. Check your signal and try again.","auth/operation-not-allowed":"New accounts are turned off.","auth/admin-restricted-operation":"New accounts are turned off."};
var authMsg=e=>AUTH_MSG[e?.code]||"Something went wrong. Try again.";
function startAppCheck(){
  if(window.GEAR_QA)return;
  var key=window.APP_CHECK_SITE_KEY;
  if(!key||!firebase.appCheck)return;
  try{firebase.appCheck().activate(new firebase.appCheck.ReCaptchaV3Provider(key),true)}catch(e){}
}
function initFirebase(){
  var emulatorFlag=new URLSearchParams(location.search).get("env")==="emulator";
  if(emulatorFlag&&(!window.GEAR_QA||!window.FIREBASE_CONFIG||window.FIREBASE_CONFIG.projectId!=="demo-gear-locker"||window.FIREBASE_CONFIG.apiKey==="AIzaSyBexXFiQtDEnmlL2z0x4FXD7YCbeAHTGC4")){
    window.GEAR_QA_BLOCKED=true;window.FIREBASE_CONFIG=null;window.LOOKUP_URL="";return false}
  if(window.GEAR_QA_BLOCKED||!window.FIREBASE_CONFIG)return false;
  if(firebase.apps.length){
    if((emulatorFlag||window.GEAR_QA)&&firebase.app().options.projectId!=="demo-gear-locker"){window.GEAR_QA_BLOCKED=true;window.FIREBASE_CONFIG=null;window.LOOKUP_URL="";return false}
  }else firebase.initializeApp(window.FIREBASE_CONFIG);
  if(window.GEAR_QA){
    if(firebase.app().options.projectId!=="demo-gear-locker"){window.GEAR_QA_BLOCKED=true;window.FIREBASE_CONFIG=null;window.LOOKUP_URL="";return false}
    if(!window.GEAR_EMULATORS){
      firebase.auth().useEmulator("http://127.0.0.1:9099",{disableWarnings:true});
      firebase.firestore().useEmulator("127.0.0.1",8080);
      window.GEAR_EMULATORS=true;
    }
  }else startAppCheck();
  return true;
}
function verifyContinueUrl(){return window.GEAR_QA?"http://127.0.0.1:5500/?env=emulator":"https://ace0nbase.github.io/gear-locker/"}
function refreshVerify(){var b=$("verifyBanner");if(!b)return;var u=firebase.auth&&firebase.auth().currentUser;if(u&&!u.emailVerified){b.hidden=false;if($("verifyMsg"))$("verifyMsg").textContent="Confirm "+(u.email||"your email")+" so loans and price lookups can use this address. Check your inbox."}else b.hidden=true;var q=$("qaBanner");if(q)q.hidden=!window.GEAR_QA}
function useLocalFirestore(db){
  if(!window.GEAR_QA||!db||typeof db.useEmulator!=="function")return;
  try{db.useEmulator("127.0.0.1",8080)}catch{}
}
var fsdbMemory=false;
async function openFirestore(clearDisk){
  const memory=GearLogic.firestoreMemoryOnly(GearLogic.keepSignedIn(localStorage));
  let db=fsdb||firebase.firestore();
  if(clearDisk||memory){
    try{await GearLogic.settleOrTimeout(db.terminate(),GearLogic.SIGN_OUT_CLEAR_MS)}catch{}
    try{await GearLogic.settleOrTimeout(db.clearPersistence(),GearLogic.SIGN_OUT_CLEAR_MS)}catch{}
    db=firebase.firestore();
    useLocalFirestore(db);
  }
  if(!memory){try{await GearLogic.settleOrTimeout(Promise.resolve(db.enablePersistence({synchronizeTabs:true})),GearLogic.CLOUD_READY_WAIT_MS)}catch{}}
  fsdbMemory=memory;
  return db;
}
var signingOut=false,signOutBusy=false;
async function clearFirestoreDisk(){
  const work=(async()=>{try{await firebase.firestore().terminate()}catch{}try{await firebase.firestore().clearPersistence()}catch{}})();
  await GearLogic.settleOrTimeout(work,GearLogic.SIGN_OUT_CLEAR_MS);
}
async function beginSignOut(forced){
  if(signingOut||signOutBusy)return;
  signOutBusy=true;
  try{
    if(!forced){
      try{await GearLogic.settleOrTimeout(pushCloud(),GearLogic.SIGN_OUT_PUSH_MS)}catch{}
      var settled=true;
      if(fsdb&&typeof fsdb.waitForPendingWrites==="function")settled=await GearLogic.settleOrTimeout(fsdb.waitForPendingWrites(),GearLogic.SIGN_OUT_WAIT_MS);
      const unsynced=cloudUnsyncedNow()||cloudPendingWrites();
      if(GearLogic.signOutConfirmNeeded(settled,unsynced)&&!confirm(GearLogic.signOutConfirmMessage(unsynced||!settled))){signOutBusy=false;return}
    }
    signingOut=true;
    clearCloudRetry();
    if(tombUnsub){try{tombUnsub()}catch(e){}tombUnsub=null}
    try{if(typeof window.__warboxDiscardImport==="function")window.__warboxDiscardImport()}catch{}
    cloudUnsubs.forEach(x=>x());cloudUnsubs=[];all=[];kits={};db=emptyDb();
    try{GearLogic.clearUserLocal(localStorage)}catch{}
    try{GearLogic.clearPendingCloudStash(localStorage)}catch{}
    try{sessionStorage.removeItem("gearLocker.unsyncedReload")}catch{}
    try{render()}catch{}
    try{await GearLogic.settleOrTimeout(firebase.auth().signOut(),GearLogic.SIGN_OUT_WAIT_MS)}catch{}
    await clearFirestoreDisk();
  }catch{}
  location.reload();
}
function watchTombstone(){
  if(tombUnsub){try{tombUnsub()}catch(e){}}
  tombUnsub=null;
  if(!cloudUser||!fsdb)return;
  tombUnsub=fsdb.collection("deletedUsers").doc(cloudUser.uid).onSnapshot(function(snap){
    if(snap.exists&&!accountDeleting)beginSignOut(true);
  },function(){});
}
function blockIfDeleteFailed(){
  if(!accountDeleteError)return false;
  if(typeof toast==="function")toast(accountDeleteError,5000);
  return true;
}
function showDeleteFailure(msg){
  accountDeleteError=msg||"Your gear was removed, but the sign-in is still here. Try again.";
  accountDeleting=true;
  all=[];kits={};db=emptyDb();
  try{mirror()}catch(e){}
  try{render()}catch(e){}
  setSync("off",accountDeleteError);
  var banner=$("deleteBanner");
  if(!banner){
    banner=document.createElement("div");
    banner.id="deleteBanner";
    banner.setAttribute("role","alert");
    var acct=$("acct");
    if(acct&&acct.parentNode)acct.parentNode.insertBefore(banner,acct.nextSibling);
    else document.body.appendChild(banner);
  }
  banner.hidden=false;
  banner.textContent=accountDeleteError;
}
async function updateDocRefs(pairs){
  const list=(pairs||[]).filter(function(p){return p&&p[0]});
  for(let i=0;i<list.length;i+=400){
    const b=fsdb.batch();
    list.slice(i,i+400).forEach(function(p){b.update(p[0],p[1])});
    await b.commit();
  }
}
async function deleteDocRefs(refs){
  const list=(refs||[]).filter(Boolean);
  for(let i=0;i<list.length;i+=400){
    const b=fsdb.batch();
    list.slice(i,i+400).forEach(ref=>b.delete(ref));
    await b.commit();
  }
}
async function releaseDeletedEmailHold(){
  try{
    var u=firebase.auth().currentUser;
    if(!u||!u.emailVerified||!window.LOOKUP_URL)return;
    var tok=await u.getIdToken();
    await fetch(window.LOOKUP_URL.replace(/\/$/,"")+"/account/session",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+tok},body:"{}"});
  }catch(e){}
}
async function deleteMyAccount(password,signal){
  const u=firebase.auth().currentUser;
  if(!u||!fsdb||!cloudUser)throw new Error("Sign in again, then delete the account.");
  if(!window.LOOKUP_URL)throw new Error("Account deletion needs a connection. Try again when you're online.");
  try{await u.reauthenticateWithCredential(firebase.auth.EmailAuthProvider.credential(u.email,password))}
  catch(e){
    const code=e&&e.code||"";
    if(code==="auth/wrong-password"||code==="auth/invalid-credential"||code==="auth/invalid-login-credentials")throw new Error("That password doesn't match. Your account is still here.");
    if(code==="auth/too-many-requests")throw new Error("Too many tries. Wait a few minutes. Your account is still here.");
    throw new Error("Couldn't confirm your password. Your account is still here.");
  }
  accountDeleting=true;
  clearTimeout(pushTimer);pushTimer=null;
  cloudUnsubs.forEach(x=>{try{x()}catch(err){}});cloudUnsubs=[];
  if(typeof lendUnsubs!=="undefined"&&lendUnsubs){lendUnsubs.forEach(x=>{try{x()}catch(err){}});lendUnsubs.length=0}
  const gearMsg="Couldn't finish removing your gear. Your sign-in is still here. Try again.";
  const signInMsg="Your gear was removed, but the sign-in is still here. Try again.";
  let tombSnap=null;
  try{tombSnap=await fsdb.collection("deletedUsers").doc(u.uid).get()}catch(e){}
  const straight=GearLogic.deleteRetryRoute(!!(tombSnap&&tombSnap.exists))[0]==="server";
  let removedAny=false;
  if(!straight)try{
    const tomb=fsdb.collection("deletedUsers").doc(u.uid);
    if(!tombSnap||!tombSnap.exists)await tomb.set({uid:u.uid,at:now(),expireAt:firebase.firestore.Timestamp.fromDate(GearLogic.deletedUserExpireAt(Date.now()))});
    removedAny=true;
    for(const c of GearLogic.USER_COLLECTIONS){
      const snap=await userRef().collection(c).get();
      await deleteDocRefs(snap.docs.map(d=>d.ref));
    }
    const shareSnap=await fsdb.collection("shares").where("owner","==",u.uid).get();
    const shareRefs=shareSnap.docs.map(d=>d.ref);
    const seen=new Set(shareSnap.docs.map(d=>d.id));
    Object.values((kits&&kits._shares)||{}).forEach(function(sid){
      const id=String(sid||"");
      if(id&&!seen.has(id))shareRefs.push(fsdb.collection("shares").doc(id));
    });
    await deleteDocRefs(shareRefs);
    const lends=await fsdb.collection("lends").where(GearLogic.accountDeletePlan(u.uid).lendField,"==",u.uid).get();
    await deleteDocRefs(lends.docs.map(d=>d.ref));
  }catch(e){
    if(!removedAny)accountDeleting=false;
    else showDeleteFailure(gearMsg);
    throw new Error(gearMsg);
  }
  let tok;
  try{tok=await u.getIdToken(true)}catch(e){showDeleteFailure(signInMsg);throw new Error(signInMsg)}
  let res;
  try{res=await fetch(window.LOOKUP_URL.replace(/\/$/,"")+"/account/delete",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+tok},body:"{}",signal:signal||undefined})}
  catch(e){
    const msg=e&&e.name==="AbortError"?"That took too long. Try deleting the account again.":signInMsg;
    showDeleteFailure(msg);throw new Error(msg);
  }
  const deletedBody=await res.json().catch(()=>({}));
  if(!res.ok){const msg=deletedBody.error||signInMsg;showDeleteFailure(msg);throw new Error(msg)}
  try{sessionStorage.setItem("gearLocker.accountDeleted",GearLogic.ACCOUNT_DELETED_NOTE)}catch(e){}
  try{GearLogic.clearUserLocal(localStorage)}catch(e){}
  try{await GearLogic.settleOrTimeout(firebase.auth().signOut(),GearLogic.SIGN_OUT_WAIT_MS)}catch(e){}
  await clearFirestoreDisk();
  location.reload();
}
async function startCloud(){
  if(!initFirebase())return;
  var accountDeletedOnLoad="";
  try{accountDeletedOnLoad=sessionStorage.getItem("gearLocker.accountDeleted")||""}catch(e){}
  var shownDeletedNote="";
  $("gate").hidden=false;$("gateFields").hidden=true;$("gateMsg").textContent="Opening War Box…";
  fsdb=await openFirestore(false);
  const auth=firebase.auth();
  const P=firebase.auth.Auth.Persistence;
  let keep=true;try{keep=localStorage.getItem("gearLocker.keep")!=="0"}catch{}
  $("gKeep").checked=keep;
  syncKeepNote();
  auth.setPersistence(keep?P.LOCAL:P.SESSION).catch(()=>{});
  auth.onAuthStateChanged(async u=>{
    if(!u){
      cloudUser=null;if(tombUnsub){try{tombUnsub()}catch(e){}tombUnsub=null}cloudUnsubs.forEach(x=>x());cloudUnsubs=[];
      var gate=GearLogic.deletedAccountGate(accountDeletedOnLoad,shownDeletedNote);
      shownDeletedNote=gate.shown;
      if(gate.clearStored){accountDeletedOnLoad="";try{sessionStorage.removeItem("gearLocker.accountDeleted")}catch(e){}}
      $("gate").hidden=false;$("acct").hidden=true;$("gateFields").hidden=false;$("gateMsg").textContent=gate.text;refreshVerify();syncKeepNote();refreshSyncBanner();
      return;
    }
    const switched=localStorage.getItem("gearLocker.uid")&&localStorage.getItem("gearLocker.uid")!==u.uid;
    if(switched){try{if(typeof window.__warboxDiscardImport==="function")window.__warboxDiscardImport()}catch{}try{GearLogic.clearUserLocal(localStorage)}catch{}try{GearLogic.clearPendingCloudStash(localStorage)}catch{}cloudUnsubs.forEach(x=>x());cloudUnsubs=[];fsdb=await openFirestore(true)}
    try{localStorage.setItem("gearLocker.uid",u.uid)}catch{}
    cloudUser=u;$("gate").hidden=true;$("acct").hidden=false;$("acctTxt").textContent=u.email;refreshVerify();syncKeepNote();setSync("","Connecting…");
    pushed={};firstLoad=true;
    await boot();
    restoreUnsyncedReload();
    var tombSnap=null;
    try{tombSnap=await fsdb.collection("deletedUsers").doc(u.uid).get()}catch(e){}
    if(tombSnap&&tombSnap.exists){
      showDeleteFailure("Your gear was removed, but the sign-in is still here. Try again.");
      watchTombstone();
      return;
    }
    subscribeCloud();
    watchTombstone();
    if(u.emailVerified)releaseDeletedEmailHold();
  });
  function syncKeepNote(){const on=!!$("gKeep").checked;const note=$("gKeepNote");if(note)note.hidden=on;const live=$("keepLive");if(live)live.hidden=on||$("acct").hidden}
  $("gKeep").addEventListener("change",syncKeepNote);
  const applyKeep=async()=>{const k=$("gKeep").checked;try{localStorage.setItem("gearLocker.keep",k?"1":"0")}catch{};try{await auth.setPersistence(k?P.LOCAL:P.SESSION)}catch{};syncKeepNote();const memory=GearLogic.firestoreMemoryOnly(k);if(memory!==fsdbMemory){cloudUnsubs.forEach(x=>x());cloudUnsubs=[];fsdb=await openFirestore(true)}};
  $("gateForm").onsubmit=async e=>{e.preventDefault();gateErr("");$("gIn").disabled=true;await applyKeep();try{await auth.signInWithEmailAndPassword($("gEmail").value.trim(),$("gPass").value)}catch(err){gateErr(authMsg(err))}finally{$("gIn").disabled=false}};
  $("gNew").onclick=async()=>{gateErr("");if(!$("gateForm").reportValidity())return;if(!GearLogic.newPasswordOk($("gPass").value)){gateErr("Use at least 12 characters.");return}$("gNew").disabled=true;await applyKeep();try{await auth.createUserWithEmailAndPassword($("gEmail").value.trim(),$("gPass").value);try{await auth.currentUser.sendEmailVerification({url:verifyContinueUrl(),handleCodeInApp:false})}catch(e){}}catch(err){gateErr(authMsg(err))}finally{$("gNew").disabled=false}};
  $("gReset").onclick=async()=>{const em=$("gEmail").value.trim();if(!em){gateErr("Type your email first.");return}try{await auth.sendPasswordResetEmail(em);gateErr("");$("gateMsg").textContent="Check your email for a reset link."}catch(err){gateErr(authMsg(err))}};
  $("signOut").onclick=()=>{beginSignOut()};
  if($("syncRetry"))$("syncRetry").onclick=()=>{retryCloudSync(true)};
  if($("syncExport"))$("syncExport").onclick=()=>{if($("csvBtn"))$("csvBtn").click()};
  watchCloudRecovery();
  $("verifySend").onclick=async()=>{try{await firebase.auth().currentUser.sendEmailVerification({url:verifyContinueUrl(),handleCodeInApp:false});toast("Confirmation email sent. Check your inbox.")}catch(e){toast(e.message||"Couldn't send the email")}};
  $("verifyDone").onclick=async()=>{try{var u=await confirmEmailNow();if(u&&u.emailVerified)toast("Email confirmed.");else toast("Not confirmed yet. Open the link in the email, then tap this again.",5000)}catch(e){toast("Couldn't check. Try again.")}};
  if($("qaVerify"))$("qaVerify").onclick=async()=>{if(!window.GEAR_QA)return;var u=firebase.auth().currentUser;if(!u){toast("Sign in on this test page first");return}try{var r=await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:update",{method:"POST",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({localId:u.uid,emailVerified:true})});if(!r.ok)throw new Error("emulator");u=await confirmEmailNow();toast(u&&u.emailVerified?"Marked confirmed in the local emulator":"Couldn't mark it confirmed. Is npm run qa still running?")}catch(e){toast("Couldn't mark it confirmed. Is npm run qa still running?")}};
  if($("qaStorage"))$("qaStorage").onclick=qaStorageCheck;
async function confirmEmailNow(){var user=firebase.auth().currentUser;if(!user)return null;await GearLogic.refreshAuthClaims(user);cloudUser=firebase.auth().currentUser;refreshVerify();if(cloudUser&&cloudUser.emailVerified){watchLends();if(typeof repairLoanMirrors==="function")repairLoanMirrors();releaseDeletedEmailHold()}return cloudUser}
async function storageCode(ref){try{await ref.getMetadata();return "ok"}catch(e){return e&&e.code||"error"}}
async function qaStorageCheck(){
  if(!window.GEAR_QA||!firebase.auth().currentUser){toast("Sign in on this test page first");return}
  if(firebase.app().options.projectId!=="demo-gear-locker"){toast("Storage check refused: this is not the local emulator");return}
  try{await qaStorageCheckRun()}
  catch(e){toast("Storage check couldn't finish. Is npm run qa still running?",6000)}
}
async function qaStorageCheckRun(){
  await new Promise((res,rej)=>{if(firebase.storage)return res();var s=document.createElement("script");s.src="https://www.gstatic.com/firebasejs/10.12.2/firebase-storage-compat.js";s.onload=res;s.onerror=rej;document.head.appendChild(s)});
  var uid=firebase.auth().currentUser.uid;
  var st=firebase.storage();
  try{st.useEmulator("127.0.0.1",9199)}catch(e){}
  await st.ref("users/"+uid+"/qa-privacy.txt").putString("local qa");
  var otherName="qa-other";
  var otherApp=firebase.apps.find(a=>a.name===otherName)||firebase.initializeApp(firebase.app().options,otherName);
  var otherAuth=firebase.auth(otherApp);
  try{otherAuth.useEmulator("http://127.0.0.1:9099",{disableWarnings:true})}catch(e){}
  var otherEmail="qa-storage-"+uid.slice(0,6)+"@"+"example.test";
  try{await otherAuth.signInWithEmailAndPassword(otherEmail,"local-qa-check-1")}
  catch(e){await otherAuth.createUserWithEmailAndPassword(otherEmail,"local-qa-check-1")}
  var otherSt=firebase.storage(otherApp);
  try{otherSt.useEmulator("127.0.0.1",9199)}catch(e){}
  var otherCode=await storageCode(otherSt.ref("users/"+uid+"/qa-privacy.txt"));
  var anonName="qa-anon";
  var anonApp=firebase.apps.find(a=>a.name===anonName)||firebase.initializeApp(firebase.app().options,anonName);
  var anonAuth=firebase.auth(anonApp);
  try{anonAuth.useEmulator("http://127.0.0.1:9099",{disableWarnings:true})}catch(e){}
  if(anonAuth.currentUser)await anonAuth.signOut();
  var anonSt=firebase.storage(anonApp);
  try{anonSt.useEmulator("127.0.0.1",9199)}catch(e){}
  var signedOutCode=await storageCode(anonSt.ref("users/"+uid+"/qa-privacy.txt"));
  var verdict=GearLogic.storagePrivacyVerdict(otherCode,signedOutCode);
  if(verdict.pass)toast("Storage check passed. Your file saved. Another account and a signed-out check were blocked.");
  else if(verdict.countedMissingAsBlocked)toast("Storage check failed. The file was missing, so this does not prove another account was blocked.",6000);
  else toast("Storage check failed. Another account or a signed-out check was not blocked ("+otherCode+" / "+signedOutCode+").",6000);
}
}
var APP_VERSION="62";try{document.getElementById("ver").textContent="v"+APP_VERSION}catch{}
var swReloadPending=false;
function showUpdateToast(){
  const el=$("toast");if(!el)return;
  el.replaceChildren();
  const note=document.createElement("span");
  note.textContent=toast.q?toast.q+" · War Box updated. ":"War Box updated. ";
  el.append(note);
  const b=document.createElement("button");
  b.type="button";b.textContent="Reload";
  b.addEventListener("click",()=>{swReloadPending=false;location.reload()});
  el.append(b);el.hidden=false;clearTimeout(toast.t);
}
function finishSwReload(){if(!swReloadPending)return;swReloadPending=false;location.reload()}
if("serviceWorker" in navigator&&GearLogic.serviceWorkerAllowed(location,window.GEAR_QA)){
  const hadSW=!!navigator.serviceWorker.controller;let reloading=false;
  navigator.serviceWorker.register("sw.js").then(reg=>{const poke=()=>{if(reg.waiting)reg.waiting.postMessage({type:"skip-waiting"});reg.update().catch(()=>{})};reg.addEventListener("updatefound",()=>{const worker=reg.installing;if(worker)worker.addEventListener("statechange",()=>{if(worker.state==="installed")poke()})});document.addEventListener("visibilitychange",()=>{if(!document.hidden)poke()});setInterval(poke,20*60e3);poke()}).catch(()=>{});
  navigator.serviceWorker.addEventListener("controllerchange",()=>{if(!hadSW||reloading)return;reloading=true;if(!anySheetOpen()){location.reload();return}swReloadPending=true;showUpdateToast()});
}

/* ---------- item detail ---------- */
var viewing=null;
var detailClickers=[];
function kitsUsing(id){const out=[];KITS.forEach(k=>{const {a}=coverage(k);const st=kits[k.id]||{};const box=containerFor(k);const ids=new Set([...Object.values(a).filter(Boolean).map(i=>i.id),...(st.extras||[]),...(box?[box.id]:[])]);if(ids.has(id)||ridersOf(ids).some(i=>i.id===id))out.push(k)});return out}
function openDetail(i,quiet){
  if(!i)return;viewing=i;$("form").hidden=true;editing=null;
  const parent=itemById(i.mountedOn);const kids=live().filter(x=>x.mountedOn===i.id).sort(byName);
  const gun=itemById(i.forGun);const gunGear=i.category==="Firearms"?live().filter(x=>x.forGun===i.id&&x.mountedOn!==i.id).sort(byName):[];
  const ln=onLoan(i.id);const tasks=maintRows().filter(r=>r.m.itemId===i.id);const ks=kitsUsing(i.id);
  const isGun=i.category==="Firearms";
  const held=GearLogic.magShelfPending(i);
  const shownVal=held?GearLogic.countedValue(i):(+i.value||0);
  const sess=isGun?L("sessions").filter(s=>(s.lines||[]).some(l=>l.firearmId===i.id)):[];
  const links=marketSourceText(i);
  const f=(label,val,sub,opt)=>(!val&&opt)?"":`<div><dt>${esc(label)}</dt><dd>${val||"—"}${sub?`<small>${sub}</small>`:""}</dd></div>`;
  const wt=i.weight!=null&&i.weight!==""?esc(fmtWt(i.weight)):lookingUp.has(i.id)?"Looking up…":lookupsOn()?(i.weightStatus==="notfound"?"Not found":"Pending"):"—";
  const wnote=i.weightNote||"";
  const priceState=lookingUp.has(i.id)?"Looking up…":/^estimate/i.test(i.priceNote||"")&&i.priceSource==="market"?`Estimate ${esc(i.priceDate||"")}`:(i.marketCheck==="requested"&&!window.LOOKUP_URL)?"Market check queued":i.priceSource==="market"?`Market check ${esc(i.priceDate||"")}`:i.priceSource==="manual"?"Entered by you":"";
  const valueNote=i.valueSource==="manual"?"Entered by you":(i.priceSource==="manual"?"":priceState);
  const canLookup=lookupsOn()&&!held&&!GearLogic.importSkipsLookup(i)&&(window.LOOKUP_URL||i.marketCheck!=="requested");
  $("detail").innerHTML=`
   <div class="dh"><div><h2>${esc(i.name)}${i.nick?` <span class="tag" style="font-size:.8rem">${esc(i.nick)}</span>`:""}</h2><div class="dsub">${esc([i.brand,i.color,i.category].filter(Boolean).join(" · "))}</div></div>
     <div class="vbtns"><button class="btn" type="button" data-dact="edit">Edit</button><button class="btn ghost" type="button" data-dact="share">Share</button>${canLookup?(lookingUp.has(i.id)?`<button class="btn ghost" type="button" disabled>Looking up…</button>`:`<button class="btn ghost" type="button" data-dact="mkt">Market check</button>`):""}</div></div>
   <dl>
     ${f("Category",esc(i.category||""))}${f("Where it is",parent?`On <button class="lnk" type="button" data-dview="${esc(parent.id)}">${esc(parent.name)}</button>`:"Spare")}${f("Quantity",esc(String(+i.qty||0)))}${f("Condition",esc((i.condition||"").replace("-"," ")))}
     ${f("Value each",shownVal?money(shownVal):"",valueNote)}${f("Total value",shownVal?money(shownVal*(+i.qty||1)):"")}${f("What I paid",i.paid?m2(i.paid):"",i.paid&&(+i.qty||1)>1?`${m2((+i.paid)*(+i.qty||1))} for all ${+i.qty}`:i.paid&&shownVal?(shownVal>=+i.paid?`worth ${money(shownVal-i.paid)} more now`:`worth ${money(i.paid-shownVal)} less now`):"",1)}
     ${!held?f("New retail",i.retailNew?money(i.retailNew):"","",1)+f("Used range",(i.usedLow||i.usedHigh)?`${money(i.usedLow)}–${money(i.usedHigh)}`:"","",1):""}
     ${f("Weight each",wt,wnote?esc(wnote):i.weightSource==="manual"?"Entered by you":"")}${f("Stored at",esc(i.location||""))}
     ${f("Goes with",gun?`<button class="lnk" type="button" data-dview="${esc(gun.id)}">${esc(gun.name)}</button>`:"","",1)}
     
     ${isGun?f("Caliber",esc(i.caliber||""))+f("Rounds fired",roundsFired(i.id).toLocaleString(),sess.length?`${sess.length} logged session${sess.length>1?"s":""}`:""):""}
     ${f("On loan",ln?`${esc(ln.borrower)}`:"",ln?`since ${esc(fmtDate(ln.out))}${ln.due?` · due ${esc(fmtDate(ln.due))}`:""}`:"",1)}
   </dl>
   ${!held&&(i.priceNote||links)?`<div class="sect"><h3>Market data</h3>${i.priceNote?`<div class="note">${esc(i.priceNote)}</div>`:""}${links?`<div class="links" style="margin-top:6px">${links}</div>`:""}</div>`:""}
   ${armDetail(i)}
   ${i.lookupError&&!lookingUp.has(i.id)?`<div class="sect"><h3>Market check</h3><div class="note">${esc(lookupFailMessage(i.lookupError))}</div></div>`:""}
   ${kids.length?`<div class="sect"><h3>Mounted on this (${kids.length})</h3><div class="links">${kids.map(k=>`<button class="lnk" type="button" data-dview="${esc(k.id)}">${esc(k.name)}</button>`).join("")}</div></div>`:""}
   ${gunGear.length?`<div class="sect"><h3>Gear for this gun (${gunGear.length})</h3><div class="links">${gunGear.map(k=>`<button class="lnk" type="button" data-dview="${esc(k.id)}">${esc(k.name)}</button>`).join("")}</div></div>`:""}
   ${tasks.length?`<div class="sect"><h3>Maintenance</h3>${tasks.map(r=>`<div>${esc(r.m.task)} · <span class="pill ${r.status==="over"?"gap":r.status==="soon"?"warn":"ok"}">${r.status==="over"?"Overdue":r.status==="soon"?"Due soon":"OK"}</span> <small>${esc(r.txt)}</small></div>`).join("")}</div>`:""}
   ${i.notes?`<div class="sect"><h3>Notes</h3><div class="note">${esc(i.notes)}</div></div>`:""}`;
  const wasOpen=!$("detail").hidden;$("detail").hidden=false;if(!wasOpen||!quiet)resetSheetScroll("detailSheet");syncLock();
}
$("detail").addEventListener("click",async e=>{
  const b=e.target.closest("[data-dact],[data-dview],[data-dkit],[data-combine]");if(!b||!viewing)return;
  if(b.dataset.dview){openDetail(itemById(b.dataset.dview));return}
  if(b.dataset.dkit){curKit=b.dataset.dkit;closeDetail();showTab("kits");return}
  const a=b.dataset.dact;
  if(a==="close"){closeDetail();return}
  if(a==="edit"){openForm(viewing);return}
  if(a==="share"){openShare("item",viewing.id);return}
  if(a==="ser"){showSer=!showSer;openDetail(viewing,true);if(curTab==="arms")renderArms();return}
  if(a==="mkt"){const r=all.find(x=>x.id===viewing.id);if(!r)return;if(window.LOOKUP_URL){const p=runLookups([r.id]);openDetail(r,true);await p;return}Object.assign(r,{marketCheck:"requested",marketCheckAt:now(),updatedAt:now()});render();await persist();openDetail(r);toast("Market check queued");return}
  if(window.detailClickers){for(const fn of detailClickers){if(await fn(b,e)===true)return}}
});

/* ---------- lookup API (instant prices + weights) ---------- */
async function apiLookup(list){
  const u=firebase.auth().currentUser;if(!u)throw new Error("Sign in first");
  const tok=await u.getIdToken();
  const r=await fetch(window.LOOKUP_URL.replace(/\/$/,"")+"/lookup",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+tok},body:JSON.stringify({items:list})});
  if(!r.ok){let m="";try{m=(await r.json()).error||""}catch{};throw new Error(m||("Lookup failed ("+r.status+")"))}
  return (await r.json()).results||[];
}
var lookupBody=i=>({id:i.id,name:i.name,brand:i.brand||"",category:i.category||"",condition:i.condition||"",color:i.color||"",notes:"",arm:i.arm||"",caliber:i.caliber||"",load:i.load||""});
function markLookupError(it,msg){if(!it||it.deleted)return;it.lookupError=String(msg||"No result").slice(0,160);it.updatedAt=now()}
function refreshLookupDetail(ids){if(viewing&&!$("detail").hidden&&ids.includes(viewing.id))openDetail(all.find(i=>i.id===viewing.id),true)}
function applyLookup(id,res){
  const it=all.find(x=>x.id===id);if(!it||it.deleted||!res||!res.ok||GearLogic.importSkipsLookup(it))return false;
  const held=GearLogic.magShelfPending(it);
  if(!held) Object.assign(it,GearLogic.applyMarketPrices(it,res,today()));
  if(res.weightOz!=null&&isFinite(+res.weightOz)&&+res.weightOz>0&&it.weightSource!=="manual"){it.weight=Math.round(+res.weightOz*10)/10;it.weightSource="lookup";it.weightStatus="done";it.weightNote=GearLogic.stripGunMarketText(res.weightNote||"").slice(0,80)}
  else if(it.weight==null||it.weight==="")it.weightStatus="notfound";
  it.marketCheck="done";delete it.lookupError;it.updatedAt=now();
  if(!$("form").hidden&&editing&&editing.id===it.id){editing=it;if(!retailDirty)$("fRetail").value=it.retailNew||"";if(!valueDirty)$("fVal").value=it.value||"";if(!$("fWt").value&&it.weight!=null)$("fWt").value=it.weight;showPrice(it)}
  return true;
}
async function runLookups(ids,quiet){
  if(!window.LOOKUP_URL||!cloudUser)return;
  ids=[...new Set(ids)].filter(id=>{const row=all.find(i=>i.id===id&&!i.deleted);return row&&!GearLogic.importSkipsLookup(row)&&GearLogic.singleLookupIds([row]).length});
  if(!ids.length){if(!quiet)toast("This item is waiting on a category before a market check can run");return}
  ids.forEach(id=>lookingUp.add(id));render();
  let ok=0,fail="";
  const lookupStop=/turned off|confirm your email|daily lookup limit/i;
  const spendStop=/Today's lookup spending limit is reached/i;
  const busyWait=/try again in a moment/i;
  let busyTries=0;
  for(let k=0;k<ids.length;){
    const chunk=ids.slice(k,k+4);
    let stop=false,retry=false;
    try{
      const res=await apiLookup(chunk.map(id=>lookupBody(all.find(i=>i.id===id))));
      const again=[];
      res.forEach(r=>{if(applyLookup(r.id,r))ok++;else{const raw=String(r.error||"");if(busyWait.test(raw)){again.push(r.id);return}const it=all.find(x=>x.id===r.id);if(it&&!it.deleted){const msg=lookupFailMessage(raw||"No result");markLookupError(it,msg);fail=fail||msg}if(lookupStop.test(raw))stop=true}});
      const plan=GearLogic.busyQueueStep(busyTries);
      if(again.length&&plan.retry){busyTries++;chunk.forEach(id=>{if(!again.includes(id))lookingUp.delete(id)});ids.splice(k,chunk.length,...again);retry=true;await new Promise(r=>setTimeout(r,plan.waitMs))}
      else if(again.length){fail=lookupFailMessage("Lookups are busy right now. Try again in a moment.");ids.slice(k).forEach(id=>lookingUp.delete(id));render();await persist();refreshLookupDetail(ids.slice(k));break}
    }
    catch(e){
      const raw=String(e&&e.message||"");
      const plan=GearLogic.busyQueueStep(busyTries);
      if(busyWait.test(raw)&&plan.retry){busyTries++;retry=true;await new Promise(r=>setTimeout(r,plan.waitMs))}
      else if(busyWait.test(raw)){fail=lookupFailMessage(raw);ids.slice(k).forEach(id=>lookingUp.delete(id));render();await persist();refreshLookupDetail(ids.slice(k));break}
      else{fail=lookupFailMessage(e&&e.message);chunk.forEach(id=>{const it=all.find(x=>x.id===id);markLookupError(it,fail)});if(lookupStop.test(raw)||spendStop.test(raw)){ids.slice(k).forEach(id=>lookingUp.delete(id));render();await persist();refreshLookupDetail(ids.slice(k));break}}
    }
    if(retry)continue;
    busyTries=0;
    chunk.forEach(id=>lookingUp.delete(id));if(stop)ids.slice(k+chunk.length).forEach(id=>lookingUp.delete(id));render();await persist();
    refreshLookupDetail(chunk);
    if(stop)break;
    k+=chunk.length;
  }
  if(!$("form").hidden&&editing){const busy=lookingUp.has(editing.id);$("mktBtn").disabled=busy;$("mktBtn").textContent=busy?"Looking up…":"Market check"}
  if(fail)toast(fail,6000);else if(!quiet||ids.length>1)toast(`Looked up ${ok} item${ok===1?"":"s"}`);
}
var _saveCurrent=saveCurrent;
saveCurrent=async function(extra){
  const before=editing?{...editing}:null;
  const rec=await _saveCurrent(extra);if(!rec)return rec;
  if(window.LOOKUP_URL&&cloudUser&&!extra&&GearLogic.saveShouldLookup(before,rec))runLookups([rec.id],true).catch(()=>{});
  return rec;
};
if(window.LOOKUP_URL){
  $("mktBtn").onclick=async()=>{if(!$("form").reportValidity())return;const rec=await saveCurrent({});if(!rec)return;closeForm();formFrom=null;lookingUp.add(rec.id);openDetail(all.find(i=>i.id===rec.id),true);lookingUp.delete(rec.id);runLookups([rec.id])};
  $("bulkMktBtn").onclick=()=>{const ids=GearLogic.bulkLookupIds(live()).filter(id=>{const row=live().find(i=>i.id===id);return row&&!GearLogic.importSkipsLookup(row)});if(!ids.length){toast("Everything already has prices and weights");return}toast(`Looking up ${ids.length} item${ids.length>1?"s":""}…`);runLookups(ids)};
  $("bulkMktBtn").textContent="Look up all";
  const _wish=ACT.wish;
  ACT.wish=async(act,b)=>{
    if(act!=="check"&&act!=="checkall")return _wish(act,b);
    const list=(act==="check"?db.wish.filter(w=>w.id===b.dataset.id):db.wish.filter(w=>!w.deleted&&w.status!=="got"&&w.priceSource!=="market")).filter(w=>w&&!GearLogic.magShelfPending(w));
    if(!list.length){toast("Nothing to price");return}
    toast(`Pricing ${list.length}…`);
    for(let k=0;k<list.length;k+=4){
      const chunk=list.slice(k,k+4);
      try{const res=await apiLookup(chunk.map(w=>({id:w.id,name:w.name,brand:w.brand||"",category:w.category||"",condition:"New",notes:"",kind:"wish",arm:w.arm||"",caliber:w.caliber||""})));
        res.forEach(r=>{const w=db.wish.find(x=>x.id===r.id);if(!w||!r.ok)return;if(r.retailNew!=null)w.estPrice=Math.round(+r.retailNew);w.priceSource="market";w.priceDate=today();w.priceNote=GearLogic.stripGunMarketText(r.priceNote||"").slice(0,240);w.marketSources=GearLogic.stripGunMarketSources(r.sources);w.marketCheck="done";w.updatedAt=now()})}
      catch(e){toast(lookupFailMessage(e&&e.message));break}
    }
    await persist();render();
  };
}

/* ---------- sheets, scroll lock, add button ---------- */
var lockY=0;
function anySheetOpen(){return !$("secSheet").hidden||!$("magSheet").hidden||($("beltSheet")&&!$("beltSheet").hidden)||!$("timerSheet").hidden||!$("drillSheet").hidden||!$("battSheet").hidden||!$("buildSheet").hidden||!$("moveSheet").hidden||!$("form").hidden||!$("detail").hidden||!$("swapSheet").hidden||!$("shareSheet").hidden||($("importSheet")&&!$("importSheet").hidden)||!!document.querySelector(".view:not([hidden]) .edSheet")}
function syncLock(){
  const want=anySheetOpen(),has=document.body.classList.contains("locked");
  if(want&&!has){lockY=window.scrollY;document.body.style.top=`-${lockY}px`;document.body.classList.add("locked")}
  else if(!want&&has){document.body.classList.remove("locked");document.body.style.top="";window.scrollTo(0,lockY)}
  if(!want)finishSwReload();
}
function resetSheetScroll(id){const sh=document.querySelector(`#${id} .sheet`);if(sh)sh.scrollTop=0}
function closeDetail(){$("detail").hidden=true;viewing=null;syncLock()}
document.addEventListener("click",e=>{
  const c=e.target.closest("[data-close]");if(!c)return;
  if(c.dataset.close==="form")cancelForm();else if(c.dataset.close==="detail")closeDetail();
});
document.addEventListener("keydown",e=>{
  if(e.key!=="Escape")return;
  if($("importSheet")&&!$("importSheet").hidden){if(typeof window.__warboxImportEscape==="function"&&window.__warboxImportEscape())return}
  if(!$("drillSheet").hidden){drillEd=null;renderDrillEd();return}
  if(!$("timerSheet").hidden){closeTimer();return}
  if(!$("battSheet").hidden){battEdit=null;renderBattSheet();return}
  if(!$("buildSheet").hidden){buildFor=null;renderBuild();return}
  if(!$("moveSheet").hidden){moveState=null;renderMove();return}
  if(!$("shareSheet").hidden){shareState=null;renderShare();return}
  if(!$("swapSheet").hidden){swap=null;renderSwap();return}
  if(!$("form").hidden){cancelForm();return}
  if(!$("detail").hidden){closeDetail();return}
  if(curTab==="arms"&&armImport){armImport=null;renderArms();return}
  if(COLOF[curTab]&&ED[curTab]){ED[curTab]=null;renderExtra()}
});
$("fab").onclick=()=>{if(blockIfDeleteFailed())return;if(curTab==="arms")openArmForm();else if(curTab==="inv")openForm();else if(COLOF[curTab])openEd(curTab,NEWREC[curTab]?NEWREC[curTab]():{})};
var _showTab=showTab;
showTab=function(k){
  if(!$("form").hidden)closeForm();if(!$("detail").hidden)closeDetail();
  VIEWS.forEach(v=>{if(ED[v])ED[v]=null});
  _showTab(k);$("fab").hidden=!(curTab==="inv"||curTab==="arms"||COLOF[curTab]);syncLock();window.scrollTo(0,0);
};

