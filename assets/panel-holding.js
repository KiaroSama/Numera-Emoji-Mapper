// Curation history, holding and explicit Save checkpoints share one model.
'use strict';

const HISTORY_MAX = 100;
let past = [], future = [], restoring = false;
let pastTopSig = null;   // JSON of past's last entry: compared, never re-serialised
const holdOrigins = new Map();
const holdRuns = new Map();
let savedSnapshot = null, pendingSaveSnapshot = null;

function snapshot(){
  return {order: ITEMS.map(x=>x.key), included: ITEMS.filter(x=>x.included).map(x=>x.key),
    packs: ITEMS.filter(x=>x.pack!=null).map(x=>[x.key,x.pack]),
    picked: [...picked], selMode, lastPick, lastHeldPick, lastClickKey, holds: [...holdOrigins], runs: [...holdRuns],
    zoom, anim: ANIM_ON, animAll: ANIM_ALL, animHover: ANIM_HOVER, videoReal: VIDEO_REAL,
    bg: BGS.find(x=>document.body.classList.contains('bg-'+x)) || 'checker'};
}
function remember(snap){
  if(restoring) return;
  const state = snap || snapshot();
  const sig = JSON.stringify(state);
  if(!past.length || pastTopSig !== sig){ past.push(state); pastTopSig = sig; }
  if(past.length > HISTORY_MAX) past.shift();
  future.length = 0;
  updateHistoryButtons();
}
function applyOrder(order){
  const pos = new Map(order.map((k,i)=>[k,i]));
  ITEMS.sort((a,b)=>pos.get(a.key)-pos.get(b.key));
}
function applySnapshot(snap, persist=true){
  const before = ITEMS.filter(x=>!x.isLogo).map(x=>x.key).join('\0');
  restoring = true;
  try{
    applyOrder(snap.order);
    const inc = new Set(snap.included);
    for(const it of ITEMS) if(!it.isLogo){ it.included=inc.has(it.key); setCard(it); }
    // Before relayout: the stamp decides the runs, so restoring order without
    // it would undo the move on screen and keep the new pack number underneath.
    if(snap.packs){
      const want=new Map(snap.packs);
      for(const it of ITEMS){
        if(want.has(it.key)) it.pack=want.get(it.key);
        else delete it.pack;  // Absence is part of the snapshot, too.
      }
    }
    holdOrigins.clear();
    for(const [k,v] of snap.holds || []) holdOrigins.set(k,v);
    holdRuns.clear();
    const held=new Set(ITEMS.filter(it=>!it.isLogo&&!it.included).map(it=>it.key));
    for(const [key,run] of readHoldRuns(snap.runs))if(held.has(key))holdRuns.set(key,run);
    clearPicked();
    for(const k of snap.picked || []) markPicked(k,true);
    selMode=!!snap.selMode; lastPick=snap.lastPick; lastHeldPick=snap.lastHeldPick ?? null; lastClickKey=snap.lastClickKey;
    document.body.classList.toggle('selmode',selMode);
    document.getElementById('selmode').setAttribute('aria-pressed',String(selMode));
    paintSelLabel();
    ANIM_ON=snap.anim; prefs.set('animOn',ANIM_ON?'1':'0');
    if('animAll' in snap) setAnimAll(snap.animAll);
    if('animHover' in snap && ANIM_HOVER !== snap.animHover) setAnimHover(snap.animHover);
    if('videoReal' in snap) setVideoReal(snap.videoReal);
    // Zoom must read rows for the restored inclusion/order, not a now-held anchor.
    relayout();
    setZoom(snap.zoom); applyBg(snap.bg);
    updateCount(); applyAnim(); markSelDirty();
    if(persist && before !== ITEMS.filter(x=>!x.isLogo).map(x=>x.key).join('\0')) saveOrder();
    updateHistoryButtons();
  }finally{ restoring=false; }
}
function undo(){
  if(!past.length) return;
  future.push(snapshot()); applySnapshot(past.pop());
  pastTopSig = past.length ? JSON.stringify(past[past.length-1]) : null; toast('Undone');
}
function redo(){
  if(!future.length) return;
  past.push(snapshot()); pastTopSig = JSON.stringify(past[past.length-1]);
  applySnapshot(future.pop()); toast('Redone');
}
function updateHistoryButtons(){
  /** @type {HTMLButtonElement} */ (document.getElementById('undo')).disabled=!past.length;
  /** @type {HTMLButtonElement} */ (document.getElementById('redo')).disabled=!future.length;
}
document.getElementById('undo').onclick=undo;
document.getElementById('redo').onclick=redo;
addEventListener('keydown',e=>{
  if(!(e.ctrlKey||e.metaKey) || e.target.closest('input,textarea,[contenteditable="true"]')) return;
  const k=e.key.toLowerCase();
  if(k==='z'&&!e.shiftKey){e.preventDefault();undo();}
  else if(k==='y'||(k==='z'&&e.shiftKey)){e.preventDefault();redo();}
});
document.getElementById('resetAll').onclick=()=>{
  if(!savedSnapshot) return;
  remember(); applySnapshot(savedSnapshot);
  // A previously queued Save must not arrive later and overwrite the reset.
  if(pendingSel !== null || selFlight) queueSelection(snapshot());
  toast('Restored the last Save');
};

