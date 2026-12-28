(function(){
"use strict";

/* ---------- Training days are FREEFORM: John picks the kind of day, then logs exercises as he goes ---------- */
var DAY_KINDS={
  push:{name:"Push",short:"Push",type:"upper",tag:"Chest · shoulders · triceps",focus:"Heavy pressing 2 reps shy of failure. Accessories closer to failure."},
  pull:{name:"Pull",short:"Pull",type:"upper",tag:"Back · biceps",focus:"Row and pull with intent. Leave 1-2 in the tank on the heavy rows."},
  legs:{name:"Legs",short:"Legs",type:"lower",tag:"Quads · hams · calves",focus:"Main lifts stop 2 reps short. Heavy legs from running? Drop a set, not the session."},
  arms:{name:"Shoulders & Arms",short:"Arms",type:"arms",tag:"Delts · biceps · triceps",focus:"Pump work. Moderate loads, full range, chase the burn not the number."},
  full:{name:"Full body",short:"Full",type:"full",tag:"A bit of everything",focus:"One big lift per pattern, then accessories."},
  soccer:{name:"Soccer",short:"Soccer",cardio:true,focus:"This is your conditioning. Electrolytes before, hydrate hard.",note:"~2.5 hrs."},
  rest:{name:"Rest",short:"Rest",rest:true,focus:"No lifting. Hit protein, get your steps."}
};
var KIND_ORDER=["push","pull","legs","arms","full","soccer","rest"];
/* optional one-tap starters (his usual sessions) — never prescribed, only offered */
var TEMPLATES={
  push:[["Bench","4 × 6"],["Incline DB Press","3 × 8"],["Overhead Press","3 × 8"],["Lateral Raise","3 × 15"],["Triceps Pushdown","3 × 12"]],
  pull:[["Barbell Row","4 × 8"],["Lat Pulldown","3 × 10"],["Chest-Supported Row","3 × 10"],["Face Pull","3 × 15"],["Biceps Curl","3 × 12"]],
  legs:[["Squat","4 × 5"],["Romanian Deadlift","3 × 8"],["Leg Press","3 × 12"],["Leg Curl","3 × 12"],["Standing Calf Raise","3 × 15"]],
  arms:[["Overhead Press","3 × 8"],["Lateral Raise","3 × 15"],["Rear Delt Fly","3 × 15"],["Biceps Curl","3 × 12"],["Hammer Curl","3 × 10"],["Triceps Pushdown","3 × 12"],["Overhead Triceps Ext","3 × 12"]],
  full:[["Squat","3 × 5"],["Bench","3 × 6"],["Barbell Row","3 × 8"],["Romanian Deadlift","3 × 8"],["Overhead Press","3 × 8"]]
};
/* exercise library for the picker + rule-based suggestions, by focus */
var EXLIB = {
  upper:["Bench","Incline DB Press","Overhead Press","Barbell Row","Chest-Supported Row","Lat Pulldown","Pull-up","Seated Cable Row","Lateral Raise","Rear Delt Fly","Face Pull","Biceps Curl","Hammer Curl","Triceps Pushdown","Overhead Triceps Ext","Dip","Cable Fly"],
  lower:["Back Squat","Front Squat","Leg Press","Romanian Deadlift","Trap-Bar Deadlift","Split Squat","Walking Lunge","Bulgarian Split Squat","Leg Curl","Leg Extension","Hip Thrust","Standing Calf Raise","Seated Calf Raise","Hack Squat"],
  arms:["Overhead Press","Arnold Press","Lateral Raise","Rear Delt Fly","Face Pull","Upright Row","Shrug","Biceps Curl","Hammer Curl","Preacher Curl","Incline DB Curl","Triceps Pushdown","Overhead Triceps Ext","Skull Crusher","Dip"],
  core:["Plank","Hanging Leg Raise","Cable Crunch","Ab Wheel","Russian Twist","Back Extension"]
};
EXLIB.full=EXLIB.upper.concat(EXLIB.lower);
var LEGACY_KIND={0:"legs",2:"push",3:"soccer",5:"pull"}; // the old fixed weekday split — only used to label days logged BEFORE freeform
var LET=["S","M","T","W","T","F","S"];
var START=247, RUNGS=[247,235,225,215,205,195];
var LIFT_DAYS={0:1,2:1,3:1,5:1,6:1}; // training-macro default (Push Tue, Soccer Wed, Pull Fri, Sat long run, Legs Sun)

/* ---------- staple foods (per 100g unless noted) ---------- */
var OZ=28.35;
var STAPLES=[
  {n:"Chicken breast",note:"raw",u:"g",per:{cal:120,p:22.5,c:0,f:2.6,fib:0}},
  {n:"93/7 beef",note:"raw",u:"g",per:{cal:152,p:18.6,c:0,f:8.2,fib:0}},
  {n:"White rice",note:"cooked",u:"g",per:{cal:130,p:2.7,c:28,f:0.3,fib:0.4}},
  {n:"Potato",note:"raw",u:"g",per:{cal:77,p:2,c:17,f:0.1,fib:2.2}},
  {n:"Corn",note:"cooked",u:"g",per:{cal:96,p:3.4,c:21,f:1.5,fib:2.4}},
  {n:"Black beans",note:"cooked",u:"g",per:{cal:132,p:8.9,c:24,f:0.5,fib:8.7}},
  {n:"Greek yogurt",note:"nonfat",u:"g",per:{cal:59,p:10.3,c:3.6,f:0.4,fib:0}},
  {n:"Whey isolate",note:"1 scoop=30g",u:"scoop",g:30,per:{cal:370,p:83,c:8,f:3,fib:0}},
  {n:"Egg",note:"1 large=50g",u:"egg",g:50,per:{cal:143,p:12.6,c:0.7,f:9.5,fib:0}},
  {n:"Avocado oil",note:"1 tbsp=14g",u:"tbsp",g:14,per:{cal:884,p:0,c:0,f:100,fib:0}}
];

/* ---------- storage ---------- */
var KEY="platform.v2", CFGKEY="platform.cfg", BASEKEY="platform.v2.base";
var Sync=window.PlatformSync;
var db, cfg, base=null; // base: {url, doc} as last seen in the cloud
try{ db=JSON.parse(localStorage.getItem(KEY)); }catch(e){}
db=Sync.normalize(db);
try{ base=JSON.parse(localStorage.getItem(BASEKEY)); }catch(e){}
var boot=JSON.parse(JSON.stringify(db));
var HEALTH={}; // Apple Health data, read-only from the backend (never synced up)
try{ cfg=JSON.parse(localStorage.getItem(CFGKEY))||{}; }catch(e){ cfg={}; }

var TODAY=new Date(), viewing=new Date(TODAY);
function iso(d){return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");}
function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c];});}
function weekStart(d){var x=new Date(d);x.setDate(x.getDate()-x.getDay());return x;}

/* ---------- cloud sync ---------- */
/* Every write to the cloud is read, merge, write: see sync.js. */
var REV_HEADER="X-State-Rev"; // the cloud copy's revision, sent back on save (see worker/src/state.js)
var syncTimer=null, syncChain=Promise.resolve();
var synced=false; // true once this session has reconciled with the cloud; automatic writers wait for it
function setSync(s){var d=document.getElementById("syncDot"); if(d) d.setAttribute("data-s",s);}
function localSave(){
  var json=JSON.stringify(db);
  try{localStorage.setItem(KEY,json);}
  catch(e){ try{localStorage.removeItem(BASEKEY); localStorage.setItem(KEY,json);}catch(_){} } // full: the data beats the base copy
}
function setBase(url,doc){
  base={url:url,doc:doc};
  try{localStorage.setItem(BASEKEY,JSON.stringify(base));}catch(e){ try{localStorage.removeItem(BASEKEY);}catch(_){} }
}
/* after merging a cloud copy, that copy is what this device last saw; a stale (older) read never moves it back */
function advanceBase(url,remote){
  var doc=Sync.normalize(JSON.parse(JSON.stringify(remote)));
  if(!base||base.url!==url||!base.doc||!base.doc.meta||doc.meta.updated>=(base.doc.meta.updated||0)) setBase(url,doc);
}
function save(){ db.meta.updated=Sync.stamp(db); localSave(); queueSync(); }
function queueSync(){
  if(!cfg.url||!cfg.tok){ setSync(""); return; }
  setSync("sync");
  if(syncTimer) clearTimeout(syncTimer);
  syncTimer=setTimeout(syncNow,900);
}
function pullHealth(){
  if(!cfg.url||!cfg.tok) return;
  fetch(cfg.url.replace(/\/$/,"")+"/health",{headers:{"Authorization":"Bearer "+cfg.tok}})
   .then(function(r){return r.ok?r.json():null;})
   .then(function(h){ if(h){ HEALTH=h; drawHealthStats(); drawRuns(); drawWeight(); drawHome(); if(document.getElementById("v-food").classList.contains("on")) drawFood(); } })
   .catch(function(){});
}
function syncNow(){ syncChain=syncChain.then(syncOnce); return syncChain; } // one at a time
function syncOnce(){
  if(!cfg.url||!cfg.tok) return;
  var url=cfg.url.replace(/\/$/,""), auth={"Authorization":"Bearer "+cfg.tok};
  var abort=window.AbortController?new AbortController():null;
  var timeout=abort&&setTimeout(function(){abort.abort();},20000); // a hung request must not block later syncs
  var signal=abort?abort.signal:undefined;
  setSync("sync");
  // The backend refuses a save made from an out-of-date read (409, with what is there now): merge with
  // that and try again. The revision header is what lets it tell; without it nothing can be saved over data.
  function attempt(remote,rev,tries){
    if(!Sync.isDoc(remote)) throw new Error("not a state document");
    if(url!==cfg.url.replace(/\/$/,"")) return; // settings changed mid-request
    var out=Sync.reconcile(base&&base.url===url?base.doc:null, db, remote, boot);
    adopt(out.doc); synced=true;
    if(!out.push){ setBase(url,Sync.normalize(remote)); return; }
    var body=JSON.stringify(out.doc), headers={"Authorization":auth.Authorization,"Content-Type":"application/json"};
    if(rev!=null) headers[REV_HEADER]=rev;
    return fetch(url+"/state",{method:"PUT",headers:headers,body:body,signal:signal}).then(function(r){
      if(r.status===409&&tries<3){
        return r.json().catch(function(){return null;}).then(function(j){
          // `remote` is now part of this device's copy, so it is the base for the next merge: otherwise its
          // values would look like local edits and could undo what the other device saved after it
          advanceBase(url,remote);
          if(j&&Sync.isDoc(j.state)&&j.rev!=null) return attempt(j.state,String(j.rev),tries+1);
          return pull().then(function(p){ return attempt(p.doc,p.rev,tries+1); });
        });
      }
      if(!r.ok) throw new Error(r.status);
      setBase(url,JSON.parse(body));
    });
  }
  function pull(){
    return fetch(url+"/state",{headers:auth,cache:"no-store",signal:signal})
     .then(function(r){ if(!r.ok) throw new Error(r.status); var rev=r.headers&&r.headers.get?r.headers.get(REV_HEADER):null; return r.json().then(function(doc){ return {doc:doc,rev:rev}; }); });
  }
  return pull()
   .then(function(p){ return attempt(p.doc,p.rev,0); })
   .then(function(){ setSync("ok"); })
   .catch(function(){ setSync("off"); }) // nothing is lost: the next sync merges again
   .then(function(){ clearTimeout(timeout); });
}
/* take on a merged document, redrawing only if something visible changed */
function adopt(doc){
  var meta=db.meta.updated; db.meta.updated=doc.meta.updated;
  if(Sync.same(JSON.parse(JSON.stringify(db)),doc)){ if(meta!==doc.meta.updated) localSave(); return; }
  db=doc; localSave(); refresh();
}
function refresh(){
  try{
    indexRunPlan(); ensureRunV3(); renderAll();
    if(document.getElementById("coachPanel").classList.contains("on")){ coachRender(); drawCoachStrip(); }
  }catch(e){ console.error(e); } // a drawing bug must not stop the sync
}

/* ---------- tabs ---------- */
Array.prototype.forEach.call(document.querySelectorAll(".tab"),function(t){
  t.addEventListener("click",function(){
    Array.prototype.forEach.call(document.querySelectorAll(".tab"),function(x){x.setAttribute("aria-selected","false");});
    Array.prototype.forEach.call(document.querySelectorAll(".view"),function(v){v.classList.remove("on");});
    t.setAttribute("aria-selected","true");
    var v=t.dataset.view;
    var ve=document.getElementById("v-"+v); ve.classList.add("on");
    ve.classList.remove("anim"); void ve.offsetWidth; ve.classList.add("anim"); // retrigger entrance animation
    var db2=document.getElementById("dateBar"); if(db2) db2.style.display=(v==="home"||v==="run")?"none":"";
    if(v==="home") drawHome();
    if(v==="food") pullHealth();
    if(v==="run"){ drawRun(); pullStrava(false); }
    var sc=document.querySelector(".wrap"); if(sc) sc.scrollTop=0; // .wrap is the scroller (body is a fixed app shell)
  });
});
/* any element with data-go="view" jumps to that tab */
document.addEventListener("click",function(e){
  var el=e.target&&e.target.closest?e.target.closest("[data-go]"):null; if(!el)return;
  var t=document.querySelector('.tab[data-view="'+el.getAttribute("data-go")+'"]'); if(t)t.click();
});
/* floating + — quick log from any tab */
(function(){var f=document.getElementById("logFab"); if(!f)return;
  f.addEventListener("click",function(){
    document.getElementById("fmTitle").textContent="Quick log";
    document.getElementById("fmBody").innerHTML=
      '<button class="btn gold full" id="qlTalk" style="margin-bottom:10px">🎤 Talk or type what you ate</button>'+
      '<button class="btn full" id="qlQuick" style="margin-bottom:10px">➕ Quick add (calories/macros)</button>'+
      '<div style="display:flex;gap:8px"><button class="btn ghost full" id="qlWeight">⚖️ Log weight</button><button class="btn ghost full" id="qlFeel">🏃 Run check-in</button></div>';
    openModal("foodModal");
    document.getElementById("qlTalk").addEventListener("click",function(){closeModal("foodModal");document.getElementById("talkBtn").click();});
    document.getElementById("qlQuick").addEventListener("click",function(){closeModal("foodModal");openQuickAdd();});
    document.getElementById("qlWeight").addEventListener("click",function(){closeModal("foodModal");var t=document.querySelector('.tab[data-view="body"]');if(t)t.click();setTimeout(function(){var i=document.getElementById("wIn");if(i){i.scrollIntoView({block:"center",behavior:"smooth"});i.focus();}},260);});
    document.getElementById("qlFeel").addEventListener("click",function(){closeModal("foodModal");var t=document.querySelector('.tab[data-view="run"]');if(t)t.click();setTimeout(function(){var m=document.querySelector(".feelrow");if(m)m.scrollIntoView({block:"center",behavior:"smooth"});},260);});
  });
})();
// hide the date bar on the default Home view at load
(function(){var d=document.getElementById("dateBar"); if(d) d.style.display="none";})();

/* ---------- TRAIN: rail + card ---------- */
function schemeTarget(scheme){var n=parseInt(scheme,10);return isNaN(n)?1:n;}
function dayEntry(k){return db.log[k]||(db.log[k]={done:false});}
// What kind of day is this? Explicit choice wins; days logged under the old fixed split get their legacy label; else nothing.
function dayKind(k){
  var e=db.log[k]; if(!e)return null;
  if(e.kind&&Object.prototype.hasOwnProperty.call(DAY_KINDS,e.kind))return e.kind; // an unknown kind (bad import) is ignored, never drawn
  if((e.exercises&&e.exercises.length)||e.done||e.finished||e.sets){ var lk=LEGACY_KIND[new Date(k+"T12:00:00").getDay()]; if(lk)return lk; }
  return null;
}
function dayInfo(k){var kind=dayKind(k);return kind?Object.assign({kind:kind},DAY_KINDS[kind]):null;}
// Editable per-day session. Blank by default. Migrates the very old {sets:{i:count}} shape via the legacy template.
function session(k){
  var e=db.log[k]||(db.log[k]={});
  if(!e.exercises){
    var tpl=(e.sets&&TEMPLATES[dayKind(k)])||[];
    e.exercises=tpl.map(function(x,i){return {name:x[0],scheme:x[1],target:schemeTarget(x[1]),done:(e.sets&&e.sets[i])?e.sets[i]:0};});
    if(e.sets)delete e.sets;
    if(e.finished===undefined)e.finished=false;
  }
  return e;
}
function lastSessionOf(kind,before){
  var keys=Object.keys(db.log).filter(function(d){return d<before&&dayKind(d)===kind&&db.log[d].exercises&&db.log[d].exercises.length;}).sort();
  if(!keys.length)return null; var d=keys[keys.length-1]; return {k:d,exercises:db.log[d].exercises};
}
function setDayKind(k,kind){
  var e=db.log[k]||(db.log[k]={}); e.kind=kind;
  if(DAY_KINDS[kind].rest||DAY_KINDS[kind].cardio){ if(e.exercises&&!e.exercises.length)delete e.exercises; }
  else { e.exercises=e.exercises||[]; if(e.finished===undefined)e.finished=false; }
  save(); drawRail(); drawTrainCard(); drawHome(); drawFood();
}
function applyTemplate(k,which){
  var kind=dayKind(k); if(!kind)return; var s=session(k);
  var rows=which==="last"?((lastSessionOf(kind,k)||{}).exercises||[]).map(function(x){return [x.name,x.scheme||"3 × 10"];}):(TEMPLATES[kind]||[]);
  rows.forEach(function(x){ if(!s.exercises.some(function(y){return y.name.toLowerCase()===x[0].toLowerCase();})) s.exercises.push({name:x[0],scheme:x[1],target:schemeTarget(x[1]),done:0,ts:Sync.stamp(db)}); });
  save(); drawRail(); drawTrainCard(); toast(rows.length?("Added "+rows.length+" exercises"):"Nothing to copy");
}
function totalSets(k){var s=session(k);return s.exercises.reduce(function(a,x){return a+(x.target||0);},0);}
function doneSets(k){var s=session(k);return s.exercises.reduce(function(a,x){return a+Math.min(x.done||0,x.target||0);},0);}
function isDayDone(k){
  var info=dayInfo(k); if(!info||info.rest)return false;
  var e=db.log[k];if(!e)return false;
  if(info.cardio)return !!e.done;
  if(e.finished)return true;
  if(!e.exercises||!e.exercises.length)return false;
  return e.exercises.every(function(x){return (x.done||0)>=(x.target||0);});
}

function drawRail(){
  var ws=weekStart(viewing),html="";
  for(var i=0;i<7;i++){
    var d=new Date(ws);d.setDate(ws.getDate()+i);var k=iso(d),dow=d.getDay();
    html+='<button class="day" data-i="'+i+'"'+(k===iso(viewing)?' data-viewing="1"':'')+
      (k===iso(TODAY)?' data-today="1"':'')+(isDayDone(k,dow)?' data-done="1"':'')+
      '><span class="dl">'+LET[dow]+'</span><span class="dt">'+railLabel(k)+'</span></button>';
  }
  document.getElementById("rail").innerHTML=html;
  Array.prototype.forEach.call(document.querySelectorAll("#rail .day"),function(b){
    b.addEventListener("click",function(){var d=new Date(weekStart(viewing));d.setDate(d.getDate()+ +b.dataset.i);setViewing(d);});
  });
}
function drawTrainCard(){
  var k=iso(viewing),isToday=k===iso(TODAY),info=dayInfo(k),pr=planFor(k);
  var label=viewing.toLocaleDateString(undefined,{weekday:"long",month:"long",day:"numeric"});
  var runLine=pr?'<div class="focus" style="display:flex;align-items:center;gap:8px">🏃 <span style="flex:1"><b>'+esc(planLabel(pr))+'</b> is on the run plan</span><button class="lk" data-go="run" style="text-decoration:underline;flex:none">open Run</button></div>':'';
  var h;
  if(!info){
    // blank day: he picks what he's training (nothing is prescribed by weekday)
    h='<div class="head"><h2>'+(isToday?"Today":"Train")+'</h2><span class="date">'+label+'</span></div>'+runLine+
      '<div class="eyebrow" style="margin:16px 0 9px">What are you training?</div>'+
      '<div class="kinds">'+KIND_ORDER.map(function(kk){var d=DAY_KINDS[kk];return '<button class="kind" data-kind="'+kk+'"><b>'+esc(d.name)+'</b><small>'+esc(d.tag||d.note||"")+'</small></button>';}).join("")+'</div>';
  } else {
    h='<div class="head"><h2>'+esc(info.name)+'</h2><span class="date">'+(isToday?"Today &middot; ":"")+label+'</span></div>'+
      '<div class="focus"><b>'+esc(info.tag||info.name)+'.</b> '+esc(info.focus)+' <button class="lk" id="changeKind" style="text-decoration:underline;margin-left:4px">change</button></div>'+runLine;
    if(info.rest){
      h+='<div class="cardio"><div class="big">Rest day</div><p>'+esc(info.focus)+'</p></div>';
    }else if(info.cardio){
      var e=dayEntry(k);
      h+='<div class="cardio"><div class="big">'+(e.done?"Logged":"Not logged yet")+'</div><p>'+esc(info.note||"")+'</p>'+
        '<button class="btn '+(e.done?"done":"")+'" id="cardioBtn">'+(e.done?"✓ Complete":"Mark complete")+'</button></div>';
    }else{
      var s0=session(k), ex=s0.exercises;
      if(!ex.length){
        var last=lastSessionOf(info.kind,k);
        h+='<div class="eyebrow" style="margin:14px 0 8px">Start from</div><div class="sugchips">'+
          (last?'<button class="sugchip" data-tpl="last">↺ Last '+esc(info.name)+' · '+last.k.slice(5).replace("-","/")+'</button>':'')+
          (TEMPLATES[info.kind]?'<button class="sugchip" data-tpl="usual">📋 Usual '+esc(info.name)+'</button>':'')+
          '<button class="sugchip" id="tplBlank">✏️ Add exercises myself</button></div>';
      } else {
        var tot=ex.reduce(function(a,x){return a+(x.target||0);},0);
        var got=ex.reduce(function(a,x){return a+Math.min(x.done||0,x.target||0);},0);
        var pct=tot?Math.round(got/tot*100):0;
        h+='<div class="bar'+(pct>=100?" full":"")+'"><span style="--p:'+(pct/100)+'"></span></div>'+
          '<div class="barlabel"><span>'+(s0.finished?"Workout finished":(pct>=100?"All sets done":"Sets logged"))+'</span><span class="num">'+ex.length+' ex &middot; '+got+' / '+tot+' sets</span></div><ul class="ex">';
        ex.forEach(function(x,i){var n=x.target||0,c=x.done||0;
          h+='<li'+(c>=n?' data-complete="1"':'')+'><div class="exname">'+esc(x.name)+'<small>'+esc(x.scheme||"")+'</small></div><div class="sets">';
          for(var st=1;st<=n;st++)h+='<button class="set" data-ex="'+i+'" data-s="'+st+'" aria-pressed="'+(st<=c)+'">'+st+'</button>';
          h+='<button class="exdel" data-exdel="'+i+'" aria-label="Remove '+esc(x.name)+'">×</button>';
          h+='</div></li>';});
        h+='</ul>';
      }
      h+='<div class="sessbtns">'+
        '<button class="btn ghost" id="addExBtn">➕ Add exercise</button>'+
        '<button class="btn ghost" id="suggestBtn">💡 Suggest more</button>'+
        '</div>'+
        '<div id="suggestBox"></div>'+
        (ex.length?'<button class="btn full '+(s0.finished?"done":"")+'" id="finishBtn" style="margin-top:10px">'+(s0.finished?"✓ Workout finished — reopen":"✅ Finish workout")+'</button>':'');
    }
  }
  document.getElementById("trainCard").innerHTML=h;
  Array.prototype.forEach.call(document.querySelectorAll("#trainCard .kind"),function(b){b.addEventListener("click",function(){setDayKind(k,b.dataset.kind);toast(DAY_KINDS[b.dataset.kind].name+" day");});});
  var ck=document.getElementById("changeKind"); if(ck)ck.addEventListener("click",function(){var e=db.log[k]; if(e){e.kind=null; if(e.exercises&&!e.exercises.length)delete e.exercises;} save();drawRail();drawTrainCard();drawHome();});
  Array.prototype.forEach.call(document.querySelectorAll("#trainCard [data-tpl]"),function(b){b.addEventListener("click",function(){applyTemplate(k,b.dataset.tpl);});});
  var tb=document.getElementById("tplBlank"); if(tb)tb.addEventListener("click",function(){openExPicker(k);});
  var cb=document.getElementById("cardioBtn");
  if(cb)cb.addEventListener("click",function(){var e=dayEntry(k);e.done=!e.done;save();drawRail();drawTrainCard();drawHome();});
  Array.prototype.forEach.call(document.querySelectorAll("#trainCard .set"),function(b){
    b.addEventListener("click",function(){var s=session(k),i=+b.dataset.ex,v=+b.dataset.s;var x=s.exercises[i];var was=x.done;x.done=(x.done===v)?v-1:v;
      if(x.done>was && iso(viewing)===iso(TODAY)) rtStart((db.settings&&db.settings.restSec)||90); // completing a set starts rest
      save();drawRail();drawTrainCard();});
  });
  Array.prototype.forEach.call(document.querySelectorAll("#trainCard .exdel"),function(b){
    b.addEventListener("click",function(){var s=session(k),i=+b.dataset.exdel;Sync.forget(db,"log."+k+".exercises",s.exercises,i);s.exercises.splice(i,1);save();drawRail();drawTrainCard();});
  });
  var ab=document.getElementById("addExBtn"); if(ab)ab.addEventListener("click",function(){openExPicker(k);});
  var sg=document.getElementById("suggestBtn"); if(sg)sg.addEventListener("click",function(){drawSuggestions(k);});
  var fb=document.getElementById("finishBtn"); if(fb)fb.addEventListener("click",function(){var s=session(k);s.finished=!s.finished;save();drawRail();drawTrainCard();drawHome();toast(s.finished?"Workout logged":"Reopened");});
}
/* exercise picker modal */
var exPickCtx=null;
function openExPicker(k){
  var info=dayInfo(k), t=info&&EXLIB[info.type]?info.type:"upper";
  exPickCtx={k:k,filter:(t==="full"?"upper":t)};
  drawExPicker();
  document.getElementById("exCustomName").value="";
  document.getElementById("exCustomSets").value="";
  openModal("exModal");
}
function drawExPicker(){
  var f=exPickCtx.filter;
  var filters=[["upper","Upper"],["lower","Lower"],["arms","Arms"],["core","Core"]];
  document.getElementById("exFilters").innerHTML=filters.map(function(x){
    return '<button data-f="'+x[0]+'"'+(f===x[0]?' class="on"':'')+'>'+x[1]+'</button>';
  }).join("");
  var have={}; session(exPickCtx.k).exercises.forEach(function(x){have[x.name.toLowerCase()]=1;});
  var pool=(EXLIB[f]||[]).filter(function(n){return !have[n.toLowerCase()];});
  document.getElementById("exChips").innerHTML=pool.length?pool.map(function(n){
    return '<button class="sugchip" data-add="'+esc(n)+'">+ '+esc(n)+'</button>';
  }).join(""):'<div style="color:var(--muted);font-size:12.5px;padding:8px 0">All '+f+' exercises are already in today.</div>';
  Array.prototype.forEach.call(document.querySelectorAll("#exFilters button"),function(b){
    b.addEventListener("click",function(){exPickCtx.filter=b.dataset.f;drawExPicker();});
  });
  Array.prototype.forEach.call(document.querySelectorAll("#exChips .sugchip"),function(b){
    b.addEventListener("click",function(){addExercise(exPickCtx.k,b.dataset.add,"3 × 10");drawExPicker();toast("Added "+b.dataset.add);});
  });
}
(function(){
  var add=document.getElementById("exCustomAdd");
  if(add)add.addEventListener("click",function(){
    var n=document.getElementById("exCustomName").value.trim();
    var sc=document.getElementById("exCustomSets").value.trim()||"3 × 10";
    if(!n)return;
    addExercise(exPickCtx.k,n,sc);
    document.getElementById("exCustomName").value="";document.getElementById("exCustomSets").value="";
    closeModal("exModal");
  });
})();

/* add an exercise to the day's session */
function addExercise(k,name,scheme){
  var s=session(k);
  s.exercises.push({name:name,scheme:scheme||"3 × 10",target:schemeTarget(scheme||"3 × 10"),done:0,added:true,ts:Sync.stamp(db)});
  save(); drawRail(); drawTrainCard();
}
/* rule-based suggestions filtered by the day's focus, excluding what's already in */
function suggestList(k){
  var info=dayInfo(k), type=(info&&EXLIB[info.type])?info.type:"upper";
  var have={}; session(k).exercises.forEach(function(x){have[x.name.toLowerCase()]=1;});
  var pool=(EXLIB[type]||[]).concat(EXLIB.core);
  return pool.filter(function(n){return !have[n.toLowerCase()];}).slice(0,6);
}
function drawSuggestions(k){
  var box=document.getElementById("suggestBox"); if(!box)return;
  var info=dayInfo(k), list=suggestList(k), type=(info&&info.type)||"upper";
  var chips=list.map(function(n){return '<button class="sugchip" data-sug="'+esc(n)+'">+ '+esc(n)+'</button>';}).join("");
  box.innerHTML='<div class="sugwrap"><div class="eyebrow" style="margin:4px 0 8px">'+esc(type.toUpperCase())+'-day ideas</div>'+
    '<div class="sugchips">'+chips+'</div>'+
    '<button class="btn ghost full" id="askCoachBtn" style="margin-top:8px">🤖 Ask coach for a smart pick</button>'+
    '<div id="askCoachOut" style="font-size:12.5px;color:var(--muted);margin-top:8px"></div></div>';
  Array.prototype.forEach.call(box.querySelectorAll(".sugchip"),function(b){
    b.addEventListener("click",function(){addExercise(k,b.dataset.sug,"3 × 10");});
  });
  var ac=document.getElementById("askCoachBtn"); if(ac)ac.addEventListener("click",function(){askCoachSuggest(k);});
}
function askCoachSuggest(k){
  var out=document.getElementById("askCoachOut"); if(!out)return;
  if(!cfg.url||!cfg.tok){out.textContent="Connect cloud sync first (⤢) to use the AI pick.";return;}
  var info=dayInfo(k)||DAY_KINDS.full; var done=session(k).exercises.map(function(x){return x.name;});
  out.textContent="Thinking…";
  fetch(cfg.url.replace(/\/$/,"")+"/ai/suggest",{method:"POST",
    headers:{"Authorization":"Bearer "+cfg.tok,"Content-Type":"application/json"},
    body:JSON.stringify({dayType:info.type||"upper",dayName:info.name,focus:info.focus,done:done})})
   .then(function(r){return r.ok?r.json():null;})
   .then(function(j){
     var s=(j&&j.suggestions)||[];
     if(!s.length){out.textContent="No pick right now — try the ideas above.";return;}
     out.innerHTML=s.map(function(x){return '<button class="sugchip" data-n="'+esc(x.name)+'" data-sc="'+esc(x.scheme||"3 × 10")+'">+ '+esc(x.name)+' <span style="opacity:.7">'+esc(x.scheme||"")+'</span></button>'+(x.why?('<div style="margin:2px 0 8px;font-size:11.5px">'+esc(x.why)+'</div>'):"");}).join("");
     Array.prototype.forEach.call(out.querySelectorAll(".sugchip"),function(b){
       b.addEventListener("click",function(){addExercise(k,b.dataset.n,b.dataset.sc);});
     });
   })
   .catch(function(){out.textContent="Couldn't reach the coach. Try again.";});
}

