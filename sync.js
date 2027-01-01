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
  lifts:liftKey,
  runs:function(x){ return json([x.d,x.mi,x.t,x.ts||0]); },
  waist:json,
  weights:function(x){ return String(x.d); },
  meals:function(x){ return json([x.name,x.items]); },
  recipes:function(x){ return json([x.name,x.per]); },
  chat:function(x){ return json([x.role,x.ts||0,x.content]); },
  memory:json,
  shoes:function(x){ return String(x.id); }
};
/* Food logged by this build carries a stable id, so an edit (which may change the name, amount or calories)
 * stays one record on every device. Older entries have no id and keep their [ts, name, amt, cal] key.
 * The two kinds of key can't collide: a legacy key is a JSON list, an id key starts with "id:". */
function hasId(x){ return isObj(x)&&typeof x.id==="string"&&x.id!==""; }
function legacyFoodKey(x){ return json([x.ts||0,x.name,x.amt,x.cal]); }
function foodKey(x){ return hasId(x)?"id:"+x.id:legacyFoodKey(x); }
/* A set logged from a workout card has an id too, so it stays one set through any edit, and a delete on one
 * device beats a stale or earlier-edited copy on another. Sets from the Strength log, the coach and older builds
 * have no id and keep their [d, lift, wt, reps, ts] key. */
function legacyLiftKey(x){ return json([x.d,x.lift,x.wt,x.reps,x.ts||0]); }
function liftKey(x){ return hasId(x)?"id:"+x.id:legacyLiftKey(x); }
/* the value key an older build uses for the id-bearing records at `path`, if it holds any */
function legacyKeyOf(path){ return FOOD_DAY.test(path)?legacyFoodKey:path==="lifts"?legacyLiftKey:null; }
/* 32-bit FNV-1a, for ids derived from a legacy key */
function fnv(s,h){ for(var i=0;i<s.length;i++){ h^=s.charCodeAt(i); h=Math.imul(h,16777619)>>>0; } return h>>>0; }
/* The id for the food at list[i]: its own, or for a legacy entry one derived from its key and copy number.
 * Two devices that edit the same legacy entry derive the same id, so their edits stay one entry. */
function foodId(list,i){
  var x=list[i];
  if(hasId(x)) return x.id;
  var k=legacyFoodKey(x), copies=list.filter(function(y){ return !hasId(y)&&legacyFoodKey(y)===k; }).length;
  return derivedId(k+"#"+(copies-1));
}
/* s is a legacy key with its copy number: the same string forget() tombstones when that entry is edited */
function derivedId(s){ return "L"+fnv(s,2166136261).toString(36)+fnv(s,3735928559).toString(36); }
/* edit time of an id-bearing record: rev when it was edited, else when it was logged */
function editedAt(x){ return num(x.rev)||num(x.ts)||0; }
/* Two copies of one id-bearing food or set. Each is one unit (a food edit rescales calories, macros and amount
 * together; a set is its weight and reps), so one whole copy wins: the side that changed since the last sync,
 * else the later edit, else (a tie) the one that sorts last as JSON. The same answer on every device. */
function mergeById(base,mine,theirs){
  if(same(mine,theirs)) return mine;
  if(isObj(base)){ if(same(mine,base)) return theirs; if(same(theirs,base)) return mine; }
  var am=editedAt(mine), at=editedAt(theirs);
  if(am!==at) return am>at?mine:theirs;
  return json(mine)>=json(theirs)?mine:theirs;
}
var FOOD_ITEM=/^food\.[^.]+\.\*$/, FOOD_DAY=/^food\.[^.]+$/;
/* An outdated build (no ids) and this one can make the same key-changing edit of one legacy entry while
 * offline. This build's copy takes the id derived from the old key; the old build's keeps no id and gets a
 * rev. Merged, that would be two entries with identical contents (doubled calories).
 * So a legacy record that came from an edit (it has a rev and a ts) and matches, field for field apart from
 * id and rev, an entry whose derived id names a legacy key tombstoned on this day, is that same edit: it is
 * left out of the merge. No tombstone is written: the old build keys both copies by the same legacy key
 * and folds them into one record itself, and a tombstone there could delete that one record.
 * Only entries with derived ids ("L...") are looked at, so a day of legacy entries merges exactly as before,
 * and each derived entry absorbs at most one twin. */
/* Logging food, or a set from a workout card, always makes a new id, so two records with one id in a list are
 * one entry in two versions. An older build (keyed by the entry's values) keeps both when it syncs an edit made here
 * and sends both back; they fold into the later edit, in the place of the first. */
function oneCopyPerId(list){
  var at=Object.create(null), out=[];
  list.forEach(function(x){
    if(!hasId(x)){ out.push(x); return; }
    if(at[x.id]===undefined){ at[x.id]=out.length; out.push(x); return; }
    out[at[x.id]]=mergeById(undefined,out[at[x.id]],x);
  });
  return out;
}
/* What an older build needs to drop the version of list[i] it holds once that entry is edited or deleted
 * here: the tombstone it would have written itself, on the entry's values, numbered across the whole list.
 * Nothing for a legacy entry (forget already keys it that way) or an edit that keeps that key. */