function pickAll(){
  remember();
  for(const it of ITEMS) if(!it.isLogo && it.included) markPicked(it.key,true);
  paintSelLabel();
}
function invertPicked(){
  remember();
  for(const it of ITEMS) if(!it.isLogo && it.included) markPicked(it.key,!picked.has(it.key));
  paintSelLabel();
}
const zoomInput=/** @type {HTMLInputElement} */ (document.getElementById('zoomReset'));
function applyZoomInput(){
  const n=Number(zoomInput.value.replace(/%$/,'').trim());
  if(Number.isFinite(n)&&n>0) setZoom(n/100);
  paintZoom(); zoomInput.blur();
}
zoomInput.addEventListener('keydown',e=>{
  if(e.key==='Enter'){e.preventDefault();applyZoomInput();}
  else if(e.key==='Escape'){e.preventDefault();paintZoom();zoomInput.blur();}
});
zoomInput.addEventListener('blur',applyZoomInput);
zoomInput.addEventListener('focus',()=>zoomInput.select());
zoomInput.addEventListener('dblclick',()=>setZoom(1));

const holding=document.getElementById('holding');
const holdCards=document.getElementById('holdCards');
const holdCount=document.getElementById('holdCount');
let holdDragKeys=null;

function assignedPacks(items=ITEMS){
  const starts=packStartsFor(items).starts, result=new Map();
  let run=0;
  for(let i=0;i<items.length;i++){
    while(run+1<starts.length&&starts[run+1].index<=i)run++;
    result.set(items[i].key,items[i].pack ?? starts[run]?.pack ?? 'new:'+run);
  }
  return result;
}
function countsByPack(items,assignments=assignedPacks(items)){
  const counts=new Map();
  for(const it of items){
    if(!it.included||it.isLogo)continue;
    const pack=assignments.get(it.key);
    counts.set(pack,(counts.get(pack)||0)+1);
  }
  return counts;
}

// Run identity is separate from the public origin records: one pack can have
// several runs, and an automatic run does not include the preceding global logo.
function holdingRunGroups(items){
  const starts=packStartsFor(items).starts;
  const bounds=[0,...starts.map(run=>run.index).filter(index=>index>0),items.length];
  const groups=[];let run=-1;
  for(let i=0;i+1<bounds.length;i++){
    const start=bounds[i],end=bounds[i+1];
    if(start===end)continue;
    while(run+1<starts.length&&starts[run+1].index<=start)run++;
    groups.push({start,end,pack:starts[run]?.pack??'new:'+Math.max(0,run),
      members:items.slice(start,end).filter(it=>it.included||it.isLogo)});
  }
  return groups;
}
function holdRunsFor(items){
  const groups=holdingRunGroups(items),out=new Map();
  const after=new Array(groups.length);let next=null;
  for(let i=groups.length-1;i>=0;i--){
    after[i]=next;next=groups[i].members[0]?.key??next;
  }
  let before=null;
  for(let i=0;i<groups.length;i++){
    const group=groups[i];let slot=0;
    const refs={first:group.members[0]?.key??null,last:group.members.at(-1)?.key??null,
      before,after:after[i]};
    for(const it of items.slice(group.start,group.end)){
      out.set(it.key,{...refs,slot,pack:group.pack,previous:group.members[slot-1]?.key??null,
        next:group.members[slot+(it.included||it.isLogo?1:0)]?.key??null});
      if(it.included||it.isLogo)slot++;
    }
    before=group.members.at(-1)?.key??before;
  }
  return out;
}
function readHoldRuns(raw){
  const out=new Map();
  if(!Array.isArray(raw))return out;
  for(const entry of raw){
    if(!Array.isArray(entry)||entry.length!==2||typeof entry[0]!=='string')continue;
    const run=entry[1];
    if(!run||typeof run!=='object'||!Number.isSafeInteger(run.slot)||run.slot<0)continue;
    if(!['first','last','before','after'].every(key=>run[key]===null||typeof run[key]==='string'))continue;
    const pack=run.pack;
    const validPack=pack===null||(Number.isSafeInteger(pack)&&pack>=0)||
      (typeof pack==='string'&&/^new:(0|[1-9][0-9]*)$/.test(pack)&&Number.isSafeInteger(Number(pack.slice(4))));
    const placement=validPack&&['previous','next'].every(key=>run[key]===null||typeof run[key]==='string')
      ?{pack,previous:run.previous,next:run.next}:{};
    out.set(entry[0],{first:run.first,last:run.last,before:run.before,after:run.after,slot:run.slot,...placement});
  }
  return out;
}

