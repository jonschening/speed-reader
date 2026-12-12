'use strict';
const RELAY='https://script.google.com/macros/s/AKfycbzjwaRdYUA-AyQca2-jkxEzdkmKUidUJoNbYnHWe6q23kWW5pMY6pgYReX1pSqkjSKN/exec';
const $=id=>document.getElementById(id);
const store={get(k,d){try{const v=localStorage.getItem('sr.'+k);return v==null?d:JSON.parse(v)}catch(e){return d}},set(k,v){localStorage.setItem('sr.'+k,JSON.stringify(v))}};
// IndexedDB texts
function idb(){return new Promise((res,rej)=>{const r=indexedDB.open('speedreader',1);r.onupgradeneeded=()=>r.result.createObjectStore('texts',{keyPath:'id'});r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)})}
async function dbPut(v){const db=await idb();return new Promise((res,rej)=>{const t=db.transaction('texts','readwrite');t.objectStore('texts').put(v);t.oncomplete=res;t.onerror=()=>rej(t.error)})}
async function dbAll(){const db=await idb();return new Promise((res,rej)=>{const q=db.transaction('texts').objectStore('texts').getAll();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)})}
// Tokenizer / pacing (mirrors firmware + v1.5.2 rules)
function orpIndex(word){const letters=[...word].filter(c=>/[A-Za-zÀ-ÿ]/.test(c)).length;let target=letters<=1?0:letters<=5?1:letters<=9?2:letters<=13?3:4;let seen=-1;for(let i=0;i<word.length;i++){if(/[A-Za-zÀ-ÿ]/.test(word[i])){seen++;if(seen===target)return i}}return 0}
function splitLongHyphen(tok){if(!tok.includes('-')||tok.length<=12)return[tok];const parts=[];let cur='';for(const ch of tok){cur+=ch;if(ch==='-'){parts.push(cur);cur=''}}if(cur)parts.push(cur);return parts.filter(Boolean)}
function tokenize(text){
 const chapters=[];const tokens=[];let paraEndNext=false,sentenceStart=true;
 for(const rawLine of String(text).split(/\r?\n/)){
  const m=rawLine.trim().match(/^\[\[CHAPTER:\s*(.+?)\]\]$/i);
  if(m){chapters.push({title:m[1],index:tokens.length});paraEndNext=true;sentenceStart=true;continue}
  if(!rawLine.trim()){paraEndNext=true;continue}
  for(const raw of rawLine.trim().split(/\s+/)){
   const parts=splitLongHyphen(raw);
   parts.forEach((p,pi)=>{
    const last=pi===parts.length-1;
    tokens.push({w:p,para:paraEndNext&&last,sentenceStart:sentenceStart&&pi===0,chapter:chapters.length-1});
    if(last){paraEndNext=false;sentenceStart=/[.!?]["'”’)]?$/.test(p)}
   });
  }
 }
 return{tokens,chapters};
}
function dwellMs(tok,wpm,resume){
 let mult=1;const w=tok.w;
 if(/[.!?]["'”’)]?$/.test(w))mult=Math.max(mult,2.2);
 else if(/[,;:]["'”’)]?$/.test(w)||/[—–-]$/.test(w))mult=Math.max(mult,1.5);
 if(tok.para)mult=Math.max(mult,2.8);
 const letters=(w.match(/[A-Za-zÀ-ÿ]/g)||[]).length;
 if(letters>8)mult*=1+Math.min(.5,(letters-8)*.06);
 const core=w.replace(/^[^A-Za-zÀ-ÿ]+/,'');
 if(!tok.sentenceStart&&/^[A-ZÀ-Þ][a-zà-ÿ]/.test(core))mult*=1.3; // proper name
 else if(/^[A-Z]{2,}$/.test(core.replace(/[^A-Z]/g,''))&&letters>=2&&core===core.toUpperCase())mult*=1.2; // acronym
 if(resume)mult*=2;
 return 60000/wpm*mult;
}
// State
let localBooks=[],remoteBooks=[],queued=[],sort=store.get('sort','newest'),tagFilter=null;
let cur=null,tokens=[],chapters=[],idx=0,playing=false,timer=null,nextAt=0,resumeBeat=false,backSeq=0,lastBack=0;
let wpm=store.get('wpm',350),readTimes=[],readStart=null,readAccum=0;
function authorOf(b){if(b.author)return b.author;const m=(b.title||'').match(/^(.+?)\s+-\s+(.+)$/);return m?m[1]:'Unknown'}
function applyTheme(){document.body.classList.toggle('dark',store.get('theme','auto')==='dark'||(store.get('theme','auto')==='auto'&&matchMedia('(prefers-color-scheme: dark)').matches))}
$('themeBtn').onclick=()=>{const t=store.get('theme','auto');store.set('theme',t==='dark'?'light':'dark');applyTheme()};applyTheme();
function show(v){for(const id of['libraryView','readerView','settingsView'])$(id).hidden=id!==v}
$('settingsBtn').onclick=()=>show('settingsView');$('settingsBack').onclick=()=>show('libraryView');
$('backBtn').onclick=()=>{pause();savePos();show('libraryView');renderLibrary()};
async function relay(params){const token=store.get('token','');if(!token)throw new Error('no token');const r=await fetch(RELAY+'?'+new URLSearchParams({...params,token}));const j=await r.json();if(!j.ok)throw new Error(j.error||'relay error');return j}
async function syncLibrary(){
 if(!store.get('token','')){$('status').textContent='Local books only. Add relay token in Settings to sync library.';return}
 $('status').textContent='Syncing…';
 try{const lib=await relay({action:'library'});remoteBooks=(lib.index&&lib.index.items)||[];
  const q=await relay({action:'list'});queued=(q.items||[]).filter(i=>i.type!=='command');
  $('status').textContent=`Synced ${remoteBooks.length} library books · ${queued.length} queued texts downloadable.`;
 }catch(e){$('status').textContent='Sync failed: '+e.message}
 renderLibrary();
}
function allBooks(){
 const localIds=new Set(localBooks.map(b=>b.id));
 const remote=remoteBooks.filter(b=>!localIds.has(b.id)).map(b=>({...b,remote:true}));
 const q=queued.filter(i=>!localIds.has('queue:'+i.id)).map(i=>({id:'queue:'+i.id,queueId:i.id,title:i.title,tags:i.tags||[],added:i.created,queued:true}));
 return[...localBooks,...q,...remote];
}
function renderLibrary(){
 document.querySelectorAll('#sortSeg button').forEach(b=>b.classList.toggle('on',b.dataset.sort===sort));
 const books=allBooks();const tags=[...new Set(books.flatMap(b=>b.tags||[]))].sort();
 $('chips').innerHTML='';const mk=(label,val)=>{const c=document.createElement('button');c.className='chip'+(tagFilter===val?' on':'');c.textContent=label;c.onclick=()=>{tagFilter=val;renderLibrary()};$('chips').appendChild(c)};
 mk('All',null);tags.forEach(t=>mk(t,t));
 const q=$('search').value.toLowerCase();
 let list=books.filter(b=>(!tagFilter||(b.tags||[]).includes(tagFilter))&&(!q||(b.title+' '+authorOf(b)+' '+(b.tags||[]).join(' ')).toLowerCase().includes(q)));
 list.sort((a,b)=>sort==='title'?a.title.localeCompare(b.title):sort==='author'?authorOf(a).localeCompare(authorOf(b))||a.title.localeCompare(b.title):String(b.added||'').localeCompare(String(a.added||'')));
 $('books').innerHTML=list.length?'':'<p class="muted">No books yet — paste or upload a text below.</p>';
 for(const b of list){const d=document.createElement('div');d.className='book';
  const pos=store.get('pos.'+b.id,null);const pct=pos&&pos.total?Math.round(100*pos.idx/pos.total):(b.percent||0);
  d.innerHTML=`<h3></h3><div class="muted"></div>`;
  d.querySelector('h3').textContent=b.title;
  d.querySelector('.muted').textContent=[authorOf(b)!=='Unknown'?authorOf(b):'',(b.tags||[]).join(', '),pct? pct+'% read':'',b.queued?'queued — tap to download':b.remote?'on hardware reader (text not in relay)':'downloaded'].filter(Boolean).join(' · ');
  d.onclick=()=>openBook(b);$('books').appendChild(d)}
}
document.querySelectorAll('#sortSeg button').forEach(b=>b.onclick=()=>{sort=b.dataset.sort;store.set('sort',sort);renderLibrary()});
$('search').oninput=renderLibrary;
async function openBook(b){
 if(b.remote){alert('This book lives on the hardware reader; the relay only syncs its metadata. Re-queue it via the extension, or paste/upload the text here, to read on phone.');return}
 let book=b;
 if(b.queued){$('status').textContent='Downloading…';const j=await relay({action:'get',id:b.queueId});
  book={id:'queue:'+b.queueId,title:j.title,text:j.text,tags:j.tags||[],added:new Date().toISOString()};await dbPut(book);localBooks=await dbAll()}
 cur=book;const parsed=tokenize(book.text||'');tokens=parsed.tokens;chapters=parsed.chapters;
 const pos=store.get('pos.'+book.id,null);idx=pos?Math.min(pos.idx,tokens.length-1):0;
 readTimes=[];readAccum=0;$('bookTitle').textContent=book.title;show('readerView');renderWord();renderChapters();
}
function savePos(){if(cur)store.set('pos.'+cur.id,{idx,total:tokens.length,at:Date.now()})}
function measured(){const now=readAccum+(playing&&readStart?performance.now()-readStart:0);const win=readTimes.filter(t=>now-t<=60000);if(now<5000||win.length<5)return null;const span=Math.min(now,60000);return Math.round(win.length/(span/60000))}
function renderWord(){
 const t=tokens[idx];if(!t){$('wPre').textContent='';$('wOrp').textContent='THE END';$('wPost').textContent='';return}
 const oi=orpIndex(t.w);$('wPre').textContent=t.w.slice(0,oi);$('wOrp').textContent=t.w[oi]||'';$('wPost').textContent=t.w.slice(oi+1);
 // shrink long words
 const fs=Math.min(76,Math.max(30,Math.floor(560/Math.max(8,t.w.length))));$('word').style.fontSize=`clamp(30px,${Math.min(11,fs/7)}vw,${fs}px)`;
 const pct=tokens.length?Math.round(100*idx/tokens.length):0;$('bar').style.width=pct+'%';
 const left=tokens.length-idx,m=measured();
 $('meta').textContent=`${pct}% · ${left.toLocaleString()} words left · ~${Math.ceil(left/(m||wpm))} min · ${wpm} set${m?' · '+m+' actual':''}`;
 $('chapterTitle').textContent=t.chapter>=0&&chapters[t.chapter]?chapters[t.chapter].title:'';
 $('wpmLabel').textContent=wpm+' wpm';$('wpm').value=wpm;
}
function schedule(){
 if(!playing)return;const now=performance.now();if(!nextAt)nextAt=now;
 const d=dwellMs(tokens[idx],wpm,resumeBeat);resumeBeat=false;nextAt+=d;
 let delay=nextAt-now;if(delay<d*.6){nextAt=now+Math.max(delay,d*.6);delay=nextAt-now} // catch-up floor
 timer=setTimeout(()=>{readTimes.push(readAccum+(performance.now()-readStart));idx++;if(idx>=tokens.length){idx=tokens.length-1;pause();renderWord();savePos();return}renderWord();if(idx%20===0)savePos();schedule()},Math.max(0,delay));
}
function play(){if(playing||!tokens.length)return;playing=true;resumeBeat=true;readStart=performance.now();nextAt=0;$('playBtn').textContent='Pause';schedule()}
function pause(){if(!playing)return;playing=false;clearTimeout(timer);if(readStart)readAccum+=performance.now()-readStart;readStart=null;$('playBtn').textContent='Play';savePos();renderWord()}
$('playBtn').onclick=()=>playing?pause():play();
function setWpm(v){wpm=Math.min(1000,Math.max(100,v));store.set('wpm',wpm);readTimes=[];readAccum=playing?0:readAccum;if(playing)readStart=performance.now();renderWord()}
$('wpm').oninput=e=>setWpm(+e.target.value);$('slower').onclick=()=>setWpm(wpm-25);$('faster').onclick=()=>setWpm(wpm+25);
function seekSeconds(sec){const words=Math.round(sec*wpm/60);idx=Math.min(tokens.length-1,Math.max(0,idx+words));nextAt=0;renderWord();savePos()}
// gestures
let tx=0,ty=0,tt=0;
$('stage').addEventListener('touchstart',e=>{tx=e.touches[0].clientX;ty=e.touches[0].clientY;tt=Date.now()},{passive:true});
$('stage').addEventListener('touchend',e=>{const dx=e.changedTouches[0].clientX-tx,dy=e.changedTouches[0].clientY-ty;
 if(Math.abs(dx)>50&&Math.abs(dx)>Math.abs(dy)){if(dx>0){const now=Date.now();backSeq=(now-lastBack<2000)?backSeq+1:0;lastBack=now;seekSeconds(backSeq===0?-10:-30)}else{backSeq=0;seekSeconds(60)}}
 else if(Date.now()-tt<400){playing?pause():play()}},{passive:true});
$('stage').addEventListener('click',e=>{if(!('ontouchstart'in window))playing?pause():play()});
function renderChapters(){$('chapterList').innerHTML='';chapters.forEach((c,i)=>{const b=document.createElement('button');b.className='chap';b.textContent=(i+1)+'. '+c.title;b.onclick=()=>{idx=c.index;renderWord();savePos()};$('chapterList').appendChild(b)})}
$('chaptersBtn').onclick=()=>$('chapterList').scrollIntoView({behavior:'smooth'});
async function addLocal(title,text){const book={id:'local:'+Date.now(),title:title||'Untitled',text,tags:['Local'],added:new Date().toISOString()};await dbPut(book);localBooks=await dbAll();openBook(book)}
$('addPaste').onclick=()=>{if($('pasteText').value.trim())addLocal($('pasteTitle').value.trim(),$('pasteText').value)};
$('fileInput').onchange=async e=>{const f=e.target.files[0];if(f)addLocal(f.name.replace(/\.txt$/i,''),await f.text())};
$('saveToken').onclick=async()=>{store.set('token',$('tokenInput').value.trim());show('libraryView');await syncLibrary()};
$('clearToken').onclick=()=>{store.set('token','');$('tokenInput').value='';remoteBooks=[];queued=[];renderLibrary()};
document.addEventListener('visibilitychange',()=>{if(document.hidden){pause();savePos()}});
(async()=>{localBooks=await dbAll();renderLibrary();syncLibrary();
 if('serviceWorker'in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
})();