/* ---------- strength + runs ---------- */
function drawLifts(){
  var rows=db.lifts.slice().reverse().slice(0,8);
  document.getElementById("sEmpty").style.display=rows.length?"none":"block";
  document.getElementById("sBody").innerHTML=rows.map(function(x){
    var idx=db.lifts.indexOf(x);
    var best=db.lifts.filter(function(y){return y.lift.toLowerCase()===x.lift.toLowerCase();}).every(function(y){return x.wt>=y.wt;});
    return "<tr><td>"+esc(x.lift)+(best&&db.lifts.length>1?'<span class="pr">PR</span>':"")+'</td><td class="n">'+x.wt+'</td><td class="n">'+x.reps+'</td><td class="n">'+x.d.slice(5)+'</td><td class="n"><button class="xdel" data-del-lift="'+idx+'" aria-label="Delete">×</button></td></tr>';
  }).join("");
}
function delLift(i){ if(i<0||i>=db.lifts.length)return; Sync.forget(db,"lifts",db.lifts,i); db.lifts.splice(i,1); save(); drawLifts(); toast("Removed"); }
function delRun(i){ if(i<0||i>=db.runs.length)return; Sync.forget(db,"runs",db.runs,i); db.runs.splice(i,1); save(); drawRuns(); toast("Removed"); }
document.addEventListener("click",function(e){
  var t=e.target;
  if(t&&t.getAttribute&&t.getAttribute("data-del-lift")!==null){ delLift(parseInt(t.getAttribute("data-del-lift"),10)); }
  else if(t&&t.getAttribute&&t.getAttribute("data-del-run")!==null){ delRun(parseInt(t.getAttribute("data-del-run"),10)); }
});
function pace(mi,t){var p=String(t).split(":").map(Number);if(p.some(isNaN)||!mi)return "—";var sec=p.length===3?p[0]*3600+p[1]*60+p[2]:p.length===2?p[0]*60+p[1]:p[0];var per=sec/mi;return Math.floor(per/60)+":"+String(Math.round(per%60)).padStart(2,"0");}
function appleRuns(){
  // Pull run-type workouts (with distance) out of the Apple Health store.
  var out=[];
  Object.keys(HEALTH).forEach(function(d){
    (HEALTH[d].workouts||[]).forEach(function(w){
      var t=(w.type||"").toLowerCase();
      if(w.mi==null||!(t.indexOf("run")>=0||t.indexOf("jog")>=0))return;
      out.push({mi:w.mi,min:w.min||0,d:d,src:"apple"});
    });
  });
  return out;
}
function drawRuns(){
  // Manual runs (deletable) + auto runs (Strava when connected, else Apple Health; read-only), newest first.
  var manual=db.runs.map(function(x,i){return {mi:x.mi,t:x.t,d:x.d,idx:i,src:"manual"};});
  var auto=(STRAVA.connected?STRAVA.acts.filter(isRunAct).map(function(a){return {mi:a.mi,min:a.min,d:a.date,src:"strava",paceSec:a.paceSec};}):appleRuns()).filter(function(a){
    // skip an auto run that duplicates a manual one on the same day (±0.3 mi)
    return !manual.some(function(mm){return mm.d===a.d && Math.abs(mm.mi-a.mi)<0.3;});
  });
  var all=manual.concat(auto).sort(function(a,b){return a.d<b.d?1:a.d>b.d?-1:0;}).slice(0,8);
  document.getElementById("rEmpty").style.display=all.length?"none":"block";
  document.getElementById("rBody").innerHTML=all.map(function(x){
    var tstr, pc;
    if(x.src!=="manual"){
      var mm=Math.round(x.min);
      tstr=(mm>=60?(Math.floor(mm/60)+"h"+(mm%60)+"m"):(mm+" min"));
      if(x.paceSec){pc=fmtPace(x.paceSec);} // Strava's exact pace
      else if(x.min&&x.mi){var sec=(x.min*60)/x.mi;pc=Math.floor(sec/60)+":"+String(Math.round(sec%60)).padStart(2,"0");}else{pc="—";}
    } else { tstr=x.t; pc=pace(x.mi,x.t); }
    var last=x.src!=="manual"
      ? '<td class="n"><span class="wtag" title="'+(x.src==="strava"?"Strava":"Apple Health")+'">⌚</span></td>'
      : '<td class="n"><button class="xdel" data-del-run="'+x.idx+'" aria-label="Delete">×</button></td>';
    return "<tr><td>"+x.mi.toFixed(1)+" mi</td><td class='n'>"+esc(tstr)+"</td><td class='n'>"+pc+"</td><td class='n'>"+x.d.slice(5)+"</td>"+last+"</tr>";
  }).join("");
}

/* ---------- BODY: weight trend + waist ---------- */
// Every weigh-in, oldest first: what he typed, plus Apple Health for the days he didn't.
function weighIns(){
  var typed={}; db.weights.forEach(function(x){typed[x.d]=1;});
  var health=Object.keys(HEALTH).filter(function(d){return !typed[d]&&HEALTH[d].body&&HEALTH[d].body.weightLb;}).map(function(d){return {d:d,v:HEALTH[d].body.weightLb};});
  return db.weights.concat(health).sort(function(a,b){return a.d<b.d?-1:1;});
}
function drawWeight(){
  var w=weighIns();
  var cur=w.length?w[w.length-1].v:null;
  document.getElementById("wNow").textContent=cur!==null?cur.toFixed(1):"—";
  var last7=w.slice(-7),avg=last7.length?last7.reduce(function(a,x){return a+x.v;},0)/last7.length:null;
  var del=document.getElementById("wDelta");
  del.textContent=cur!==null?((cur-START)<=0?"":"+")+(cur-START).toFixed(1)+" from start":"";
  document.getElementById("wAvg").textContent=avg!==null?("7-day avg "+avg.toFixed(1)+" lb"+(w.length>=7?"":" ("+w.length+"/7 logged)")):"Log daily — the trend is the only number that matters.";
  var ref=avg!==null?avg:cur;
  document.getElementById("ladder").innerHTML=RUNGS.map(function(r){return '<div class="rung"'+(ref!==null&&ref<=r?' data-hit="1"':'')+'><div class="t"></div><span class="n">'+r+'</span></div>';}).join("");
  drawWeightChart(w);
}
// MacroFactor-style trend line: faint daily dots + a smoothed moving-average line
function drawWeightChart(w){
  var wrap=document.getElementById("wChartWrap"), svg=document.getElementById("wChart"); if(!svg) return;
  var pts=w.slice(-30);
  if(pts.length<2){ wrap.style.display="none"; return; }
  wrap.style.display="";
  var W=320,H=96,padX=6,padY=10;
  // 7-point trailing moving average = "trend weight"
  var trend=pts.map(function(_,i){var s=Math.max(0,i-6),seg=pts.slice(s,i+1);return seg.reduce(function(a,x){return a+x.v;},0)/seg.length;});
  var vals=pts.map(function(p){return p.v;}).concat(trend);
  var goal=195, showGoal=(Math.min.apply(null,vals)<=goal+8);
  if(showGoal) vals.push(goal);
  var lo=Math.min.apply(null,vals), hi=Math.max.apply(null,vals); if(hi-lo<2){hi+=1;lo-=1;}
  var x=function(i){return padX+(W-2*padX)*(pts.length<2?0:i/(pts.length-1));};
  var y=function(v){return padY+(H-2*padY)*(1-(v-lo)/(hi-lo));};
  var dots=pts.map(function(p,i){return '<circle cx="'+x(i).toFixed(1)+'" cy="'+y(p.v).toFixed(1)+'" r="2" fill="var(--muted)" opacity="0.45"/>';}).join("");
  var line=trend.map(function(v,i){return (i?"L":"M")+x(i).toFixed(1)+","+y(v).toFixed(1);}).join(" ");
  var goalLine=showGoal?'<line x1="'+padX+'" y1="'+y(goal).toFixed(1)+'" x2="'+(W-padX)+'" y2="'+y(goal).toFixed(1)+'" stroke="var(--gold)" stroke-width="1" stroke-dasharray="3 4" opacity="0.6"/>':"";
  var lastX=x(pts.length-1), lastY=y(trend[trend.length-1]);
  svg.innerHTML=goalLine+dots+
    '<path d="'+line+'" fill="none" stroke="var(--red)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>'+
    '<circle cx="'+lastX.toFixed(1)+'" cy="'+lastY.toFixed(1)+'" r="3.5" fill="var(--red)"/>';
  document.getElementById("wChartLegend").innerHTML=
    '<span><b style="color:var(--red)">—</b> trend</span><span style="opacity:.7">• daily</span>'+(showGoal?'<span><b style="color:var(--gold)">- -</b> goal 195</span>':'')+
    '<span style="margin-left:auto">last '+pts.length+'</span>';
}

/* ---------- Apple Health stats (Body tab) ---------- */
// The Worker stamps every day a sync touches, so the newest stamp is when data last arrived.
function lastSync(){
  var at=Object.keys(HEALTH).reduce(function(a,d){return Math.max(a,HEALTH[d].updated||0);},0);
  if(!at) return null;
  var min=Math.max(0,Math.floor((Date.now()-at)/60000)), days=Math.floor(min/1440);
  var ago=min<1?"just now":min<60?min+" min ago":!days?Math.floor(min/60)+" h ago":days+(days===1?" day ago":" days ago");
  return {text:"Last synced "+ago,stale:days>0};
}
function drawHealthStats(){
  var el=document.getElementById("healthStats"); if(!el) return;
  var hd=HEALTH[iso(viewing)]||{}, m=hd.metrics||{}, burned=Math.round(hd.kcalToday||0);
  var have=burned||m.steps!=null||m.move!=null||m.exerciseMin!=null||m.distanceMi!=null;
  var sync=lastSync(), line=document.getElementById("healthSync");
  document.getElementById("healthPanel").style.display=have||sync?"block":"none";
  line.textContent=sync?sync.text+(sync.stale?" · check your sync app":""):"";
  line.style.color=sync&&sync.stale?"var(--gold)":"var(--muted)";
  if(!have){ el.innerHTML=""; return; }
  function tile(v,l){return '<div class="ring"><div class="rv num">'+v+'</div><div class="rk">'+l+'</div></div>';}
  var h="";
  if(m.steps!=null) h+=tile(Math.round(m.steps).toLocaleString(),"steps");
  if(m.move!=null) h+=tile(Math.round(m.move),"move cal");
  if(m.exerciseMin!=null) h+=tile(Math.round(m.exerciseMin),"exercise min");
  if(m.distanceMi!=null) h+=tile(m.distanceMi.toFixed(2),"miles");
  if(burned) h+=tile(burned,"workout cal");
  el.innerHTML=h;
}

/* ---------- FOOD ---------- */
// training-day macros: explicit toggle wins; else the day he logged (rest = rest); else a planned run; else the weekday default
function dtypeFor(k){ if(db.dtype[k]) return db.dtype[k]; var info=dayInfo(k); if(info) return info.rest?"rest":"train"; if(planFor(k)) return "train"; return LIFT_DAYS[new Date(k+"T12:00:00").getDay()]?"train":"rest"; }
var DEFAULT_TARGETS={train:{cal:1900,p:186,c:165,f:55,fib:30},rest:{cal:1825,p:185,c:150,f:55,fib:30}};
function targets(k){ var t=dtypeFor(k); var ct=db.settings.targets; return (ct&&ct[t])?ct[t]:DEFAULT_TARGETS[t]; }
function foodFor(k){ return db.food[k]||(db.food[k]=[]); }
function dayTotals(k){ return foodFor(k).reduce(function(a,x){a.cal+=x.cal||0;a.p+=x.protein||0;a.c+=x.carbs||0;a.f+=x.fat||0;a.fib+=x.fiber||0;return a;},{cal:0,p:0,c:0,f:0,fib:0}); }

function drawFood(){
  var k=iso(viewing);
  document.getElementById("foodDate").textContent=viewing.toLocaleDateString(undefined,{weekday:"long",month:"short",day:"numeric"});
  var dt=dtypeFor(k);
  Array.prototype.forEach.call(document.querySelectorAll("#dayType button"),function(b){b.setAttribute("aria-pressed",b.dataset.t===dt?"true":"false");});
  var tg=targets(k),tot=dayTotals(k);
  var hd=HEALTH[k]||{kcalToday:0,workouts:[]};
  var burned=Math.round(hd.kcalToday||0);
  var eatBack=!!db.settings.eatBack;
  var calTarget=tg.cal + (eatBack?burned:0);
  function ring(cls,val,tgt,unit,label){
    var pct=Math.min(100,Math.round(val/tgt*100));
    return '<div class="ring '+cls+'"'+(val>tgt?' data-over="1"':'')+'><div class="rv num">'+Math.round(val)+'</div>'+
      '<div class="rt">/ '+tgt+' '+unit+'</div><div class="rk">'+label+'</div><div class="mbar"><span style="--p:'+(pct/100)+'"></span></div></div>';
  }
  var netCarbs=!!db.settings.netCarbs;
  var carbVal=netCarbs?Math.max(0,tot.c-tot.fib):tot.c;
  var carbTgt=netCarbs?Math.max(0,tg.c-tg.fib):tg.c;
  document.getElementById("rings").innerHTML=
    ring("cal",tot.cal,calTarget,"kcal","calories")+ring("prot",tot.p,tg.p,"g","protein")+
    ring("carb",carbVal,carbTgt,"g",netCarbs?"net carbs":"carbs")+ring("fat",tot.f,tg.f,"g","fat")+ring("",tot.fib,tg.fib,"g","fiber");
  // MyFitnessPal-style exercise line (from Apple Health)
  var ex=document.getElementById("exercise");
  var remaining=calTarget-Math.round(tot.cal);
  var wlist=(hd.workouts||[]).map(function(w){return '<div style="display:flex;justify-content:space-between;font-size:12.5px;padding:5px 0;border-bottom:1px solid var(--border)"><span>'+esc(w.type)+(w.min?(' · '+w.min+' min'):'')+'</span><span class="num" style="color:var(--gold)">'+w.kcal+' kcal</span></div>';}).join("");
  ex.innerHTML=
    '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">'+
      '<div style="font-size:13.5px">🔥 <b>Exercise</b> <span style="color:var(--muted)">— Apple Health</span><br>'+
      '<span class="num" style="font-size:20px;color:var(--gold)">'+burned+'</span> <span style="color:var(--muted);font-size:12px">kcal burned today</span></div>'+
      '<div style="display:flex;flex-direction:column;gap:6px">'+
      '<label style="display:flex;align-items:center;gap:7px;font-size:12px;color:var(--muted);cursor:pointer">'+
        '<input type="checkbox" id="eatBack" '+(eatBack?"checked":"")+' style="flex:none;width:18px;height:18px"> add to budget</label>'+
      '<label style="display:flex;align-items:center;gap:7px;font-size:12px;color:var(--muted);cursor:pointer">'+
        '<input type="checkbox" id="netCarbsTgl" '+(netCarbs?"checked":"")+' style="flex:none;width:18px;height:18px"> net carbs</label>'+
      '</div>'+
    '</div>'+
    (wlist?('<div style="margin-top:10px">'+wlist+'</div>'):'')+
    '<div style="margin-top:10px;font-size:12.5px;color:var(--muted)">Remaining today: <b class="num" style="color:'+(remaining<0?"var(--red)":"var(--green)")+'">'+remaining+'</b> kcal'+
      (eatBack?' <span style="color:var(--muted)">(budget +'+burned+' for exercise)</span>':(burned?' <span style="color:var(--muted)">· '+burned+' available if you eat back</span>':''))+'</div>';
  var ebc=document.getElementById("eatBack");
  if(ebc) ebc.addEventListener("change",function(){db.settings.eatBack=ebc.checked;save();drawFood();});
  var ncc=document.getElementById("netCarbsTgl");
  if(ncc) ncc.addEventListener("change",function(){db.settings.netCarbs=ncc.checked;save();drawFood();});
  // staples
  document.getElementById("staples").innerHTML=STAPLES.map(function(s,i){
    return '<button class="staple" data-i="'+i+'">'+esc(s.n)+'<small>'+s.note+'</small></button>';
  }).join("");
  Array.prototype.forEach.call(document.querySelectorAll("#staples .staple"),function(b){
    b.addEventListener("click",function(){openStaple(STAPLES[+b.dataset.i]);});
  });
  // log — grouped by meal (Breakfast / Lunch / Dinner / Snacks), each with a subtotal
  var list=foodFor(k);
  document.getElementById("foodEmpty").style.display=list.length?"none":"block";
  var MEALS=[["breakfast","Breakfast"],["lunch","Lunch"],["dinner","Dinner"],["snack","Snacks"]];
  var html="";
  MEALS.forEach(function(mm){
    var items=[]; list.forEach(function(x,i){ if(mealOf(x)===mm[0]) items.push({x:x,i:i}); });
    if(!items.length) return;
    var st=items.reduce(function(a,o){a.cal+=o.x.cal||0;a.p+=o.x.protein||0;return a;},{cal:0,p:0});
    html+='<div class="mealgroup"><div class="mealhd"><span>'+mm[1]+'</span><span class="num">'+Math.round(st.cal)+' kcal · '+Math.round(st.p)+'g P</span></div>';
    html+=items.map(function(o){var x=o.x,i=o.i;
      return '<div class="foodrow"><div class="fn">'+esc(x.name)+'<small>'+esc(x.amt||"")+' · '+Math.round(x.carbs||0)+'C '+Math.round(x.fat||0)+'F</small></div>'+
        '<div class="fk">'+Math.round(x.cal)+' kcal<br><span style="color:var(--gold)">'+Math.round(x.protein)+'p</span></div>'+
        '<select class="mealsel" data-i="'+i+'" aria-label="Move to meal">'+
          MEALS.map(function(m2){return '<option value="'+m2[0]+'"'+(mealOf(x)===m2[0]?' selected':'')+'>'+m2[1]+'</option>';}).join("")+
        '</select>'+
        '<button class="del" data-i="'+i+'" aria-label="Remove">×</button></div>';
    }).join("");
    html+='</div>';
  });
  document.getElementById("foodLog").innerHTML=html;
  Array.prototype.forEach.call(document.querySelectorAll("#foodLog .del"),function(b){
    b.addEventListener("click",function(){var i=+b.dataset.i;Sync.forget(db,"food."+k,foodFor(k),i);foodFor(k).splice(i,1);save();drawFood();});
  });
  Array.prototype.forEach.call(document.querySelectorAll("#foodLog .mealsel"),function(sel){
    sel.addEventListener("change",function(){foodFor(k)[+sel.dataset.i].meal=sel.value;save();drawFood();});
  });
  drawStreak(); drawRecent(); drawMeals();
}
// which meal an item belongs to — stored value, else inferred from its logged time
function mealForHour(h){ return h<11?"breakfast":h<15?"lunch":h<21?"dinner":"snack"; }
function mealOf(x){ if(x.meal) return x.meal; var d=x.ts?new Date(x.ts):new Date(); return mealForHour(d.getHours()); }

/* ---------- MyFitnessPal-style reuse: streak, recent, saved meals, copy day ---------- */
function foodStreak(){
  // consecutive days (ending today or yesterday) with at least one logged food
  var d=new Date(TODAY), n=0;
  if(!(foodFor(iso(d)).length)){ d.setDate(d.getDate()-1); } // allow "not logged yet today"
  while(foodFor(iso(d)).length>0){ n++; d.setDate(d.getDate()-1); }
  return n;
}
function drawStreak(){
  var el=document.getElementById("streak"); if(!el)return;
  var n=foodStreak();
  if(n>=2){ el.style.display=""; el.textContent="🔥 "+n+"-day logging streak"; }
  else{ el.style.display="none"; }
}
function recentFoods(){
  // most-recent distinct items (by name+amt) from the last ~30 logged days, today excluded
  var days=Object.keys(db.food).filter(function(d){return d!==iso(viewing)&&db.food[d]&&db.food[d].length;}).sort().reverse();
  var seen={}, out=[];
  for(var i=0;i<days.length && out.length<8;i++){
    var arr=db.food[days[i]];
    for(var j=arr.length-1;j>=0 && out.length<8;j--){
      var it=arr[j], key=(it.name||"")+"|"+(it.amt||"");
      if(seen[key])continue; seen[key]=1; out.push(it);
    }
  }
  return out;
}
function drawRecent(){
  var wrap=document.getElementById("recentWrap"),box=document.getElementById("recentFoods");
  if(!box)return;
  var r=recentFoods();
  if(!r.length){ wrap.style.display="none"; return; }
  wrap.style.display="";
  box.innerHTML=r.map(function(it,i){
    return '<button class="staple" data-r="'+i+'">'+esc(it.name)+'<small>'+esc(it.amt||"")+' · '+Math.round(it.protein)+'p</small></button>';
  }).join("");
  window._recent=r;
  Array.prototype.forEach.call(box.querySelectorAll(".staple"),function(b){
    b.addEventListener("click",function(){
      var it=window._recent[+b.dataset.r];
      addFood({name:it.name,amt:it.amt,cal:it.cal,protein:it.protein,carbs:it.carbs,fat:it.fat,fiber:it.fiber,src:"recent",ts:Date.now()});
    });
  });
}
function drawMeals(){
  var wrap=document.getElementById("mealsWrap"),box=document.getElementById("savedMeals");
  if(!box)return;
  if(!db.meals.length){ wrap.style.display="none"; return; }
  wrap.style.display="";
  box.innerHTML=db.meals.map(function(m,i){
    var t=m.items.reduce(function(a,x){a.c+=x.cal||0;a.p+=x.protein||0;return a;},{c:0,p:0});
    return '<div class="mealrow"><div class="mn">'+esc(m.name)+'<small>'+m.items.length+' items · '+Math.round(t.c)+' kcal · '+Math.round(t.p)+'g protein</small></div>'+
      '<button class="logmeal" data-m="'+i+'">Log</button><button class="delmeal" data-dm="'+i+'" aria-label="Delete meal">×</button></div>';
  }).join("");
  Array.prototype.forEach.call(box.querySelectorAll(".logmeal"),function(b){
    b.addEventListener("click",function(){ logMeal(+b.dataset.m); });
  });
  Array.prototype.forEach.call(box.querySelectorAll(".delmeal"),function(b){
    b.addEventListener("click",function(){ var i=+b.dataset.dm; Sync.forget(db,"meals",db.meals,i); db.meals.splice(i,1); save(); drawMeals(); toast("Meal deleted"); });
  });
}
function logMeal(i){
  var m=db.meals[i]; if(!m)return; var k=iso(viewing);
  m.items.forEach(function(x){ foodFor(k).push({name:x.name,amt:x.amt,cal:x.cal,protein:x.protein,carbs:x.carbs,fat:x.fat,fiber:x.fiber,src:"meal",ts:Date.now()}); });
  save(); drawFood(); toast("Logged "+m.name);
}
function copyYesterday(){
  var y=new Date(viewing); y.setDate(y.getDate()-1);
  var src=db.food[iso(y)]||[];
  if(!src.length){ toast("Nothing logged the day before"); return; }
  var k=iso(viewing);
  src.forEach(function(x){ foodFor(k).push({name:x.name,amt:x.amt,cal:x.cal,protein:x.protein,carbs:x.carbs,fat:x.fat,fiber:x.fiber,src:"copy",ts:Date.now()}); });
  save(); drawFood(); toast("Copied "+src.length+" items from yesterday");
}
function saveTodayAsMeal(){
  var list=foodFor(iso(viewing));
  if(!list.length){ toast("Log some food first"); return; }
  var name=window.prompt("Name this meal (e.g. \"Breakfast\", \"Post-workout\"):","");
  if(!name||!name.trim())return;
  db.meals.push({ts:Sync.stamp(db),name:name.trim().slice(0,40),items:list.map(function(x){return {name:x.name,amt:x.amt,cal:x.cal,protein:x.protein,carbs:x.carbs,fat:x.fat,fiber:x.fiber};})});
  save(); drawMeals(); toast("Saved “"+name.trim()+"”");
}
document.getElementById("copyYest").addEventListener("click",copyYesterday);
document.getElementById("saveMeal").addEventListener("click",saveTodayAsMeal);
Array.prototype.forEach.call(document.querySelectorAll("#dayType button"),function(b){
  b.addEventListener("click",function(){db.dtype[iso(viewing)]=b.dataset.t;save();drawFood();});
});

function addFood(item){ if(!item.meal) item.meal=mealForHour(new Date().getHours()); foodFor(iso(viewing)).push(item); save(); drawFood(); toast("Logged "+Math.round(item.protein)+"g protein"); }
function scaleMacros(per,grams){var f=grams/100;return {cal:per.cal*f,protein:per.p*f,carbs:per.c*f,fat:per.f*f,fiber:per.fib*f};}

/* modals */
function openModal(id){document.getElementById(id).classList.add("on");}
function closeModal(id){document.getElementById(id).classList.remove("on");}
Array.prototype.forEach.call(document.querySelectorAll("[data-close]"),function(b){
  b.addEventListener("click",function(){b.closest(".modal").classList.remove("on");});
});
Array.prototype.forEach.call(document.querySelectorAll(".modal"),function(m){
  m.addEventListener("click",function(e){if(e.target===m)m.classList.remove("on");});
});

function openStaple(s){
  document.getElementById("fmTitle").textContent=s.n;
  var unitOpts = s.u==="g" ? '<select id="fmUnit" style="flex:.7"><option value="g">g</option><option value="oz">oz</option></select>'
                           : '<span style="flex:.7;align-self:center;color:var(--muted);font-family:var(--mono)">'+s.u+(s.u==="scoop"||s.u==="egg"||s.u==="tbsp"?"(s)":"")+'</span>';
  document.getElementById("fmBody").innerHTML=
    '<div class="amtrow"><input id="fmAmt" type="number" step="'+(s.u==="g"?"5":"1")+'" min="0" placeholder="amount ('+s.u+')" style="flex:1">'+unitOpts+'</div>'+
    '<div class="prev" id="fmPrev">—</div><button class="btn full" id="fmAdd">Add to log</button>';
  var amt=document.getElementById("fmAmt"),prev=document.getElementById("fmPrev");
  function grams(){var v=parseFloat(amt.value)||0;if(s.u==="g"){var u=document.getElementById("fmUnit");return u&&u.value==="oz"?v*OZ:v;}return v*(s.g||1);}
  function refresh(){var g=grams(),m=scaleMacros(s.per,g);prev.innerHTML=g?('<b>'+Math.round(m.cal)+'</b> kcal · <b>'+Math.round(m.protein)+'g</b> protein · '+Math.round(m.carbs)+'c · '+Math.round(m.fat)+'f · '+Math.round(m.fiber)+' fib'):"—";}
  amt.addEventListener("input",refresh);
  var us=document.getElementById("fmUnit"); if(us)us.addEventListener("change",refresh);
  document.getElementById("fmAdd").addEventListener("click",function(){
    var g=grams(); if(!g)return; var m=scaleMacros(s.per,g);
    var label=(s.u==="g")?(Math.round((document.getElementById("fmUnit").value==="oz"?parseFloat(amt.value):g))+" "+(document.getElementById("fmUnit").value)):(amt.value+" "+s.u+(amt.value>1?"s":""));
    m.name=s.n; m.amt=label; m.src="staple"; m.ts=Date.now();
    addFood(m); closeModal("foodModal");
  });
  openModal("foodModal"); setTimeout(function(){amt.focus();},100);
}
/* Quick Add — calories (+ optional macros/name), no food lookup */
function openQuickAdd(){
  document.getElementById("fmTitle").textContent="Quick add";
  document.getElementById("fmBody").innerHTML=
    '<input id="qaName" placeholder="Name (optional)" style="width:100%;margin-bottom:8px">'+
    '<div class="amtrow"><input id="qaCal" type="number" min="0" placeholder="calories" style="flex:1"><input id="qaP" type="number" min="0" placeholder="protein g" style="flex:1"></div>'+
    '<div class="amtrow" style="margin-top:8px"><input id="qaC" type="number" min="0" placeholder="carbs g" style="flex:1"><input id="qaF" type="number" min="0" placeholder="fat g" style="flex:1"><input id="qaFib" type="number" min="0" placeholder="fiber g" style="flex:1"></div>'+
    '<button class="btn full" id="qaAdd" style="margin-top:12px">Add to log</button>';
  document.getElementById("qaAdd").addEventListener("click",function(){
    var cal=parseFloat(document.getElementById("qaCal").value)||0;
    if(!cal){toast("Enter calories");return;}
    addFood({name:document.getElementById("qaName").value.trim()||"Quick add",amt:"",
      cal:cal,protein:parseFloat(document.getElementById("qaP").value)||0,
      carbs:parseFloat(document.getElementById("qaC").value)||0,fat:parseFloat(document.getElementById("qaF").value)||0,
      fiber:parseFloat(document.getElementById("qaFib").value)||0,src:"quick",ts:Date.now()});
    closeModal("foodModal");
  });
  openModal("foodModal"); setTimeout(function(){document.getElementById("qaCal").focus();},100);
}
document.getElementById("quickAddBtn").addEventListener("click",openQuickAdd);