function originFor(it,items=ITEMS){
  const index=items.indexOf(it);
  let pack=it.pack ?? null;
  if(pack===null){
    const starts=packStartsFor(items).starts;
    const run=starts.filter(s=>s.index<=index).pop();
    pack=run ? (run.pack ?? 'new:'+starts.indexOf(run)) : 'new:0';
  }
  const starts=packStartsFor(items).starts;
  const run=starts.filter(s=>s.index<=index).pop();
  const start=run?run.index:0;
  return {index,pack,slot:items.slice(start,index).filter(x=>x.included||x.isLogo).length,
          anchor:items[start]?.key};
}
// Every item's origin as the ONE current state gives it (holdKeys: the picks
// leave together, so none of them sees the others gone). One packStarts() for
// the batch instead of two per item.
function originsFor(items){
  const want=new Set(items), starts=packStarts().starts, out=new Map();
  let run=-1, slot=0, before=0;
  for(let i=0;i<ITEMS.length;i++){
    const it=ITEMS[i];
    if(run+1<starts.length&&starts[run+1].index===i){run++;slot=0;}
    if(want.has(it)){
      const r=run>=0?starts[run]:null;
      out.set(it.key,{index:i,pack:it.pack ?? (r ? (r.pack ?? 'new:'+run) : 'new:0'),
                      slot:r?slot:before,anchor:ITEMS[r?r.index:0]?.key});
    }
    if(it.included||it.isLogo){slot++;before++;}
  }
  return out;
}

// setIncluded() for a whole batch, in ITEMS order, with exactly its sequential
// meaning: each origin is taken with every EARLIER item of the batch already
// toggled and every later one not yet. It walks ITEMS once, carrying both of
// packStarts()'s ways of drawing runs, instead of two packStarts() and a slice
// per item -- the difference between ~60 ms and a few for "Deselect all" on
// a thousand cards. tests/test_panel_perf.py BulkHoldEquivalence holds it to
// the item-by-item result.
function setIncludedMany(pairs){
  const on=new Map();
  for(const [it,v] of pairs) if(!it.isLogo && it.included!==v) on.set(it,v);
  if(!on.size) return;
  const runs=holdRunsFor(ITEMS);
  const logo=ITEMS.find(x=>x.isLogo), capacity=PER_SET-(logo?1:0);
  let members=ITEMS.filter(x=>x.pack!=null&&x.included).length;
  const M={n:0,last:null,cur:undefined,slot:0}, C={n:0,last:null,inPack:0,slot:0};
  let before=0;
  const stepM=(s,it,inc,i)=>{ if(inc&&it.pack!=null&&(!s.n||it.pack!==s.cur)){
    s.n++;s.cur=it.pack;s.last={index:i,pack:it.pack};s.slot=0;} };
  const stepC=(s,it,inc,i)=>{ if(!it.isLogo&&inc){
    if(s.inPack===0){s.n++;s.last={index:i,pack:null};s.slot=0;}
    s.inPack++; if(s.inPack>=capacity) s.inPack=0; } };
  for(let i=0;i<ITEMS.length;i++){
    const it=ITEMS[i];
    const next=on.has(it)?on.get(it):it.included;
    if(on.has(it)&&!next){
      // Its origin, with the item itself still included, as originFor() sees it.
      const m={...M}, c={...C};
      stepM(m,it,true,i); stepC(c,it,true,i);
      const s=members>0?m:c, r=s.last;
      holdOrigins.set(it.key,{index:i,
        pack:it.pack ?? (r ? (r.pack ?? 'new:'+(s.n-1)) : 'new:0'),
        slot:r?(r.index===i?0:s.slot):before, anchor:ITEMS[r?r.index:0]?.key});
      holdRuns.set(it.key,runs.get(it.key));
    } else if(on.has(it)){holdOrigins.delete(it.key);holdRuns.delete(it.key);}
    if(on.has(it)){
      if(it.pack!=null) members+=next?1:-1;
      it.included=next; setCard(it);
    }
    stepM(M,it,it.included,i); stepC(C,it,it.included,i);
    if(it.included||it.isLogo){M.slot++;C.slot++;before++;}
  }
}

