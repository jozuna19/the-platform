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

function normalize(d){
  if(!isObj(d)) d={};
  ["log","food","dtype","feel","coachToday","runPlan","races"].forEach(function(k){ if(!isObj(d[k])) d[k]={}; });
  ["weights","waist","lifts","runs","meals","chat","memory","recipes"].forEach(function(k){ if(!Array.isArray(d[k])) d[k]=[]; });
  if(!isObj(d.meta)) d.meta={};
  d.meta.updated=d.meta.updated||0;
  if(!isObj(d.meta.deleted)) d.meta.deleted={};
  if(!isObj(d.settings)) d.settings={eatBack:false};
  d.runProfile=d.runProfile||null; d.genPlan=d.genPlan||null; d.shoes=d.shoes||null;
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
  var hasCloud=Object.keys(remote).length>0;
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

function isBackup(x){
  return isObj(x)&&["log","food","weights","lifts","runs"].some(function(k){ return x[k]&&typeof x[k]==="object"; });
}

var api={normalize:normalize,isDoc:isDoc,isBackup:isBackup,stamp:stamp,forget:forget,same:same,reconcile:reconcile,importBackup:importBackup};
if(typeof module!=="undefined"&&module.exports) module.exports=api;
globalThis.PlatformSync=api; // set either way: the bundler treats this file as CommonJS
})();