/* AI talk/type */
document.getElementById("talkBtn").addEventListener("click",function(){
  document.getElementById("fmTitle").textContent="Talk or type what you ate";
  var SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  document.getElementById("fmBody").innerHTML=
    '<div class="aiorb" id="aiOrb"><span class="glow"></span><span class="core"></span></div>'+
    '<div class="aitalkrow"><textarea id="aiText" rows="3" placeholder="e.g. 8 oz chicken, a cup of rice, half a cup of black beans" style="width:100%"></textarea>'+
    (SR?'<button class="micbtn" id="aiMic" aria-label="Speak">🎤</button>':'')+'</div>'+
    '<p style="font-size:11.5px;color:var(--muted);margin:6px 0 12px" id="aiTip">'+(SR?'Tap 🎤 and speak — your words appear as you talk.':'Tip: tap the 🎤 on your keyboard to say it out loud.')+'</p>'+
    '<button class="btn gold full" id="aiGo">Parse it</button><div id="aiOut" style="margin-top:14px"></div>';
  openModal("foodModal"); setTimeout(function(){document.getElementById("aiText").focus();},100);
  // live speech-to-text (interim results stream into the box)
  if(SR){ var rec=null,recOn=false,baseText="";
    document.getElementById("aiMic").addEventListener("click",function(){
      var mic=document.getElementById("aiMic"),orb=document.getElementById("aiOrb"),ta=document.getElementById("aiText");
      if(recOn && rec){ rec.stop(); return; }
      try{ rec=new SR(); }catch(e){ return; }
      rec.lang="en-US"; rec.interimResults=true; rec.continuous=true;
      baseText=ta.value?ta.value+" ":"";
      rec.onresult=function(ev){ var s="";for(var i=ev.resultIndex;i<ev.results.length;i++)s+=ev.results[i][0].transcript; ta.value=baseText+s; ta.dispatchEvent(new Event("input")); };
      rec.onend=function(){ recOn=false; mic.classList.remove("on"); orb.classList.remove("thinking"); document.getElementById("aiTip").textContent="Tap 🎤 and speak — your words appear as you talk."; baseText=ta.value?ta.value+" ":""; };
      rec.onerror=function(){ recOn=false; mic.classList.remove("on"); orb.classList.remove("thinking"); };
      rec.start(); recOn=true; mic.classList.add("on"); orb.classList.add("thinking"); document.getElementById("aiTip").textContent="Listening… tap 🎤 again to stop.";
    });
  }
  document.getElementById("aiGo").addEventListener("click",function(){
    if(!cfg.url||!cfg.tok){document.getElementById("aiOut").innerHTML='<p style="color:var(--red);font-size:12.5px">Connect cloud sync first (⤢ up top) — the AI runs through your synced backend.</p>';return;}
    var text=document.getElementById("aiText").value.trim(); if(!text)return;
    var orb=document.getElementById("aiOrb"); if(orb)orb.classList.add("thinking");
    var out=document.getElementById("aiOut"); out.innerHTML='<p style="color:var(--muted);font-size:12.5px">Thinking…</p>';
    fetch(cfg.url.replace(/\/$/,"")+"/ai/parse",{method:"POST",headers:{"Authorization":"Bearer "+cfg.tok,"Content-Type":"application/json"},body:JSON.stringify({text:text})})
     .then(function(r){return r.json();})
     .then(function(j){
       if(orb)orb.classList.remove("thinking");
       var items=(j&&j.items)||[];
       if(!items.length){out.innerHTML='<p style="color:var(--muted);font-size:12.5px">Couldn\'t find a food in that. Try again.</p>';return;}
       out.innerHTML=items.map(function(it,i){
         return '<div class="aiitem" data-i="'+i+'"><div class="aihead"><b>'+esc(it.name)+'</b><span class="num">'+Math.round(it.cal)+' kcal · '+Math.round(it.protein)+'g</span></div>'+
           '<div style="font-size:11.5px;color:var(--muted);margin-top:2px">'+esc((it.qty||"")+" "+(it.unit||""))+' · '+Math.round(it.carbs||0)+'c '+Math.round(it.fat||0)+'f '+Math.round(it.fiber||0)+'fib</div></div>';
       }).join("")+'<button class="btn full" id="aiAdd" style="margin-top:6px">Add all '+items.length+' to log</button>';
       document.getElementById("aiAdd").addEventListener("click",function(){
         items.forEach(function(it){addFood({name:it.name,amt:((it.qty||"")+" "+(it.unit||"")).trim(),cal:it.cal||0,protein:it.protein||0,carbs:it.carbs||0,fat:it.fat||0,fiber:it.fiber||0,src:"ai",ts:Date.now()});});
         closeModal("foodModal");
       });
     })
     .catch(function(){if(orb)orb.classList.remove("thinking");out.innerHTML='<p style="color:var(--red);font-size:12.5px">Network error. Check your connection.</p>';});
  });
});


function toast(msg){var t=document.getElementById("toast");t.textContent=msg;t.classList.add("on");setTimeout(function(){t.classList.remove("on");},1600);}

/* ---------- rest timer (auto-starts when a set is completed) ---------- */
var _rt={left:0,iv:null};
function rtFmt(s){s=Math.max(0,s);return Math.floor(s/60)+":"+String(s%60).padStart(2,"0");}
function rtRender(){var el=document.getElementById("rtTime");if(el)el.textContent=rtFmt(_rt.left);}
function rtStop(){var box=document.getElementById("restTimer");if(_rt.iv){clearInterval(_rt.iv);_rt.iv=null;}if(box){box.classList.remove("on");box.classList.remove("done");box.setAttribute("aria-hidden","true");}}
function rtStart(sec){
  var box=document.getElementById("restTimer");if(!box)return;
  _rt.left=sec; box.classList.remove("done"); box.classList.add("on"); box.setAttribute("aria-hidden","false"); rtRender();
  if(_rt.iv)clearInterval(_rt.iv);
  _rt.iv=setInterval(function(){
    _rt.left--; rtRender();
    if(_rt.left<=0){ clearInterval(_rt.iv);_rt.iv=null; box.classList.add("done");
      try{navigator.vibrate&&navigator.vibrate([120,60,120]);}catch(e){}
      try{var C=window.AudioContext||window.webkitAudioContext;if(C){var a=new C(),o=a.createOscillator(),g=a.createGain();o.connect(g);g.connect(a.destination);o.frequency.value=880;g.gain.value=0.05;o.start();setTimeout(function(){o.stop();a.close();},250);}}catch(e){}
      setTimeout(rtStop,4000);
    }
  },1000);
}
function rtAdjust(d){ if(!document.getElementById("restTimer").classList.contains("on"))return; _rt.left=Math.max(5,_rt.left+d); if(!_rt.iv)rtStart(_rt.left); else rtRender(); }
(function(){
  var m=document.getElementById("rtMinus"),p=document.getElementById("rtPlus"),s=document.getElementById("rtSkip");
  if(m)m.addEventListener("click",function(){rtAdjust(-15);});
  if(p)p.addEventListener("click",function(){rtAdjust(15);});
  if(s)s.addEventListener("click",rtStop);
})();

/* ---------- forms ---------- */
document.getElementById("wForm").addEventListener("submit",function(ev){ev.preventDefault();
  var v=parseFloat(document.getElementById("wIn").value);if(isNaN(v))return;var k=iso(viewing);
  db.weights=db.weights.filter(function(x){return x.d!==k;});db.weights.push({d:k,v:v});save();
  document.getElementById("wIn").value="";drawWeight();});
document.getElementById("sForm").addEventListener("submit",function(ev){ev.preventDefault();
  var l=document.getElementById("sLift").value.trim(),w=parseFloat(document.getElementById("sWt").value),r=parseInt(document.getElementById("sReps").value,10);
  if(!l||isNaN(w)||isNaN(r))return;
  var prior=db.lifts.filter(function(x){return x.lift.toLowerCase()===l.toLowerCase();});
  var priorBest=prior.length?Math.max.apply(null,prior.map(function(x){return x.wt;})):null;
  db.lifts.push({lift:l,wt:w,reps:r,d:iso(viewing),ts:Sync.stamp(db)});save();this.reset();drawLifts();
  if(priorBest!==null && w>priorBest) prFlash(l,w);});
function prFlash(lift,wt){
  var el=document.getElementById("prFlash")||(function(){var d=document.createElement("div");d.id="prFlash";d.className="prflash";document.body.appendChild(d);return d;})();
  el.textContent="🏆 PR — "+lift+" "+wt+" lb!";
  el.classList.add("on"); try{navigator.vibrate&&navigator.vibrate([60,40,120]);}catch(e){}
  setTimeout(function(){el.classList.remove("on");},2200);
}
document.getElementById("rForm").addEventListener("submit",function(ev){ev.preventDefault();
  var m=parseFloat(document.getElementById("rMi").value),t=document.getElementById("rTime").value.trim();
  if(isNaN(m)||!t)return;db.runs.push({mi:m,t:t,d:iso(viewing),ts:Sync.stamp(db)});save();this.reset();drawRuns();});

/* export / import / reset */
document.getElementById("exportBtn").addEventListener("click",function(){
  var blob=new Blob([JSON.stringify(db,null,2)],{type:"application/json"});
  var a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="the-platform-backup-"+iso(TODAY)+".json";a.click();
});
document.getElementById("importBtn").addEventListener("click",function(){
  var inp=document.createElement("input");inp.type="file";inp.accept="application/json";
  inp.onchange=function(){var f=inp.files[0];if(!f)return;var fr=new FileReader();
    fr.onload=function(){try{var d=JSON.parse(fr.result);if(!Sync.isBackup(d))throw 0;db=Sync.importBackup(db,d);localSave();queueSync();refresh();toast("Imported");}catch(e){alert("Bad file.");}};fr.readAsText(f);};
  inp.click();
});
document.getElementById("reset").addEventListener("click",function(){
  if(!confirm(cfg.url&&cfg.tok?"Erase the data stored on this device? Your cloud copy is not touched and downloads again on the next sync.":"Erase all logged data on this device? This cannot be undone."))return;
  if(syncTimer) clearTimeout(syncTimer);
  db=Sync.normalize({}); boot=Sync.normalize({}); base=null; synced=false;
  try{localStorage.removeItem(BASEKEY);}catch(e){}
  localSave(); refresh();
});

/* settings / cloud */
document.getElementById("syncDot").addEventListener("click",function(){
  document.getElementById("cfgUrl").value=cfg.url||"https://the-platform-api.jozuna.workers.dev";
  document.getElementById("cfgTok").value=cfg.tok||"";
  document.getElementById("cfgStatus").textContent=cfg.url&&cfg.tok?"Connected.":"Not connected yet.";
  drawStravaSettings();
  openModal("setModal");
});
document.getElementById("cfgSave").addEventListener("click",function(){
  cfg.url=document.getElementById("cfgUrl").value.trim();cfg.tok=document.getElementById("cfgTok").value.trim();
  try{localStorage.setItem(CFGKEY,JSON.stringify(cfg));}catch(e){}
  var st=document.getElementById("cfgStatus");st.textContent="Testing…";
  var abort=window.AbortController?new AbortController():null, timer=abort&&setTimeout(function(){abort.abort();},20000); // never stuck on Testing…
  fetch(cfg.url.replace(/\/$/,"")+"/state",{headers:{"Authorization":"Bearer "+cfg.tok},signal:abort?abort.signal:undefined})
   .then(function(r){ clearTimeout(timer); if(r.status===401){st.textContent="Token rejected — check it.";setSync("off");return;}
     if(!r.ok)throw new Error(r.status);
     st.textContent="Connected ✓ pulling your data…";
     pullHealth(); pullStrava(false,drawStravaSettings);
     synced=false;
     return syncNow().then(function(){renderAll();setTimeout(function(){closeModal("setModal");},700);});})
   .catch(function(){clearTimeout(timer);st.textContent="Couldn't reach the backend.";setSync("off");});
});
function updateFoot(){document.getElementById("footNote").innerHTML=(cfg.url&&cfg.tok?"Cloud sync on":"Cloud sync off")+' &middot; <span id="streak">'+streakText()+'</span>';}
function streakText(){var n=0,d=new Date(TODAY);for(var i=0;i<400;i++){if(isDayDone(iso(d),d.getDay()))n++;else if(i>0)break;d.setDate(d.getDate()-1);}return n>1?(n+"-day streak"):"";}