function setIncluded(it,on,origin=null,run=null){
  if(it.isLogo || it.included===on) return;
  if(!on){
    holdOrigins.set(it.key,origin||originFor(it));
    holdRuns.set(it.key,run||holdRunsFor(ITEMS).get(it.key));
  }else{holdOrigins.delete(it.key);holdRuns.delete(it.key);}
  it.included=on; setCard(it);
}

// The tray is windowed like the grid: a thousand held emoji used to be a
// thousand cards and a thousand images in the header. Only the held cards near
// the tray's visible stretch are mounted; two spacers stand in for the rest.
// Card pitch is arithmetic -- 64 px wide plus the 6 px gap (.hcard / .hcards).
const TRAY_PITCH=70, TRAY_GAP=6, TRAY_BUFFER=10;
const trayCards=new Map();    // key -> mounted tray card
const trayLead=el('div','hspacer'), trayTail=el('div','hspacer');
function traySpacer(node,cards){
  if(cards>0){node.style.width=(cards*TRAY_PITCH-TRAY_GAP)+'px';node.style.display='';}
  else node.style.display='none';
}
function trayWindow(n){
  const off=holdCards.getBoundingClientRect().left-holding.getBoundingClientRect().left+holding.scrollLeft;
  const lo=Math.max(0,Math.floor((holding.scrollLeft-off)/TRAY_PITCH)-TRAY_BUFFER);
  const hi=Math.min(n-1,Math.ceil((holding.scrollLeft-off+holding.clientWidth)/TRAY_PITCH)+TRAY_BUFFER);
  return [lo,hi];
}
function renderHolding(){
  const held=ITEMS.filter(x=>!x.isLogo&&!x.included);
  holdCount.textContent=held.length;
  /** @type {HTMLButtonElement} */ (document.getElementById('unholdAll')).disabled=!held.length;
  // Never re-window under a drag: the source card must stay in the document,
  // and the drop re-renders the tray anyway.
  if(dragKey!==null)return;
  const [lo,hi]=held.length?trayWindow(held.length):[0,-1];
  const existing=trayCards;
  const desired=[];
  for(const it of held.slice(lo,hi+1)){
    let c=existing.get(it.key);
    if(!c){
      c=el('div','hcard'); c.draggable=true; c.dataset.key=it.key;
      c.title=it.label||it.key;
      const img=el('img');
      img.alt=it.label||'';img.loading='lazy';img.decoding='async';
      img.src='/preview/'+encodeURIComponent(it.key)+'?still=1&size=72';
      const pick=el('span','pick');
      const button=el('button','','Unhold'); button.type='button'; button.draggable=false;
      button.setAttribute('aria-label','Unhold '+(it.label||it.key));
      // Picked held emoji come back together; an unpicked one is still the
      // single-card gesture that has always been here.
      button.onclick=e=>{
        e.stopPropagation();
        const many=heldPicked();
        unholdKeys(many.includes(it.key)&&many.length>1?many:[it.key]);
      };
      c.append(img,pick,button);
    }
    c.classList.toggle('picked',picked.has(it.key));
    desired.push(c);
  }
  const keep=new Set(desired);
  for(const [k,c] of [...existing]) if(!keep.has(c)){ c.remove(); existing.delete(k); }
  for(const c of desired) existing.set(c.dataset.key,c);
  traySpacer(trayLead,lo); traySpacer(trayTail,held.length?held.length-1-hi:0);
  // Reuse thumbnails. Rebuilding every image on a pick or undo discarded their decoders.
  const order=[trayLead,...desired,trayTail];
  let cursor=holdCards.firstChild;
  for(const c of order){
    if(c===cursor)cursor=cursor.nextSibling;else holdCards.insertBefore(c,cursor);
  }
  while(cursor){const n=cursor;cursor=cursor.nextSibling;n.remove();}
  if(!held.length) holdCards.appendChild(el('span','hempty','Empty'));
  // No measure() here: the header's ResizeObserver (panel-grid.js) re-measures
  // when the tray actually changes height, not on every count update.
}
const originalUpdateCount=updateCount;
// @ts-expect-error -- deliberate: the tray wraps the grid's counter, which it loads after.
updateCount=function(){originalUpdateCount();renderHolding();};
let trayRaf=null;
holding.addEventListener('scroll',()=>{
  if(trayRaf===null) trayRaf=requestAnimationFrame(()=>{trayRaf=null;renderHolding();});
},{passive:true});