function retireLegacyKey(db,path,list,i,next){
  var x=list[i], key=legacyKeyOf(path);
  if(!key||!hasId(x)) return false;
  var k=key(x);
  if(next&&key(next)===k) return false;
  var copies=list.filter(function(y){ return isObj(y)&&key(y)===k; }).length;
  db.meta.deleted=db.meta.deleted||{};
  db.meta.deleted[path+"|"+k+"#"+(copies-1)]=stamp(db);
  return true;
}
function bareFood(x){ var c=clone(x); delete c.id; delete c.rev; return c; }
function derivedFromTombstones(path,ctx){
  var all=ctx.derived;
  if(!all){
    all=ctx.derived=Object.create(null);
    Object.keys(ctx.deleted).forEach(function(t){
      var bar=t.indexOf("|");
      if(t.slice(0,5)!=="food."||t.charAt(bar+1)!=="[") return; // only legacy-key tombstones on food days
      var p=t.slice(0,bar); (all[p]=all[p]||Object.create(null))[derivedId(t.slice(bar+1))]=true;
    });
  }
  return all[path];
}
function dropOldBuildTwins(entries,path,ctx){
  var derivedHere=entries.filter(function(e){ return hasId(e.x)&&e.x.id.charAt(0)==="L"; });
  if(!derivedHere.length) return entries;
  var ids=derivedFromTombstones(path,ctx);
  if(!ids) return entries;
  var edits=derivedHere.filter(function(e){ return ids[e.x.id]; }).map(function(e){ return bareFood(e.x); });
  if(!edits.length) return entries;
  return entries.filter(function(e){
    var x=e.x;
    if(hasId(x)||!num(x.rev)||!num(x.ts)) return true;
    var b=bareFood(x), i=-1;
    edits.some(function(y,j){ if(same(b,y)){ i=j; return true; } return false; });
    if(i<0) return true;
    edits.splice(i,1);
    return false;
  });
}
function exerciseKey(x){ return String(x.name).toLowerCase(); }
function listKey(path){
  if(Object.prototype.hasOwnProperty.call(LISTS,path)) return LISTS[path];
  if(/^food\.[^.]+$/.test(path)) return foodKey;
  if(/^log\.[^.]+\.exercises$/.test(path)) return exerciseKey;
  return null;
}
/* objects that only make sense whole */
var ATOMIC=/^(runProfile|(runPlan|feel|coachToday|readyApplied)\.[^.]+)$/;

/* records Undo can put back after a delete (see restore) */
var RESTORABLE=/^(lifts|log\.[^.]+\.exercises)\.\*$/;

/* What a logged set can carry besides its weight and reps: warm (a warm-up, true or absent), rpe (1 to 10 in halves, or
 * absent) and counted (on a warm-up without an id: its card counted it before it was marked, so unmarking it gives the
 * count back). They aren't part of any key, so changing one never needs a tombstone. */
var SET_MARKS=["warm","rpe","counted"];
/* An exercise's superset is a group id, with the time it was set. Taking it out of a group leaves null and the time. */
var EXERCISE=/^log\.[^.]+\.exercises\.\*$/;
function copyFields(from,to,keys){ keys.forEach(function(k){ if(own(from,k)) to[k]=from[k]; else delete to[k]; }); }
function laterSuperset(a,b){
  var ta=num(a.supersetTs)||0, tb=num(b.supersetTs)||0;
  if(ta!==tb) return ta>tb?a:b;
  return json(a.superset)>=json(b.superset)?a:b;
}

/* a value that carries no information, such as a default filled in while drawing a screen */
function isBlank(x){ return x===null||x===false||x===0||x===""||(Array.isArray(x)&&!x.length); }
/* except this one: a race only has removed: false once he put it back */
var RACE_BACK=/^races\..+\.removed$/;

/* Device clocks drift, so never stamp earlier than anything already seen. */
function stamp(db){ return Math.max(Date.now(),((db.meta&&db.meta.updated)||0)+1); }

/* the built-in day kinds (src/domain/training.ts DAY_KINDS, app.js DAY_KINDS). Any other kind is a lift day
 * John made, which exists as an entry in `programs`. */
var KINDS={push:1,pull:1,legs:1,arms:1,full:1,soccer:1,rest:1};

/* ---------- the weekly split and the lift programs ----------
 * split[weekday 0..6] = {lift: a programs id, "rest" or null, run: quality|easy|long|none, ts}
 * programs[id] = {name, items:[{name, scheme, wt, est, muscles}], removed, ts}
 * A document without them (every one saved before this build) gets these defaults, which are the split and
 * programs that used to be written into the code. Defaults carry no ts, so they never beat a real edit.
 * A removed day stays as {removed:true}: a missing entry would be filled in again, and old logs keep its name. */
