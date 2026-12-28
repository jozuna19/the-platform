/* Merges this device's state with the cloud copy. Pure functions: no DOM, network or storage.
 *
 * One rule above the rest: a record that is merely missing from one copy is never removed.
 * Only a tombstone in meta.deleted, written when John taps a delete button, removes a record.
 * That keeps an empty device, a stale tab or a lagging KV read from erasing anything.
 *
 * `base` is the document this device last saw in the cloud. It tells an edit apart from a
 * stale value when both copies hold the same field.
 */
(function(){
"use strict";

function isObj(x){ return !!x&&typeof x==="object"&&!Array.isArray(x); }
function clone(x){ return x===undefined?undefined:JSON.parse(JSON.stringify(x)); }
function json(x){ return JSON.stringify(x===undefined?null:x); }

function same(a,b){
  if(a===b) return true;
  if(!a||!b||typeof a!=="object"||typeof b!=="object"||Array.isArray(a)!==Array.isArray(b)) return false;
  var ka=Object.keys(a), kb=Object.keys(b);
  return ka.length===kb.length&&ka.every(function(k){ return Object.prototype.hasOwnProperty.call(b,k)&&same(a[k],b[k]); });
}

/* Arrays of records, merged record by record. Every other array is replaced whole. */
var LISTS={
  lifts:function(x){ return json([x.d,x.lift,x.wt,x.reps,x.ts||0]); },
  runs:function(x){ return json([x.d,x.mi,x.t,x.ts||0]); },
  waist:json,
  weights:function(x){ return String(x.d); },
  meals:function(x){ return json([x.name,x.items]); },
  recipes:function(x){ return json([x.name,x.per]); },
  chat:function(x){ return json([x.role,x.ts||0,x.content]); },
  memory:json,
  shoes:function(x){ return String(x.id); }
};
function foodKey(x){ return json([x.ts||0,x.name,x.amt,x.cal]); }
function exerciseKey(x){ return String(x.name).toLowerCase(); }
function listKey(path){
  if(Object.prototype.hasOwnProperty.call(LISTS,path)) return LISTS[path];
  if(/^food\.[^.]+$/.test(path)) return foodKey;
  if(/^log\.[^.]+\.exercises$/.test(path)) return exerciseKey;
  return null;
}
/* objects that only make sense whole */
var ATOMIC=/^(runProfile|(runPlan|feel|coachToday|readyApplied)\.[^.]+)$/;

/* a value that carries no information, such as a default filled in while drawing a screen */
function isBlank(x){ return x===null||x===false||x===0||x===""||(Array.isArray(x)&&!x.length); }

/* Device clocks drift, so never stamp earlier than anything already seen. */
function stamp(db){ return Math.max(Date.now(),((db.meta&&db.meta.updated)||0)+1); }

/* every day kind any build has written (src/domain/training.ts DAY_KINDS, app.js DAY_KINDS) */
var KINDS={push:1,pull:1,legs:1,arms:1,full:1,soccer:1,rest:1};

var OBJECT_FIELDS=["log","food","dtype","feel","coachToday","runPlan","races","stack"];
var LIST_FIELDS=["weights","waist","lifts","runs","meals","chat","memory","recipes"];
/* chat is a rolling window: every device keeps the same newest messages, so the cloud copy stays small */
var CHAT_MAX=100;

/* a number, or a numeric string as an older copy may hold it; anything else is null */
function num(x){
  if(typeof x==="number") return isFinite(x)?x:null;
  if(typeof x==="string"&&x.trim()!==""&&isFinite(+x)) return +x;
  return null;
}
function str(x){ return typeof x==="string"; }
/* numeric fields that are present but unreadable become 0, so arithmetic on them can never give NaN */
function fixNumbers(x,keys){ keys.forEach(function(k){ if(k in x&&x[k]!==undefined&&(typeof x[k]!=="number"||!isFinite(x[k]))){ var n=num(x[k]); x[k]=n===null?0:n; } }); return x; }
function isFood(x){ return isObj(x)&&str(x.name); }
function fixFood(x){ return fixNumbers(x,["cal","protein","carbs","fat","fiber"]); }

/* Records that cannot be read (null, a string where a record belongs, a record without its key fields)
 * are dropped, and numbers stored as strings are read as numbers. Shapes the app wrote are untouched. */
var RECORD={
  lifts:function(x){ return isObj(x)&&str(x.lift)&&str(x.d)?fixNumbers(x,["wt","reps"]):null; },
  runs:function(x){
    if(!isObj(x)||!str(x.d)||num(x.mi)===null) return null;
    if(typeof x.t==="number") x.t=String(x.t);
    return fixNumbers(x,["mi"]);
  },
  weights:function(x){ return isObj(x)&&str(x.d)&&num(x.v)!==null?fixNumbers(x,["v"]):null; },
  meals:function(x){ return isObj(x)&&str(x.name)&&Array.isArray(x.items)?(x.items=x.items.filter(isFood).map(fixFood),x):null; },
  recipes:function(x){ return isObj(x)&&str(x.name)&&isObj(x.per)?(fixNumbers(x.per,["cal","protein","carbs","fat","fiber"]),x):null; },
  chat:function(x){ return isObj(x)&&str(x.role)&&str(x.content)?x:null; },
  memory:function(x){ return str(x)?x:null; },
  waist:function(x){ return x===null||x===undefined?null:x; }
};

/* Daily Stack: stack[day] = {creatine, creatineTs, electrolytes, electrolytesTs, ts}.
 * Each habit carries the time it was last tapped, so the newer tap wins per habit, an uncheck included. */
var HABITS=["creatine","electrolytes"];
function cleanStackDay(e){
  HABITS.forEach(function(h){
    if(h in e&&typeof e[h]!=="boolean") delete e[h];
    var t=h+"Ts";
    if(t in e&&num(e[t])===null) delete e[t]; else if(t in e) e[t]=num(e[t]);
  });
  if("ts" in e&&num(e.ts)===null) delete e.ts; else if("ts" in e) e.ts=num(e.ts);
  return e;
}
/* a habit's own tap time; never the day's ts, which another habit's tap may have moved */
function habitAt(e,h){ return num(e[h+"Ts"])||0; }
function sameHabit(a,b,h){ return isObj(a)&&isObj(b)&&a[h]===b[h]&&habitAt(a,h)===habitAt(b,h); }
function mergeStackDay(base,mine,theirs,path,ctx){
  var out=mergeObject(base,mine,theirs,path,ctx); // keeps any field a newer build adds
  HABITS.forEach(function(h){
    var t=h+"Ts", inMine=typeof mine[h]==="boolean", inTheirs=typeof theirs[h]==="boolean";
    if(!inMine&&!inTheirs) return;
    var pick;
    if(!inTheirs) pick=mine;
    else if(!inMine) pick=theirs;
    else{
      var am=habitAt(mine,h), at=habitAt(theirs,h);
      if(sameHabit(mine,theirs,h)) pick=mine;
      else if(sameHabit(mine,base,h)) pick=theirs; // only theirs changed since the last sync
      else if(sameHabit(theirs,base,h)) pick=mine;
      else pick=am>at?mine:at>am?theirs:mine[h]===theirs[h]?mine:ctx.preferMine?mine:theirs;
    }
    out[h]=pick[h];
    if(pick[t]!==undefined) out[t]=pick[t]; else delete out[t];
  });
  var ts=Math.max(num(mine.ts)||0,num(theirs.ts)||0);
  if(ts) out.ts=ts;
  return out;
}
function cleanList(list,fix){ return list.map(function(x){ return fix(x); }).filter(function(x){ return x!==null; }); }
function cleanMap(o,ok){ Object.keys(o).forEach(function(k){ if(!ok(o[k])) delete o[k]; }); }
function orNull(x){ return x===null||isObj(x); }

function normalize(d){
  if(!isObj(d)) d={};
  OBJECT_FIELDS.forEach(function(k){ if(!isObj(d[k])) d[k]={}; });
  LIST_FIELDS.forEach(function(k){ d[k]=Array.isArray(d[k])?cleanList(d[k],RECORD[k]):[]; });
  if(d.chat.length>CHAT_MAX) d.chat=d.chat.slice(-CHAT_MAX);
  Object.keys(d.food).forEach(function(day){
    if(Array.isArray(d.food[day])) d.food[day]=d.food[day].filter(isFood).map(fixFood);
    else delete d.food[day]; // a day is a list of foods; anything else cannot be drawn or merged
  });
  Object.keys(d.log).forEach(function(day){
    var e=d.log[day];
    if(!isObj(e)){ delete d.log[day]; return; }
    if(e.kind!==undefined&&e.kind!==null&&!(typeof e.kind==="string"&&Object.prototype.hasOwnProperty.call(KINDS,e.kind))) delete e.kind; // a kind no build knows can't be drawn
    if("exercises" in e&&e.exercises!==undefined){
      if(!Array.isArray(e.exercises)) delete e.exercises;
      else e.exercises=e.exercises.filter(function(x){ return isObj(x)&&str(x.name); }).map(function(x){ return fixNumbers(x,["target","done"]); });
    }
  });
  cleanMap(d.dtype,function(v){ return v==="train"||v==="rest"; });
  ["feel","coachToday","runPlan","races"].forEach(function(k){ cleanMap(d[k],orNull); });
  cleanMap(d.stack,isObj);
  Object.keys(d.stack).forEach(function(day){ cleanStackDay(d.stack[day]); });
  if(!isObj(d.meta)) d.meta={};
  d.meta.updated=num(d.meta.updated)||0;
  if(!isObj(d.meta.deleted)) d.meta.deleted={};
  cleanMap(d.meta.deleted,function(v){ return typeof v==="number"&&isFinite(v); });
  if(!isObj(d.settings)) d.settings={eatBack:false};
  d.runProfile=isObj(d.runProfile)?d.runProfile:null;
  d.genPlan=Array.isArray(d.genPlan)?d.genPlan.filter(function(p){ return isObj(p)&&str(p.d); }):null;
  if(d.genPlan&&!d.genPlan.length) d.genPlan=null;
  d.shoes=Array.isArray(d.shoes)?d.shoes.filter(function(x){ return isObj(x)&&str(x.id); }):null;
  if(d.runShoe!==undefined){ if(isObj(d.runShoe)) cleanMap(d.runShoe,str); else delete d.runShoe; }
  if(d.readyApplied!==undefined){ if(isObj(d.readyApplied)) cleanMap(d.readyApplied,orNull); else delete d.readyApplied; }
  delete d.health; // Apple Health has its own store on the backend
  return d;
}

/* A state document as the backend returns it: {} before the first save. */
function isDoc(x){ return isObj(x)&&(!Object.keys(x).length||isObj(x.meta)); }

/* identical records in one list are numbered, so two equal sets stay two sets */
function keyed(list,key){
  var seen=Object.create(null);
  return (Array.isArray(list)?list:[]).map(function(x){
    var k=key(x); seen[k]=(seen[k]||0)+1;
    return {k:k+"#"+(seen[k]-1),x:x};
  });
}
function index(entries){ var out=Object.create(null); entries.forEach(function(e){ out[e.k]=e.x; }); return out; }

function isDeleted(deleted,path,k,x){
  var at=deleted[path+"|"+k];
  return at!==undefined&&at>=((x&&(x.rev||x.ts))||0);
}

/* Call before removing list[i], so the delete reaches the cloud and other devices. */
function forget(db,path,list,i){
  var key=listKey(path), k=key(list[i]);
  var copies=list.filter(function(x){ return key(x)===k; }).length;
  db.meta.deleted=db.meta.deleted||{};
  db.meta.deleted[path+"|"+k+"#"+(copies-1)]=stamp(db);
}

function merge(base,mine,theirs,path,ctx){
  if(mine===undefined) return theirs;
  if(theirs===undefined) return mine;
  var key=listKey(path);
  if(key&&(Array.isArray(mine)||Array.isArray(theirs))) return mergeList(base,mine,theirs,path,key,ctx);
  if(isObj(mine)&&isObj(theirs)&&/^stack\.[^.]+$/.test(path)) return mergeStackDay(isObj(base)?base:undefined,mine,theirs,path,ctx);
  if(isObj(mine)&&isObj(theirs)&&!ATOMIC.test(path)) return mergeObject(base,mine,theirs,path,ctx);
  if(same(mine,theirs)) return mine;
  if(base===undefined){ if(isBlank(mine)!==isBlank(theirs)) return isBlank(mine)?theirs:mine; }
  else if(same(mine,base)) return theirs;
  else if(same(theirs,base)) return mine;
  return ctx.preferMine?mine:theirs;
}

function mergeObject(base,mine,theirs,path,ctx){
  var out={}, keys=Object.keys(theirs);
  Object.keys(mine).forEach(function(k){ if(!Object.prototype.hasOwnProperty.call(theirs,k)) keys.push(k); });
  keys.forEach(function(k){
    var own=function(o){ return isObj(o)&&Object.prototype.hasOwnProperty.call(o,k)?o[k]:undefined; };
    var v=merge(own(base),own(mine),own(theirs),path?path+"."+k:k,ctx);
    if(v!==undefined) out[k]=v;
  });
  return out;
}

function mergeList(base,mine,theirs,path,key,ctx){
  var m=keyed(mine,key), t=keyed(theirs,key);
  var b=index(keyed(base,key)), mi=index(m), ti=index(t);
  var order=t.concat(m.filter(function(e){ return !(e.k in ti); }));
  var out=[];
  order.forEach(function(e){
    var x=merge(b[e.k],mi[e.k],ti[e.k],path+".*",ctx);
    if(!isDeleted(ctx.deleted,path,e.k,x)) out.push(x);
  });
  if(path==="chat"){
    var at=0;
    out=out.map(function(x,i){ at=x.ts||at; return {x:x,at:at,i:i}; })
      .sort(function(p,q){ return p.at-q.at||p.i-q.i; }).map(function(p){ return p.x; });
    if(out.length>CHAT_MAX) out=out.slice(-CHAT_MAX);
  }
  return out;
}

function tombstones(a,b){
  var out={};
  [a,b].forEach(function(d){ Object.keys(d||{}).forEach(function(k){ out[k]=Math.max(out[k]||0,d[k]); }); });
  return out;
}

function mergeDocs(base,mine,theirs,preferMine){
  var deleted=tombstones(mine.meta.deleted,theirs.meta.deleted);
  var doc=merge(base||undefined,mine,theirs,"",{preferMine:preferMine,deleted:deleted});
  doc.meta.deleted=deleted;
  // coach cards are a short-lived cache; without this, pruned days would keep coming back
  Object.keys(doc.coachToday).sort().slice(0,-8).forEach(function(d){ delete doc.coachToday[d]; });
  return doc;
}

/* true when the two documents share a logged record, meaning this device has synced or imported before */
function sharesHistory(a,b){
  function records(d){
    var out=[];
    ["lifts","runs","weights","chat"].forEach(function(k){ d[k].forEach(function(x){ out.push(k+json(x)); }); });
    Object.keys(d.food).forEach(function(day){ (d.food[day]||[]).forEach(function(x){ out.push("food"+json(x)); }); });
    return out;
  }
  var theirs=index(records(b).map(function(k){ return {k:k,x:true}; }));
  return records(a).some(function(k){ return k in theirs; });
}

function withoutClock(d){ var c=clone(d); delete c.meta.updated; return c; }

/* base: document last seen in the cloud, or null.
 * local: this device's document. remote: GET /state. boot: local as it was when the app opened.
 * Returns the merged document and whether the cloud needs it. */
function reconcile(base,local,remote,boot){
  var mine=normalize(clone(local));
  var hasCloud=isObj(remote)&&Object.keys(remote).length>0;
  var theirs=normalize(clone(remote));
  var newer=mine.meta.updated>=theirs.meta.updated;
  var doc;
  if(!hasCloud){
    doc=mine;
  }else{
    var known=base?normalize(clone(base)):null, preferMine;
    if(known&&theirs.meta.updated<known.meta.updated){ known=null; preferMine=true; } // lagging KV read or an older copy
    else{
      if(known&&mine.meta.updated<known.meta.updated) known=null; // local copy was lost or rolled back
      if(known) preferMine=newer;
      else if(sharesHistory(mine,theirs)){
        preferMine=newer;
        if(boot&&boot.meta.updated<=theirs.meta.updated) known=normalize(clone(boot));
      }
      else preferMine=false; // a new device only adds to the cloud
    }
    doc=mergeDocs(known,mine,theirs,preferMine);
  }
  doc=clone(doc);
  // a device where nothing was ever saved has nothing to contribute
  var push=mine.meta.updated>0&&(!hasCloud||!same(withoutClock(doc),withoutClock(theirs)));
  doc.meta.updated=push&&hasCloud?Math.max(mine.meta.updated,theirs.meta.updated+1):Math.max(mine.meta.updated,theirs.meta.updated);
  return {doc:doc,push:push};
}

/* Restoring a backup adds to what is here and never removes. The file wins where both have a value,
 * and records deleted since the backup come back. */
function importBackup(current,file){
  var mine=normalize(clone(current)), theirs=normalize(clone(file));
  var at=stamp(mine), deleted=mine.meta.deleted;
  function revive(path,list){
    keyed(list,listKey(path)).forEach(function(e){ if(isObj(e.x)&&isDeleted(deleted,path,e.k,e.x)) e.x.rev=at; });
  }
  Object.keys(LISTS).forEach(function(path){ revive(path,theirs[path]); });
  Object.keys(theirs.food).forEach(function(day){ revive("food."+day,theirs.food[day]); });
  Object.keys(theirs.log).forEach(function(day){ revive("log."+day+".exercises",theirs.log[day]&&theirs.log[day].exercises); });
  var doc=clone(mergeDocs(null,mine,theirs,false));
  doc.meta.updated=at;
  return doc;
}

/* true when a document holds at least one record worth restoring */
function hasRecords(d){
  if(LIST_FIELDS.some(function(k){ return d[k].length>0; })) return true;
  if(Object.keys(d.food).some(function(day){ return d.food[day].length>0; })) return true;
  var logged=Object.keys(d.log).some(function(day){ var e=d.log[day]; return !!(e.kind||(e.exercises&&e.exercises.length)||e.done||e.finished||e.sets); });
  return logged||Object.keys(d.races).length>0||Object.keys(d.runPlan).length>0||!!d.runProfile||!!d.shoes;
}
/* A backup file: an object whose known fields have the right shape, holding at least one readable record. */
function isBackup(x){
  if(!isObj(x)) return false;
  var known=0, i;
  for(i=0;i<OBJECT_FIELDS.length;i++) if(x[OBJECT_FIELDS[i]]!==undefined){ if(!isObj(x[OBJECT_FIELDS[i]])) return false; known++; }
  for(i=0;i<LIST_FIELDS.length;i++) if(x[LIST_FIELDS[i]]!==undefined){ if(!Array.isArray(x[LIST_FIELDS[i]])) return false; known++; }
  if(!known) return false;
  try{ return hasRecords(normalize(clone(x))); }catch(e){ return false; }
}

/* the merge key of a record in the list at `path`: an edit that changes it must tombstone the old record */
function keyOf(path,x){ var key=listKey(path); return key?key(x):null; }

var api={CHAT_MAX:CHAT_MAX,keyOf:keyOf,normalize:normalize,isDoc:isDoc,isBackup:isBackup,stamp:stamp,forget:forget,same:same,reconcile:reconcile,importBackup:importBackup};
if(typeof module!=="undefined"&&module.exports) module.exports=api;
globalThis.PlatformSync=api; // set either way: the bundler treats this file as CommonJS
})();