// --- The tray joins selection mode ---------------------------------------
// Held emoji were pickable nowhere: the pick box lives on a grid card, and a
// held one has no grid card, so they could only be moved one Unhold at a time.
function heldOrder(){return ITEMS.filter(x=>!x.isLogo&&!x.included).map(x=>x.key);}
function heldPicked(){return heldOrder().filter(k=>picked.has(k));}
// markPicked paints cards.get(key) -- the GRID node, which a held emoji lacks.
const originalMarkPicked=markPicked;
// @ts-expect-error -- deliberate: a held emoji has no grid node, so the tray extends the marker.
markPicked=function(key,on){
  originalMarkPicked(key,on);
  trayCards.get(key)?.classList.toggle('picked',on);   // unmounted: set on mount
};
// CLICK, on the whole card -- and click is what makes this safe rather than a
// gesture conflict. A drag emits dragstart/drop/dragend and NO click, measured,
// so the two gestures separate themselves by what the user DID. The previous
// version separated them by where the user PRESSED: a pointerdown on the pick
// box only. That box is 1.3em on a 64px card, about 17px, so selecting a run
// meant hitting a small target twice and a click on the card did nothing --
// which is why multi-select, and the multi-card drag that depends on it, both
// looked broken while the logic underneath was correct.
//
// One handler, not two. Keeping the box's own pointerdown as well would make a
// click on the box toggle twice and net to zero. The box is a child of the
// card, so this covers it; the tray has no drag-paint, and `dragstart` already
// refuses a drag that begins on the box.
let lastHeldPick=null;
holdCards.addEventListener('click',e=>{
  if(!selMode)return;
  // Unhold owns its own click and must never move the selection.
  if(e.target.closest('button'))return;
  const card=e.target.closest('.hcard'); if(!card)return;
  const order=heldOrder(), i=order.indexOf(card.dataset.key);
  if(i<0)return;
  remember();
  const anchor=order.indexOf(lastHeldPick);
  const on=!picked.has(order[i]);
  const [a,b]=e.shiftKey&&anchor>=0?[Math.min(anchor,i),Math.max(anchor,i)]:[i,i];
  for(let k=a;k<=b;k++)markPicked(order[k],on);
  if(!e.shiftKey||anchor<0)lastHeldPick=order[i];
  paintSelLabel();
});