var RUN_ROLES={quality:1,easy:1,long:1,none:1};
var DEFAULT_SPLIT={
  0:{lift:"rest",run:"none"}, 1:{lift:"legs",run:"none"}, 2:{lift:"push",run:"none"}, 3:{lift:null,run:"quality"},
  4:{lift:"pull",run:"none"}, 5:{lift:null,run:"easy"}, 6:{lift:null,run:"long"}
};
/* wt is the starting load when there is no history. est marks a guess to be corrected by the first logged set. */
function item(name,scheme,wt,est){ var x={name:name,scheme:scheme,wt:wt}; if(est) x.est=true; return x; }
var DEFAULT_PROGRAMS={
  legs:{name:"Lower",items:[
    item("Back Squat","3 × 6",275), item("Heavy DB RDL","3 × 8",75), item("Leg Extension","2 × 12–15",120,true),
    item("Seated Calf Raise","3 × 15",90,true), item("Plank","3 × 45–60s",0)]},
  push:{name:"Push",items:[
    item("Bench","4 × 6",195,true), item("Incline DB Press","3 × 8",70,true), item("Overhead Press","3 × 8",115,true),
    item("Lateral Raise","3 × 15",20,true), item("Triceps Pushdown","3 × 12",60,true)]},
  pull:{name:"Pull",items:[
    item("Barbell Row","4 × 8",165,true), item("Lat Pulldown","3 × 10",140,true), item("Chest-Supported Row","3 × 10",60,true),
    item("Face Pull","3 × 15",50,true), item("Biceps Curl","3 × 12",30,true)]},
  arms:{name:"Shoulders & Arms",items:[
    item("Overhead Press","3 × 8",115,true), item("Lateral Raise","3 × 15",20,true), item("Rear Delt Fly","3 × 15",20,true),
    item("Biceps Curl","3 × 12",30,true), item("Hammer Curl","3 × 10",35,true), item("Triceps Pushdown","3 × 12",60,true),
    item("Overhead Triceps Ext","3 × 12",50,true)]},
  full:{name:"Full body",items:[
    item("Back Squat","3 × 5",275), item("Bench","3 × 6",195,true), item("Barbell Row","3 × 8",165,true),
    item("Romanian Deadlift","3 × 8",205,true), item("Overhead Press","3 × 8",115,true)]}
};
/* ids go into merge paths and object keys: no dots, and never a name like __proto__ */
var LIFT_ID=/^[a-z0-9][a-z0-9_-]{0,40}$/;
function own(o,k){ return isObj(o)&&Object.prototype.hasOwnProperty.call(o,k); }
function cleanTs(x){ if("ts" in x){ var t=num(x.ts); if(t===null) delete x.ts; else x.ts=t; } return x; }
function cleanSplit(d){
  var s=isObj(d.split)?d.split:{}, out={};
  for(var i=0;i<7;i++){
    var e=s[i];
    if(!isObj(e)){ out[i]=clone(DEFAULT_SPLIT[i]); continue; }
    if(!(str(e.lift)&&LIFT_ID.test(e.lift))) e.lift=null;
    if(!(str(e.run)&&own(RUN_ROLES,e.run))) e.run="none";
    // when he made it a quality day, and the other quality days he knew of (see twoQualityDays in src/domain/adapt.ts)
    var q=e.quality;
    if("quality" in e&&!(e.run==="quality"&&isObj(q)&&typeof q.ts==="number"&&isFinite(q.ts)&&Array.isArray(q.with))) delete e.quality;
    out[i]=cleanTs(e);
  }
  d.split=out;
}
function cleanItem(x){
  if(!isObj(x)||!str(x.name)||!x.name.trim()) return null;
  if(!str(x.scheme)) x.scheme="3 × 10";
  var w=num(x.wt); x.wt=w===null||w<0?0:w;
  if("muscles" in x&&!(Array.isArray(x.muscles)&&x.muscles.every(str))) delete x.muscles;
  return x;
}
function cleanPrograms(d){
  var p=isObj(d.programs)?d.programs:{};
  Object.keys(p).forEach(function(id){
    var e=p[id];
    if(!LIFT_ID.test(id)||own({rest:1,soccer:1},id)||!isObj(e)||!str(e.name)||!e.name.trim()){ delete p[id]; return; }
    e.items=Array.isArray(e.items)?cleanList(e.items,cleanItem):[];
    cleanTs(e);
  });
  Object.keys(DEFAULT_PROGRAMS).forEach(function(id){ if(!own(p,id)) p[id]=clone(DEFAULT_PROGRAMS[id]); });
  d.programs=p;
}
/* Records where one whole copy wins, by edit time: a split day, a lift program, a day's lift adjustment, a
 * suggestion card, the answer John gave to one (resolved), and the Strava posting switch: once it is off on one
 * device, an older "on" from another can't turn it back on. */
var STAMPED=/^((split|programs|liftPlan|suggestions|resolved)\.[^.]+|settings\.stravaPost)$/;
/* Run edits are the same once one of the two copies has a time. Older builds wrote them without one. */
var RUN_EDIT=/^runPlan\.[^.]+$/;
function dated(x){ return isObj(x)&&num(x.ts)>0; }
function mergeStamped(base,mine,theirs){
  if(same(mine,theirs)) return mine;
  if(base!==undefined){ if(same(mine,base)) return theirs; if(same(theirs,base)) return mine; }
  // accepted on one device and dismissed on another: the change is in the plan, so it reads as accepted
  var ms=isObj(mine)?mine.status:null, ts=isObj(theirs)?theirs.status:null;
  if(ms==="accepted"&&ts==="dismissed") return mine;
  if(ts==="accepted"&&ms==="dismissed") return theirs;
  var tm=(isObj(mine)&&num(mine.ts))||0, tt=(isObj(theirs)&&num(theirs.ts))||0;
  if(tm!==tt) return tm>tt?mine:theirs;
  // a lift adjustment or a run edit taken back leaves {cleared:true, ts}: in a tie, taking it back wins
  var cm=isObj(mine)&&mine.cleared===true, ct=isObj(theirs)&&theirs.cleared===true;
  if(cm!==ct) return cm?mine:theirs;
  return json(mine)>=json(theirs)?mine:theirs;
}
/* A card whose changes can't be read is dropped; the words around them only get defaults. */
function cleanSuggestion(x){
  if(!isObj(x)||!str(x.status)||!str(x.title)||!Array.isArray(x.changes)||!x.changes.length) return false;
  if(!x.changes.every(function(c){ return isObj(c)&&str(c.op); })) return false;
  if(!str(x.reason)) x.reason="";
  if(!str(x.created)) x.created="";
  x.ts=num(x.ts)||0;
  return true;
}
function cleanResolved(x){ if(!isObj(x)||!str(x.status)) return false; x.ts=num(x.ts)||0; return true; }
/* how he felt: a mood word or null, and a list of tags */
function cleanFeel(x){
  if(x===null) return true;
  if(!isObj(x)) return false;
  if("mood" in x&&!str(x.mood)) x.mood=null;
  if("tags" in x) x.tags=Array.isArray(x.tags)?x.tags.filter(str):[];
  return true;
}
/* suggestions and answers are kept as a window of the newest, the same on every device */
var SUGGESTIONS_MAX=40, RESOLVED_MAX=300;
function newest(o,max){
  var keys=Object.keys(o);
  if(keys.length<=max) return;
  keys.sort(function(a,b){ return (num(o[b].ts)||0)-(num(o[a].ts)||0)||(a<b?-1:1); }).slice(max).forEach(function(k){ delete o[k]; });
}

var OBJECT_FIELDS=["log","food","dtype","feel","coachToday","runPlan","races","stack","liftPlan","suggestions","resolved"];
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
function isRpe(x){ return typeof x==="number"&&x>=1&&x<=10&&Number.isInteger(x*2); }
function isFood(x){ return isObj(x)&&str(x.name); }
function fixFood(x){
  if("id" in x&&!hasId(x)) delete x.id; // an unreadable id: the entry keeps its legacy key
  return fixNumbers(x,["cal","protein","carbs","fat","fiber"]);
}