/* theme */
(function(){var r=document.documentElement,b=document.getElementById("themeBtn"),s=null;
  try{s=localStorage.getItem("platform.theme");}catch(e){}if(s)r.setAttribute("data-theme",s);
  b.addEventListener("click",function(){var cur=r.getAttribute("data-theme");if(!cur)cur=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";var next=cur==="dark"?"light":"dark";r.setAttribute("data-theme",next);try{localStorage.setItem("platform.theme",next);}catch(e){}});
})();

/* ---------- color themes (palettes) ---------- */
var THEMES=[
  {id:"default",name:"Blood & Chalk",sw:["#C8102E","#D4A63C","#0B0B0C"]},
  {id:"iron",name:"Iron",sw:["#FF4D2E","#AEB6BF","#0C0C0D"],vars:{"--bg":"#0C0C0D","--surface":"#161619","--surface-2":"#1F1F23","--text":"#ECECEC","--muted":"#8A8A90","--border":"#2C2C32","--red":"#FF4D2E","--red-dim":"#D93A1E","--gold":"#AEB6BF","--green":"#4E9F63","--accent-ink":"#fff"}},
  {id:"volt",name:"Volt",sw:["#CDFF00","#F2F4EC","#0B0C0A"],vars:{"--bg":"#0B0C0A","--surface":"#16170F","--surface-2":"#1F211A","--text":"#F2F4EC","--muted":"#8E9184","--border":"#2C2E26","--red":"#CDFF00","--red-dim":"#AEDA00","--gold":"#E9EDDF","--green":"#8FE04B","--accent-ink":"#0B0C0A"}},
  {id:"ember",name:"Ember",sw:["#FF7A18","#E0A64B","#120B08"],vars:{"--bg":"#120B08","--surface":"#1F1611","--surface-2":"#2A1D15","--text":"#F3EAE2","--muted":"#A08B7C","--border":"#3A2A1E","--red":"#FF7A18","--red-dim":"#DA6410","--gold":"#E0A64B","--green":"#4E9F63","--accent-ink":"#120B08"}},
  {id:"arctic",name:"Arctic",sw:["#22D3EE","#E2E8F0","#0A0F14"],vars:{"--bg":"#0A0F14","--surface":"#111A22","--surface-2":"#182530","--text":"#E7EEF4","--muted":"#7C8A99","--border":"#243543","--red":"#22D3EE","--red-dim":"#12AEC7","--gold":"#E2E8F0","--green":"#34D399","--accent-ink":"#0A0F14"}},
  {id:"stealth",name:"Stealth",sw:["#E5E5E5","#9AA0A6","#0A0A0B"],vars:{"--bg":"#0A0A0B","--surface":"#151517","--surface-2":"#1E1E21","--text":"#F0F0F0","--muted":"#8A8A90","--border":"#2A2A2E","--red":"#E5E5E5","--red-dim":"#C4C4C4","--gold":"#9AA0A6","--green":"#6E9E86","--accent-ink":"#0A0A0B"}}
];
var THEME_KEYS=["--bg","--surface","--surface-2","--text","--muted","--border","--red","--red-dim","--gold","--green","--accent-ink"];
function applyTheme(id){
  var r=document.documentElement, t=THEMES.filter(function(x){return x.id===id;})[0]||THEMES[0];
  THEME_KEYS.forEach(function(k){r.style.removeProperty(k);});
  if(t.vars){ Object.keys(t.vars).forEach(function(k){r.style.setProperty(k,t.vars[k]);}); }
  try{localStorage.setItem("platform.palette",id);}catch(e){}
}
(function(){var id="default";try{id=localStorage.getItem("platform.palette")||"default";}catch(e){}applyTheme(id);})();
function drawThemeSwatches(){
  var box=document.getElementById("themeSwatches"); if(!box) return;
  var cur="default"; try{cur=localStorage.getItem("platform.palette")||"default";}catch(e){}
  box.innerHTML=THEMES.map(function(t){
    return '<button class="swatch'+(t.id===cur?" on":"")+'" data-theme-id="'+t.id+'">'+
      '<span class="dots">'+t.sw.map(function(c){return '<i style="background:'+c+'"></i>';}).join("")+'</span>'+
      '<span class="nm">'+t.name+'</span></button>';
  }).join("");
  Array.prototype.forEach.call(box.querySelectorAll(".swatch"),function(b){
    b.addEventListener("click",function(){applyTheme(b.dataset.themeId);drawThemeSwatches();});
  });
}
drawThemeSwatches();

/* ---------- date navigation (calendar flow across all tabs) ---------- */
function setViewing(d){ viewing=new Date(d); viewing.setHours(0,0,0,0); drawDateBar(); renderAll(); }
function shiftDay(n){ var d=new Date(viewing); d.setDate(d.getDate()+n); setViewing(d); }
function drawDateBar(){
  var lbl=document.getElementById("dateLabel"), tb=document.getElementById("dateToday");
  if(!lbl) return;
  var isToday=iso(viewing)===iso(TODAY);
  var y=new Date(TODAY); y.setDate(y.getDate()-1);
  var tm=new Date(TODAY); tm.setDate(tm.getDate()+1);
  var txt = isToday ? "Today" : iso(viewing)===iso(y) ? "Yesterday" : iso(viewing)===iso(tm) ? "Tomorrow"
          : viewing.toLocaleDateString(undefined,{weekday:"short",month:"short",day:"numeric"});
  lbl.textContent="📅 "+txt;
  tb.classList.toggle("show",!isToday);
}
document.getElementById("datePrev").addEventListener("click",function(){shiftDay(-1);});
document.getElementById("dateNext").addEventListener("click",function(){shiftDay(1);});
document.getElementById("dateToday").addEventListener("click",function(){setViewing(new Date());});
document.getElementById("dateLabel").addEventListener("click",openCalendar);

/* ---------- month calendar ---------- */
var calMonth=null; // Date anchored to first of the shown month
function openCalendar(){ calMonth=new Date(viewing.getFullYear(),viewing.getMonth(),1); drawCalendar(); openModal("calModal"); }
function drawCalendar(){
  document.getElementById("calTitle").textContent=calMonth.toLocaleDateString(undefined,{month:"long",year:"numeric"});
  var first=new Date(calMonth), startDow=first.getDay();
  var daysIn=new Date(calMonth.getFullYear(),calMonth.getMonth()+1,0).getDate();
  var cells="";
  for(var i=0;i<startDow;i++) cells+='<div class="calcell empty"></div>';
  for(var day=1;day<=daysIn;day++){
    var d=new Date(calMonth.getFullYear(),calMonth.getMonth(),day), k=iso(d);
    var hasFood=db.food[k]&&db.food[k].length;
    var hasTrain=isDayDone(k,d.getDay());
    var cls="calcell"+(k===iso(TODAY)?" today":"")+(k===iso(viewing)?" sel":"");
    var dots=(hasFood?'<span class="dot food"></span>':"")+(hasTrain?'<span class="dot train"></span>':"");
    cells+='<button class="'+cls+'" data-d="'+k+'">'+day+(dots?'<span class="dots">'+dots+'</span>':"")+'</button>';
  }
  document.getElementById("calGrid").innerHTML=cells;
  Array.prototype.forEach.call(document.querySelectorAll("#calGrid .calcell[data-d]"),function(b){
    b.addEventListener("click",function(){ var p=b.dataset.d.split("-"); setViewing(new Date(+p[0],+p[1]-1,+p[2])); closeModal("calModal"); });
  });
}
document.getElementById("calPrev").addEventListener("click",function(){calMonth.setMonth(calMonth.getMonth()-1);drawCalendar();});
document.getElementById("calNext").addEventListener("click",function(){calMonth.setMonth(calMonth.getMonth()+1);drawCalendar();});
Array.prototype.forEach.call(document.querySelectorAll("#calModal [data-close]"),function(b){b.addEventListener("click",function(){closeModal("calModal");});});
document.getElementById("calModal").addEventListener("click",function(e){if(e.target===this)closeModal("calModal");});

/* ---------- render ---------- */
/* ---------- editable targets ---------- */
function drawTargets(){
  var el=document.getElementById("tgtPanel"); if(!el) return;
  var tr=targets("2026-01-06"); // a Tuesday = training day
  var rt=DEFAULT_TARGETS.rest; var ct=db.settings.targets; var rest=(ct&&ct.rest)?ct.rest:rt;
  function block(title,t){
    return '<div style="margin-bottom:6px"><div class="eyebrow" style="margin-bottom:6px">'+title+'</div>'+
      '<div class="macros" style="display:grid;grid-template-columns:repeat(5,1fr);gap:6px;text-align:center">'+
      '<div class="ring"><div class="rv num">'+t.cal+'</div><div class="rk">kcal</div></div>'+
      '<div class="ring"><div class="rv num">'+t.p+'</div><div class="rk">protein</div></div>'+
      '<div class="ring"><div class="rv num">'+t.c+'</div><div class="rk">carbs</div></div>'+
      '<div class="ring"><div class="rv num">'+t.f+'</div><div class="rk">fat</div></div>'+
      '<div class="ring"><div class="rv num">'+t.fib+'</div><div class="rk">fiber</div></div>'+
      '</div></div>';
  }
  el.innerHTML=block("Training day",tr)+block("Rest day",rest);
}
function openTargets(){
  var ct=db.settings.targets||DEFAULT_TARGETS;
  var tr=ct.train||DEFAULT_TARGETS.train, rt=ct.rest||DEFAULT_TARGETS.rest;
  function row(day,t){
    return '<div class="eyebrow" style="margin:8px 0 6px">'+day+'</div>'+
      '<div style="display:grid;grid-template-columns:repeat(5,1fr);gap:6px">'+
      ['cal','p','c','f','fib'].map(function(kk){return '<input type="number" data-d="'+day.toLowerCase().slice(0,4)+'" data-k="'+kk+'" value="'+t[kk]+'" aria-label="'+day+' '+kk+'">';}).join("")+'</div>'+
      '<div style="display:grid;grid-template-columns:repeat(5,1fr);gap:6px;font-size:9px;color:var(--muted);text-transform:uppercase;letter-spacing:.08em;text-align:center;margin-top:3px"><span>kcal</span><span>protein</span><span>carbs</span><span>fat</span><span>fiber</span></div>';
  }
  document.getElementById("tgtForm").innerHTML=row("Train",tr)+row("Rest",rt);
  openModal("tgtModal");
}
document.getElementById("editTgt").addEventListener("click",openTargets);
document.getElementById("tgtSave").addEventListener("click",function(){
  var t={train:{},rest:{}};
  Array.prototype.forEach.call(document.querySelectorAll("#tgtForm input"),function(inp){
    var d=inp.dataset.d==="trai"?"train":"rest"; t[d][inp.dataset.k]=parseFloat(inp.value)||0;
  });
  db.settings.targets=t; save(); drawTargets(); drawFood(); closeModal("tgtModal"); toast("Targets saved");
});
document.getElementById("tgtReset").addEventListener("click",function(){
  db.settings.targets=null; save(); drawTargets(); drawFood(); closeModal("tgtModal"); toast("Reset to defaults");
});

/* ---------- recipe box ---------- */
function drawRecipes(){
  var box=document.getElementById("recipeList"),empty=document.getElementById("recipeEmpty");
  if(!box)return;
  empty.style.display=db.recipes.length?"none":"block";
  box.innerHTML=db.recipes.map(function(r,i){
    var p=r.per||{};
    return '<div class="mealrow"><div class="mn">'+esc(r.name)+'<small>per serving · '+Math.round(p.cal||0)+' kcal · '+Math.round(p.protein||0)+'g P · '+Math.round(p.carbs||0)+'C '+Math.round(p.fat||0)+'F</small></div>'+
      '<button class="logmeal" data-lr="'+i+'">Log</button><button class="delmeal" data-dr="'+i+'" aria-label="Delete recipe">×</button></div>';
  }).join("");
  Array.prototype.forEach.call(box.querySelectorAll(".logmeal"),function(b){b.addEventListener("click",function(){logRecipe(+b.dataset.lr);});});
  Array.prototype.forEach.call(box.querySelectorAll(".delmeal"),function(b){b.addEventListener("click",function(){var i=+b.dataset.dr;Sync.forget(db,"recipes",db.recipes,i);db.recipes.splice(i,1);save();drawRecipes();toast("Recipe deleted");});});
}
function logRecipe(i){
  var r=db.recipes[i]; if(!r)return; var p=r.per||{};
  addFood({name:r.name+" (1 serving)",amt:"",cal:p.cal||0,protein:p.protein||0,carbs:p.carbs||0,fat:p.fat||0,fiber:p.fiber||0,src:"recipe",ts:Date.now()});
}
var rcCalcResult=null;
function openNewRecipe(){
  document.getElementById("rcName").value="";document.getElementById("rcServ").value="1";
  document.getElementById("rcText").value="";document.getElementById("rcPrev").textContent="—";
  document.getElementById("rcSave").style.display="none"; rcCalcResult=null;
  openModal("recipeModal");
}
document.getElementById("newRecipe").addEventListener("click",openNewRecipe);
document.getElementById("rcCalc").addEventListener("click",function(){
  var text=document.getElementById("rcText").value.trim(); var prev=document.getElementById("rcPrev");
  if(!text){prev.textContent="Add some ingredients first.";return;}
  if(!cfg.url||!cfg.tok){prev.textContent="Connect cloud sync first (⤢).";return;}
  prev.textContent="Calculating…";
  fetch(cfg.url.replace(/\/$/,"")+"/ai/parse",{method:"POST",headers:{"Authorization":"Bearer "+cfg.tok,"Content-Type":"application/json"},body:JSON.stringify({text:text})})
   .then(function(r){return r.ok?r.json():null;})
   .then(function(j){
     var items=(j&&j.items)||[]; if(!items.length){prev.textContent="Couldn't read the ingredients. Try rephrasing.";return;}
     var tot=items.reduce(function(a,x){a.cal+=+x.cal||0;a.p+=+x.protein||0;a.c+=+x.carbs||0;a.f+=+x.fat||0;a.fib+=+x.fiber||0;return a;},{cal:0,p:0,c:0,f:0,fib:0});
     var serv=Math.max(1,parseInt(document.getElementById("rcServ").value,10)||1);
     var per={cal:tot.cal/serv,protein:tot.p/serv,carbs:tot.c/serv,fat:tot.f/serv,fiber:tot.fib/serv};
     rcCalcResult=per;
     prev.innerHTML='<b>Per serving ('+serv+'):</b> '+Math.round(per.cal)+' kcal · '+Math.round(per.protein)+'g protein · '+Math.round(per.carbs)+'C · '+Math.round(per.fat)+'F · '+Math.round(per.fiber)+' fib';
     document.getElementById("rcSave").style.display="block";
   })
   .catch(function(){prev.textContent="Lookup failed. Try again.";});
});
document.getElementById("rcSave").addEventListener("click",function(){
  var name=document.getElementById("rcName").value.trim(); if(!name){toast("Name the recipe");return;}
  if(!rcCalcResult){toast("Calculate macros first");return;}
  db.recipes.push({name:name.slice(0,50),per:rcCalcResult,ts:Sync.stamp(db)}); save(); drawRecipes(); closeModal("recipeModal"); toast("Recipe saved");
});

/* ---------- weekly digest ---------- */
function weekStats(){
  var days=[]; for(var i=0;i<7;i++){var d=new Date(TODAY);d.setDate(d.getDate()-i);days.push(iso(d));}
  var logged=0,cal=0,p=0,c=0,f=0,fib=0,workouts=0;
  days.forEach(function(k){
    var arr=db.food[k]||[];
    if(arr.length){logged++; arr.forEach(function(x){cal+=x.cal||0;p+=x.protein||0;c+=x.carbs||0;f+=x.fat||0;fib+=x.fiber||0;});}
    var dow=new Date(k+"T12:00:00").getDay(); if(isDayDone(k,dow))workouts++;
  });
  var w=weighIns();
  var wk=w.filter(function(x){return days.indexOf(x.d)>=0;});
  var wChange=wk.length>=2?(wk[wk.length-1].v-wk[0].v):null;
  var n=logged||1;
  return {daysLogged:logged, avgCal:Math.round(cal/n), avgProtein:Math.round(p/n), avgCarbs:Math.round(c/n), avgFat:Math.round(f/n), avgFiber:Math.round(fib/n),
    workoutsDone:workouts, weightChangeLb:wChange!=null?Math.round(wChange*10)/10:null, latestWeight:w.length?w[w.length-1].v:null, goal:"247 -> 195 cut"};
}
document.getElementById("digestBtn").addEventListener("click",function(){
  var body=document.getElementById("digestBody"); openModal("digestModal");
  if(!cfg.url||!cfg.tok){body.textContent="Connect cloud sync first (⤢) to generate the digest.";return;}
  var s=weekStats();
  body.innerHTML='<div style="color:var(--muted)">Crunching your week…</div>';
  fetch(cfg.url.replace(/\/$/,"")+"/ai/digest",{method:"POST",headers:{"Authorization":"Bearer "+cfg.tok,"Content-Type":"application/json"},body:JSON.stringify(s)})
   .then(function(r){return r.ok?r.json():null;})
   .then(function(j){
     var stat='<div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-bottom:12px">'+
       '<div class="ring"><div class="rv num">'+s.avgCal+'</div><div class="rk">avg kcal</div></div>'+
       '<div class="ring"><div class="rv num">'+s.avgProtein+'</div><div class="rk">avg protein</div></div>'+
       '<div class="ring"><div class="rv num">'+s.daysLogged+'/7</div><div class="rk">days logged</div></div>'+
       '<div class="ring"><div class="rv num">'+(s.weightChangeLb!=null?(s.weightChangeLb>0?"+":"")+s.weightChangeLb:"—")+'</div><div class="rk">lb change</div></div>'+
       '</div>';
     body.innerHTML=stat+'<div style="white-space:pre-wrap">'+esc(mdlite((j&&j.text)||"Couldn't generate a recap."))+'</div>';
   })
   .catch(function(){body.textContent="Couldn't reach the coach. Try again.";});
});

/* The Platform · Run Coach v2
   Runna-style: onboarding -> fitness (VDOT from a real result) -> generated plan with structured workouts + exact paces.
   Paces re-derive from the latest race result, so every race recalibrates the plan.
   Loaded before app.js; everything here reads db / STRAVA / racesAll at call time. */

/* ---------- pace engine (Daniels VDOT) ---------- */
function vdotFrom(meters,sec){ var t=sec/60, v=meters/t;
  var vo2=-4.6+0.182258*v+0.000104*v*v;
  var pct=0.8+0.1894393*Math.exp(-0.012778*t)+0.2989558*Math.exp(-0.1932605*t);
  return vo2/pct; }
function velAt(vdot,frac){ var c=-4.6-vdot*frac; return (-0.182258+Math.sqrt(0.182258*0.182258-4*0.000104*c))/(2*0.000104); } // m/min
function spm(v){ return 1609.34/v*60; } // sec per mile
function predictSec(vdot,meters){ var lo=meters/500*60, hi=meters/40*60;
  for(var i=0;i<60;i++){ var mid=(lo+hi)/2; if(vdotFrom(meters,mid)>vdot) lo=mid; else hi=mid; } return (lo+hi)/2; }
var DIST_M={"5K":5000,"10K":10000,"10 mi":16093.4,"Half":21097.5,"Marathon":42195,"1 mi":1609.34};
/* race distance in miles from a free-text dist ("26.2 mi", "Marathon", "Half", "5K") */
function distMi(d){ d=String(d||""); if(/half/i.test(d)) return 13.1; if(/marathon/i.test(d)) return 26.2;
  var m=d.match(/([\d.]+)\s*(mi|k)/i); if(!m) return 3.1; return m[2].toLowerCase()==="k"?Math.round(+m[1]*0.621*10)/10:+m[1]; }
function goalRaceObj(){ var p=db.runProfile||{}, all=racesAll(); return all.filter(function(r){ return p.goalRace&&r.name===p.goalRace; })[0]||all.filter(function(r){ return r.goal&&!r.done; })[0]||null; }
function goalMi(){ var g=goalRaceObj(); return g?distMi(g.dist):13.1; }
function goalLabel(mi){ mi=mi||goalMi(); return mi>=26?"Marathon":mi>=13?"Half":mi>=9.9&&mi<=10.1?"10 mi":mi>=6?"10K":"5K"; }
function hms(sec){ sec=Math.round(sec); var h=Math.floor(sec/3600), m=Math.floor(sec%3600/60), s=sec%60;
  return (h?h+":"+String(m).padStart(2,"0"):m)+":"+String(s).padStart(2,"0"); }
function parseHms(s){ var p=String(s||"").trim().split(":").map(Number); if(p.some(isNaN)||!p.length)return null;
  return p.length===3?p[0]*3600+p[1]*60+p[2]:p.length===2?p[0]*60+p[1]:null; }
function mmss(sec){ return Math.floor(sec/60)+":"+String(Math.round(sec%60)).padStart(2,"0"); }

/* fitness = most recent race-day run since the reference, else the onboarding reference */
function runFitness(){
  var prof=db.runProfile; if(!prof||!prof.ref) return null;
  var best={vdot:vdotFrom(prof.ref.m,prof.ref.sec),label:prof.ref.label,date:prof.ref.date||prof.created};
  var raceDays={}; racesAll().forEach(function(r){ raceDays[r.d]=r; });
  (STRAVA.acts||[]).filter(isRunAct).forEach(function(a){
    var r=raceDays[a.date]; if(!r||a.date<=(best.date||"")||a.mi<2.9) return;
    var v=vdotFrom(a.mi*1609.34,a.min*60);
    best={vdot:v,label:(r.name||"Race")+" · "+a.mi.toFixed(2)+" mi in "+hms(a.min*60),date:a.date,fromRace:true};
  });
  return best;
}
// pace zones as [fast,slow] sec/mi
function paceZones(vdot){
  if(!vdot) return null;
  var hm=predictSec(vdot,21097.5)/13.1094;
  return {
    E:[spm(velAt(vdot,0.74)),spm(velAt(vdot,0.62))],
    L:[spm(velAt(vdot,0.70)),spm(velAt(vdot,0.60))],
    HM:[hm-5,hm+5],
    T:[spm(velAt(vdot,0.88))-5,spm(velAt(vdot,0.88))+5],
    I:[spm(velAt(vdot,0.975))-5,spm(velAt(vdot,0.975))+5],
    R:[spm(velAt(vdot,1.05))-5,spm(velAt(vdot,1.05))+5]
  };
}
var ZONE_NAME={E:"Easy",L:"Long-run easy",HM:"Half pace",T:"Threshold",I:"Interval",R:"Repetition",G:"Goal race pace"};
function curZones(){ var f=runFitness(); var z=f?paceZones(f.vdot):null;
  if(z&&db.runProfile&&db.runProfile.goalSec){ var g=db.runProfile.goalSec/goalMi(); z.G=[g-4,g+4]; }
  return z; }
function zoneTxt(code,z){ z=z||curZones(); if(!z||!z[code]) return ""; return mmss(z[code][0])+"–"+mmss(z[code][1])+"/mi"; }

/* ---------- workout library ----------
   steps: {k:"wu"|"cd"|"easy", mi, z} | {k:"rep", n, dist (m) or min, z, rest} | {k:"strides", n} */
function wkSteps(kind,lvl){
  lvl=Math.max(0,Math.min(3,lvl|0));
  var W={
    cruise:  {name:"Cruise intervals", type:"tempo", steps:[{k:"wu",mi:1,z:"E"},{k:"rep",n:[3,3,4,4][lvl],min:[6,8,8,10][lvl],z:"T",rest:"1 min jog"},{k:"cd",mi:1,z:"E"}]},
    tempo:   {name:"Tempo run", type:"tempo", steps:[{k:"wu",mi:1,z:"E"},{k:"rep",n:1,min:[15,20,22,25][lvl],z:"T"},{k:"cd",mi:1,z:"E"}]},
    k800:    {name:"800s", type:"interval", steps:[{k:"wu",mi:1,z:"E"},{k:"rep",n:[4,5,6,6][lvl],dist:800,z:"I",rest:"2 min jog"},{k:"cd",mi:1,z:"E"}]},
    k1000:   {name:"1K repeats", type:"interval", steps:[{k:"wu",mi:1,z:"E"},{k:"rep",n:[3,4,5,5][lvl],dist:1000,z:"I",rest:"2:30 jog"},{k:"cd",mi:1,z:"E"}]},
    hmpace:  {name:"Goal-pace miles", type:"tempo", steps:[{k:"wu",mi:1,z:"E"},{k:"rep",n:[2,2,3,2][lvl],dist:[1609,2414,2414,4828][lvl],z:"G",rest:"3 min jog"},{k:"cd",mi:1,z:"E"}]},
    sharpen: {name:"Sharpener", type:"interval", steps:[{k:"wu",mi:1,z:"E"},{k:"rep",n:4,min:2,z:"T",rest:"2 min jog"},{k:"strides",n:4},{k:"cd",mi:0.5,z:"E"}]},
    strides: {name:"Easy + strides", type:"easy", steps:[{k:"easy",mi:0,z:"E"},{k:"strides",n:6}]}
  };
  return W[kind];
}
function stepMiles(s,z){
  if(s.k==="wu"||s.k==="cd"||s.k==="easy") return s.mi;
  if(s.k==="strides") return 0.3;
  if(s.k==="rep"){ var work=s.dist?s.n*s.dist/1609.34:s.n*s.min*60/((z&&z[s.z])?(z[s.z][0]+z[s.z][1])/2:600); var rest=(s.n-1)*0.2; return work+rest; }
  return 0;
}
function stepTxt(s,z){
  if(s.k==="wu") return "Warm up "+s.mi+" mi easy ("+zoneTxt("E",z)+")";
  if(s.k==="cd") return "Cool down "+s.mi+" mi easy";
  if(s.k==="easy") return (s.mi?s.mi+" mi ":"")+"easy ("+zoneTxt("E",z)+")";
  if(s.k==="strides") return s.n+" × 20s strides, quick and relaxed, walk back";
  if(s.k==="rep"){ var len=s.dist?(s.dist%1609===0||s.dist===1609?(s.dist/1609.34).toFixed(0)+" mi":s.dist===2414?"1.5 mi":s.dist===4828?"3 mi":s.dist+"m"):s.min+" min";
    return (s.n>1?s.n+" × ":"")+len+" @ "+ZONE_NAME[s.z]+" "+zoneTxt(s.z,z)+(s.rest&&s.n>1?" · "+s.rest+" between":""); }
  return "";
}
// how to punch it into the Ultra: Workout app > Outdoor Run > ··· > Create Workout > Custom
function watchTxt(p,z){
  if(!p.steps||!p.steps.length) {
    if(p.type==="race") return "Outdoor Run → set a Pacer for "+(p.mi>=13?"13.1 mi":p.mi+" mi")+(db.runProfile&&db.runProfile.goalSec&&p.mi>=13?" at "+hms(db.runProfile.goalSec):"")+". Turn on Track Detection only at a track.";
    if(p.type==="easy"||p.type==="long"||p.type==="shake") return "Outdoor Run → Custom → Work "+p.mi+" mi, Pace alert "+zoneTxt(p.type==="long"?"L":"E",z).replace("/mi","")+" (range). Also add a Heart Rate Zone 2 alert if you'd rather run by feel.";
    return "";
  }
  var out=[]; p.steps.forEach(function(s){
    if(s.k==="wu") out.push("Warmup: "+s.mi+" mi");
    else if(s.k==="cd") out.push("Cooldown: "+s.mi+" mi");
    else if(s.k==="rep") out.push("Work: "+(s.dist?(s.dist/1609.34>=1?(s.dist/1609.34).toFixed(1)+" mi":s.dist+" m"):s.min+" min")+", pace alert "+zoneTxt(s.z,z).replace("/mi","")+(s.n>1?" · Recovery: "+(s.rest||"2 min")+" · Repeat ×"+s.n:""));
    else if(s.k==="strides") out.push("Work: 20 s fast + Recovery 60 s · Repeat ×"+s.n);
    else if(s.k==="easy") out.push("Work: "+(s.mi||"most of the run")+" mi easy");
  });
  return "Outdoor Run → ··· → Create Workout → Custom. "+out.join(" → ");
}

/* ---------- plan generator ---------- */
function addDays(k,n){ var d=new Date(k+"T12:00:00"); d.setDate(d.getDate()+n); return iso(d); }
function gapDays(a,b){ return Math.round((new Date(b+"T12:00:00")-new Date(a+"T12:00:00"))/86400000); } // DST-safe
function dowOf(k){ return new Date(k+"T12:00:00").getDay(); }
function r05(x){ return Math.max(2,Math.round(x*2)/2); }
function genRunPlan(prof){
  var today=iso(TODAY), goal=racesAll().filter(function(r){ return r.name===prof.goalRace; })[0]||racesAll().filter(function(r){ return r.goal; })[0];
  if(!goal) return [];
  var races={}; racesAll().forEach(function(r){ if(!r.done&&r.d>=today&&r.d<=goal.d) races[r.d]=r; });
  var raceMi=function(r){ return distMi(r.dist); };
  var gMi=raceMi(goal), isM=gMi>=20;
  var days=(prof.days||[2,4,6,0]).slice(), longDow=prof.longDay!=null?prof.longDay:6, qDow=prof.qualityDay!=null?prof.qualityDay:4;
  if(qDow===longDow){ qDow=days.filter(function(d){ return d!==longDow; })[0]; if(qDow==null) qDow=-1; }
  var ramp=prof.push?1.12:1.08, peakLong=prof.peakLong||(isM?20:gMi>=13?12:Math.max(6,Math.round(gMi*1.2)));
  var ws=iso(weekStartMon(TODAY)), nWeeks=Math.ceil((daysUntil(goal.d)+((TODAY.getDay()+6)%7)+1)/7);
  var vol=Math.max(8,prof.weeklyMi||12), longMi=Math.max(4,prof.longMi||5);
  var plan=[], qCycle=["cruise","k800","tempo","k1000","hmpace"], qi=0;
  for(var w=0; w<nWeeks; w++){
    var wStart=addDays(ws,w*7), wEnd=addDays(wStart,6), toGoal=nWeeks-1-w;
    var cut=(w>0&&w%4===3&&toGoal>4);
    var tapW=isM?2:1; // marathon tapers 2 weeks
    var phase=toGoal===0?"Race week":toGoal<=tapW?"Taper":toGoal<=tapW+2?"Peak":null;
    var target=toGoal===0?vol*0.45:toGoal<=tapW?vol*(toGoal===1?0.6:0.8):cut?vol*0.8:vol;
    var lng=toGoal===0?0:isM?(toGoal===1?Math.round(peakLong*0.6):toGoal===2?Math.round(peakLong*0.8):cut?Math.max(6,Math.round(longMi*0.7)):longMi)
                     :(toGoal===1?Math.min(7,longMi):cut?Math.max(4,longMi-2):longMi);
    if(isM&&lng) target=Math.max(target,lng*1.8); // long run ≈ 55% of the week, not 90%
    var lvl=Math.min(3,Math.floor(w/2));
    var wkRaces=Object.keys(races).filter(function(k){ return k>=wStart&&k<=wEnd; });
    var raceTotal=0; wkRaces.forEach(function(k){ raceTotal+=raceMi(races[k]); });
    var bigRace=wkRaces.some(function(k){ return raceMi(races[k])>=9; });
    if(!phase) phase=wkRaces.length?"Tune-up races":w<2?"Base":"Build";
    var slots=[];
    for(var i=0;i<7;i++){ var k=addDays(wStart,i); if(k<today||k>goal.d) continue; var dw=dowOf(k);
      if(races[k]){ slots.push({d:k,type:"race",mi:raceMi(races[k]),note:races[k].name,phase:phase}); continue; }
      if(days.indexOf(dw)<0) continue;
      slots.push({d:k,dow:dw,phase:phase}); }
    // role assignment around races
    slots.forEach(function(s){ if(s.type) return;
      var rks=Object.keys(races);
      var before=rks.some(function(rk){ return gapDays(s.d,rk)===1; });
      var after=rks.some(function(rk){ return gapDays(rk,s.d)===1; });
      var near=rks.some(function(rk){ var g=gapDays(s.d,rk); return g>=2&&g<=3; });
      if(before){ s.type="shake"; s.mi=2; s.note="shakeout, race tomorrow"; s.steps=[{k:"easy",mi:1.7,z:"E"},{k:"strides",n:4}]; }
      else if(after){ s.type="easy"; s.mi=bigRace?2.5:3; s.note="recovery jog, very easy"; }
      else if(s.dow===longDow&&!bigRace&&lng){ s.type="long"; s.mi=lng; var gpm=(toGoal<=tapW+2&&toGoal>=2&&lng>=9)?(isM?Math.min(8,Math.round(lng*0.4)):2):0;
        if(isM&&lng>=18&&!gpm) s.note="easy, practice race-day fueling (gel every 45 min)";
        else s.note=gpm?"last "+gpm+" mi at goal "+goalLabel(gMi).toLowerCase()+" pace":(isM&&lng>=12?"easy, fuel every 45 min":"");
        if(gpm) s.steps=[{k:"easy",mi:lng-gpm,z:"L"},{k:"rep",n:1,dist:Math.round(gpm*1609.34),z:"G"}]; }
      else if(s.dow===qDow&&!near&&toGoal>0){ var kind=toGoal===1?"sharpen":qCycle[qi++%qCycle.length]; var wk=wkSteps(kind,lvl); s.type=wk.type; s.note=wk.name; s.steps=wk.steps; }
      else if(s.dow===qDow&&near){ var st=wkSteps("strides",0); s.type="easy"; s.note="easy + strides, race this week"; s.steps=st.steps; }
      else { s.type="easy"; }
    });
    // fill easy mileage to hit the weekly target
    var fixed=raceTotal, easySlots=[]; var z=curZones();
    slots.forEach(function(s){ if(s.type==="race") return;
      if(s.steps&&s.type!=="easy"&&s.type!=="shake"){ s.mi=Math.round(s.steps.reduce(function(a,x){ return a+stepMiles(x,z); },0)*2)/2; }
      if(s.mi) fixed+=s.mi; else easySlots.push(s); });
    var each=easySlots.length?(target-fixed)/easySlots.length:0;
    easySlots.forEach(function(s){ s.mi=r05(Math.min(Math.max(each,3),Math.max(3,lng*0.6))); if(s.steps){ s.steps=[{k:"easy",mi:s.mi-0.3,z:"E"},{k:"strides",n:6}]; } });
    slots.forEach(function(s){ delete s.dow; plan.push(s); });
    wkRaces.forEach(function(k){ var m=raceMi(races[k]); if(m>=9) longMi=Math.max(longMi,m-1); });
    if(!cut&&toGoal>tapW){ vol=vol*ramp; longMi=Math.min(peakLong,longMi+(isM?2:(prof.push?1.5:1))); }
    else if(cut){ /* hold after cutback */ }
  }
  return plan;
}

/* rebuild = regenerate from the profile, keep edits to past days only */
function rebuildRunPlan(silent){
  if(!db.runProfile) return;
  db.genPlan=genRunPlan(db.runProfile);
  var today=iso(TODAY); Object.keys(db.runPlan||{}).forEach(function(d){ if(d>=today) db.runPlan[d]=null; });
  db.runProfile.builtAt=Date.now();
  indexRunPlan(); save(); drawRun(); if(typeof drawRail==="function")drawRail(); if(typeof drawTrainCard==="function")drawTrainCard(); drawHome();
  if(!silent) toast("Plan built · "+db.genPlan.length+" runs");
}

/* ---------- Strava helpers for onboarding defaults ---------- */
function stravaDefaults(){
  var acts=(STRAVA.acts||[]).filter(isRunAct), since=iso(new Date(TODAY.getTime()-28*86400000));
  var recent=acts.filter(function(a){ return a.date>=since; });
  var wk=Math.round(recent.reduce(function(s,a){ return s+a.mi; },0)/4*2)/2;
  var lng=Math.round(Math.max.apply(null,[4].concat(acts.filter(function(a){ return a.date>=iso(new Date(TODAY.getTime()-42*86400000)); }).map(function(a){ return a.mi; })))*2)/2;
  var best=null; acts.filter(function(a){ return a.mi>=2.5&&a.date>=iso(new Date(TODAY.getTime()-75*86400000)); }).forEach(function(a){
    var v=vdotFrom(a.mi*1609.34,a.min*60); if(!best||v>best.v) best={v:v,a:a}; });
  return {weeklyMi:Math.max(6,wk),longMi:lng,best:best};
}

/* ---------- onboarding wizard ---------- */
var OB=null;
function openRunOnboarding(){
  var p=db.runProfile||{}, sd=stravaDefaults(), goal=racesAll().filter(function(r){ return r.goal; })[0];
  OB={step:0,
    goalRace:p.goalRace||(goal&&goal.name),
    goalMode:p.goalSec?"time":"best", goalTime:p.goalSec?hms(p.goalSec):"2:15:00",
    refMode:p.ref&&p.ref.manual?"manual":(sd.best?"strava":"manual"),
    refDist:(p.ref&&p.ref.dist)||"5K", refTime:(p.ref&&p.ref.manual)?hms(p.ref.sec):"30:00",
    days:(p.days||[2,4,6,0]).slice(), longDay:p.longDay!=null?p.longDay:6, qualityDay:p.qualityDay!=null?p.qualityDay:4,
    weeklyMi:p.weeklyMi||sd.weeklyMi, longMi:p.longMi||sd.longMi, push:!!p.push, sd:sd};
  document.getElementById("fmTitle").textContent="Build your plan";
  openModal("foodModal"); obRender();
}
var DOW_N=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
function obRef(){
  if(OB.refMode==="strava"&&OB.sd.best){ var a=OB.sd.best.a; return {m:a.mi*1609.34,sec:a.min*60,label:a.mi.toFixed(2)+" mi in "+hms(a.min*60)+" ("+niceDate(a.date)+")",date:a.date}; }
  var s=parseHms(OB.refTime); if(!s) return null;
  return {m:DIST_M[OB.refDist],sec:s,label:OB.refDist+" in "+hms(s),dist:OB.refDist,manual:true,date:iso(TODAY)};
}
function obRender(){
  var b=document.getElementById("fmBody"), S=OB.step, total=6, h="";
  var dots='<div class="obprog"><div class="obprog-l"><span>Step '+(S+1)+' of '+total+'</span></div><div class="obbar"><i style="transform:scaleX('+((S+1)/total)+')"></i></div></div>';
  var races=racesAll().filter(function(r){ return !r.done&&r.d>=iso(TODAY); });
  if(S===0){
    h='<div class="obq">What are you training for?</div><div class="obsub">Your other races get raced hard and built into the plan.</div>'+
      races.map(function(r){ return '<button class="obopt'+(OB.goalRace===r.name?" on":"")+'" data-goal="'+esc(r.name)+'"><b>'+esc(r.name)+'</b><small>'+niceDate(r.d)+' · '+esc(r.dist||"")+'</small></button>'; }).join("");
  } else if(S===1){
    h='<div class="obq">What\'s the goal?</div>'+
      '<button class="obopt'+(OB.goalMode==="best"?" on":"")+'" data-gm="best"><b>My absolute best</b><small>Paces come from your fitness. The plan pushes you.</small></button>'+
      '<button class="obopt'+(OB.goalMode==="time"?" on":"")+'" data-gm="time"><b>A target time</b><small>Race-pace workouts are set to this time.</small></button>'+
      (OB.goalMode==="time"?'<input id="obGT" class="obin" inputmode="numeric" value="'+esc(OB.goalTime)+'" placeholder="2:15:00">':'');
  } else if(S===2){
    h='<div class="obq">Where\'s your fitness right now?</div><div class="obsub">Every pace in the plan comes from this. Each race you run updates it automatically.</div>'+
      (OB.sd.best?'<button class="obopt'+(OB.refMode==="strava"?" on":"")+'" data-rm="strava"><b>Use my best recent Strava run</b><small>'+OB.sd.best.a.mi.toFixed(2)+' mi in '+hms(OB.sd.best.a.min*60)+' · '+niceDate(OB.sd.best.a.date)+'</small></button>':'')+
      '<button class="obopt'+(OB.refMode==="manual"?" on":"")+'" data-rm="manual"><b>Enter a recent race or time trial</b><small>Last 6 weeks, run hard</small></button>'+
      (OB.refMode==="manual"?'<div class="amtrow" style="margin-top:10px"><select id="obRD" style="flex:1">'+Object.keys(DIST_M).map(function(d){ return '<option'+(OB.refDist===d?" selected":"")+'>'+d+'</option>'; }).join("")+'</select><input id="obRT" class="obin" style="flex:1;margin:0" value="'+esc(OB.refTime)+'" placeholder="mm:ss"></div>':'');
    var r=obRef(); if(r){ var v=vdotFrom(r.m,r.sec); h+='<div class="obpred">Predicts: 5K <b>'+hms(predictSec(v,5000))+'</b> · 10 mi <b>'+hms(predictSec(v,16093.4))+'</b> · Half <b>'+hms(predictSec(v,21097.5))+'</b> · Marathon <b>'+hms(predictSec(v,42195))+'</b></div>'; }
  } else if(S===3){
    h='<div class="obq">Which days can you run?</div><div class="obsub">Pick 4. Monday is leg day, so it\'s off by default.</div><div class="obdays">'+
      [1,2,3,4,5,6,0].map(function(d){ return '<button class="obday'+(OB.days.indexOf(d)>=0?" on":"")+'" data-day="'+d+'">'+DOW_N[d]+(d===1?'<small>legs</small>':d===3?'<small>soccer</small>':'')+'</button>'; }).join("")+'</div>'+
      '<div class="amtrow" style="margin-top:14px"><label style="flex:1"><span class="eyebrow">Long run</span><select id="obLD" style="width:100%">'+OB.days.map(function(d){ return '<option value="'+d+'"'+(OB.longDay===d?" selected":"")+'>'+DOW_N[d]+'</option>'; }).join("")+'</select></label>'+
      '<label style="flex:1"><span class="eyebrow">Workout day</span><select id="obQD" style="width:100%">'+OB.days.map(function(d){ return '<option value="'+d+'"'+(OB.qualityDay===d?" selected":"")+'>'+DOW_N[d]+'</option>'; }).join("")+'</select></label></div>';
  } else if(S===4){
    h='<div class="obq">How much are you running now?</div><div class="obsub">Pulled from your last 4 weeks on Strava. Adjust if it looks off.</div>'+
      '<label class="eyebrow">Miles per week: <b id="obWMv">'+OB.weeklyMi+'</b></label><input id="obWM" type="range" min="5" max="40" step="0.5" value="'+OB.weeklyMi+'" style="width:100%;margin:6px 0 14px">'+
      '<label class="eyebrow">Longest recent run: <b id="obLMv">'+OB.longMi+'</b> mi</label><input id="obLM" type="range" min="2" max="14" step="0.5" value="'+OB.longMi+'" style="width:100%;margin:6px 0 14px">'+
      '<div class="obq" style="font-size:15px;margin-top:6px">How hard should it build?</div>'+
      '<button class="obopt'+(!OB.push?" on":"")+'" data-push="0"><b>Steady</b><small>About 8% more each week, a cutback every 4th.</small></button>'+
      '<button class="obopt'+(OB.push?" on":"")+'" data-push="1"><b>Push it</b><small>About 12% more each week. More gains, more risk.</small></button>';
  } else {
    var ref=obRef(), v2=ref?vdotFrom(ref.m,ref.sec):null, z=paceZones(v2), gs=OB.goalMode==="time"?parseHms(OB.goalTime):null;
    var obMi=(function(){ var r=racesAll().filter(function(x){ return x.name===OB.goalRace; })[0]; return r?distMi(r.dist):13.1; })(), obL=goalLabel(obMi);
    if(z&&gs){ var g=gs/obMi; z.G=[g-4,g+4]; }
    h='<div class="obq">Your paces</div><div class="obsub">From '+esc(ref?ref.label:"—")+'. Race results update these automatically.</div><div class="obpaces">'+
      ["E","L","T","I"].concat(gs?["G"]:["HM"]).map(function(c){ return '<div><span>'+ZONE_NAME[c]+'</span><b class="num">'+zoneTxt(c,z)+'</b></div>'; }).join("")+'</div>'+
      '<div class="obpred">'+obL+' prediction today: <b>'+(v2?hms(predictSec(v2,obMi*1609.34)):"—")+'</b>'+(gs?' · goal <b>'+hms(gs)+'</b>':'')+'</div>'+
      '<div class="obsub" style="margin-top:10px">'+OB.days.length+' runs a week: '+OB.days.slice().sort(function(a,b){ return ((a+6)%7)-((b+6)%7); }).map(function(d){ return DOW_N[d]+(d===OB.longDay?" (long)":d===OB.qualityDay?" (workout)":""); }).join(", ")+'.</div>';
  }
  var nav='<div class="amtrow" style="margin-top:16px">'+(S>0?'<button class="btn ghost" id="obBack" style="flex:1">Back</button>':'')+'<button class="btn" id="obNext" style="flex:2">'+(S===total-1?(db.runProfile?"Rebuild my plan":"Build my plan"):"Next")+'</button></div>';
  var dir=OB._last==null||S===OB._last?"":(S>OB._last?"fwd":"back"); OB._last=S;
  var paint=function(){ b.innerHTML=dots+'<div class="obstep'+(dir?" in-"+dir:"")+'">'+h+'</div>'+nav; };
  if(dir&&document.startViewTransition&&!matchMedia("(prefers-reduced-motion: reduce)").matches){ document.documentElement.dataset.obdir=dir; document.startViewTransition(paint); } else paint();
  function on(sel,fn){ Array.prototype.forEach.call(b.querySelectorAll(sel),function(el){ el.addEventListener("click",function(){ fn(el); obRender(); }); }); }
  function adv(){ if(OB.step<total-1){ setTimeout(function(){ OB.step++; obRender(); },160); } }
  on("[data-goal]",function(el){ var r=racesAll().filter(function(x){ return x.name===el.dataset.goal; })[0], mi=r?distMi(r.dist):13.1;
    if(OB.goalRace!==el.dataset.goal&&OB.goalMode==="time"&&!(db.runProfile&&db.runProfile.goalRace===el.dataset.goal)) OB.goalTime=mi>=26?"4:30:00":mi>=13?"2:15:00":OB.goalTime;
    OB.goalRace=el.dataset.goal; adv(); });
  on("[data-gm]",function(el){ OB.goalMode=el.dataset.gm; });
  on("[data-rm]",function(el){ OB.refMode=el.dataset.rm; });
  on("[data-push]",function(el){ OB.push=el.dataset.push==="1"; });
  on("[data-day]",function(el){ var d=+el.dataset.day, i=OB.days.indexOf(d); if(i>=0) OB.days.splice(i,1); else OB.days.push(d);
    if(OB.days.indexOf(OB.longDay)<0) OB.longDay=OB.days[OB.days.length-1]; if(OB.days.indexOf(OB.qualityDay)<0) OB.qualityDay=OB.days[0]; });
  var gt=document.getElementById("obGT"); if(gt) gt.addEventListener("input",function(){ OB.goalTime=gt.value; });
  var rd=document.getElementById("obRD"); if(rd) rd.addEventListener("change",function(){ OB.refDist=rd.value; obRender(); });
  var rt=document.getElementById("obRT"); if(rt) rt.addEventListener("change",function(){ OB.refTime=rt.value; obRender(); });
  var ld=document.getElementById("obLD"); if(ld) ld.addEventListener("change",function(){ OB.longDay=+ld.value; });
  var qd=document.getElementById("obQD"); if(qd) qd.addEventListener("change",function(){ OB.qualityDay=+qd.value; });
  var wm=document.getElementById("obWM"); if(wm) wm.addEventListener("input",function(){ OB.weeklyMi=+wm.value; document.getElementById("obWMv").textContent=wm.value; });
  var lm=document.getElementById("obLM"); if(lm) lm.addEventListener("input",function(){ OB.longMi=+lm.value; document.getElementById("obLMv").textContent=lm.value; });
  var bk=document.getElementById("obBack"); if(bk) bk.addEventListener("click",function(){ OB.step--; obRender(); });
  document.getElementById("obNext").addEventListener("click",function(){
    if(S===0&&!OB.goalRace){ toast("Pick a race"); return; }
    if(S===1&&OB.goalMode==="time"&&!parseHms(OB.goalTime)){ toast("Enter a time like 2:15:00"); return; }
    if(S===2&&!obRef()){ toast("Enter a time like 29:30"); return; }
    if(S===3&&OB.days.length<2){ toast("Pick at least 2 days"); return; }
    if(S<total-1){ OB.step++; obRender(); return; }
    var ref=obRef();
    db.runProfile={goalRace:OB.goalRace,goalSec:OB.goalMode==="time"?parseHms(OB.goalTime):null,ref:ref,days:OB.days.slice(),longDay:OB.longDay,qualityDay:OB.qualityDay,
      weeklyMi:OB.weeklyMi,longMi:OB.longMi,push:OB.push,created:iso(TODAY)};
    var bb=document.getElementById("fmBody");
    bb.innerHTML='<div class="obbuild"><div class="obspin"></div><div class="obq">Building your plan…</div><div class="obsub">'+esc(OB.goalRace)+' · '+OB.days.length+' runs a week</div></div>';
    setTimeout(function(){ closeModal("foodModal"); rebuildRunPlan(); },900);
  });
}

/* ---------- rendering bits used by drawRun ---------- */
function paceFor(p){
  if(!p) return ""; var z=curZones();
  if(!z) return RUN_TYPE[p.type]?RUN_TYPE[p.type].pace:"";
  if(p.type==="race") return "race it hard";
  if(p.type==="long") return "easy "+zoneTxt("L",z);
  if(p.type==="easy"||p.type==="shake") return "easy "+zoneTxt("E",z);
  if(p.steps){ var rep=p.steps.filter(function(s){ return s.k==="rep"; })[0]; if(rep) return ZONE_NAME[rep.z]+" "+zoneTxt(rep.z,z); }
  return RUN_TYPE[p.type]?RUN_TYPE[p.type].pace:"";
}
function workoutBlock(p){
  if(!p||!db.runProfile) return "";
  var z=curZones(), steps=p.steps||[];
  var lines=steps.length?steps.map(function(s){ return '<li>'+esc(stepTxt(s,z))+'</li>'; }).join(""):"";
  var w=watchTxt(p,z);
  return (lines?'<ol class="wsteps">'+lines+'</ol>':'')+(w?'<details class="watchhow"><summary>⌚ Set it up on your Ultra</summary><p>'+esc(w)+'</p></details>':'');
}
function fitnessCard(){
  var f=runFitness(); if(!f) return "";
  var prof=db.runProfile, gm=goalMi(), gl=goalLabel(gm), half=predictSec(f.vdot,gm*1609.34), gs=prof.goalSec, gr=goalRaceObj();
  var gap=gs?Math.round((half-gs)/60):null;
  return '<section class="panel fitcard"><div class="fc-top"><div><span class="eyebrow">'+gl+' prediction</span><div class="fc-big num">'+hms(half)+'</div></div>'+
    (gs?'<div style="text-align:right"><span class="eyebrow">Goal</span><div class="fc-big num" style="color:var(--muted)">'+hms(gs)+'</div></div>':'')+'</div>'+
    '<div class="fc-sub">'+(gap==null?"Going for your absolute best.":gap<=0?"On track for your goal. 🔥":gap+" min to find before "+(gr?esc(gr.name):"race day")+".")+' Based on '+esc(f.label)+(f.fromRace?" (race)":"")+'.</div>'+
    '<div class="obpaces small">'+["E","T","I",gs?"G":"HM"].map(function(c){ return '<div><span>'+ZONE_NAME[c]+'</span><b class="num">'+zoneTxt(c)+'</b></div>'; }).join("")+'</div>'+
    '<button class="btn ghost full" id="rebuildBtn" style="margin-top:10px">Rebuild my plan</button></section>';
}
function onboardCard(){
  return '<article class="card obcard"><div class="head"><h2>Let\'s build your real plan</h2></div>'+
    '<p style="font-size:13px;color:var(--muted);margin:8px 0 14px">Six quick questions. You get a plan built around your races, with exact paces from your actual fitness, workouts you can load on your Ultra, and paces that update after every race.</p>'+
    '<button class="btn full" id="obStart">Build my plan</button></article>';
}
var ULTRA_TIPS=[
  ["Custom Workouts","Workout app → Outdoor Run → ··· → Create Workout. Build the intervals from each run card here. The watch buzzes every split and tells you if you're too fast or too slow."],
  ["Pacer","Race day: Outdoor Run → ··· → Pacer. Enter the distance and goal time and it holds you to even pace. Use it for the Half."],
  ["Heart Rate Zones","While running, turn the Digital Crown to the Zones view. Easy days should stay in Zone 2. If you're in Zone 4 on an easy day, slow down."],
  ["Vitals + Training Load","Vitals shows overnight HRV, resting heart rate and sleep. Check it before workout days. Training Load (Fitness app) shows if this week is way above your normal."],
  ["Race Route","For a loop you run a lot, Outdoor Run → Race Route races your last or best time on it. Good for a tune-up."],
  ["Action Button","Settings → Action Button → Workout → Outdoor Run. One press to start, and a press mid-run marks a segment, like each interval."]
];
function ultraCard(){
  return '<details class="panel ultracard"><summary><h3 style="margin:0;display:inline">⌚ Get more out of your Ultra 3</h3></summary>'+
    ULTRA_TIPS.map(function(t){ return '<div class="ut"><b>'+esc(t[0])+'</b><p>'+esc(t[1])+'</p></div>'; }).join("")+'</details>';
}

/* ---------- Run Coach v3: readiness, shoes, insights, debriefs ---------- */
function api(path,body){ return fetch(cfg.url.replace(/\/$/,"")+path,{method:"POST",headers:{"Authorization":"Bearer "+cfg.tok,"Content-Type":"application/json"},body:JSON.stringify(body||{})}).then(function(r){return r.ok?r.json():null;}).catch(function(){return null;}); }
function ensureRunV3(){ db.shoes=db.shoes||[{id:"evo",name:"Adidas Evo SL",limit:450,startMi:0,added:"2026-09-01"},{id:"sb3",name:"ASICS Superblast 3",limit:500,startMi:0,added:"2026-09-01",retired:false}];
  db.runShoe=db.runShoe||{}; db.settings=db.settings||{}; if(!db.settings.defaultShoe)db.settings.defaultShoe="evo"; db.readyApplied=db.readyApplied||{}; }

/* readiness: overnight HRV + resting HR vs his own 28-day normal, last night's sleep, and training load */
function recDays(){ return Object.keys(HEALTH||{}).sort().filter(function(d){return HEALTH[d]&&HEALTH[d].recovery;}).map(function(d){return Object.assign({d:d},HEALTH[d].recovery);}); }
function readiness(){
  var k=iso(TODAY), rs=recDays(), out={score:null,level:"none",reasons:[],have:rs.length>0};
  var recent=rs.filter(function(r){return r.d>=iso(new Date(TODAY.getTime()-2*864e5));});
  var base=rs.filter(function(r){return r.d<k&&r.d>=iso(new Date(TODAY.getTime()-29*864e5));});
  var mean=function(a){return a.length?a.reduce(function(s,x){return s+x;},0)/a.length:null;}, sd=function(a){var m=mean(a);return a.length>2?Math.sqrt(mean(a.map(function(x){return (x-m)*(x-m);}))):null;};
  var score=100, last=recent[recent.length-1];
  if(last){
    var hb=base.map(function(r){return r.hrv;}).filter(Number), rb=base.map(function(r){return r.rhr;}).filter(Number);
    if(last.hrv&&hb.length>=5){ var m=mean(hb),s=sd(hb)||m*0.1, z=(last.hrv-m)/s;
      if(z<-1){score-=25;out.reasons.push("HRV "+Math.round(last.hrv)+" ms, well under your normal "+Math.round(m)+" (body still stressed)");}
      else if(z<-0.5){score-=12;out.reasons.push("HRV "+Math.round(last.hrv)+" ms, a bit under your normal "+Math.round(m));}
      else out.reasons.push("HRV "+Math.round(last.hrv)+" ms, right at or above your normal "+Math.round(m)+" ✓"); }
    if(last.rhr&&rb.length>=5){ var mr=mean(rb), dr=last.rhr-mr;
      if(dr>=5){score-=20;out.reasons.push("Resting HR "+Math.round(last.rhr)+", "+Math.round(dr)+" above your normal (fatigue or getting sick)");}
      else if(dr>=3){score-=10;out.reasons.push("Resting HR "+Math.round(last.rhr)+", a little high ("+Math.round(mr)+" normal)");}
      else out.reasons.push("Resting HR "+Math.round(last.rhr)+", normal ✓"); }
    if(last.sleepHrs!=null){ var sh=last.sleepHrs;
      if(sh<6){score-=20;out.reasons.push("Only "+sh.toFixed(1)+"h sleep");} else if(sh<7){score-=10;out.reasons.push(sh.toFixed(1)+"h sleep, a bit short");} else out.reasons.push(sh.toFixed(1)+"h sleep ✓"); }
  }
  var wk=weekMiles(5), cur=wk[wk.length-1].mi, prev=wk.slice(0,4).reduce(function(s,w){return s+w.mi;},0)/4;
  if(prev>3&&cur>prev*1.35){score-=10;out.reasons.push("This week's miles ("+cur+") are way above your usual "+prev.toFixed(1));}
  var st=trainStreak(); if(st>=6){score-=10;out.reasons.push(st+" training days in a row");}
  if(!last&&!out.reasons.length) return out;
  out.score=Math.max(0,Math.min(100,score)); out.level=out.score>=75?"green":out.score>=50?"yellow":"red";
  return out;
}
var HARD={tempo:1,interval:1,long:1};
function autoDowngrade(){
  var k=iso(TODAY), p=planFor(k), r=readiness(); if(!p||!HARD[p.type]||planDone(p)||db.readyApplied[k])return;
  if(r.level==="red"){ db.readyApplied[k]={from:{type:p.type,mi:p.mi,note:p.note},ts:Date.now()}; editPlan(k,{type:"easy",mi:Math.min(p.mi,3),note:"auto-swapped: recovery is red today"}); toast("Recovery is red, today swapped to easy"); }
}
function readinessCard(){
  var r=readiness(), k=iso(TODAY), p=planFor(k), ap=db.readyApplied[k];
  if(!r.have&&r.level==="none") return '<article class="card rdy"><div class="head"><h2>Recovery check</h2></div><p class="rdy-p">Turn this on: in <b>Health Auto Export</b>, add <b>Heart Rate Variability, Resting Heart Rate, Sleep Analysis</b> and <b>VO2 Max</b> to the automation that already sends your workouts. After one night of data, this card tells you every morning if you\'re good to go hard, and auto-swaps hard days when you\'re cooked.</p></article>';
  var lab={green:"Good to go",yellow:"Go, but ease up",red:"Back off today"}[r.level]||"Recovery";
  var act='';
  if(ap&&!ap.undone) act='<div class="rdy-act">Swapped today\'s '+esc(ap.from.type)+' '+ap.from.mi+' mi to easy. <button class="lk" id="rdyUndo">undo</button></div>';
  else if(p&&HARD[p.type]&&r.level==="yellow") act='<button class="btn ghost full" id="rdySwap" style="margin-top:10px">Make today easy instead ('+Math.min(p.mi,3)+' mi)</button>';
  return '<article class="card rdy" data-lvl="'+r.level+'"><div class="head"><h2>'+lab+'</h2><span class="rdy-score num">'+(r.score==null?"–":r.score)+'</span></div><ul class="rdy-list">'+r.reasons.map(function(x){return '<li>'+esc(x)+'</li>';}).join("")+'</ul>'+act+'</article>';
}

/* shoes */
function shoeOf(a){ var s=db.runShoe[a.id]; if(s==='none')return null; if(s)return s; var def=db.shoes.filter(function(x){return x.id===db.settings.defaultShoe;})[0]; return (def&&a.date>=def.added)?def.id:null; }
function shoeMiles(){ var m={}; db.shoes.forEach(function(s){m[s.id]=+s.startMi||0;}); (STRAVA.acts||[]).filter(isRunAct).forEach(function(a){var s=shoeOf(a); if(s&&m[s]!=null)m[s]+=a.mi;}); return m; }
function shoesPanel(){
  var m=shoeMiles();
  return '<section class="panel"><h3>Shoes</h3>'+db.shoes.filter(function(s){return !s.retired;}).map(function(s){var mi=m[s.id]||0,pct=Math.min(1,mi/(s.limit||450));
    return '<div class="shoe'+(pct>=0.8?" warn":"")+'"><div class="shoe-h"><b>'+esc(s.name)+(db.settings.defaultShoe===s.id?' <span class="pill">default</span>':'')+'</b><span class="num">'+Math.round(mi)+' / '+s.limit+' mi</span></div><div class="bar"><span style="--p:'+pct+'"></span></div>'+
      (pct>=0.8?'<small>Getting worn, foam stops protecting your calves soon. Start breaking in a new pair.</small>':'')+'<div class="shoe-b"><button class="lk" data-shoedef="'+s.id+'">make default</button> · <button class="lk" data-shoeedit="'+s.id+'">edit</button></div></div>';}).join("")+
    '<button class="btn ghost full" id="shoeAdd" style="margin-top:8px">➕ Add a pair</button><p class="empty" style="padding-top:8px">New runs count toward your default pair. Change a run\'s shoe from its detail view.</p></section>';
}
function editShoe(id){
  var s=id?db.shoes.filter(function(x){return x.id===id;})[0]:null;
  document.getElementById("fmTitle").textContent=s?"Edit shoes":"Add shoes";
  document.getElementById("fmBody").innerHTML='<input id="shName" placeholder="e.g. Adidas Evo SL (black)" value="'+esc(s?s.name:"")+'" style="width:100%;margin-bottom:10px"><div class="amtrow"><input id="shStart" type="number" placeholder="miles already on them" value="'+(s?s.startMi:0)+'" style="flex:1"><input id="shLim" type="number" placeholder="retire at" value="'+(s?s.limit:450)+'" style="flex:1"></div><button class="btn full" id="shSave" style="margin-top:12px">Save</button>'+(s?'<button class="btn ghost full" id="shRet" style="margin-top:8px">Retire this pair</button>':'');
  openModal("foodModal");
  document.getElementById("shSave").addEventListener("click",function(){ var n=document.getElementById("shName").value.trim(); if(!n){toast("Name it");return;}
    s=db.shoes.filter(function(x){return x.id===id;})[0];
    if(s){s.name=n;s.startMi=+document.getElementById("shStart").value||0;s.limit=+document.getElementById("shLim").value||450;}
    else db.shoes.push({id:"s"+Date.now(),name:n,startMi:+document.getElementById("shStart").value||0,limit:+document.getElementById("shLim").value||450,added:iso(TODAY)});
    save(); closeModal("foodModal"); drawRun(); });
  var rt=document.getElementById("shRet"); if(rt)rt.addEventListener("click",function(){s=db.shoes.filter(function(x){return x.id===id;})[0]; s.retired=true; if(db.settings.defaultShoe===s.id){var nx=db.shoes.filter(function(x){return !x.retired;})[0]; db.settings.defaultShoe=nx?nx.id:null;} save(); closeModal("foodModal"); drawRun();});
}

/* insights: efficiency trend, hill-adjusted pace, race predictions, Rocky's plain-English read */
function effOf(a){ return a.hr?(1609.34/a.paceSec)*60/a.hr:null; }
function flatEq(a){ var fpm=a.mi?a.elevFt/a.mi:0; return a.paceSec-0.18*fpm; } // ~18 s/mi per 100 ft/mi of climbing (rough)
function sparkSvg(vals,opts){ var W=320,H=90,p=6; var v=vals.filter(function(x){return x!=null;}); if(v.length<3)return '<div class="empty">Not enough runs yet.</div>';
  var lo=Math.min.apply(null,v),hi=Math.max.apply(null,v); if(hi-lo<1e-6)hi=lo+1; var X=function(i){return p+(W-2*p)*i/(vals.length-1);}, Y=function(x){var q=(x-lo)/(hi-lo); if(opts.invert)q=1-q; return H-p-(H-2*p)*q;};
  var dots=vals.map(function(x,i){return x==null?'':'<circle cx="'+X(i).toFixed(1)+'" cy="'+Y(x).toFixed(1)+'" r="2.4" fill="'+opts.color+'" opacity=".45"/>';}).join("");
  var roll=vals.map(function(x,i){var w=vals.slice(Math.max(0,i-4),i+1).filter(function(y){return y!=null;}); return w.length?w.reduce(function(s,y){return s+y;},0)/w.length:null;});
  var path=roll.map(function(x,i){return x==null?'':((i?"L":"M")+X(i).toFixed(1)+","+Y(x).toFixed(1));}).join(" ").replace(/^ *L/,"M");
  return '<svg viewBox="0 0 '+W+' '+H+'" style="width:100%;height:90px;display:block">'+dots+'<path d="'+path+'" fill="none" stroke="'+opts.color+'" stroke-width="2.2" stroke-linecap="round"/></svg>'; }
var INSIGHTS=null, INS_BUSY=false;
function loadInsights(force){
  if(INS_BUSY||!cfg.url||!cfg.tok||!STRAVA.fetchedAt)return; if(INSIGHTS&&!force&&INSIGHTS.day===iso(TODAY))return; INS_BUSY=true;
  var r=readiness(), m=shoeMiles();
  api("/ai/insights",{force:!!force,app:{readiness:{score:r.score,level:r.level,reasons:r.reasons},shoes:db.shoes.filter(function(s){return !s.retired;}).map(function(s){return s.name+": "+Math.round(m[s.id]||0)+"/"+s.limit+" mi";}),
    nextRaces:racesAll().filter(function(x){return !x.done&&x.d>=iso(TODAY);}).slice(0,3).map(function(x){return x.name+" "+x.d;}),goal:db.runProfile&&db.runProfile.goalSec?hms(db.runProfile.goalSec):"best"}})
   .then(function(j){INS_BUSY=false; INSIGHTS=(j&&j.headline)?j:{day:iso(TODAY),headline:"Couldn't load Rocky's read right now. Tap refresh.",cards:[],focus:""}; drawRun();});
}
function insightsPanel(){
  var runs=(STRAVA.acts||[]).filter(isRunAct).slice().sort(function(a,b){return a.date<b.date?-1:1;}).filter(function(a){return a.date>=iso(new Date(TODAY.getTime()-180*864e5));});
  var effs=runs.map(effOf), fe=runs.map(flatEq), raw=runs.map(function(a){return a.paceSec;});
  var e0=effs.slice(0,5).filter(Number), e1=effs.slice(-5).filter(Number); var avg=function(a){return a.length?a.reduce(function(s,x){return s+x;},0)/a.length:null;};
  var de=(avg(e0)&&avg(e1))?Math.round((avg(e1)/avg(e0)-1)*100):null;
  var fpm=runs.length?Math.round(runs.reduce(function(s,a){return s+a.elevFt;},0)/runs.reduce(function(s,a){return s+a.mi;},0)):0;
  var recentRaw=avg(raw.slice(-5)), recentFlat=avg(fe.slice(-5));
  var races=(STRAVA.acts||[]).filter(function(a){return isRunAct(a)&&a.workoutType===1&&a.mi>=2.9;}).sort(function(a,b){return a.date<b.date?-1:1;});
  var ins=INSIGHTS;
  var read=ins?('<div class="ins-head">'+esc(ins.headline)+'</div><div class="ins-cards">'+ins.cards.map(function(c){return '<div class="ins-c"><span>'+esc(c.title)+'</span><b class="num">'+esc(c.stat)+'</b><p>'+esc(c.meaning)+'</p></div>';}).join("")+'</div>'+(ins.focus?'<div class="ins-focus">🎯 '+esc(ins.focus)+'</div>':''))
    :'<div class="skel" style="height:16px;width:70%;margin-bottom:10px">&nbsp;</div><div class="skel" style="height:70px">&nbsp;</div>';
  return '<section class="panel insights"><h3>Your numbers · Rocky\'s read <button class="lk" id="insRefresh" style="float:right;font-size:11px">refresh</button></h3>'+read+
    '<div class="ins-grid">'+
      '<div class="ins-chart"><div class="ins-t">Fitness (distance per heartbeat)'+(de!=null?' <b class="'+(de>=0?"up":"dn")+'">'+(de>=0?"+":"")+de+'%</b>':'')+'</div>'+sparkSvg(effs,{color:"var(--gold)"})+'<small>Each dot is a run, the line is your 5-run average. Going up = same effort, more speed.</small></div>'+
      '<div class="ins-chart"><div class="ins-t">Hills · '+fpm+' ft of climb per mile</div>'+sparkSvg(fe,{color:"#5AA9E6",invert:true})+'<small>Your recent pace '+fmtPace(recentRaw)+'/mi is about <b>'+fmtPace(recentFlat)+'/mi on flat ground</b>. Races on flatter courses should feel faster than training.</small></div>'+
    '</div>'+
    (races.length?'<div class="ins-t" style="margin-top:12px">Race-based Half prediction</div><div class="ins-races">'+races.map(function(a){var v=vdotFrom(a.mi*1609.34,a.min*60);return '<div><span>'+esc(a.name.slice(0,22))+' · '+niceDate(a.date,{month:"short",day:"numeric"})+'</span><b class="num">'+hms(predictSec(v,21097.5))+'</b></div>';}).join("")+'</div><small>Predictions assume you build the long-run miles. Your longest recent run decides how close you get.</small>':'')+
  '</section>';
}

/* post-run debrief: Rocky breaks down your latest run automatically */
var DEBRIEF={};
function getDebrief(id,force,cb){ if(DEBRIEF[id]&&!force){cb&&cb(DEBRIEF[id]);return;} if(!cfg.url||!cfg.tok)return; DEBRIEF[id]=DEBRIEF[id]||{loading:true};
  api("/ai/debrief",{id:id,force:!!force}).then(function(j){ DEBRIEF[id]=j&&j.headline?j:{error:true}; cb&&cb(DEBRIEF[id]); }); }
function debriefHtml(d){ if(!d||d.loading)return '<div class="skel" style="height:14px;width:60%;margin-bottom:8px">&nbsp;</div><div class="skel" style="height:50px">&nbsp;</div>';
  if(d.error)return '<div class="empty">Couldn\'t write the breakdown right now.</div>';
  return '<div class="db-h">'+esc(d.headline)+'</div><ul class="db-l">'+d.bullets.map(function(b){return '<li>'+esc(b)+'</li>';}).join("")+'</ul>'+(d.next?'<div class="db-n">Next: '+esc(d.next)+'</div>':''); }
function latestDebriefCard(){ var last=(STRAVA.acts||[]).filter(isRunAct)[0]; if(!last)return "";
  if(!DEBRIEF[last.id]) getDebrief(last.id,false,function(){drawRun();});
  return '<section class="panel debrief"><h3>Rocky on your last run · '+last.mi.toFixed(1)+' mi '+niceDate(last.date,{weekday:"short"})+'</h3>'+debriefHtml(DEBRIEF[last.id])+'</section>'; }

/* ---------- RUN: races, the 10-week Half plan, Strava, coach card ---------- */
var RACES=[
  {d:"2026-07-04",name:"Peachtree Road Race 10K",where:"Atlanta",done:true,result:"1:11"},
  {d:"2026-10-18",name:"Miche 5K",where:"Piedmont Park",dist:"5K"},
  {d:"2026-10-25",name:"PNC Atlanta 10 Miler",where:"Atlantic Station · Buckhead loop",dist:"10 mi"},
  {d:"2026-10-31",name:"Día de Muertos 5K",where:"Plaza Fiesta · Chamblee",dist:"5K"},
  {d:"2026-11-26",name:"Thanksgiving Half Marathon",where:"Center Parc Stadium",dist:"13.1 mi",goal:true},
  {d:"2027-03-07",name:"Atlanta Marathon Weekend",where:"The Home Depot Backyard",dist:"26.2 or 13.1 mi (TBD)"}
];
var PLAN_START="2026-09-21", PLAN_WEEKS=10;
// [date, type, planned mi, note] · Mon easy · Thu quality · Sat long · (Sun legs + Wed soccer stay as they are)
var RUN_PLAN=[
  ["2026-09-21","easy",3],["2026-09-24","easy",3,"finish with 4 × 20s strides"],["2026-09-26","long",4],
  ["2026-09-28","easy",3],["2026-10-01","tempo",3,"middle 10 min comfortably hard"],["2026-10-03","long",5],
  ["2026-10-05","easy",3],["2026-10-08","easy",4],["2026-10-10","long",6],
  ["2026-10-12","easy",3],["2026-10-15","tempo",4,"2 × 8 min comfortably hard"],["2026-10-17","long",5,"easy, you race tomorrow"],["2026-10-18","race",3.1,"Miche 5K"],
  ["2026-10-19","easy",3],["2026-10-22","easy",3],["2026-10-24","shake",2,"shakeout, race tomorrow"],["2026-10-25","race",10,"PNC Atlanta 10 Miler = this week's long run"],
  ["2026-10-26","easy",3],["2026-10-29","tempo",4,"3 × 6 min comfortably hard"],["2026-10-31","race",7,"Día de Muertos 5K, then 4 easy miles"],
  ["2026-11-02","easy",4],["2026-11-05","easy",4],["2026-11-07","long",9],
  ["2026-11-09","easy",4],["2026-11-12","tempo",5,"20 min comfortably hard"],["2026-11-14","long",11,"peak long run"],
  ["2026-11-16","easy",3],["2026-11-19","easy",4],["2026-11-21","long",7,"taper"],
  ["2026-11-23","easy",3],["2026-11-24","shake",2,"shakeout"],["2026-11-26","race",13.1,"Thanksgiving Half"]
].map(function(r){return {d:r[0],type:r[1],mi:r[2],note:r[3]||""};});
var PLAN_BY={}, PLAN_PHASE={};
// base plan = the generated plan (Run Coach v2) when he has onboarded, else the original hand-built 10 weeks
// history: the original plan's runs before the generated plan starts stay on the plan, so September still shows (and checks off)
var HISTORY_START="2026-09-07";
function basePlan(){ if(!(db.genPlan&&db.genPlan.length)) return RUN_PLAN; var g0=db.genPlan[0].d;
  return RUN_PLAN.filter(function(p){return p.d<iso(weekStartMon(new Date(g0+"T12:00:00")));}).map(function(p){return Object.assign({phase:"Base"},p);}).concat(db.genPlan); }
function indexRunPlan(){ PLAN_BY={}; PLAN_PHASE={}; var b=basePlan(); b.forEach(function(p){PLAN_BY[p.d]=p;});
  if(db.genPlan&&db.genPlan.length){ PLAN_START=HISTORY_START; var last=db.genPlan[db.genPlan.length-1].d;
    PLAN_WEEKS=Math.floor((new Date(last+"T12:00:00")-new Date(PLAN_START+"T12:00:00"))/(7*86400000))+1;
    for(var hw=1;hw<=2;hw++)PLAN_PHASE[hw]="Before the plan"; b.forEach(function(p){ if(p.phase)PLAN_PHASE[planWeekIndex(new Date(p.d+"T12:00:00"))]=p.phase; }); }
  else { PLAN_START="2026-09-21"; PLAN_WEEKS=10; } }
indexRunPlan();
// The base plan + John's / Rocky's edits (db.runPlan, synced). Edits win; {removed:true} hides a base run.
function allPlan(){ var out={}; basePlan().forEach(function(p){out[p.d]=p;});
  Object.keys(db.runPlan||{}).forEach(function(d){var o=db.runPlan[d]; if(!o)return; if(o.removed){delete out[d];return;} out[d]={d:d,type:o.type||(out[d]&&out[d].type)||"easy",mi:+o.mi||(out[d]&&out[d].mi)||3,note:o.note!=null?o.note:((out[d]&&out[d].note)||""),steps:(o.type&&out[d]&&o.type!==out[d].type)?null:(out[d]&&out[d].steps),edited:true};});
  return Object.keys(out).sort().map(function(d){return out[d];}); }
function editPlan(d,change){ db.runPlan=db.runPlan||{}; if(change===null||(change&&change.removed)) db.runPlan[d]={removed:true}; else { var cur=planFor(d)||{}; db.runPlan[d]={type:change.type||cur.type||"easy",mi:change.mi!=null?+change.mi:(cur.mi||3),note:change.note!=null?String(change.note):(cur.note||"")}; }
  save(); drawRun(); drawRail(); drawTrainCard(); drawHome(); }
function racesAll(){ var out={}; RACES.forEach(function(r){out[r.name]=r;});
  Object.keys(db.races||{}).forEach(function(n){var o=db.races[n]; if(!o)return; if(o.removed){delete out[n];return;} out[n]=Object.assign({name:n},out[n]||{},o);});
  return Object.keys(out).map(function(n){return out[n];}).sort(function(x,y){return x.d<y.d?-1:1;}); }
function editRace(name,change){ db.races=db.races||{}; db.races[name]=change===null?{removed:true}:Object.assign({},db.races[name]||{},change); save(); drawRun(); drawHome(); }
var RUN_TYPE={easy:{n:"Easy",pace:"conversational · ~11:30–12:30/mi"},tempo:{n:"Tempo",pace:"comfortably hard in the work · ~10:00–10:30/mi"},interval:{n:"Intervals",pace:"hard repeats, full recoveries"},long:{n:"Long run",pace:"easy pace · slower is fine"},race:{n:"Race",pace:"run it, enjoy it"},shake:{n:"Shakeout",pace:"very easy"}};
function planFor(k){var o=(db.runPlan||{})[k]; if(o){ if(o.removed)return null; var b=PLAN_BY[k]||{}; return {d:k,type:o.type||b.type||"easy",mi:o.mi!=null?+o.mi:(b.mi||3),note:o.note!=null?o.note:(b.note||""),steps:(o.type&&o.type!==b.type)?null:b.steps,edited:true}; } return PLAN_BY[k]||null;}
function planLabel(p){return p.type==="race"?(p.note||"Race"):((p.steps&&p.type!=="easy"&&p.type!=="shake"&&p.note?p.note:(RUN_TYPE[p.type]||RUN_TYPE.easy).n)+" "+p.mi+" mi");}
function planShort(p){return p.type==="race"?"Race":p.type==="long"?"Long "+p.mi:p.type==="tempo"?"Tempo "+p.mi:p.type==="interval"?"Ints "+p.mi:p.type==="shake"?"Shake":"Easy "+p.mi;}
function railLabel(k){var info=dayInfo(k); if(info)return info.short; var p=planFor(k); if(p)return p.type==="long"?"Long":p.type==="race"?"Race":"Run"; return "–";}
function planWeekIndex(d){var s=new Date(PLAN_START+"T12:00:00"),x=new Date(d||TODAY);x.setHours(12,0,0,0);return Math.floor((x-s)/(7*86400000))+1;} // <1 = before the plan
function planPhase(w){if(PLAN_PHASE[w])return PLAN_PHASE[w];return w<1?"Pre-season":w<=3?"Base":w<=6?"Race tune-ups":w<=8?"Peak":w<=9?"Taper":"Race week";}
function daysUntil(k){var a=new Date(iso(TODAY)+"T12:00:00"),b=new Date(k+"T12:00:00");return Math.round((b-a)/86400000);}
function weekStartMon(d){var x=new Date(d);x.setHours(0,0,0,0);x.setDate(x.getDate()-((x.getDay()+6)%7));return x;}
function niceDate(k,o){return new Date(k+"T12:00:00").toLocaleDateString(undefined,o||{weekday:"short",month:"short",day:"numeric"});}

/* Strava: read-only mirror of the backend cache (tokens never reach the phone; nothing here is written to db) */
var STRAVA={acts:[],fetchedAt:0,connected:null,athlete:null};
function actType(a){return String(a.type||"").toLowerCase();}
function isGlitch(a){return a.paceSec!=null&&(a.paceSec<300||a.paceSec>1200);} // GPS junk: faster than 5:00 or slower than 20:00/mi
function isRunAct(a){var t=actType(a);return (t==="run"||t==="trailrun"||t==="virtualrun")&&!isGlitch(a)&&a.mi>=0.5;}
function isTrainAct(a){var t=actType(a);return !(t==="walk"||(t==="hike"&&a.mi<2));}
function runsOn(k){return STRAVA.acts.filter(function(a){return a.date===k&&isRunAct(a);});}
function planDone(p){var rs=runsOn(p.d);if(!rs.length)return null;var mi=rs.reduce(function(s,a){return s+a.mi;},0);if(p.type==="race"||mi>=p.mi*0.7)return {mi:Math.round(mi*100)/100,runs:rs};return null;}
function fmtPace(sec){if(!sec)return "—";return Math.floor(sec/60)+":"+String(Math.round(sec%60)).padStart(2,"0");}
function fmtMin(min){var m=Math.round(min);return m>=60?(Math.floor(m/60)+"h "+(m%60)+"m"):(m+" min");}
function weekMiles(n){var out=[],ws=weekStartMon(TODAY);
  for(var i=n-1;i>=0;i--){var s=new Date(ws);s.setDate(s.getDate()-7*i);var e=new Date(s);e.setDate(e.getDate()+7);var mi=0,runs=0;
    STRAVA.acts.forEach(function(a){if(!isRunAct(a))return;var d=new Date(a.date+"T12:00:00");if(d>=s&&d<e){mi+=a.mi;runs++;}});
    out.push({start:iso(s),mi:Math.round(mi*10)/10,runs:runs});}
  return out;}
function trainStreak(){var days={};STRAVA.acts.forEach(function(a){if(isTrainAct(a))days[a.date]=1;});
  var n=0,d=new Date(TODAY);if(!days[iso(d)])d.setDate(d.getDate()-1);while(days[iso(d)]){n++;d.setDate(d.getDate()-1);}return n;}
function thisWeekPlan(){var ws=weekStartMon(TODAY),out=[];for(var i=0;i<7;i++){var d=new Date(ws);d.setDate(d.getDate()+i);var k=iso(d),p=planFor(k);out.push({k:k,dow:d.getDay(),p:p,done:p?planDone(p):null,runs:runsOn(k)});}return out;}

function pullStrava(force,cb){
  if(!cfg.url||!cfg.tok){ if(cb)cb(); return; }
  fetch(cfg.url.replace(/\/$/,"")+"/strava/activities?days=400"+(force?"&force=1":""),{headers:{"Authorization":"Bearer "+cfg.tok}})
   .then(function(r){return r.ok?r.json():null;})
   .then(function(j){ if(!j){ if(cb)cb(); return; }
     STRAVA.connected=!!j.connected; STRAVA.acts=j.acts||[]; STRAVA.fetchedAt=j.fetchedAt||Date.now(); STRAVA.athlete=j.athlete||null;
     drawRun(); drawRuns(); drawHome(); coachToday(false); if(cb)cb(); })
   .catch(function(){ if(cb)cb(); });
}
function stravaConnect(){
  if(!cfg.url||!cfg.tok){toast("Connect cloud sync first (⤢)");return;}
  fetch(cfg.url.replace(/\/$/,"")+"/strava/connect",{method:"POST",headers:{"Authorization":"Bearer "+cfg.tok}})
   .then(function(r){return r.json();})
   .then(function(j){ if(j&&j.url) location.href=j.url; else toast("Strava isn't set up on the backend yet"); })
   .catch(function(){toast("Couldn't reach the backend");});
}
function stravaDisconnect(){
  if(!confirm("Disconnect Strava? The plan will stop checking itself off."))return;
  fetch(cfg.url.replace(/\/$/,"")+"/strava/disconnect",{method:"POST",headers:{"Authorization":"Bearer "+cfg.tok}})
   .then(function(){ STRAVA={acts:[],fetchedAt:Date.now(),connected:false,athlete:null}; drawRun(); drawRuns(); drawStravaSettings(); toast("Strava disconnected"); })
   .catch(function(){toast("Couldn't reach the backend");});
}
function drawStravaSettings(){
  var st=document.getElementById("stravaStatus"),b=document.getElementById("stravaBtn"); if(!st||!b)return;
  if(!cfg.url||!cfg.tok){ st.textContent="Connect cloud sync above first."; b.style.display="none"; return; }
  b.style.display="";
  if(STRAVA.connected){ st.textContent="Connected"+(STRAVA.athlete&&STRAVA.athlete.name?" as "+STRAVA.athlete.name:"")+" · "+STRAVA.acts.length+" activities in the last 70 days."; b.textContent="Disconnect Strava"; b.onclick=stravaDisconnect; }
  else { st.textContent=STRAVA.connected===false?"Not connected. The plan won't auto-check until you connect.":"Checking…"; b.textContent="Connect Strava"; b.onclick=stravaConnect; }
}

/* what he actually lifted recently (freeform), newest first — feeds the coach */
function recentSessions(n){
  var out=[]; for(var i=0;i<n;i++){ var d=new Date(TODAY); d.setDate(d.getDate()-i); var k=iso(d), info=dayInfo(k); if(!info)continue;
    var e=db.log[k]||{}; var ex=(e.exercises||[]);
    out.push(k+" "+info.name+(info.rest?"":info.cardio?(e.done?" (done)":" (not logged)"):(" · "+ex.length+" ex · "+ex.reduce(function(a,x){return a+Math.min(x.done||0,x.target||0);},0)+" sets"+(e.finished?" · finished":"")+(ex.length?(": "+ex.map(function(x){return x.name;}).join(", ")):"")))); }
  return out;
}

/* daily feel check-in → the coach card + chat both read it */
var MOODS=[["wrecked","😵","Wrecked"],["tired","😴","Tired"],["good","🙂","Good"],["great","🔥","Great"]];
var FEEL_TAGS=["sore legs","slept bad","cramping","stressed"];
function feelFor(k){return (db.feel||{})[k]||null;}
function setFeel(mood,tags){var k=iso(TODAY);db.feel=db.feel||{};var f=db.feel[k]||{mood:null,tags:[]};if(mood)f.mood=mood;if(tags)f.tags=tags;f.ts=Date.now();db.feel[k]=f;save();drawRun();coachToday(true);}

/* the one card he reads before training: cached per day, regenerated only when its inputs change */
function todayKey(){var k=iso(TODAY),p=planFor(k),f=feelFor(k),d=p?planDone(p):null;
  return [k,p?p.type+p.mi:"none",f?(f.mood||"")+"|"+(f.tags||[]).join(","):"",d?"done":"todo",trainStreak(),isDayDone(k,TODAY.getDay())?"lift":"",Math.round(dayTotals(k).cal/300)].join("#");}
function todayPayload(){
  var k=iso(TODAY),p=planFor(k),dow=TODAY.getDay(),li=dayInfo(k),d=p?planDone(p):null,tot=dayTotals(k),hd=HEALTH[k]||{},m=hd.metrics||{};
  var since=new Date(TODAY);since.setDate(since.getDate()-14);var sk=iso(since),wk=planWeekIndex();
  return {
    today:k, weekday:["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][dow], localTime:TODAY.getHours()+":"+String(TODAY.getMinutes()).padStart(2,"0"),
    plannedRun:p?{type:p.type,mi:p.mi,label:planLabel(p),note:p.note,paceGuide:paceFor(p),workout:p.steps?p.steps.map(function(s){return stepTxt(s,curZones());}):undefined,done:!!d,actual:d?d.runs.map(function(a){return a.mi+" mi @ "+fmtPace(a.paceSec)+(a.hr?" · HR "+a.hr:"");}):null}:null,
    unplannedRunsToday:(!p&&runsOn(k).length)?runsOn(k).map(function(a){return a.mi+" mi @ "+fmtPace(a.paceSec);}):undefined,
    lifting:{today:li?li.name:"not chosen yet (he picks push/pull/legs/arms/full/soccer/rest when he trains)",done:isDayDone(k),recentDays:recentSessions(10)},
    feel:feelFor(k), consecutiveTrainingDays:trainStreak(),
    planWeek:(wk>=1&&wk<=PLAN_WEEKS)?(wk+" of "+PLAN_WEEKS+" ("+planPhase(wk)+")"):(wk<1?"plan starts "+PLAN_START:"plan complete"),
    thisWeek:thisWeekPlan().filter(function(x){return x.p;}).map(function(x){return x.k+" "+planLabel(x.p)+(x.done?" (done)":"");}),
    weeklyMiles:weekMiles(5),
    recentActivities:STRAVA.acts.filter(function(a){return a.date>=sk;}).map(function(a){return {date:a.date,type:a.type,mi:a.mi,min:a.min,pace:a.paceSec?fmtPace(a.paceSec):null,hr:a.hr,name:a.name,glitch:isGlitch(a)||undefined};}),
    foodToday:{kcal:Math.round(tot.cal),protein:Math.round(tot.p),itemsLogged:foodFor(k).length},
    health:{steps:m.steps!=null?Math.round(m.steps):null,moveKcal:m.move!=null?Math.round(m.move):null,workoutKcal:Math.round(hd.kcalToday||0)},
    upcomingRaces:racesAll().filter(function(r){return !r.done&&r.d>=k;}).map(function(r){return r.name+" · "+r.d+" · in "+daysUntil(r.d)+"d"+(r.goal?" (GOAL)":"");}),
    memory:db.memory.slice(-12)
  };
}
var todayBusy=false;
function coachToday(force){
  var k=iso(TODAY),key=todayKey(),c=(db.coachToday||{})[k];
  if(!force&&c&&c.key===key){ renderTodayCoach(c); return; }
  // wait for cloud reconcile (synced) so this never pushes a stale local db over the phone's data
  if(!cfg.url||!cfg.tok||!STRAVA.fetchedAt||!synced||todayBusy){ if(c)renderTodayCoach(c); return; }
  todayBusy=true; renderTodayCoach(null);
  fetch(cfg.url.replace(/\/$/,"")+"/ai/today",{method:"POST",headers:{"Authorization":"Bearer "+cfg.tok,"Content-Type":"application/json"},body:JSON.stringify(todayPayload())})
   .then(function(r){return r.ok?r.json():null;})
   .then(function(j){ todayBusy=false;
     if(!j||!j.headline){ renderTodayCoach(c||{headline:"Coach is unavailable right now.",why:"",call:"go"}); return; }
     db.coachToday=db.coachToday||{}; db.coachToday[k]={key:key,headline:j.headline,why:j.why||"",call:j.call||"go",ts:Date.now()};
     var old=iso(new Date(TODAY.getTime()-7*86400000)); Object.keys(db.coachToday).forEach(function(d){if(d<old)delete db.coachToday[d];});
     localSave(); // device cache only; the card rides along on the next user-driven save, never forces a push
     renderTodayCoach(db.coachToday[k]); drawHome(); })
   .catch(function(){ todayBusy=false; renderTodayCoach(c||{headline:"Couldn't reach the coach.",why:"",call:"go"}); });
}
function renderTodayCoach(c){
  var el=document.getElementById("coachCard"); if(!el)return;
  if(!c){ el.innerHTML='<div class="skel" style="height:18px;width:70%;margin-bottom:8px">&nbsp;</div><div class="skel" style="height:13px;width:95%">&nbsp;</div><div class="skel" style="height:13px;width:60%;margin-top:6px">&nbsp;</div>'; return; }
  var tag={go:"Go",easy:"Take it easy",rest:"Rest",swap:"Change of plan",race:"Race day",done:"Logged"}[c.call]||"Go";
  el.innerHTML='<div class="ccall" data-call="'+esc(c.call)+'">'+tag+'</div><div class="chead">'+esc(c.headline)+'</div>'+(c.why?'<div class="cwhy">'+esc(c.why)+'</div>':'');
}

var runSel=null; // day selected in the plan rail (iso); null = today
function openPlanEditor(d){
  var p=d?planFor(d):null, isNew=!p;
  document.getElementById("fmTitle").textContent=isNew?"Add a run":"Edit run";
  var types=Object.keys(RUN_TYPE).map(function(t){return '<option value="'+t+'"'+((p?p.type:"easy")===t?' selected':'')+'>'+RUN_TYPE[t].n+'</option>';}).join("");
  document.getElementById("fmBody").innerHTML=
    '<label class="eyebrow">Date</label><input id="peDate" type="date" value="'+(d||iso(TODAY))+'" style="width:100%;margin:6px 0 12px">'+
    '<div class="amtrow" style="margin:0 0 12px"><select id="peType" style="flex:1.4">'+types+'</select><input id="peMi" type="number" step="0.5" min="0.5" placeholder="miles" value="'+(p?p.mi:"")+'" style="flex:1"></div>'+
    '<input id="peNote" placeholder="note (optional)" value="'+esc(p?p.note:"")+'" style="width:100%;margin-bottom:12px">'+
    '<button class="btn full" id="peSave">'+(isNew?"Add run":"Save")+'</button>'+
    (isNew?'':'<button class="btn ghost full" id="peRemove" style="margin-top:8px">Remove this run</button>');
  openModal("foodModal");
  document.getElementById("peSave").addEventListener("click",function(){
    var nd=document.getElementById("peDate").value, mi=parseFloat(document.getElementById("peMi").value);
    if(!nd||isNaN(mi)){toast("Need a date and miles");return;}
    if(d&&nd!==d) editPlan(d,null); // moved to another day
    editPlan(nd,{type:document.getElementById("peType").value,mi:mi,note:document.getElementById("peNote").value.trim()});
    closeModal("foodModal"); toast(isNew?"Run added":"Plan updated");
  });
  var rm=document.getElementById("peRemove"); if(rm)rm.addEventListener("click",function(){editPlan(d,null);closeModal("foodModal");toast("Run removed");});
}
function drawRun(){
  var box=document.getElementById("runBody"); if(!box)return; ensureRunV3(); if(STRAVA.fetchedAt&&(synced||!cfg.url||!cfg.tok))autoDowngrade(); // never rewrite a plan that may be stale
  var k=iso(TODAY),p=planFor(k),d=p?planDone(p):null,wk=planWeekIndex(),conn=STRAVA.connected;
  var goal=racesAll().filter(function(r){return r.goal;})[0],next=racesAll().filter(function(r){return !r.done&&r.d>=k;})[0];
  // race strip + plan progress
  var pct=Math.max(0,Math.min(100,Math.round(((wk-1)/PLAN_WEEKS)*100)));
  var strip='<div class="racestrip">'+racesAll().filter(function(r){return !r.done;}).map(function(r){var du=daysUntil(r.d);
    return '<div class="racechip'+(r.goal?" goal":"")+(r===next?" next":"")+'"><div class="rc-n">'+(r.goal?"🏁 ":"")+esc(r.name)+'</div><div class="rc-d">'+niceDate(r.d)+' · <b>'+(du===0?"today":du<0?"done":"in "+du+"d")+'</b></div></div>';}).join("")+'</div>';
  var prog='<div class="planprog"><div class="pp-l"><span>'+(wk<1?"Plan starts "+niceDate(PLAN_START):wk>PLAN_WEEKS?"Plan complete":"Week "+wk+" of "+PLAN_WEEKS+" · "+planPhase(wk))+'</span><span class="num">'+daysUntil(goal.d)+'d to the Half</span></div><div class="bar" style="margin:8px 0 0"><span style="--p:'+(pct/100)+'"></span></div></div>';
  // today card
  var li=dayInfo(k);
  var title=p?planLabel(p):"No run today";
  var sub=p?(paceFor(p)+(p.note&&p.type!=="race"?" · "+p.note:"")):(li&&!li.rest?(li.name+" day on the Train tab. Miles another day."):"Nothing on the run plan. Recover, or pick a lift on Train.");
  var status;
  if(d){var a=d.runs[0];status='<div class="runstat done"><span class="chk pop">✓</span><div><b>Done</b> · '+d.mi.toFixed(2)+' mi @ '+fmtPace(a.paceSec)+(a.hr?' · ♥ '+a.hr:'')+'<small>from Strava · '+esc(a.name)+'</small></div></div>';}
  else if(p){status='<div class="runstat"><span class="chk"></span><div><b>Planned</b> · '+p.mi+' mi<small>'+(conn===false?"connect Strava to auto-check":"checks itself off when Strava sees it")+'</small></div></div>';}
  else {var rs=runsOn(k);status=rs.length?'<div class="runstat done"><span class="chk pop">✓</span><div><b>Bonus run</b> · '+rs[0].mi.toFixed(2)+' mi @ '+fmtPace(rs[0].paceSec)+'<small>not on the plan · counted anyway</small></div></div>':'';}
  var f=feelFor(k);
  var feel='<div class="feelrow"><div class="eyebrow" style="margin-bottom:8px">How do you feel today?</div><div class="moods">'+MOODS.map(function(m){return '<button class="mood'+(f&&f.mood===m[0]?" on":"")+'" data-mood="'+m[0]+'"><span>'+m[1]+'</span>'+m[2]+'</button>';}).join("")+'</div>'+
    '<div class="ftags">'+FEEL_TAGS.map(function(t){var on=f&&(f.tags||[]).indexOf(t)>=0;return '<button class="ftag'+(on?" on":"")+'" data-tag="'+esc(t)+'">'+esc(t)+'</button>';}).join("")+'</div></div>';
  var today='<article class="card runcard"><div class="head"><h2>'+esc(title)+'</h2><span class="date">Today · '+TODAY.toLocaleDateString(undefined,{weekday:"long",month:"short",day:"numeric"})+'</span></div>'+
    '<div class="focus">'+esc(sub)+'</div>'+workoutBlock(p)+status+'<div id="coachCard" class="coachcard"></div>'+feel+'</article>';
  // this week (Mon–Sun) + selected-day detail
  var wkp=thisWeekPlan(),sel=runSel||k;
  var rail='<div class="runrail">'+wkp.map(function(x){var di=dayInfo(x.k);var lab=x.p?planShort(x.p):(di&&!di.rest?di.short:"");
    return '<button class="rday'+(x.p?" plan":"")+(x.done?" done":"")+(x.k===k?" today":"")+(x.k===sel?" sel":"")+(x.p&&x.p.type==="race"?" race":"")+'" data-rday="'+x.k+'"><span class="dl">'+LET[x.dow]+'</span><span class="dn num">'+(+x.k.slice(8))+'</span><span class="dt">'+esc(lab||"–")+'</span>'+(x.done?'<span class="rdot"></span>':'')+'</button>';}).join("")+'</div>';
  var sd=wkp.filter(function(x){return x.k===sel;})[0]||wkp[0];
  var sdi=dayInfo(sd.k);
  var detail='<div class="rdetail">'+(sd.p?('<b>'+esc(planLabel(sd.p))+'</b> · '+esc(paceFor(sd.p))+(sd.p.note&&sd.p.type!=="race"?'<br><span style="color:var(--muted)">'+esc(sd.p.note)+'</span>':'')+(sd.k!==k?workoutBlock(sd.p):'')):('<b>'+(sdi&&!sdi.rest?sdi.name+" day":"No run")+'</b> · <span style="color:var(--muted)">'+esc(sdi?sdi.focus:"Nothing logged. Recovery counts.")+'</span>'))+
    (sd.runs.length?'<div style="margin-top:7px">'+sd.runs.map(function(a){return '<span class="pill">✓ '+a.mi.toFixed(1)+' mi @ '+fmtPace(a.paceSec)+'</span>';}).join(" ")+'</div>':'')+'</div>';
  // weekly mileage (8 weeks, Mon-start)
  var wm=weekMiles(8),mx=Math.max(1,Math.max.apply(null,wm.map(function(w){return w.mi;}))),thisW=wm[wm.length-1],lastW=wm[wm.length-2];
  var bars='<section class="panel"><h3>Weekly miles</h3><div class="wkbars">'+wm.map(function(w,i){return '<div class="wkb'+(i===wm.length-1?" cur":"")+'"><div class="wkfill" style="--h:'+(w.mi/mx)+'"></div><span class="wkl">'+w.start.slice(5).replace("-","/")+'</span></div>';}).join("")+'</div>'+
    '<div class="wkline"><span><b class="num">'+thisW.mi+'</b> mi this week · '+thisW.runs+' run'+(thisW.runs===1?"":"s")+'</span><span style="color:var(--muted)">last week '+lastW.mi+'</span></div></section>';
  // recent runs from Strava (+ what else he did this week)
  var recent=STRAVA.acts.filter(isRunAct).slice(0,8);
  var other=(function(){var ws=iso(weekStartMon(TODAY)),c={};STRAVA.acts.forEach(function(a){if(a.date<ws||/run/.test(actType(a))||!isTrainAct(a))return;c[a.type]=(c[a.type]||0)+1;});
    return Object.keys(c).map(function(t){return c[t]+" "+t.replace(/([a-z])([A-Z])/g,"$1 $2").toLowerCase();}).join(" · ");})();
  var rec='<section class="panel"><h3>Recent runs · Strava</h3>'+(recent.length?'<div class="runlist">'+recent.map(function(a){return '<button class="runrow" data-run="'+a.id+'"><div class="rr-l"><b>'+a.mi.toFixed(2)+' mi</b><small>'+esc(a.name)+' · '+niceDate(a.date)+'</small></div><div class="rr-r num">'+fmtPace(a.paceSec)+'<small>'+fmtMin(a.min)+(a.hr?' · ♥ '+a.hr:'')+' ›</small></div></button>';}).join("")+'</div>'
    :(conn===null?'<div class="skel" style="height:44px;margin-bottom:8px">&nbsp;</div><div class="skel" style="height:44px">&nbsp;</div>':'<div class="empty">'+(conn===false?"Connect Strava (⤢ settings) to pull your runs.":"No runs in the last 70 days.")+'</div>'))+
    (other?'<div class="empty" style="padding-top:10px">Also this week: '+esc(other)+'</div>':'')+'</section>';
  // full plan, grouped by week
  var plist=allPlan(); var byWeek={};plist.forEach(function(q){var w=planWeekIndex(new Date(q.d+"T12:00:00"));(byWeek[w]=byWeek[w]||[]).push(q);});
  // whim runs: any Strava run on a day with no planned run shows up in its week as a bonus
  var planDays={}; plist.forEach(function(q){planDays[q.d]=1;});
  var bonusN=0; STRAVA.acts.filter(isRunAct).forEach(function(r){ if(planDays[r.date]||r.date<PLAN_START)return; var w=planWeekIndex(new Date(r.date+"T12:00:00")); if(w<1||w>PLAN_WEEKS)return; (byWeek[w]=byWeek[w]||[]).push({d:r.date,bonus:r}); bonusN++; });
  Object.keys(byWeek).forEach(function(w){byWeek[w].sort(function(x,y){return x.d<y.d?-1:1;});});
  var doneN=plist.filter(function(q){return planDone(q);}).length;
  var plan='<details class="panel planfull"'+(wk>=1&&wk<=PLAN_WEEKS?"":" open")+'><summary><h3 style="margin:0;display:inline">Full plan · '+PLAN_WEEKS+' weeks</h3><span class="sum-r">'+doneN+' / '+plist.length+' done'+(bonusN?' · +'+bonusN+' bonus':'')+'</span></summary>'+
    Object.keys(byWeek).map(function(w){return '<div class="pw'+(+w===wk?" cur":"")+'"><div class="pw-h">Week '+w+' <span>'+planPhase(+w)+'</span></div>'+byWeek[w].map(function(q){
      if(q.bonus){var r=q.bonus;return '<button class="pw-r done bonus" data-run="'+r.id+'"><span class="chk">+</span><span class="pw-d">'+niceDate(r.date,{weekday:"short",month:"numeric",day:"numeric"})+'</span><span class="pw-l">Bonus · '+esc(r.name)+'</span><span class="pw-a num">'+r.mi.toFixed(1)+' mi</span></button>';}
      var dn=planDone(q);
      return '<button class="pw-r'+(dn?" done":"")+(q.d===k?" today":"")+'" data-edit="'+q.d+'"><span class="chk">'+(dn?"✓":"")+'</span><span class="pw-d">'+niceDate(q.d,{weekday:"short",month:"numeric",day:"numeric"})+'</span><span class="pw-l">'+esc(planLabel(q))+(q.edited?' <span class="pw-e">edited</span>':'')+'</span>'+(dn?'<span class="pw-a num">'+dn.mi.toFixed(1)+' mi</span>':'<span class="pw-a" style="color:var(--muted)">›</span>')+'</button>';}).join("")+'</div>';}).join("")+
    '<button class="btn ghost full" id="addRunBtn" style="margin-top:12px">➕ Add a run</button><p class="empty" style="padding:8px 0 0">Tap any run to change it. You can also just tell Rocky ("move Thursday to Friday", "make Saturday 5 miles").</p></details>';
  var connect=conn===false?'<article class="card" style="border-left-color:#FC4C02"><div class="head"><h2>Connect Strava</h2></div><p style="font-size:13px;color:var(--muted);margin:10px 0 14px">Your watch already logs every run to Strava. Connect once and the plan checks itself off, the coach sees your real paces, and nothing gets typed twice.</p><button class="btn full" id="stravaConnectBtn" style="background:#FC4C02;border-color:#FC4C02;color:#fff">Connect Strava</button></article>':'';
  box.innerHTML=strip+readinessCard()+(db.runProfile?"":onboardCard())+prog+today+rail+detail+(STRAVA.connected?latestDebriefCard():"")+(db.runProfile?fitnessCard():"")+(STRAVA.connected?insightsPanel():"")+bars+rec+shoesPanel()+plan+ultraCard()+connect;
  var on=function(id,fn){var e=document.getElementById(id); if(e)e.addEventListener("click",fn);};
  on("rdySwap",function(){var k=iso(TODAY),p=planFor(k); db.readyApplied[k]={from:{type:p.type,mi:p.mi,note:p.note},ts:Date.now()}; editPlan(k,{type:"easy",mi:Math.min(p.mi,3),note:"swapped: recovery"}); toast("Today is easy now");});
  on("rdyUndo",function(){var k=iso(TODAY),a=db.readyApplied[k]; if(a){editPlan(k,a.from); db.readyApplied[k]={undone:true,from:a.from}; save(); drawRun(); toast("Back to the original plan");}});
  on("insRefresh",function(){INSIGHTS=null; loadInsights(true); drawRun();});
  on("shoeAdd",function(){editShoe(null);});
  Array.prototype.forEach.call(box.querySelectorAll("[data-shoedef]"),function(b){b.addEventListener("click",function(){db.settings.defaultShoe=b.dataset.shoedef; save(); drawRun();});});
  Array.prototype.forEach.call(box.querySelectorAll("[data-shoeedit]"),function(b){b.addEventListener("click",function(){editShoe(b.dataset.shoeedit);});});
  loadInsights(false);
  var obs=document.getElementById("obStart"); if(obs)obs.addEventListener("click",openRunOnboarding);
  var rbb=document.getElementById("rebuildBtn"); if(rbb)rbb.addEventListener("click",openRunOnboarding);
  Array.prototype.forEach.call(box.querySelectorAll(".mood"),function(b){b.addEventListener("click",function(){setFeel(b.dataset.mood,null);});});
  Array.prototype.forEach.call(box.querySelectorAll(".ftag"),function(b){b.addEventListener("click",function(){var cur=feelFor(k)||{tags:[]};var t=(cur.tags||[]).slice();var i=t.indexOf(b.dataset.tag);if(i>=0)t.splice(i,1);else t.push(b.dataset.tag);setFeel(null,t);});});
  Array.prototype.forEach.call(box.querySelectorAll(".rday"),function(b){b.addEventListener("click",function(){runSel=b.dataset.rday;drawRun();});});
  var cb=document.getElementById("stravaConnectBtn"); if(cb)cb.addEventListener("click",stravaConnect);
  Array.prototype.forEach.call(box.querySelectorAll("[data-edit]"),function(b){b.addEventListener("click",function(){openPlanEditor(b.dataset.edit);});});
  Array.prototype.forEach.call(box.querySelectorAll("[data-run]"),function(b){b.addEventListener("click",function(){openRunDetail(+b.dataset.run);});});
  var ar=document.getElementById("addRunBtn"); if(ar)ar.addEventListener("click",function(){openPlanEditor(null);});
  var c=(db.coachToday||{})[k]; if(c)renderTodayCoach(c); else if(!STRAVA.fetchedAt)renderTodayCoach(null); else coachToday(false);
}

/* ---------- RUN DETAIL: every bit of Strava + Apple Health data for one run ---------- */
var RD_CACHE={};
function fmtSec(s){ s=Math.round(s||0); var h=Math.floor(s/3600),m=Math.floor(s%3600/60),x=s%60; return (h?h+":"+String(m).padStart(2,"0"):m)+":"+String(x).padStart(2,"0"); }
// Clock time on the wall, in ms. Strava's local start ends in a misleading "Z", and Safari can't parse
// Health Auto Export's "2026-12-28 07:00:00 -0500", so compare the digits instead of the instants.
function wallTime(s){ var m=/^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)/.exec(s||""); return m?Date.UTC(+m[1],m[2]-1,+m[3],+m[4],+m[5]):NaN; }
function healthWallTime(s){ if(!/Z$/.test(s||""))return wallTime(s); var d=new Date(s); return d.getTime()-d.getTimezoneOffset()*60000; }
function appleMatch(date,startIso){ var day=HEALTH[date]||{}; var t0=wallTime(startIso); var best=null;
  (day.workouts||[]).forEach(function(w){ var tp=(w.type||"").toLowerCase(); if(tp.indexOf("run")<0&&tp.indexOf("jog")<0)return; var dt=Math.abs(healthWallTime(w.start)-t0); if(!isNaN(dt)&&(!best||dt<best.dt))best={w:w,dt:dt}; });
  return (best&&best.dt<45*60000)?best.w:null; }
// Health Auto Export sends a number, {qty,units}, or a list of samples.
function hq(x){ var n=parseFloat(x&&x.qty!=null?x.qty:x); return isNaN(n)||Array.isArray(x)?null:n; }
function openRunDetail(id){
  var el=document.getElementById("runDetail"); if(!el)return;
  el.classList.add("on"); el.setAttribute("aria-hidden","false");
  var body=document.getElementById("rdBody");
  var sum=STRAVA.acts.filter(function(a){return a.id===id;})[0];
  document.getElementById("rdTitle").textContent=sum?sum.name:"Run";
  document.getElementById("rdSub").textContent=sum?(niceDate(sum.date,{weekday:"long",month:"short",day:"numeric"})+" · "+sum.type):"";
  if(RD_CACHE[id]){ renderRunDetail(RD_CACHE[id]); return; }
  body.innerHTML='<div class="skel" style="height:72px;margin-bottom:10px">&nbsp;</div><div class="skel" style="height:120px;margin-bottom:10px">&nbsp;</div><div class="skel" style="height:160px">&nbsp;</div>';
  if(!cfg.url||!cfg.tok){ body.innerHTML='<div class="empty">Connect cloud sync (⤢) first.</div>'; return; }
  fetch(cfg.url.replace(/\/$/,"")+"/strava/activity/"+id,{headers:{"Authorization":"Bearer "+cfg.tok}})
   .then(function(r){return r.ok?r.json():null;})
   .then(function(d){ if(!d||!d.id){ body.innerHTML='<div class="empty">Couldn\'t load this run from Strava.</div>'; return; } RD_CACHE[id]=d; renderRunDetail(d); })
   .catch(function(){ body.innerHTML='<div class="empty">Network error.</div>'; });
}
function closeRunDetail(){ var el=document.getElementById("runDetail"); el.classList.remove("on"); el.setAttribute("aria-hidden","true"); }
function downsample(arr,n){ if(!arr||arr.length<=n)return arr||[]; var out=[],step=arr.length/n; for(var i=0;i<n;i++){ var s=Math.floor(i*step),e=Math.floor((i+1)*step),sum=0,c=0; for(var j=s;j<e&&j<arr.length;j++){sum+=arr[j];c++;} out.push(c?sum/c:arr[s]); } return out; }
function lineChart(xs,ys,opts){
  var W=320,H=110,pl=34,pr=6,pt=8,pb=18; if(!ys||ys.length<3)return "";
  var lo=Math.min.apply(null,ys),hi=Math.max.apply(null,ys); if(hi-lo<1e-6){hi=lo+1;}
  var xmax=xs[xs.length-1]||1;
  var X=function(i){return pl+(W-pl-pr)*(xs[i]/xmax);}, Y=function(v){var q=(v-lo)/(hi-lo); if(opts.invert)q=1-q; return pt+(H-pt-pb)*(1-q);};
  var path=ys.map(function(v,i){return (i?"L":"M")+X(i).toFixed(1)+","+Y(v).toFixed(1);}).join(" ");
  var area=path+" L"+X(ys.length-1).toFixed(1)+","+(H-pb)+" L"+pl+","+(H-pb)+" Z";
  var ticks=[lo,(lo+hi)/2,hi].map(function(v){return '<text x="'+(pl-4)+'" y="'+(Y(v)+3).toFixed(1)+'" text-anchor="end" font-size="8.5" fill="var(--muted)" font-family="var(--mono)">'+opts.fmt(v)+'</text><line x1="'+pl+'" x2="'+(W-pr)+'" y1="'+Y(v).toFixed(1)+'" y2="'+Y(v).toFixed(1)+'" stroke="var(--border)" stroke-width="0.6"/>';}).join("");
  var mileTicks=""; for(var m=1;m<xmax;m++){ var x=pl+(W-pl-pr)*(m/xmax); mileTicks+='<text x="'+x.toFixed(1)+'" y="'+(H-5)+'" text-anchor="middle" font-size="8.5" fill="var(--muted)" font-family="var(--mono)">'+m+'</text>'; }
  return '<svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none" style="width:100%;height:110px;display:block">'+ticks+'<path d="'+area+'" fill="'+opts.color+'" opacity=".12"/><path d="'+path+'" fill="none" stroke="'+opts.color+'" stroke-width="2" stroke-linejoin="round"/>'+mileTicks+'</svg>';
}
function renderRunDetail(d){
  var body=document.getElementById("rdBody"); var st=d.streams||{};
  var tile=function(v,l){return '<div class="ring"><div class="rv num" style="font-size:16px">'+v+'</div><div class="rk">'+l+'</div></div>';};
  var h='';
  h+='<div class="rings" style="grid-template-columns:repeat(3,1fr)">'+tile(d.distanceMi.toFixed(2),"miles")+tile(fmtSec(d.movingSec),"moving")+tile(fmtPace(d.paceSec),"avg pace")+
     (d.avgHr?tile(d.avgHr+(d.maxHr?'<small style="font-size:10px;color:var(--muted)"> / '+d.maxHr+'</small>':''),"avg / max HR"):"")+(d.cadence?tile(d.cadence,"steps/min"):"")+(d.calories?tile(Math.round(d.calories),"kcal (Strava)"):"")+
     tile(d.elevGainFt+"ft","elev gain")+(d.elapsedSec>d.movingSec+20?tile(fmtSec(d.elapsedSec-d.movingSec),"stopped"):"")+(d.sufferScore?tile(d.sufferScore,"relative effort"):"")+
     (d.avgTempC!=null?tile(Math.round(d.avgTempC*9/5+32)+"°","temp"):"")+(d.perceivedExertion!=null?tile(d.perceivedExertion+"/10","RPE"):"")+(d.prs?tile(d.prs,"PRs"):"")+'</div>';
  if(d.description) h+='<div class="focus" style="margin-bottom:12px">'+esc(d.description)+'</div>';
  var aw=appleMatch(d.date,d.start);
  if(aw){ var r=aw.raw||{}, hr0=r.heartRate||{}; var hrA=hq(hr0.avg)||hq(hr0.average)||hq(r.avgHeartRate)||hq(r.heartRateAverage), hrM=hq(hr0.max)||hq(r.maxHeartRate)||hq(r.heartRateMaximum), steps=hq(r.stepCount), up=hq(r.elevationUp);
    h+='<div class="focus" style="margin-bottom:12px;display:flex;flex-wrap:wrap;gap:10px"><b>⌚ Apple Health:</b> <span>'+aw.kcal+' kcal active</span>'+(aw.min?'<span>'+aw.min+' min</span>':'')+(aw.mi!=null?'<span>'+aw.mi+' mi</span>':'')+(hrA?'<span>♥ '+Math.round(hrA)+(hrM?' / '+Math.round(hrM):'')+'</span>':'')+(steps?'<span>'+Math.round(steps)+' steps</span>':'')+(up?'<span>↑ '+Math.round(up)+' '+esc(r.elevationUp.units||"")+'</span>':'')+'</div>'; }
  if(st.distance&&st.distance.length>10){
    var N=220, xs=downsample(st.distance.map(function(m){return m/1609.34;}),N);
    if(st.velocity_smooth){ var pace=downsample(st.velocity_smooth.map(function(v){return v>0.3?Math.min(1200,Math.max(240,1609.34/v)):1200;}),N);
      h+='<section class="panel" style="padding:12px 14px"><h3 style="margin-bottom:6px">Pace <span style="font-weight:600;letter-spacing:0;text-transform:none;color:var(--muted)">· per mile, higher line = faster</span></h3>'+lineChart(xs,pace,{color:"var(--red)",invert:true,fmt:fmtPace})+'</section>'; }
    if(st.heartrate){ var hr=downsample(st.heartrate,N);
      h+='<section class="panel" style="padding:12px 14px"><h3 style="margin-bottom:6px">Heart rate</h3>'+lineChart(xs,hr,{color:"#E0576B",fmt:function(v){return Math.round(v);}})+'</section>'; }
    if(st.altitude){ var alt=downsample(st.altitude.map(function(m){return m*3.281;}),N);
      h+='<section class="panel" style="padding:12px 14px"><h3 style="margin-bottom:6px">Elevation <span style="font-weight:600;letter-spacing:0;text-transform:none;color:var(--muted)">· ft</span></h3>'+lineChart(xs,alt,{color:"var(--gold)",fmt:function(v){return Math.round(v);}})+'</section>'; }
    if(st.cadence){ var cad=downsample(st.cadence.map(function(c){return c*2;}),N);
      h+='<section class="panel" style="padding:12px 14px"><h3 style="margin-bottom:6px">Cadence <span style="font-weight:600;letter-spacing:0;text-transform:none;color:var(--muted)">· steps/min</span></h3>'+lineChart(xs,cad,{color:"#5B8DEF",fmt:function(v){return Math.round(v);}})+'</section>'; }
  }
  if(d.hrZones&&d.hrZones.minutes){ var z=d.hrZones.minutes,tot=z.reduce(function(a,b){return a+b;},0)||1,cols=["#5B8DEF","#4E9F63","#D4A63C","#FF7A18","#C8102E"],names=["Z1 easy","Z2 aerobic","Z3 tempo","Z4 threshold","Z5 max"];
    h+='<section class="panel" style="padding:12px 14px"><h3>Heart rate zones <span style="font-weight:600;letter-spacing:0;text-transform:none;color:var(--muted)">· max '+d.hrZones.maxHrUsed+'</span></h3><div class="zbar">'+z.map(function(m,i){return m>0?'<span style="flex:'+m+';background:'+cols[i]+'"></span>':'';}).join("")+'</div><div class="zlist">'+z.map(function(m,i){return '<div><i style="background:'+cols[i]+'"></i>'+names[i]+'<b class="num">'+m.toFixed(1)+'m · '+Math.round(m/tot*100)+'%</b></div>';}).join("")+'</div></section>'; }
  if(d.splits&&d.splits.length){ var paces=d.splits.filter(function(s){return s.paceSec;}).map(function(s){return s.paceSec;}); var fastest=paces.length?Math.min.apply(null,paces):null;
    h+='<section class="panel" style="padding:12px 14px"><h3>Mile splits</h3><table><thead><tr><th>Mi</th><th style="text-align:right">Pace</th><th style="text-align:right">HR</th><th style="text-align:right">Elev</th></tr></thead><tbody>'+d.splits.map(function(s){return '<tr><td>'+(s.mi<0.95?s.mi.toFixed(2):s.n)+'</td><td class="n"'+(s.paceSec===fastest?' style="color:var(--gold);font-weight:700"':'')+'>'+fmtPace(s.paceSec)+'</td><td class="n">'+(s.avgHr||"—")+'</td><td class="n">'+(s.elevFt>0?"+":"")+s.elevFt+'</td></tr>';}).join("")+'</tbody></table></section>'; }
  if(d.bestEfforts&&d.bestEfforts.length){ h+='<section class="panel" style="padding:12px 14px"><h3>Best efforts</h3><div class="sugchips">'+d.bestEfforts.map(function(e){return '<span class="sugchip" style="cursor:default">'+esc(e.name)+' <b class="num" style="margin-left:6px">'+fmtSec(e.sec)+'</b>'+(e.pr?' <span style="color:var(--gold)">PR'+(e.pr>1?" #"+e.pr:"")+'</span>':'')+'</span>';}).join("")+'</div></section>'; }
  if(d.laps&&d.laps.length>1){ h+='<section class="panel" style="padding:12px 14px"><h3>Laps</h3><table><thead><tr><th>Lap</th><th style="text-align:right">Dist</th><th style="text-align:right">Pace</th><th style="text-align:right">HR</th></tr></thead><tbody>'+d.laps.map(function(l){return '<tr><td>'+l.n+'</td><td class="n">'+l.mi.toFixed(2)+'</td><td class="n">'+fmtPace(l.paceSec)+'</td><td class="n">'+(l.avgHr||"—")+'</td></tr>';}).join("")+'</tbody></table></section>'; }
  var meta=[]; if(d.device)meta.push(d.device); if(d.gear)meta.push(d.gear); if(d.city)meta.push(d.city); if(d.elevHighFt!=null)meta.push("elev "+d.elevLowFt+"–"+d.elevHighFt+" ft"); if(d.start)meta.push("started "+new Date(wallTime(d.start)).toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit",timeZone:"UTC"}));
  if(meta.length) h+='<div class="empty" style="padding:4px 0 12px">'+esc(meta.join(" · "))+'</div>';
  h+='<section class="panel debrief" id="rdDeb"><h3>Rocky\'s breakdown</h3>'+debriefHtml(DEBRIEF[d.id]||{loading:true})+'</section>';
  var curShoe=shoeOf({id:d.id,date:d.date});
  h+='<div class="amtrow" style="margin:0 0 12px;align-items:center"><span class="eyebrow" style="flex:none">Shoes</span><select id="rdShoe" style="flex:1"><option value="">none</option>'+db.shoes.map(function(s){return '<option value="'+s.id+'"'+(s.id===curShoe?' selected':'')+'>'+esc(s.name)+(s.retired?' (retired)':'')+'</option>';}).join("")+'</select></div>';
  h+='<button class="btn gold full" id="rdAsk">💬 Ask Rocky to break this run down</button>';
  body.innerHTML=h;
  getDebrief(d.id,false,function(x){var el=document.getElementById("rdDeb"); if(el)el.innerHTML='<h3>Rocky\'s breakdown</h3>'+debriefHtml(x);});
  document.getElementById("rdShoe").addEventListener("change",function(e){ if(e.target.value)db.runShoe[d.id]=e.target.value; else db.runShoe[d.id]="none"; save(); drawRun(); toast("Shoe saved"); });
  document.getElementById("rdAsk").addEventListener("click",function(){ closeRunDetail(); coachOpen(); var ta=document.getElementById("coachText"); ta.value="Break down my run \""+d.name+"\" on "+d.date+" (Strava id "+d.id+"): splits, heart rate, what went well, what to fix, and how it fits my plan."; coachSend(); });
}
(function(){ var c=document.getElementById("rdClose"); if(c)c.addEventListener("click",closeRunDetail); })();

/* ---------- HOME dashboard ---------- */
var _heroLast=null;
function countUp(el,from,to){
  if(!el)return; if(from===null||from===to||matchMedia("(prefers-reduced-motion: reduce)").matches){el.textContent=to;return;}
  var t0=performance.now(),dur=450;
  (function step(t){var q=Math.min(1,(t-t0)/dur);q=1-Math.pow(1-q,3);el.textContent=Math.round(from+(to-from)*q);if(q<1)requestAnimationFrame(step);})(t0);
}
function drawHome(){
  var box=document.getElementById("homeBody"); if(!box) return;
  var k=iso(TODAY), tg=targets(k), tot=dayTotals(k);
  var hd=HEALTH[k]||{}, burned=Math.round(hd.kcalToday||0), m=hd.metrics||{};
  var eatBack=!!db.settings.eatBack, calTarget=tg.cal+(eatBack?burned:0);
  var remain=calTarget-Math.round(tot.cal), pRemain=tg.p-Math.round(tot.p);
  var over=remain<0;
  // today's workout (freeform: whatever he picked, or nothing yet)
  var li=dayInfo(k), woV;
  if(!li){ woV="Not picked yet · tap to start"; }
  else if(li.rest){ woV="Rest from lifting"; }
  else if(li.cardio){ var e=db.log[k]; woV=li.name+(e&&e.done?" · done ✓":" · not logged"); }
  else { var s=session(k), dn=s.exercises.reduce(function(a,x){return a+Math.min(x.done||0,x.target||0);},0),
        tt=s.exercises.reduce(function(a,x){return a+(x.target||0);},0);
        woV=li.name+(tt?(" · "+dn+"/"+tt+" sets"):" · add exercises")+(isDayDone(k)?" ✓":""); }
  // today's run (plan + Strava + coach card)
  var rp=planFor(k), rd=rp?planDone(rp):null, bonus=(!rp&&runsOn(k).length)?runsOn(k)[0]:null;
  var rV=rp?(planLabel(rp)+(rd?" · done ✓ "+fmtPace(rd.runs[0].paceSec):" · planned")):(bonus?("Bonus run · "+bonus.mi.toFixed(1)+" mi @ "+fmtPace(bonus.paceSec)):"No run on the plan");
  var cc=(db.coachToday||{})[k];
  var goal=racesAll().filter(function(r){return r.goal;})[0];
  // weight
  var w=weighIns(), cur=w.length?w[w.length-1].v:null;
  var wV=cur!==null?(cur.toFixed(1)+" lb · goal 195"):"No weigh-in yet";
  var streak=foodStreak();
  var hStats=[];
  if(m.steps!=null)hStats.push(Math.round(m.steps).toLocaleString()+" steps");
  if(m.move!=null)hStats.push(Math.round(m.move)+" move");
  if(burned)hStats.push(burned+" workout cal");
  var sync=lastSync();
  var greeting=(TODAY.getHours()<12?"Good morning":TODAY.getHours()<18?"Good afternoon":"Good evening");
  function card(view,ic,t,v,sub){return '<button class="homecard" data-go="'+view+'"><span class="hc-ic">'+ic+'</span><span class="hc-main"><span class="hc-t">'+t+'</span><span class="hc-v">'+esc(v)+(sub?'<small style="display:block;color:var(--muted);font-size:12px;margin-top:2px">'+esc(sub)+'</small>':'')+'</span></span><span class="hc-arrow">›</span></button>';}
  box.innerHTML=
    // top block: greeting + hero calories
    '<div class="homeTop">'+
      '<div style="margin:6px 0 12px;color:var(--muted);font-size:13px">'+greeting+', John.'+(streak>=2?' <b style="color:var(--gold)">🔥 '+streak+"-day streak</b>":"")+' <span style="white-space:nowrap">· 🏁 Half in <b class="num" style="color:var(--text)">'+daysUntil(goal.d)+'</b>d</span></div>'+
      '<button class="hero-cal" data-go="food" style="display:block;width:100%;border-width:1px 1px 1px 3px;cursor:pointer;margin-bottom:0">'+
        '<div class="big'+(over?" over":"")+'">'+(over?"+":"")+'<span class="cu">'+Math.abs(remain)+'</span></div>'+
        '<div class="cap">'+(over?"calories over":"calories left")+'</div>'+
        '<div class="sub"><b>'+Math.round(tot.cal)+'</b> / '+calTarget+' kcal &nbsp;·&nbsp; protein <b>'+Math.round(tot.p)+'</b>/'+tg.p+'g'+(pRemain>0?" ("+pRemain+" to go)":" ✓")+'</div>'+
      '</button>'+
    '</div>'+
    // bottom block: quick cards, anchored above the tab bar
    '<div class="homeBottom">'+
      card("run","🏃","Today's run",rV,cc?cc.headline:null)+
      card("train","🏋️","Today's workout",woV)+
      '<div class="homerow">'+card("body","📊","Bodyweight",wV)+card("food","🍽️","Eaten today",Math.round(tot.cal)+" kcal · "+Math.round(tot.p)+"g P")+'</div>'+
      (hStats.length||sync?card("body","⌚","Apple Health",hStats.join(" · ")||"Nothing yet today",sync&&sync.text):"")+
    '</div>';
  var val=Math.abs(remain); countUp(box.querySelector(".hero-cal .cu"),_heroLast,val); _heroLast=val;
}
/* ---- Native shell: Apple Health device-sync panel (only inside the iOS app) ---- */
function nhSend(action){ try{ if(window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.platformHealth){ window.webkit.messageHandlers.platformHealth.postMessage({action:action}); } }catch(e){} }
window.__platformHealth={ state:null, update:function(s){ this.state=s; drawNativeHealth(); } };
function drawNativeHealth(){
  var p=document.getElementById("nativeHealthPanel"); if(!p)return;
  // Hidden: native HealthKit reader can't run under SideStore free signing, so
  // Health data comes via Auto Export (shown in the main card below). Keeping the
  // bridge code + markup in place so it flips back on with a $99 dev-account build.
  p.style.display="none"; return;
  /* eslint-disable no-unreachable */
  if(!window.__isNativeApp){ p.style.display="none"; return; }
  p.style.display="block";
  var s=window.__platformHealth.state;
  var dot=document.getElementById("nhDot"), st=document.getElementById("nhStatus"), sum=document.getElementById("nhSummary");
  if(!s){ dot.style.background="var(--muted)"; st.textContent="Tap Resync to pull your latest Apple Health data."; sum.textContent=""; return; }
  var ok=!!s.connected;
  dot.style.background=ok?"var(--green)":"#E0A64B";
  if(s.error){ st.innerHTML='<b style="color:var(--red)">'+esc(s.error)+'</b>'; }
  else { st.innerHTML=ok?('Connected &middot; last sync <b>'+esc(s.syncedAt||"")+'</b>'):'Not synced yet'; }
  sum.textContent=s.summary||"";
}
(function(){
  function wire(id,act){ var b=document.getElementById(id); if(b)b.addEventListener("click",function(){ nhSend(act); if(act!=="openSettings"){ document.getElementById("nhStatus").textContent="Syncing…"; } }); }
  wire("nhResync","resync"); wire("nhReconnect","reconnect"); wire("nhSettings","openSettings");
  if(window.__isNativeApp){ drawNativeHealth(); nhSend("status"); }
})();
function renderAll(){drawHome();drawRail();drawTrainCard();drawLifts();drawRuns();drawRun();drawWeight();drawFood();drawHealthStats();drawNativeHealth();drawTargets();drawRecipes();updateFoot();}
drawDateBar();
renderAll();
setSync(cfg.url&&cfg.tok?"ok":"");
if(cfg.url&&cfg.tok){ syncNow().then(function(){renderAll();coachToday(false);}); pullHealth(); pullStrava(false); }
// keep Apple Health fresh: on foreground, on Food tab, and every 60s
document.addEventListener("visibilitychange",function(){if(!document.hidden){rollDay();syncNow();pullHealth();pullStrava(false);}});
window.addEventListener("online",syncNow);
function rollDay(){ var n=new Date(); if(iso(n)===iso(TODAY))return; var wasToday=iso(viewing)===iso(TODAY); TODAY=n; if(wasToday){viewing=new Date(n);viewing.setHours(0,0,0,0);} runSel=null; drawDateBar(); renderAll(); }
setInterval(rollDay,60000);
var foodTab=document.querySelector('.tab[data-view="food"]'); if(foodTab)foodTab.addEventListener("click",pullHealth);
setInterval(pullHealth,60000);
setInterval(function(){pullStrava(false);},5*60000);
// back from Strava's Authorize screen (/strava/callback bounces here with ?strava=connected|error)
(function(){ try{ var sp=new URLSearchParams(location.search), s=sp.get("strava"); if(!s)return;
  history.replaceState({},"",location.pathname);
  if(s==="connected"){ toast("Strava connected ✓"); var t=document.querySelector('.tab[data-view="run"]'); if(t)t.click(); pullStrava(true); }
  else toast("Strava connection failed. Try again from ⤢ settings."); }catch(e){} })();

/* ---------- AI Coach (available on every tab) ---------- */
function mdlite(s){ return String(s)
  .replace(/\*\*(.+?)\*\*/g,"$1").replace(/__(.+?)__/g,"$1")
  .replace(/`(.+?)`/g,"$1")
  .replace(/^#{1,6}\s*/gm,"").replace(/^\s*[-*]\s+/gm,"• "); }
function stamp(ms){ return new Date(ms).toLocaleString(undefined,{weekday:"short",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}); }
// turn bare URLs in an (already escaped) string into tappable links that open outside the PWA
function linkify(s){ return s.replace(/(https?:\/\/[^\s<]+[^\s<.,;:)!?\u2019'"])/g,function(u){ var show=u.replace(/^https?:\/\/(www\.)?/,""); if(show.length>48)show=show.slice(0,45)+"…"; return '<a href="'+u+'" target="_blank" rel="noopener" class="clink">'+show+'</a>'; }); }
function coachContext(){
  var k=iso(TODAY), tg=targets(k), tot=dayTotals(k);
  var hd=HEALTH[k]||{}; var burned=Math.round(hd.kcalToday||0);
  var eatBack=!!db.settings.eatBack, calTarget=tg.cal+(eatBack?burned:0);
  var w=weighIns();
  var curWeight=w.length?w[w.length-1].v:START;
  // lifting is freeform: what he picked + logged today, and what he actually trained recently
  var li=dayInfo(k), le=db.log[k]||{};
  var todayW = !li ? {type:"Not chosen yet", note:"He picks Push / Pull / Legs / Shoulders & Arms / Full body / Soccer / Rest when he trains; nothing is prescribed by weekday."}
             : li.rest ? {type:"Rest day"}
             : li.cardio ? {type:li.name, done:!!le.done}
             : {name:li.name, focusArea:li.type, session:(le.exercises||[]).map(function(x){return x.name+" "+(x.done||0)+"/"+(x.target||0)+" sets"+(x.scheme?" ("+x.scheme+")":"");}), finished:!!le.finished};
  return {
    now:stamp(Date.now())+" (America/New_York). This is the CURRENT date and time. User messages are prefixed with the time John sent them.",
    today:k, trainingDay:dtypeFor(k), goal:"247 -> 195 lb cut",
    profile:{ startWeight:START, goalWeight:195, currentWeight:curWeight,
      meetBests:{squat:485,bench:309,deadlift:562}, gymLifts:{squat1RM:385,bench1RM:260},
      training:"Freeform lifting 3-4x/week: he picks the kind of day (push/pull/legs/shoulders&arms/full) and logs exercises as he goes. Soccer usually Wednesday. Running plan lives on the Run tab. Cut targets ~1900 kcal/186g protein training days, 1825/185 rest days." },
    todayWorkout:todayW,
    recentSessions:recentSessions(10),
    calories:{eaten:Math.round(tot.cal),target:calTarget,remaining:calTarget-Math.round(tot.cal)},
    protein:{eaten:Math.round(tot.p),target:tg.p,remaining:tg.p-Math.round(tot.p)},
    carbs:{eaten:Math.round(tot.c),target:tg.c,remaining:tg.c-Math.round(tot.c)},
    fat:{eaten:Math.round(tot.f),target:tg.f,remaining:tg.f-Math.round(tot.f)},
    fiber:{eaten:Math.round(tot.fib),target:tg.fib},
    exerciseBurnedToday:burned, eatBackOn:eatBack,
    foodLoggedToday:foodFor(k).map(function(x){return x.name+(x.amt?(" "+x.amt):"")+" ("+Math.round(x.protein)+"p/"+Math.round(x.cal)+"kcal)";}),
    recentWeights:w.slice(-5).map(function(x){return x.d+": "+x.v+"lb";}),
    recentLifts:db.lifts.slice(-5).map(function(x){return x.lift+" "+x.wt+"x"+x.reps;}),
    todayWorkouts:(hd.workouts||[]).map(function(x){return x.type+" "+x.kcal+"kcal";}),
    loggingStreak:foodStreak(),
    running:(function(){
      var rp=planFor(k), rd=rp?planDone(rp):null, wk=planWeekIndex();
      var since=new Date(TODAY); since.setDate(since.getDate()-14); var sk=iso(since);
      return {
        stravaConnected:STRAVA.connected,
        goalRace:"Invesco QQQ Thanksgiving Half Marathon, Thu 2026-11-26 (2025 result 2:40:50, 11:11/mi). Goal: finish strong, not a PR.",
        planWeek:(wk>=1&&wk<=PLAN_WEEKS)?(wk+" of "+PLAN_WEEKS+" ("+planPhase(wk)+")"):(wk<1?"plan starts "+PLAN_START:"plan complete"),
        planShape:"3 runs/week: Mon easy, Thu quality (tempo/strides), Sat long. Sun legs + Wed soccer unchanged. Long run 4,5,6,5,(PNC 10mi),7,9,11 peak, 7 taper, race.",
        thisWeek:thisWeekPlan().filter(function(x){return x.p;}).map(function(x){return x.k+" "+planLabel(x.p)+(x.done?" (done "+x.done.mi+" mi)":"");}),
        todayPlanned:rp?planLabel(rp)+(rp.note?" ("+rp.note+")":""):null,
        todayDone:rd?rd.runs.map(function(a){return a.mi+" mi @ "+fmtPace(a.paceSec)+(a.hr?" HR "+a.hr:"");}):null,
        feelToday:feelFor(k),
        consecutiveTrainingDays:trainStreak(),
        weeklyMiles:weekMiles(6),
        recentActivities:STRAVA.acts.filter(function(a){return a.date>=sk;}).map(function(a){return a.date+" "+a.type+" "+(a.mi?a.mi+"mi ":"")+Math.round(a.min)+"min"+(a.paceSec?" @"+fmtPace(a.paceSec):"")+(a.hr?" HR"+a.hr:"")+(a.cadence?" cad"+a.cadence:"")+(isGlitch(a)?" (GPS glitch, ignore)":"")+" (id "+a.id+")";}),
        upcomingRaces:racesAll().filter(function(r){return !r.done&&r.d>=k;}).map(function(r){return r.name+" "+r.d+" (in "+daysUntil(r.d)+"d)"+(r.goal?" GOAL":"");}),
        fullPlan:allPlan().filter(function(q){return q.d>=k;}).map(function(q){return q.d+" "+q.type+" "+q.mi+"mi"+(q.note?" ("+q.note+")":"")+(q.edited?" [edited]":"");}),
        readiness:(function(){var r=readiness();return r.level==='none'?'no recovery data yet':{score:r.score,level:r.level,reasons:r.reasons};})(),
        shoes:(function(){var m=shoeMiles();return db.shoes.filter(function(s){return !s.retired;}).map(function(s){return s.name+': '+Math.round(m[s.id]||0)+'/'+s.limit+' mi'+(db.settings.defaultShoe===s.id?' (default)':'');});})(),
        coachProfile:db.runProfile?{goalRace:db.runProfile.goalRace,goalTime:db.runProfile.goalSec?hms(db.runProfile.goalSec):"absolute best",runDays:db.runProfile.days.map(function(d){return DOW_N[d];}),longDay:DOW_N[db.runProfile.longDay],workoutDay:DOW_N[db.runProfile.qualityDay],build:db.runProfile.push?"push":"steady"}:"not onboarded yet (tell him to tap Build my plan on the Run tab)",
        fitness:(function(){var f=runFitness();if(!f)return null;return {basedOn:f.label,predicted:{"5K":hms(predictSec(f.vdot,5000)),"10mi":hms(predictSec(f.vdot,16093.4)),half:hms(predictSec(f.vdot,21097.5))},paces:{easy:zoneTxt("E"),threshold:zoneTxt("T"),interval:zoneTxt("I"),halfPace:zoneTxt(db.runProfile.goalSec?"G":"HM")}};})(),
        todayWorkoutSteps:(rp&&rp.steps)?rp.steps.map(function(s){return stepTxt(s,curZones());}):null,
        editing:"You CAN change single runs with edit_plan (add/move/resize/remove by date), races with edit_race, and regenerate the whole plan with rebuild_plan (new goal time, run days, long/workout day, weekly miles, a new race result). Do it when he asks, confirm what changed."
      };
    })()
  };
}
var COACH_CHIPS=["Should I run today?","How's my running week looking?","How much protein do I have left?","What's my workout today?","Am I overdoing it?","What should I eat for dinner?"];
function coachRender(){
  var box=document.getElementById("coachMsgs");
  if(!db.chat.length){
    box.innerHTML='<div id="coachEmpty">👋 It\'s Rocky. Same one from your computer: I know your training, your plan, your week, and what you tell me here.'+
      '<div class="coachchips">'+COACH_CHIPS.map(function(c){return '<button data-chip="'+esc(c)+'">'+esc(c)+'</button>';}).join("")+'</div></div>';
    Array.prototype.forEach.call(box.querySelectorAll(".coachchips button"),function(b){
      b.addEventListener("click",function(){document.getElementById("coachText").value=b.dataset.chip;coachSend();});
    });
    return;
  }
  box.innerHTML=db.chat.map(function(m){
    var cls=m.role==="user"?"user":(m.role==="act"?"act":"bot");
    return '<div class="cmsg '+cls+'">'+linkify(esc(mdlite(m.content)))+'</div>';
  }).join("");
  box.scrollTop=box.scrollHeight;
}
// live data strip at top of the coach panel (the "data card" always in view)
function drawCoachStrip(){
  var el=document.getElementById("coachStrip"); if(!el)return;
  var k=iso(TODAY), tg=targets(k), tot=dayTotals(k);
  var hd=HEALTH[k]||{}, burned=Math.round(hd.kcalToday||0), eatBack=!!db.settings.eatBack;
  var calLeft=(tg.cal+(eatBack?burned:0))-Math.round(tot.cal), pLeft=tg.p-Math.round(tot.p);
  var w=weighIns(), cur=w.length?w[w.length-1].v:null;
  function cs(v,l){return '<div class="cs"><div class="v">'+v+'</div><div class="l">'+l+'</div></div>';}
  el.innerHTML=cs(calLeft,"cal left")+cs((pLeft>0?pLeft:"✓"),"protein left")+cs(Math.round(burned),"burned")+(cur!==null?cs(cur.toFixed(1),"weight"):"");
}
function coachTone(){ return (db.settings&&db.settings.coachTone)||"encouraging"; }
function drawToneBtn(){ var b=document.getElementById("coachTone"); if(b)b.textContent=coachTone()==="direct"?"Direct":"Encouraging"; }
function coachOpen(){ document.getElementById("coachPanel").classList.add("on"); document.getElementById("coachPanel").setAttribute("aria-hidden","false"); drawCoachStrip(); drawToneBtn(); coachRender(); setTimeout(function(){document.getElementById("coachText").focus();},100); }
function coachClose(){ vStopAll(); document.getElementById("coachPanel").classList.remove("on"); document.getElementById("coachPanel").setAttribute("aria-hidden","true"); }
function coachApply(a){
  if(!a||!a.tool)return null;
  var k=iso(TODAY);
  if(a.tool==="log_food"){
    var items=(a.input&&a.input.items)||[]; if(!items.length)return null;
    items.forEach(function(x){ foodFor(k).push({name:x.name,amt:x.amt||"",cal:+x.cal||0,protein:+x.protein||0,carbs:+x.carbs||0,fat:+x.fat||0,fiber:+x.fiber||0,src:"coach",ts:Date.now()}); });
    var p=items.reduce(function(s,x){return s+(+x.protein||0);},0), c=items.reduce(function(s,x){return s+(+x.cal||0);},0);
    drawFood(); return "✓ Logged "+items.length+" item"+(items.length>1?"s":"")+" · "+Math.round(c)+" kcal / "+Math.round(p)+"g protein";
  }
  if(a.tool==="log_weight"){ var lb=+a.input.lb; if(!lb)return null; db.weights=db.weights.filter(function(x){return x.d!==k;}); db.weights.push({d:k,v:lb}); drawWeight(); return "✓ Logged weight "+lb+" lb"; }
  if(a.tool==="log_lift"){ var i=a.input; if(!i.lift)return null; db.lifts.push({lift:i.lift,wt:+i.wt||0,reps:+i.reps||0,d:k,ts:Sync.stamp(db)}); drawLifts(); return "✓ Logged "+i.lift+" "+(+i.wt||0)+"×"+(+i.reps||0); }
  if(a.tool==="remember"){ var n=(a.input.note||"").trim(); if(!n)return null; if(db.memory.indexOf(n)<0)db.memory.push(n); return "🧠 Saved to memory: "+n; }
  if(a.tool==="edit_plan"){ var ch=(a.input&&a.input.changes)||[]; if(!ch.length)return null; var notes=[];
    ch.forEach(function(c){ if(!c||!/^\d{4}-\d{2}-\d{2}$/.test(c.date||""))return;
      if(c.remove){ editPlan(c.date,null); notes.push("removed "+c.date); return; }
      if(c.moveTo&&/^\d{4}-\d{2}-\d{2}$/.test(c.moveTo)){ var cur=planFor(c.date); editPlan(c.date,null); editPlan(c.moveTo,{type:c.type||(cur&&cur.type),mi:c.mi!=null?c.mi:(cur&&cur.mi),note:c.note!=null?c.note:(cur&&cur.note)}); notes.push(c.date.slice(5)+" → "+c.moveTo.slice(5)); return; }
      editPlan(c.date,{type:c.type,mi:c.mi,note:c.note}); notes.push(c.date.slice(5)+": "+(c.type||"")+" "+(c.mi!=null?c.mi+" mi":"")); });
    return notes.length?("🗓️ Plan updated · "+notes.join(" · ")):null; }
  if(a.tool==="rebuild_plan"){ var ip=a.input||{}; if(!db.runProfile)return "Tap Build my plan on the Run tab first, then I can rebuild it.";
    var P=db.runProfile, DN={sun:0,mon:1,tue:2,wed:3,thu:4,fri:5,sat:6}, dn=function(x){return DN[String(x).slice(0,3).toLowerCase()];};
    if(ip.goalTime==="best")P.goalSec=null; else if(ip.goalTime&&parseHms(ip.goalTime))P.goalSec=parseHms(ip.goalTime);
    if(ip.runDays&&ip.runDays.length){var ds=ip.runDays.map(dn).filter(function(x){return x!=null;}); if(ds.length>=2)P.days=ds;}
    if(ip.longDay&&dn(ip.longDay)!=null)P.longDay=dn(ip.longDay); if(ip.workoutDay&&dn(ip.workoutDay)!=null)P.qualityDay=dn(ip.workoutDay);
    if(P.days.indexOf(P.longDay)<0)P.longDay=P.days[P.days.length-1]; if(P.days.indexOf(P.qualityDay)<0)P.qualityDay=P.days[0];
    if(ip.weeklyMi)P.weeklyMi=+ip.weeklyMi; if(ip.longMi)P.longMi=+ip.longMi; if(ip.push!=null)P.push=!!ip.push;
    if(ip.resultDist&&ip.resultTime&&DIST_M[ip.resultDist]&&parseHms(ip.resultTime))P.ref={m:DIST_M[ip.resultDist],sec:parseHms(ip.resultTime),label:ip.resultDist+" in "+ip.resultTime,dist:ip.resultDist,manual:true,date:k};
    rebuildRunPlan(true); return "🗓️ Plan rebuilt · "+db.genPlan.filter(function(q){return q.d>=k;}).length+" runs to go"; }
  if(a.tool==="edit_race"){ var r=a.input||{}; if(!r.name)return null; if(r.remove){editRace(r.name,null);return "🏁 Removed race: "+r.name;} var chg={}; if(r.date)chg.d=r.date; if(r.where)chg.where=r.where; if(r.dist)chg.dist=r.dist; if(r.goal!=null)chg.goal=!!r.goal; if(r.done!=null)chg.done=!!r.done; if(r.result)chg.result=r.result; editRace(r.name,chg); return "🏁 Race updated: "+r.name+(r.date?" → "+r.date:""); }
  if(a.tool==="log_feel"){ var md=String(a.input.mood||"").toLowerCase(); if(!MOODS.some(function(m){return m[0]===md;}))return null; var tg=(a.input.tags||[]).map(String).slice(0,6); db.feel=db.feel||{}; db.feel[k]={mood:md,tags:tg,ts:Date.now()}; drawRun(); setTimeout(function(){coachToday(true);},50); return "🏃 Logged how you feel: "+md+(tg.length?" · "+tg.join(", "):""); }
  return null;
}
var coachBusy=false;
function coachSend(viaVoice){
  if(coachBusy)return;
  viaVoice=viaVoice===true;
  var ta=document.getElementById("coachText"), text=ta.value.trim(); if(!text)return;
  if(!cfg.url||!cfg.tok){ db.chat.push({role:"bot",content:"Connect cloud sync first (⤢ up top) — the coach runs through your synced backend."}); coachRender(); return; }
  db.chat.push({role:"user",content:text,ts:Date.now()}); ta.value=""; ta.style.height="auto";
  coachBusy=true; coachRender();
  var box=document.getElementById("coachMsgs");
  var think=document.createElement("div"); think.className="cmsg think"; think.textContent="Rocky is thinking…"; box.appendChild(think); box.scrollTop=box.scrollHeight;
  var apiMsgs=db.chat.filter(function(m){return m.role==="user"||m.role==="assistant";}).map(function(m){return {role:m.role==="assistant"?"assistant":"user",content:(m.role==="user"&&m.ts?("["+stamp(m.ts)+"] "):"")+m.content};});
  fetch(cfg.url.replace(/\/$/,"")+"/ai/chat",{method:"POST",
    headers:{"Authorization":"Bearer "+cfg.tok,"Content-Type":"application/json"},
    body:JSON.stringify({messages:apiMsgs,context:coachContext(),memory:db.memory,tone:coachTone(),voice:viaVoice})})
   .then(function(r){return r.ok?r.json():r.text().then(function(t){throw new Error(t);});})
   .then(function(out){
     if(out.reply) db.chat.push({role:"assistant",content:out.reply,ts:Date.now()});
     (out.actions||[]).forEach(function(a){ var note=coachApply(a); if(note) db.chat.push({role:"act",content:note,ts:Date.now()}); });
     save(); coachBusy=false; coachRender(); drawCoachStrip();
     if(out.reply && (viaVoice || voiceOn())) vSpeak(out.reply, viaVoice && VOICE.loop);
   })
   .catch(function(e){ coachBusy=false; db.chat.push({role:"bot",content:"Something went wrong reaching the coach. Try again."}); coachRender(); if(viaVoice) vSpeak("Sorry, I couldn't reach the server. Try again.",false); });
}
document.getElementById("coachFab").addEventListener("click",coachOpen);
document.getElementById("coachClose").addEventListener("click",coachClose);
document.getElementById("coachSend").addEventListener("click",function(){coachSend(false);});
document.getElementById("coachTone").addEventListener("click",function(){db.settings.coachTone=(coachTone()==="direct")?"encouraging":"direct";save();drawToneBtn();toast("Coach tone: "+(coachTone()==="direct"?"Direct":"Encouraging"));});
(function(){ var ta=document.getElementById("coachText");
  ta.addEventListener("input",function(){ ta.style.height="auto"; ta.style.height=Math.min(120,ta.scrollHeight)+"px"; });
  ta.addEventListener("keydown",function(e){ if(e.key==="Enter"&&!e.shiftKey){ e.preventDefault(); coachSend(); } });
})();


/* ---------- Voice: talk to Rocky, Rocky talks back (free, on-device) ----------
   Speech in  = Web Speech recognition (Safari/Chrome).  Speech out = speechSynthesis.
   Voice style: calm, smooth female, Australian/British (EV-like style, not an imitation of anyone).
   Tap 🎙️ once = conversation mode: Rocky answers out loud, then listens again. Tap again to stop. */
var VOICE={rec:null,listening:false,speaking:false,loop:false,voice:null,unlocked:false};
var VOICE_PREF=["Daniel","Arthur","Oliver","Rocko","Reed","Aaron","Fred","Alex","Tom"];
function voiceOn(){ return !!(db.settings&&db.settings.voiceReplies); }
function vPickVoice(){
  if(!("speechSynthesis" in window))return null;
  var vs=speechSynthesis.getVoices()||[]; if(!vs.length)return null;
  var want=db.settings&&db.settings.voiceName;
  if(want){ var w=vs.find(function(v){return v.name===want;}); if(w)return w; }
  function score(v){ var n=v.name, sc=0, i=VOICE_PREF.findIndex(function(p){return n.indexOf(p)===0;});
    if(i>=0)sc+=100-i*5; if(/en[-_]GB/i.test(v.lang))sc+=20; else if(/en[-_](US|AU)/i.test(v.lang))sc+=10; else if(/^en/i.test(v.lang))sc+=1; else sc-=200;
    if(/premium|enhanced|natural/i.test(n))sc+=40; return sc; }
  return vs.slice().sort(function(a,b){return score(b)-score(a);})[0]||null;
}
if("speechSynthesis" in window){ speechSynthesis.onvoiceschanged=function(){ VOICE.voice=vPickVoice(); }; setTimeout(function(){VOICE.voice=vPickVoice();},300); }
function vClean(t){
  return String(t||"").replace(/https?:\/\/\S+/g,"").replace(/^Sources:[\s\S]*$/m,"")
    .replace(/[*_#`>|]/g,"").replace(/\[(.*?)\]\(.*?\)/g,"$1")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu,"").replace(/\s*[—–]\s*/g,", ")
    .replace(/\n{2,}/g,". ").replace(/\n/g,", ").replace(/\s{2,}/g," ").trim();
}
var SILENT_MP3="data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA//tQxAADB8AhSmxhIIEVCSiJrDCQBTcu3UrAIwUdkRgQbFAZC1CQEwTJ9mjRvBA4UOLD8nKVOWfh+UlK3z/177OXrfOdKl7pyn3Xf//WreyTRUoAWgBgkOAGbZHBgG1OF6zM82DWbZaUmMBptgQhGjsyYqc9ae9XFz280948NMBWInljyzsNRFLPWdnZGWrddDsjK1unuSrVN9jJsK8KuQtQCtMBjCEtImISdNKJOopIpBFpNSMbIHCSRpRR5iakjTiyzLhchUUBwCgyKiweBv/7UsQbg8isVNoMPMjAAAA0gAAABEVFGmgqK////9bP/6XCykxBTUUzLjEwMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq";
function vUnlock(){
  if(!VOICE.audio){ VOICE.audio=new Audio(); VOICE.audio.playsInline=true; }
  if(!VOICE.audioUnlocked){ try{ VOICE.audio.src=SILENT_MP3; var p=VOICE.audio.play(); if(p&&p.then)p.then(function(){VOICE.audioUnlocked=true;}).catch(function(){}); }catch(e){} }
  if(VOICE.unlocked||!("speechSynthesis" in window))return; try{ var u=new SpeechSynthesisUtterance(" "); u.volume=0; speechSynthesis.speak(u); VOICE.unlocked=true; }catch(e){} }
function vMic(state){ var b=document.getElementById("coachMic"); if(!b)return; b.classList.toggle("listening",state==="listen"); b.classList.toggle("speaking",state==="speak"); b.textContent=state==="listen"?"👂":(state==="speak"?"🔊":"🎙️"); }
function vEngine(){ return (db.settings&&db.settings.voiceEngine)||"device"; }
function vSpeak(text,thenListen){
  if(vEngine()==="eleven" && db.settings.elevenVoiceId && cfg.url && cfg.tok){ return vSpeakEleven(text,thenListen); }
  return vSpeakDevice(text,thenListen);
}
function vSpeakEleven(text,thenListen){
  var t=vClean(text); if(!t){ if(thenListen)vListen(); return; }
  vStopSpeaking(); VOICE.speaking=true; vMic("speak");
  var a=VOICE.audio||(VOICE.audio=new Audio()); a.playsInline=true;
  fetch(cfg.url.replace(/\/$/,"")+"/ai/tts",{method:"POST",headers:{"Authorization":"Bearer "+cfg.tok,"Content-Type":"application/json"},body:JSON.stringify({text:t,voiceId:db.settings.elevenVoiceId})})
   .then(function(r){ if(!r.ok)throw new Error("tts "+r.status); return r.blob(); })
   .then(function(b){
     if(!VOICE.speaking)return;
     if(VOICE.url)URL.revokeObjectURL(VOICE.url); VOICE.url=URL.createObjectURL(b);
     a.onended=function(){ VOICE.speaking=false; vMic(""); if(thenListen&&VOICE.loop)setTimeout(vListen,250); };
     a.onerror=function(){ VOICE.speaking=false; vSpeakDevice(text,thenListen); };
     a.src=VOICE.url; var pr=a.play(); if(pr&&pr.catch)pr.catch(function(){ VOICE.speaking=false; vSpeakDevice(text,thenListen); });
   })
   .catch(function(){ VOICE.speaking=false; vSpeakDevice(text,thenListen); });  // no key / quota out / offline: free voice
}
function vSpeakDevice(text,thenListen){
  if(!("speechSynthesis" in window)){ if(thenListen)vListen(); return; }
  var t=vClean(text); if(!t){ if(thenListen)vListen(); return; }
  speechSynthesis.cancel();
  // split into sentences so long replies don't get cut off on iOS
  var parts=t.match(/[^.!?]+[.!?]*/g)||[t], i=0;
  VOICE.voice=VOICE.voice||vPickVoice(); VOICE.speaking=true; vMic("speak");
  (function next(){
    if(!VOICE.speaking)return;
    if(i>=parts.length){ VOICE.speaking=false; vMic(""); if(thenListen&&VOICE.loop)setTimeout(vListen,250); return; }
    var u=new SpeechSynthesisUtterance(parts[i++].trim());
    if(VOICE.voice){ u.voice=VOICE.voice; u.lang=VOICE.voice.lang; }
    u.rate=1.0; u.pitch=1.0;
    u.onend=next; u.onerror=next; speechSynthesis.speak(u);
  })();
}
function vStopSpeaking(){ VOICE.speaking=false; if("speechSynthesis" in window)speechSynthesis.cancel(); if(VOICE.audio){ try{VOICE.audio.pause();}catch(e){} } vMic(""); }
function vStopAll(){ VOICE.loop=false; vStopSpeaking(); if(VOICE.rec){ try{VOICE.rec.abort();}catch(e){} } VOICE.listening=false; vMic(""); }
function vListen(){
  var SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SR){ VOICE.loop=false; toast("Voice input isn't supported here. Use the 🎤 on your keyboard instead."); return; }
  if(coachBusy)return;
  var ta=document.getElementById("coachText"), rec=new SR(), finalText="", silence=null;
  rec.lang="en-US"; rec.interimResults=true; rec.continuous=true; rec.maxAlternatives=1;
  VOICE.rec=rec; VOICE.listening=true; vMic("listen");
  function done(){ clearTimeout(silence); try{rec.stop();}catch(e){} }
  rec.onresult=function(e){ var interim=""; for(var k=e.resultIndex;k<e.results.length;k++){ var r=e.results[k]; if(r.isFinal)finalText+=r[0].transcript+" "; else interim+=r[0].transcript; }
    ta.value=(finalText+interim).trim(); ta.dispatchEvent(new Event("input"));
    clearTimeout(silence); silence=setTimeout(done,1600); };  // ~1.6s of quiet = you're done talking
  rec.onerror=function(e){ if(e.error==="not-allowed"||e.error==="service-not-allowed"){ VOICE.loop=false; toast("Mic blocked. Allow microphone access for this app in Settings."); } };
  rec.onend=function(){ VOICE.listening=false; vMic(""); var t=ta.value.trim();
    if(t){ coachSend(true); } else { VOICE.loop=false; } };
  try{ rec.start(); }catch(e){ VOICE.listening=false; vMic(""); }
}
document.getElementById("coachMic").addEventListener("click",function(){
  vUnlock();
  if(VOICE.listening||VOICE.speaking||VOICE.loop){ vStopAll(); return; }   // tap again = stop
  VOICE.loop=true; vListen();
});
function drawVoiceBtn(){ var b=document.getElementById("coachVoice"); if(!b)return;
  var nm=vEngine()==="eleven"&&db.settings.elevenVoiceName?db.settings.elevenVoiceName:"iPhone";
  b.textContent="Voice: "+nm; }
var ELEVEN_PREF=["Brian","Daniel","George","Adam","Bill","Chris","Eric","Roger","Liam","Will","Callum","Charlie"];
function voiceSheet(){
  vUnlock();
  var old=document.getElementById("voiceSheet"); if(old)old.remove();
  var el=document.createElement("div"); el.id="voiceSheet";
  el.style.cssText="position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.55);display:flex;align-items:flex-end;justify-content:center";
  el.innerHTML='<div style="width:100%;max-width:520px;max-height:78vh;overflow:auto;background:var(--surface);border-radius:18px 18px 0 0;padding:18px 16px calc(18px + env(safe-area-inset-bottom));box-shadow:0 -10px 40px rgba(0,0,0,.4)">'
    +'<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px"><b style="font-size:17px">Rocky\'s voice</b><button id="vsClose" style="background:none;border:none;color:var(--muted);font-size:24px">×</button></div>'
    +'<label style="display:flex;justify-content:space-between;align-items:center;padding:12px 0;border-bottom:1px solid var(--border)"><span>Read every reply out loud<br><small style="color:var(--muted)">Off = only talks back when you use 🎙️</small></span><input id="vsOn" type="checkbox" '+(voiceOn()?"checked":"")+' style="width:22px;height:22px"></label>'
    +'<div id="vsList" style="padding-top:8px;color:var(--muted)">Loading voices…</div></div>';
  document.body.appendChild(el);
  function close(){ el.remove(); drawVoiceBtn(); }
  el.addEventListener("click",function(e){ if(e.target===el)close(); });
  el.querySelector("#vsClose").addEventListener("click",close);
  el.querySelector("#vsOn").addEventListener("change",function(e){ db.settings.voiceReplies=e.target.checked; save(); drawVoiceBtn(); });
  var list=el.querySelector("#vsList");
  function row(id,name,sub,on){ return '<div class="vsrow" data-id="'+id+'" style="display:flex;align-items:center;gap:10px;padding:12px;margin:6px 0;border-radius:12px;border:1px solid '+(on?"var(--gold)":"var(--border)")+';background:var(--surface-2);cursor:pointer">'
    +'<div style="flex:1"><div style="color:var(--text);font-weight:600">'+name+(on?' <span style="color:var(--gold)">✓</span>':'')+'</div><small style="color:var(--muted)">'+sub+'</small></div>'
    +'<button class="vsplay" data-id="'+id+'" style="flex:none;width:40px;height:40px;border-radius:50%;border:1px solid var(--border);background:var(--surface);font-size:15px">▶</button></div>'; }
  function pick(id,name){
    if(id==="device"){ db.settings.voiceEngine="device"; } else { db.settings.voiceEngine="eleven"; db.settings.elevenVoiceId=id; db.settings.elevenVoiceName=name; }
    save(); drawVoiceBtn(); load();
  }
  var VOICES=[];
  function load(){
    var cur=vEngine()==="eleven"?db.settings.elevenVoiceId:"device";
    var h=row("device","iPhone voice","Free, works offline, more robotic",cur==="device");
    if(!VOICES.length){ list.innerHTML=h+'<p style="margin:12px 4px;font-size:13px">ElevenLabs voices show up here once the API key is added on the server.</p>'; }
    else list.innerHTML=h+VOICES.map(function(v){ var L=v.labels||{}; return row(v.id,v.name,[L.accent,L.age,L.description||L["use case"]||L.use_case].filter(Boolean).join(" · ")||"ElevenLabs",cur===v.id); }).join("");
    list.querySelectorAll(".vsrow").forEach(function(r){ r.addEventListener("click",function(e){ if(e.target.closest(".vsplay"))return; var v=VOICES.find(function(x){return x.id===r.dataset.id;}); pick(r.dataset.id,v?v.name:"iPhone"); }); });
    list.querySelectorAll(".vsplay").forEach(function(b){ b.addEventListener("click",function(){
      vStopSpeaking(); var id=b.dataset.id;
      if(id==="device"){ vSpeakDevice("Hey John. This is the free iPhone voice.",false); return; }
      var v=VOICES.find(function(x){return x.id===id;}); var a=VOICE.audio||(VOICE.audio=new Audio());
      if(v&&v.preview){ a.src=v.preview; a.play().catch(function(){}); }
    }); });
  }
  if(!cfg.url||!cfg.tok){ load(); return; }
  fetch(cfg.url.replace(/\/$/,"")+"/ai/voices",{headers:{"Authorization":"Bearer "+cfg.tok}}).then(function(r){return r.json();}).then(function(d){
    var vs=(d.voices||[]);
    var male=vs.filter(function(v){ return !v.labels||!v.labels.gender||/male/i.test(v.labels.gender)&&!/female/i.test(v.labels.gender); });
    male.sort(function(a,b){ var ia=ELEVEN_PREF.indexOf(a.name), ib=ELEVEN_PREF.indexOf(b.name); return (ia<0?99:ia)-(ib<0?99:ib); });
    VOICES=male;
    if(d.configured&&VOICES.length&&!db.settings.elevenVoiceId){ pick(VOICES[0].id,VOICES[0].name); return; }  // first time: default to the deepest pick
    load();
  }).catch(function(){ load(); });
}
document.getElementById("coachVoice").addEventListener("click",voiceSheet);
drawVoiceBtn();

/* PWA */
if("serviceWorker" in navigator){ navigator.serviceWorker.register("sw.js?v=44").catch(function(){}); }

/* ---------- auto-update: tell John when a new version is live ---------- */
var APPVER=52; // bump this + version.json + ?v= on every release
function checkUpdate(){
  fetch("version.json?t="+Date.now(),{cache:"no-store"})
   .then(function(r){return r.ok?r.json():null;})
   .then(function(j){ if(j && j.v && j.v>APPVER){ document.getElementById("updateBar").classList.add("on"); } })
   .catch(function(){});
}
function doUpdate(){
  var btn=document.getElementById("updateGo"); if(btn)btn.textContent="Updating…";
  var jobs=[];
  if(window.caches){ jobs.push(caches.keys().then(function(ks){return Promise.all(ks.map(function(k){return caches.delete(k);}));})); }
  if(navigator.serviceWorker){ jobs.push(navigator.serviceWorker.getRegistrations().then(function(rs){return Promise.all(rs.map(function(x){return x.unregister();}));})); }
  // Only reload AFTER caches + SW are actually cleared (avoids the half-update race).
  Promise.all(jobs).then(function(){ location.reload(); }).catch(function(){ location.reload(); });
}
document.getElementById("updateGo").addEventListener("click",doUpdate);
checkUpdate();
document.addEventListener("visibilitychange",function(){if(!document.hidden)checkUpdate();});
setInterval(checkUpdate,120000);
})();