// Project the complete gesture without changing live items or their origins.
// Inserting a stamp can switch automatic runs to membership, including cards
// that were not held; validation and commit must use this same final placement.
function projectUnhold(items,keys,origins,runs=new Map()){
  const projected=items.map(it=>({...it}));
  const byKey=new Map(projected.map(it=>[it.key,it]));
  const originalByKey=new Map(items.map(it=>[it.key,it]));
  const restoring=new Set(keys);
  const fallback=holdRunsFor(items.map(it=>restoring.has(it.key)?{...it,included:true}:it));
  const restoringItems=keys.map(key=>originalByKey.get(key))
    .filter(it=>it&&!it.isLogo&&!it.included)
    .map(it=>({it:byKey.get(it.key),origin:origins.get(it.key)||originFor(it,items),run:runs.get(it.key)}))
    .sort((a,b)=>a.origin.index-b.origin.index);
  for(const {it,origin,run} of restoringItems){
    const inferred=fallback.get(it.key);
    // Legacy drafts have no saved neighbour proof. Keep their original slot
    // semantics instead of mistaking the current layout for captured history.
    const refs=run||{first:inferred.first,last:inferred.last,before:inferred.before,
      after:inferred.after,slot:origin.slot};
    const pack=refs.pack===undefined?origin.pack:refs.pack;
    const marker=projected.indexOf(it);
    projected.splice(marker,1);
    const indexOf=key=>key===it.key?-1:projected.findIndex(x=>x.key===key);
    const sameRun=saved=>saved&&saved.pack===pack&&
      ['first','last','before','after'].every(field=>saved[field]===refs[field]);
    // Neighbours and placement pack were captured together, unlike the public
    // sequential bulk origins. A held marker can itself have moved: follow its
    // original links within this run until a live neighbour proves the place.
    const anchor=side=>{
      const seen=new Set([it.key]),reverse=side==='previous'?'next':'previous';
      let from=it.key,key=refs[side];
      while(typeof key==='string'&&!seen.has(key)){
        seen.add(key);
        const item=byKey.get(key);
        if(!item)return -1;
        if(item.included||item.isLogo)return item.pack==null||item.pack===pack?projected.indexOf(item):-1;
        const saved=runs.get(key);
        if(!sameRun(saved)||saved[reverse]!==from)return -1;
        from=key;key=saved[side];
      }
      return -1;
    };
    const previous=anchor('previous'),next=anchor('next');
    if((previous>=0||next>=0)&&(previous<0||next<0||previous<next)){
      projected.splice(next>=0?next:previous+1,0,it);it.included=true;continue;
    }
    // An edit can reverse the original neighbours (for example moving the
    // preceding card to the end). Keep the established current-slot fallback.
    const groups=holdingRunGroups(projected);
    const before=indexOf(refs.before),after=indexOf(refs.after);
    let group=null;
    for(const key of [refs.first,refs.last]){
      const index=indexOf(key);
      if(index<0||!projected[index].included)continue;
      const candidate=groups.find(g=>g.start<=index&&index<g.end);
      if(candidate?.pack===pack){group=candidate;break;}
    }
    // The saved extent remains meaningful when all its stamps are held and
    // current runs merge or split. A surviving member is the fallback when a
    // boundary disappeared; a moved held marker is never the primary anchor.
    let lo=refs.before===null?0:before>=0?before+1:group?group.start:Math.min(marker,projected.length);
    let hi=refs.after===null?projected.length:after>=0?after:group?group.end:lo;
    const extent=(refs.before===null||before>=0)&&(refs.after===null||after>=0)&&lo<=hi;
    if(previous<0&&next<0&&extent){
      // With no live member, an unmoved held peer can still prove the gap.
      // Require reciprocal original links and intact exterior fences; a held
      // marker dragged outside its saved run is not placement evidence.
      const peer=side=>{
        const key=refs[side],index=indexOf(key),saved=runs.get(key);
        const reverse=side==='previous'?'next':'previous';
        return index>=lo&&index<hi&&!projected[index].included&&sameRun(saved)&&saved[reverse]===it.key?index:-1;
      };
      const left=peer('previous'),right=peer('next');
      if((left>=0||right>=0)&&(left<0||right<0||left<right)){
        projected.splice(right>=0?right:left+1,0,it);it.included=true;continue;
      }
    }
    if(lo>hi){lo=group?group.start:Math.min(marker,projected.length);hi=group?group.end:lo;}
    const members=projected.slice(lo,hi).filter(x=>(x.included||x.isLogo)&&
      (x.pack==null||x.pack===pack));
    const following=members[refs.slot],last=members.at(-1);
    const at=following?projected.indexOf(following):last?projected.indexOf(last)+1:lo;
    projected.splice(at,0,it);it.included=true;
  }
  return projected;
}

function canUnhold(keys,atDrop=false,projected=null){
  const moving=new Set(keys);
  // Count the state acceptDrop will commit. Old stamps in the drag preview can
  // temporarily assign an unstamped neighbour to the wrong run. A grid drag
  // can also carry held picks without activating them; only a tray drop does.
  const items=projected||(atDrop?ITEMS.map(it=>moving.has(it.key)&&!it.isLogo&&(it.included||holdDragKeys?.has(it.key))?{
    ...it, pack:aimedPack===undefined?it.pack:aimedPack,
    included:it.included||!!holdDragKeys?.has(it.key)
  }:it):projectUnhold(ITEMS,keys,holdOrigins,holdRuns));
  const counts=countsByPack(items);
  const logos=items.filter(x=>x.isLogo);
  const fits=(pack,count)=>{
    // The global brand logo ships in every pack; a live logo reserves its own.
    const logoSlot=logos.some(x=>x.pack==null||x.pack===pack)?1:0;
    if(count+logoSlot>PER_SET){
      const label=typeof pack==='number'?'Pack '+pack:'That pack';
      toast(atDrop
        ? `${label} is full (${PER_SET}/${PER_SET}). Hold one of its emoji first, then bring this one in.`
        : `${label} is full (${PER_SET}/${PER_SET}). Its original place is occupied; hold or move another emoji before Unhold.`);
      return false;
    }
    return true;
  };
  let beforeCounts=countsByPack(ITEMS);
  if(atDrop){
    beforeCounts=new Map();
    if(dragSnap){
      const byKey=new Map(ITEMS.map(it=>[it.key,it]));
      const packs=new Map(dragSnap.packs), included=new Set(dragSnap.included);
      const before=dragSnap.order.map(key=>byKey.get(key)).filter(Boolean).map(it=>({
        ...it, pack:packs.get(it.key), included:included.has(it.key)
      }));
      beforeCounts=countsByPack(before);
    }
  }
  // Restoring or moving a boundary can change a neighbour's inferred pack on
  // either side. Existing overflow may stay unchanged or shrink, never grow.
  for(const [pack,count] of counts){
    if(count>(beforeCounts.get(pack)||0)&&!fits(pack,count))return false;
  }
  return true;
}
function unholdKeys(keys){
  keys=keys.filter(k=>ITEMS.some(x=>x.key===k&&!x.isLogo&&!x.included));
  if(!keys.length)return false;
  const projected=projectUnhold(ITEMS,keys,holdOrigins,holdRuns);
  if(!canUnhold(keys,false,projected))return false;
  remember();
  // Preserve the original item objects captured by mounted card handlers.
  applyOrder(projected.map(it=>it.key));
  for(const key of keys)setIncluded(ITEMS.find(it=>it.key===key),true);
  relayout();updateCount();markSelDirty();saveOrder();return true;
}
document.getElementById('unholdAll').onclick=()=>unholdKeys(ITEMS.filter(x=>!x.included&&!x.isLogo).map(x=>x.key));