/* Records that cannot be read (null, a string where a record belongs, a record without its key fields)
 * are dropped, and numbers stored as strings are read as numbers. Shapes the app wrote are untouched. */
var RECORD={
  lifts:function(x){
    if(!isObj(x)||!str(x.lift)||!str(x.d)) return null;
    if("id" in x&&!hasId(x)) delete x.id; // an unreadable id: the set keeps its legacy key
    if("warm" in x&&x.warm!==true) delete x.warm;
    if("rpe" in x&&!isRpe(x.rpe)) delete x.rpe;
    if("counted" in x&&!(x.counted===true&&x.warm===true)) delete x.counted;
    return fixNumbers(x,["wt","reps"]);
  },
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
function cleanExercise(x){
  if("superset" in x&&x.superset!==null&&!(str(x.superset)&&x.superset)) delete x.superset;
  if("supersetTs" in x&&num(x.supersetTs)===null) delete x.supersetTs;
  return fixNumbers(x,["target","done"]);
}
/* settings.stravaPost = {on, ts}: anything unreadable is off */
function cleanStravaPost(s){
  var p=s.stravaPost;
  if("stravaPost" in s&&(!isObj(p)||typeof p.on!=="boolean"||typeof p.ts!=="number"||!isFinite(p.ts))) delete s.stravaPost;
}
function cleanList(list,fix){ return list.map(function(x){ return fix(x); }).filter(function(x){ return x!==null; }); }
function cleanMap(o,ok){ Object.keys(o).forEach(function(k){ if(!ok(o[k])) delete o[k]; }); }
function orNull(x){ return x===null||isObj(x); }

function normalize(d){
  if(!isObj(d)) d={};
  OBJECT_FIELDS.forEach(function(k){ if(!isObj(d[k])) d[k]={}; });
  LIST_FIELDS.forEach(function(k){ d[k]=Array.isArray(d[k])?cleanList(d[k],RECORD[k]):[]; });
  d.lifts=oneCopyPerId(d.lifts);
  cleanSplit(d);
  cleanPrograms(d); // before the log: a day's kind may be one of these
  if(d.chat.length>CHAT_MAX) d.chat=d.chat.slice(-CHAT_MAX);
  Object.keys(d.food).forEach(function(day){
    if(Array.isArray(d.food[day])) d.food[day]=oneCopyPerId(d.food[day].filter(isFood).map(fixFood));
    else delete d.food[day]; // a day is a list of foods; anything else cannot be drawn or merged
  });
  Object.keys(d.log).forEach(function(day){
    var e=d.log[day];
    if(!isObj(e)){ delete d.log[day]; return; }
    if(e.kind!==undefined&&e.kind!==null&&!(typeof e.kind==="string"&&(own(KINDS,e.kind)||own(d.programs,e.kind)))) delete e.kind; // neither built in nor a lift day of his: can't be drawn
    if("exercises" in e&&e.exercises!==undefined){
      if(!Array.isArray(e.exercises)) delete e.exercises;
      else e.exercises=e.exercises.filter(function(x){ return isObj(x)&&str(x.name); }).map(cleanExercise);
    }
  });
  cleanMap(d.dtype,function(v){ return v==="train"||v==="rest"; });
  cleanMap(d.suggestions,cleanSuggestion);
  cleanMap(d.resolved,cleanResolved);
  cleanMap(d.feel,cleanFeel);
  newest(d.suggestions,SUGGESTIONS_MAX);
  newest(d.resolved,RESOLVED_MAX);
  ["coachToday","runPlan","races","liftPlan"].forEach(function(k){ cleanMap(d[k],orNull); });
  cleanMap(d.stack,isObj);
  Object.keys(d.stack).forEach(function(day){ cleanStackDay(d.stack[day]); });
  if(!isObj(d.meta)) d.meta={};
  d.meta.updated=num(d.meta.updated)||0;
  if(!isObj(d.meta.deleted)) d.meta.deleted={};
  cleanMap(d.meta.deleted,function(v){ return typeof v==="number"&&isFinite(v); });
  if(!isObj(d.settings)) d.settings={eatBack:false};
  cleanStravaPost(d.settings);
  d.runProfile=isObj(d.runProfile)?d.runProfile:null;
  d.genPlan=Array.isArray(d.genPlan)?d.genPlan.filter(function(p){ return isObj(p)&&str(p.d); }):null;
  if(d.genPlan&&!d.genPlan.length) d.genPlan=null;
  d.shoes=Array.isArray(d.shoes)?d.shoes.filter(function(x){ return isObj(x)&&str(x.id); }):null;
  if(d.runShoe!==undefined){ if(isObj(d.runShoe)) cleanMap(d.runShoe,str); else delete d.runShoe; }
  if(d.readyApplied!==undefined){ if(isObj(d.readyApplied)) cleanMap(d.readyApplied,orNull); else delete d.readyApplied; }
  delete d.health; // Apple Health has its own store on the backend
  delete d.tabs; // which tabs' saves the copy on a device holds (src/data/store.ts): about that copy, not his data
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

/* a record outlives its tombstone only when it was logged, edited or restored after it */
function isDeleted(deleted,path,k,x){
  var at=deleted[path+"|"+k];
  if(path==="lifts"&&hasId(x)){ // an older build deletes a set by its values, never by its id
    var old=deleted[path+"|"+legacyLiftKey(x)+"#0"];
    if(old!==undefined&&!(at>=old)) at=old;
  }
  return outlived(at,x);
}
function outlived(at,x){ return at!==undefined&&at>=(isObj(x)?Math.max(num(x.rev)||0,num(x.ts)||0):0); }
/* An older build deletes food by its [ts, name, amt, cal], never by its id, and numbers equal entries across the whole
 * day. The entries left here are numbered the same way: those without an id first, then the ones both copies hold, then
 * the rest. Returns the entries such a delete doesn't reach. */
function withoutOldFoodDeletes(deleted,path,entries,inBoth){
  if(!FOOD_DAY.test(path)) return entries;
  var n=Object.create(null), gone=Object.create(null);
  entries.forEach(function(e){ if(!hasId(e.x)){ var k=legacyFoodKey(e.x); n[k]=(n[k]||0)+1; } });
  [true,false].forEach(function(shared){
    entries.forEach(function(e){
      if(!hasId(e.x)||inBoth(e.k)!==shared) return;
      var k=legacyFoodKey(e.x), i=n[k]||0;
      n[k]=i+1;
      if(outlived(deleted[path+"|"+k+"#"+i],e.x)) gone[e.k]=true;
    });
  });
  return entries.filter(function(e){ return !gone[e.k]; });
}

/* Call before removing list[i], so the delete reaches the cloud and other devices. */
function forget(db,path,list,i){
  var key=listKey(path), k=key(list[i]);
  var copies=list.filter(function(x){ return key(x)===k; }).length;
  db.meta.deleted=db.meta.deleted||{};
  if(legacyKeyOf(path)&&hasId(list[i])){
    retireLegacyKey(db,path,list,i); // so an older build drops it too
    copies=1; // one record per id (oneCopyPerId)
  }
  var at=db.meta.deleted[path+"|"+k+"#"+(copies-1)]=stamp(db);
  // food with an id and the same values isn't what was deleted, so it has to outlive this (withoutOldFoodDeletes)
  if(FOOD_DAY.test(path)&&!hasId(list[i])) list.forEach(function(x){ if(hasId(x)&&legacyFoodKey(x)===k) x.rev=at+1; });
}

/* Call when a set without an id is deleted and a checkmark went with it, then or when it was marked as a warm-up. Its
 * tombstone can't tell, and countSets has to know. Kept with the tombstones, so it reaches every device as they do. */
var TOOK="count|";
function tookOff(db,x){
  var o=hasId(x)?null:setOrigin(x.d,x.lift,x.ts);
  if(!o) return;
  db.meta.deleted=db.meta.deleted||{};
  db.meta.deleted[TOOK+o]=stamp(db);
}

/* Undoes a forget: puts `record` back at place i. Its tombstones are cleared here, but the cloud or another
 * device may already hold them, and tombstones merge as a union. So the record also gets a rev later than any of
 * them and wins over its own delete everywhere. False when the record is already back (nothing is added). */
function restore(db,path,list,i,record){
  var key=listKey(path), k=key(record), x=clone(record), twins=0, at=Math.min(i,list.length);
  list.forEach(function(y,j){ if(key(y)===k){ twins++; at=Math.max(at,j+1); } });
  if(twins&&(hasId(x)||key===exerciseKey)) return false; // these are one record per key
  var deleted=db.meta.deleted=db.meta.deleted||{}, marks=[path+"|"+k+"#"+twins], old=legacyKeyOf(path);
  if(old&&hasId(x)) marks.push(path+"|"+old(x)+"#"+list.filter(function(y){ return old(y)===old(x); }).length);
  if(path==="lifts"&&!hasId(x)) marks.push(TOOK+setOrigin(x.d,x.lift,x.ts));
  x.rev=stamp(db);
  marks.forEach(function(m){ x.rev=Math.max(x.rev,(deleted[m]||0)+1); delete deleted[m]; });
  list.splice(at,0,x);
  return true;
}

function merge(base,mine,theirs,path,ctx){
  if(mine===undefined) return theirs;
  if(theirs===undefined) return mine;
  var key=listKey(path);
  if(key&&(Array.isArray(mine)||Array.isArray(theirs))) return mergeList(base,mine,theirs,path,key,ctx);
  if(hasId(mine)&&hasId(theirs)&&(path==="lifts.*"||FOOD_ITEM.test(path))) return mergeById(isObj(base)?base:undefined,mine,theirs);
  if(isObj(mine)&&isObj(theirs)&&/^stack\.[^.]+$/.test(path)) return mergeStackDay(isObj(base)?base:undefined,mine,theirs,path,ctx);
  if(STAMPED.test(path)||(RUN_EDIT.test(path)&&isObj(mine)&&isObj(theirs)&&(dated(mine)||dated(theirs)))) return mergeStamped(base,mine,theirs);
  if(isObj(mine)&&isObj(theirs)&&!ATOMIC.test(path)){
    var both=mergeObject(base,mine,theirs,path,ctx);
    // a set or exercise put back after a delete keeps the later time, or the old tombstone would drop it again
    if(RESTORABLE.test(path)) ["ts","rev"].forEach(function(k){ if(num(mine[k])&&num(theirs[k])) both[k]=Math.max(num(mine[k]),num(theirs[k])); });
    // a set without an id merges field by field, which can't tell a mark he took off from one never seen: the later
    // edit has the say, as it does for a set with an id
    if(path==="lifts.*") copyFields(mergeById(isObj(base)?base:undefined,mine,theirs),both,SET_MARKS);
    if(EXERCISE.test(path)) copyFields(laterSuperset(mine,theirs),both,["superset","supersetTs"]);
    return both;
  }
  if(same(mine,theirs)) return mine;
  if(base===undefined){ if(isBlank(mine)!==isBlank(theirs)&&!RACE_BACK.test(path)) return isBlank(mine)?theirs:mine; }
  else if(same(mine,base)) return theirs;
  else if(same(theirs,base)) return mine;
  return ctx.preferMine?mine:theirs;
}

function mergeObject(base,mine,theirs,path,ctx){
  var out={}, keys=Object.keys(theirs);
  Object.keys(mine).forEach(function(k){ if(!Object.prototype.hasOwnProperty.call(theirs,k)) keys.push(k); });
  keys.forEach(function(k){
    var at=function(o){ return own(o,k)?o[k]:undefined; };
    var v=merge(at(base),at(mine),at(theirs),path?path+"."+k:k,ctx);
    if(v!==undefined) out[k]=v;
  });
  return out;
}

function mergeList(base,mine,theirs,path,key,ctx){
  var m=keyed(mine,key), t=keyed(theirs,key);
  var b=index(keyed(base,key)), mi=index(m), ti=index(t);
  var order=t.concat(m.filter(function(e){ return !(e.k in ti); }));
  var kept=[];
  order.forEach(function(e){
    var x=merge(b[e.k],mi[e.k],ti[e.k],path+".*",ctx);
    if(!isDeleted(ctx.deleted,path,e.k,x)) kept.push({k:e.k,x:x});
  });
  kept=withoutOldFoodDeletes(ctx.deleted,path,kept,function(k){ return k in mi&&k in ti; });
  if(FOOD_DAY.test(path)) kept=dropOldBuildTwins(kept,path,ctx);
  var out=kept.map(function(e){ return e.x; });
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

/* one name for an exercise that is logged under several */
var ALIASES={"squat":"back squat","planks":"plank","leg extensions":"leg extension","bench press":"bench","barbell bench press":"bench"};
function liftName(name){ var n=name.trim().toLowerCase(); return own(ALIASES,n)?ALIASES[n]:n; }
/* every set of a document with its merge key, by day */
function setsByDay(d){
  var out=Object.create(null);
  keyed(d.lifts,liftKey).forEach(function(e){ (out[e.x.d]=out[e.x.d]||[]).push(e); });
  return out;
}
/* the sets of a day that belong to the card `name`: the card with the set's own name, else one with the same liftName */
function setsOfCard(sets,cards,name){
  return (sets||[]).filter(function(e){
    var n=e.x.lift.toLowerCase(), named=function(z){ return exerciseKey(z)===n; };
    var card=cards.filter(named)[0]||cards.filter(function(z){ return liftName(z.name)===liftName(n); })[0];
    return !!card&&exerciseKey(card)===name;
  });
}
/* Editing the weight or reps of a set without an id changes its key, but not the time it was logged, so that time tells
 * whether another copy knows the set. null when it has none. */
function setOrigin(d,lift,ts){ return num(ts)?json([d,lift.toLowerCase(),num(ts)]):null; }
/* the sets without an id a document has, or had before an edit or a delete (their tombstones) */
function setOrigins(d){
  var out=Object.create(null), add=function(o){ if(o) out[o]=true; };
  d.lifts.forEach(function(x){ if(!hasId(x)) add(setOrigin(x.d,x.lift,x.ts)); });
  Object.keys(d.meta.deleted).forEach(function(t){
    if(t.slice(0,7)!=="lifts|[") return;
    var k;
    try{ k=JSON.parse(t.slice(6,t.lastIndexOf("#"))); }catch(e){ return; }
    if(str(k[0])&&str(k[1])) add(setOrigin(k[0],k[1],k[4]));
  });
  return out;
}
/* the deleted sets of a document that took a checkmark with them (see tookOff), by day. One that is back isn't deleted. */
function goneByDay(d){
  var out=Object.create(null), here=Object.create(null);
  d.lifts.forEach(function(x){ if(!hasId(x)) here[setOrigin(x.d,x.lift,x.ts)]=true; });
  Object.keys(d.meta.deleted).forEach(function(t){
    if(t.slice(0,TOOK.length)!==TOOK) return;
    var o=t.slice(TOOK.length), k;
    try{ k=JSON.parse(o); }catch(e){ return; }
    if(Array.isArray(k)&&str(k[0])&&str(k[1])&&!here[o]) (out[k[0]]=out[k[0]]||[]).push({origin:o,x:{lift:k[1]}});
  });
  return out;
}
/* Deleting an exercise's last set deletes its card too. Another device may have logged a set of it that the delete
 * never knew of: that set survives the merge, so its card has to as well, or the set would be in the log and
 * nowhere on its day. The card comes back from the copy that still has it (the later one, if both do), else it is
 * made from the sets. Its rev is one past the tombstone, so every device gets the same record and keeps it. */
function keepCards(doc,mine,theirs,ctx){
  doc.lifts.forEach(function(x){
    var day=own(doc.log,x.d)?doc.log[x.d]:null;
    if(!hasId(x)||!isObj(day)) return;
    var name=x.lift.toLowerCase(), at=ctx.deleted["log."+x.d+".exercises|"+name+"#0"];
    var named=function(z){ return exerciseKey(z)===name; };
    if(at===undefined||(day.exercises||[]).some(named)) return;
    var place=(day.exercises||[]).length, card=null;
    [mine,theirs].forEach(function(d){
      var list=(own(d.log,x.d)&&d.log[x.d].exercises)||[], y=list.filter(named)[0];
      if(!y) return;
      var later=!card?1:editedAt(y)-editedAt(card)||(json(y)>json(card)?1:-1);
      if(later>0){ card=y; place=list.indexOf(y); }
    });
    if(card) card=clone(card);
    else{
      var n=doc.lifts.filter(function(y){ return hasId(y)&&y.warm!==true&&y.d===x.d&&y.lift.toLowerCase()===name; }).length;
      card={name:x.lift,target:Math.max(1,n),done:n};
    }
    card.rev=at+1;
    day.exercises=(day.exercises||[]).slice();
    day.exercises.splice(Math.min(place,day.exercises.length),0,card);
  });
}
/* An exercise's done count is its card's sets plus, on older days, checkmarks with no set behind them. Merged as
 * a plain number it drifts from the sets: two devices that each delete (or log) a set both say "one less".
 * So only the checkmark part merges as a number, and the sets that survived the merge are counted.
 * A set with an id is its card's. One without an id is when a copy shows it was counted there: it is a warm-up marked
 * `counted`, or that copy's card counts all its working sets (the rule loggedSets in training.ts goes by). A set no other
 * copy knows of, edited since or not, is just a new one from the Strength log, which no card counts. Marking one of those
 * as a warm-up took a checkmark off, so each of them takes one here, while there are any. So does each one that was
 * deleted with a checkmark before another copy knew of it. A backup's count wins over deletes made since.
 * "Undo set" on a set without an id clears its checkmark and leaves the set, so the checkmark part can be below zero, but
 * never by more than the sets without an id that are left: a set with an id always counts. */
function countSets(doc,base,mine,theirs,ctx){
  var now=setsByDay(doc), sides=[base,mine,theirs].filter(function(d){ return !!d; }).map(function(d){ return {doc:d,sets:setsByDay(d),origins:setOrigins(d),gone:ctx.restoring?Object.create(null):goneByDay(d)}; });
  Object.keys(doc.log).forEach(function(day){
    var cards=(doc.log[day]||{}).exercises||[];
    cards.forEach(function(x){
      var name=exerciseKey(x), copies=Object.create(null), counted=Object.create(null), fresh=Object.create(null);
      var isCounted=function(e){ return e.x.warm!==true&&(hasId(e.x)||counted[e.k]===true); };
      var tookOne=function(e){ return e.x.warm===true&&e.x.counted===true&&fresh[e.k]===true; };
      var held=sides.map(function(s){
        var e=own(s.doc.log,day)?s.doc.log[day]:null;
        var y=((e&&e.exercises)||[]).filter(function(z){ return exerciseKey(z)===name; })[0];
        var sets=setsOfCard(s.sets[day],cards,name);
        sets.forEach(function(z){ copies[z.k]=(copies[z.k]||0)+1; });
        var gone=!y?0:setsOfCard(s.gone[day],cards,name).filter(function(z){
          return !sides.some(function(o){ return o!==s&&o.origins[z.origin]===true; });
        }).length;
        return {from:s.doc,origins:s.origins,card:!!y,done:y?num(y.done)||0:0,sets:sets,gone:gone};
      });
      held.forEach(function(h){
        if(!h.card) return;
        var all=h.sets.filter(function(e){ return e.x.warm!==true; }).length<=h.done;
        h.sets.forEach(function(e){
          if(hasId(e.x)) return;
          var origin=setOrigin(e.x.d,e.x.lift,e.x.ts), isNew=copies[e.k]===1&&(origin
            ?!held.some(function(o){ return o!==h&&o.origins[origin]===true; })
            :!num(e.x.rev)&&ctx.deleted["lifts|"+e.k]===undefined); // no time to know it by
          if(isNew) fresh[e.k]=true;
          else if(e.x.warm===true?e.x.counted===true:all) counted[e.k]=true;
        });
      });
      var ticks=function(d){
        var h=held.filter(function(z){ return z.from===d; })[0];
        return h&&h.card?h.done-h.sets.filter(isCounted).length+h.sets.filter(tookOne).length+h.gone:undefined;
      };
      var tb=ticks(base), tm=ticks(mine), tt=ticks(theirs), t;
      // below zero: checkmarks he took back while their sets stayed, on the device that took back the most
      var below=held.reduce(function(n,h){ return h.card&&h.from!==base?Math.min(n,h.done-h.sets.filter(isCounted).length):n; },0);
      // without a base, 0 isn't "nothing known" next to that
      if(tb===undefined&&tm!==undefined&&tt!==undefined&&below<0) t=ctx.preferMine?tm:tt;
      else t=merge(tb,tm,tt,"done",ctx)||0;
      var left=setsOfCard(now[day],cards,name), counts=left.filter(isCounted);
      var gone=held.reduce(function(n,h){ return h.from===base?n:n+h.gone; },0);
      t=Math.max(below,t-left.filter(tookOne).length-gone);
      // only a set without an id can be there unchecked: once it is deleted or a warm-up, it takes nothing off the others
      t=Math.max(t,-counts.filter(function(e){ return !hasId(e.x); }).length);
      var done=Math.max(0,t+counts.length);
      if(done!==(num(x.done)||0)) x.done=done;
    });
  });
}

/* The tombstones of a backup that only mark the old version of an entry it still holds: editing a food or a set without
 * an id changes its key. Without them that old version, if it is here, would stay next to the edited one. Food: the
 * edit took the id derived from the old key, or an older build gave it the next rev. Sets: the same time logged. */
function editedAway(d){
  var out={}, sets=Object.create(null);
  d.lifts.forEach(function(x){ var o=hasId(x)?null:setOrigin(x.d,x.lift,x.ts); if(o) sets[o]=true; });
  Object.keys(d.meta.deleted).forEach(function(t){
    var bar=t.indexOf("|"), path=t.slice(0,bar), rest=t.slice(bar+1), at=d.meta.deleted[t], k, edited=false;
    if(rest.charAt(0)!=="["||!(path==="lifts"||FOOD_DAY.test(path))) return;
    try{ k=JSON.parse(rest.slice(0,rest.lastIndexOf("#"))); }catch(e){ return; }
    if(path==="lifts") edited=str(k[0])&&str(k[1])&&sets[setOrigin(k[0],k[1],k[4])]===true;
    else edited=(d.food[path.slice(5)]||[]).some(function(x){
      return hasId(x)?x.id===derivedId(rest):!!num(k[0])&&num(x.ts)===num(k[0])&&num(x.rev)===at+1;
    });
    if(edited) out[t]=at;
  });
  return out;
}

function mergeDocs(base,mine,theirs,preferMine,restoring){
  // a backup's deletes are about its own copy: they never remove anything that is here
  var deleted=tombstones(mine.meta.deleted,restoring===true?editedAway(theirs):theirs.meta.deleted);
  var ctx={preferMine:preferMine,deleted:deleted,restoring:restoring===true};
  var doc=clone(merge(base||undefined,mine,theirs,"",ctx)); // a copy: countSets must not change its inputs
  keepCards(doc,mine,theirs,ctx);
  countSets(doc,base,mine,theirs,ctx);
  doc.meta.deleted=deleted;
  // coach cards are a short-lived cache; without this, pruned days would keep coming back
  Object.keys(doc.coachToday).sort().slice(0,-8).forEach(function(d){ delete doc.coachToday[d]; });
  newest(doc.suggestions,SUGGESTIONS_MAX); // the same for these two windows
  newest(doc.resolved,RESOLVED_MAX);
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
 * and records deleted since the backup come back. What was deleted in the backup's copy stays here. */
function importBackup(current,file){
  var mine=normalize(clone(current)), theirs=normalize(clone(file));
  var at=stamp(mine), deleted=mine.meta.deleted, old=editedAway(theirs);
  Object.keys(old).forEach(function(t){ at=Math.max(at,old[t]+1); });
  // nor does a race or a lift day the file says was removed hide one that is here
  Object.keys(theirs.races).forEach(function(k){
    var now=own(mine.races,k)?mine.races[k]:null;
    if(isObj(theirs.races[k])&&theirs.races[k].removed===true&&isObj(now)&&now.removed!==true) delete theirs.races[k];
  });
  Object.keys(theirs.programs).forEach(function(k){
    var now=own(mine.programs,k)?mine.programs[k]:null;
    if(theirs.programs[k].removed===true&&isObj(now)&&now.removed!==true&&num(now.ts)>0) delete theirs.programs[k];
  });
  /* a split day or program the file really holds (not one normalize filled in) wins, here and on the next sync. So does
   * a run edit or a lift adjustment. One the file only says was taken back stays out of the merge, where its time
   * could beat one made here: restoring never removes. */
  ["split","programs","liftPlan","runPlan"].forEach(function(f){
    Object.keys(theirs[f]).forEach(function(k){
      var x=theirs[f][k];
      if((f==="liftPlan"||f==="runPlan")&&isObj(x)&&x.cleared===true){ delete theirs[f][k]; return; }
      if(isObj(file)&&own(file[f],k)&&isObj(x)&&!same(x,mine[f][k])) x.ts=at;
    });
  });
  function revive(path,list){
    var all=keyed(list,listKey(path)), left=all.filter(function(e){ return !(isObj(e.x)&&isDeleted(deleted,path,e.k,e.x)); });
    left=withoutOldFoodDeletes(deleted,path,left,function(){ return true; });
    all.forEach(function(e){ if(isObj(e.x)&&left.indexOf(e)<0) e.x.rev=at; });
  }
  /* An id-bearing food or set merges whole, by edit time, so a current copy edited after the backup would beat
   * the file. Where the file's copy differs, it is stamped as the newest edit: it wins here, and keeps
   * winning on the next sync with the cloud and on other devices. Legacy entries already let the file win
   * field by field. */
  function fileWins(here,inFile,key){
    var cur=index(keyed(here,key));
    keyed(inFile,key).forEach(function(e){
      var x=e.x, now=cur[e.k];
      if(hasId(x)&&now!==undefined&&!same(x,now)) x.rev=Math.max(at,editedAt(now)+1);
    });
  }
  /* A set without an id merges field by field, except its marks, which go by edit time: where they differ, the file's
   * copy is stamped as the newest edit. Its card's count follows in countSets. */
  function fileMarksWin(){
    var cur=index(keyed(mine.lifts,liftKey));
    keyed(theirs.lifts,liftKey).forEach(function(e){
      var x=e.x, now=cur[e.k];
      if(hasId(x)||now===undefined||SET_MARKS.every(function(m){ return x[m]===now[m]; })) return;
      x.rev=Math.max(at,editedAt(now)+1);
    });
  }
  Object.keys(LISTS).forEach(function(path){ revive(path,theirs[path]); });
  fileWins(mine.lifts,theirs.lifts,liftKey);
  fileMarksWin();
  Object.keys(theirs.food).forEach(function(day){ revive("food."+day,theirs.food[day]); fileWins(mine.food[day],theirs.food[day],foodKey); });
  Object.keys(theirs.log).forEach(function(day){ revive("log."+day+".exercises",theirs.log[day]&&theirs.log[day].exercises); });
  var doc=clone(mergeDocs(null,mine,theirs,false,true));
  doc.meta.updated=at;
  return doc;
}

/* true when a document holds at least one record worth restoring */
function hasRecords(d){
  if(LIST_FIELDS.some(function(k){ return d[k].length>0; })) return true;
  if(Object.keys(d.food).some(function(day){ return d.food[day].length>0; })) return true;
  /* a Daily Stack day counts once a habit on it was tapped (checked or unchecked); an empty day does not */
  if(Object.keys(d.stack).some(function(day){ return HABITS.some(function(h){ return typeof d.stack[day][h]==="boolean"; }); })) return true;
  var logged=Object.keys(d.log).some(function(day){ var e=d.log[day]; return !!(e.kind||(e.exercises&&e.exercises.length)||e.done||e.finished||e.sets); });
  var edited=["split","programs"].some(function(f){ return Object.keys(d[f]).some(function(k){ return num(d[f][k].ts)>0; }); });
  return logged||edited||Object.keys(d.races).length>0||Object.keys(d.runPlan).length>0||!!d.runProfile||!!d.shoes;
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

var api={CHAT_MAX:CHAT_MAX,DEFAULT_SPLIT:DEFAULT_SPLIT,DEFAULT_PROGRAMS:DEFAULT_PROGRAMS,LIFT_ID:LIFT_ID,liftName:liftName,keyOf:keyOf,foodId:foodId,retireLegacyKey:retireLegacyKey,normalize:normalize,isDoc:isDoc,isBackup:isBackup,stamp:stamp,forget:forget,tookOff:tookOff,restore:restore,same:same,reconcile:reconcile,importBackup:importBackup};
if(typeof module!=="undefined"&&module.exports) module.exports=api;
globalThis.PlatformSync=api; // set either way: the bundler treats this file as CommonJS
})();