function holdKeys(keys,snap){
  const items=ITEMS.filter(x=>keys.has(x.key)&&!x.isLogo&&x.included);
  if(!items.length)return;
  remember(snap);
  const origins=originsFor(items);
  const runs=holdRunsFor(ITEMS);
  for(const it of items)setIncluded(it,false,origins.get(it.key),runs.get(it.key));
  clearPicked();relayout();updateCount();markSelDirty();
}
document.getElementById('toHold').onclick=()=>{
  if(!picked.size){toast('Pick something first');return;}
  holdKeys(picked);
};
holding.addEventListener('dragover',e=>{
  if(dragKey===null||holdDragKeys)return;
  e.preventDefault();e.dataTransfer.dropEffect='move';holding.classList.add('drop');
});
holding.addEventListener('dragleave',e=>{
  if(!holding.contains(/** @type {Node} */ (e.relatedTarget)))holding.classList.remove('drop');
});
holding.addEventListener('drop',e=>{
  holding.classList.remove('drop');
  if(dragKey===null||holdDragKeys)return;
  e.preventDefault();e.stopPropagation();
  const snap=dragSnap, keys=new Set(carried);
  applyOrder(snap.order);endDrag(true);holdKeys(keys,snap);
});
holdCards.addEventListener('dragstart',e=>{
  const card=e.target.closest('.hcard');
  if(!card||filtersActive()||e.target.closest('button')||e.target.closest('.pick')){e.preventDefault();return;}
  dragKey=card.dataset.key;dragSnap=snapshot();aimedPack=undefined;
  // Dragging a PICKED held card carries every picked held emoji, the same way
  // the grid carries a picked run; an unpicked one stays the single gesture.
  const many=heldPicked();
  holdDragKeys=new Set(many.includes(dragKey)&&many.length>1?many:[dragKey]);
  carried.clear();for(const k of holdDragKeys)carried.add(k);
  e.dataTransfer.effectAllowed='move';
  try{e.dataTransfer.setData('text/plain',dragKey);}catch(_){}
});
// The actual grid drop commits inclusion BEFORE recording history. dropEffect
// at dragend is not evidence of a committed drop and previously lost the undo.
/** The pack of the run a card at `index` has landed in.
 *
 *  `ignore` is the set being dragged, and leaving it out is a real bug, not a
 *  refinement: a dropped card still carries the pack it came FROM, so
 *  `packStarts()` cuts a fresh one-card run at it and any "which run covers
 *  this index" answer is that island -- the card's own old pack. Reading the
 *  nearest settled neighbour instead gives the pack the owner actually dropped
 *  it into. Backwards first (a drop belongs to the run above it), then forwards
 *  for a drop above every live card. */
function runPackAt(index,ignore){
  const settled=i=>{
    const it=ITEMS[i];
    if(!it||ignore&&ignore.has(it.key))return null;
    if(!it.included&&!it.isLogo)return null;
    return it.pack??null;
  };
  for(let i=index-1;i>=0;i--){const p=settled(i);if(p!=null)return p;}
  for(let i=index;i<ITEMS.length;i++){const p=settled(i);if(p!=null)return p;}
  return null;
}
/** Accept a drop on the grid: every drop, from the tray or from the grid.
 *
 *  THE PANEL STATES THE INTENDED LAYOUT. It is not a mirror of what is live on
 *  Telegram: the owner drags an emoji into the pack they want it to end up in,
 *  saves, and the publish step performs the real move afterwards. So a
 *  cross-pack drop is accepted -- and the emoji must be RE-STAMPED into the
 *  destination pack. Without the stamp `packStarts()` re-groups it by its old
 *  pack number, it becomes a one-card run still labelled with the pack it came
 *  from, and the drag reads as having snapped back.
 *
 *  ONE path, for both sources. This used to return early for anything that was
 *  not a held card, so a grid-to-grid drag never re-stamped: an emoji carried
 *  from pack 1 into the middle of pack 4 kept pack 1 and CUT PACK 4 IN TWO.
 *  Capacity is still the only thing a drop refuses -- that is what the holding
 *  tray is for: park one, then bring the replacement in. */
function acceptDrop(){
  const keys=[...(holdDragKeys||carried)];
  if(!canUnhold(keys,true))return false;
  const byKey=new Map(ITEMS.map(it=>[it.key,it]));
  for(const k of keys){
    const it=byKey.get(k);
    // A held grid pick keeps its origin for Unhold; only a tray drop moves it.
    if(!it||it.isLogo||(!it.included&&!holdDragKeys?.has(k)))continue;
    // A number is the destination; `null` is a run with no number yet, and the
    // emoji must join it by LOSING its own -- carrying an old number there is
    // what cut a false run inside a pack that has not been published. Nothing
    // aimed at, nothing stamped.
    if(typeof aimedPack==='number'){ if(it.pack!==aimedPack)it.pack=aimedPack; }
    else if(aimedPack===null&&it.pack!=null) delete it.pack;
  }
  if(holdDragKeys){
    for(const k of holdDragKeys)setIncluded(ITEMS.find(x=>x.key===k),true);
    holdDragKeys=null;
  }
  relayout();updateCount();markSelDirty();return true;
}
holdCards.addEventListener('dragend',()=>{holdDragKeys=null;});

const initialHoldRuns=holdRunsFor(ITEMS.map(it=>({...it,included:true})));
for(const it of ITEMS)if(!it.included&&!it.isLogo){
  holdOrigins.set(it.key,originFor(it));holdRuns.set(it.key,initialHoldRuns.get(it.key));
}

// Logging is separate from the save queues: a log failure cannot block curation.
const uiEvents=[];
let uiLogTimer=null, uiLogFlight=false;
function logUI(event,fields={}){
  if(uiEvents.length>=32)uiEvents.shift();
  uiEvents.push({event,...fields});
  if(uiLogTimer===null)uiLogTimer=setTimeout(flushUILog,1000);
}
async function flushUILog(){
  uiLogTimer=null;
  if(uiLogFlight||!uiEvents.length)return;
  uiLogFlight=true;
  const ac=new AbortController(), deadline=setTimeout(()=>ac.abort(),3000);
  const batch=uiEvents.splice(0,32);
  const send=()=>fetch('/api/client-log',{method:'POST',headers:{'Content-Type':'application/json','X-Panel-Token':TOK},
    body:JSON.stringify({events:batch}),signal:ac.signal,keepalive:true});
  try{
    const res=await send();
    if(res.status===403 && await refreshToken(ac.signal)) await send();
  }catch(_){ /* best effort, without an infinite retry queue */ }
  finally{
    clearTimeout(deadline);uiLogFlight=false;
    if(uiEvents.length && uiLogTimer===null) uiLogTimer=setTimeout(flushUILog,1000);
  }
}
const loggedButtons={toHold:'hold',unholdAll:'unhold',undo:'undo',redo:'redo',resetAll:'reset',
  selmode:'selection',all:'selection',none:'selection',inv:'selection',anim:'animation',animAll:'animation',animHover:'animation',videoReal:'animation',
  bg:'backdrop',zoomIn:'zoom',zoomOut:'zoom',zoomReset:'zoom'};
document.addEventListener('click',e=>{
  if(!(e.target instanceof Element)) return;
  const button=e.target.closest('button');
  const name=button&&(loggedButtons[button.id]||(button.closest('.hcard')?'unhold':null));
  if(name)logUI(name,{count:picked.size,zoom});
});
addEventListener('error',e=>{
  const source=String(e.filename||'').split('/').pop().split('?')[0];
  const known=['panel-grid.js','panel-motion.js','panel-save.js','panel-drag.js','panel-actions.js','panel-holding.js','panel-draft.js','panel-filter.js'];
  const name=e.error&&/^[A-Za-z]{0,30}Error$/.test(e.error.name)?e.error.name:'Error';
  logUI('error',{name,source:known.includes(source)?source:'window',line:e.lineno||0,column:e.colno||0});
});
addEventListener('unhandledrejection',e=>{
  const name=e.reason&&/^[A-Za-z]{0,30}Error$/.test(e.reason.name)?e.reason.name:'Error';
  logUI('error',{name,source:'promise'});
});
logUI('ready',{count:ITEMS.length,zoom});
