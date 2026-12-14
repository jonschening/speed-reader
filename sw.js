const C='speedreader-v18';
const A=['.','index.html','style.css?v=18','app.js?v=18','manifest.webmanifest','icon-192.png','icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(C).then(c=>c.addAll(A)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 if(e.request.method!=='GET'||e.request.url.includes('script.google.com'))return;
 const sameOrigin=new URL(e.request.url).origin===self.location.origin;
 if(!sameOrigin)return;
 // Network-first for app shell/assets so deploys reach installed PWAs immediately; cache is offline fallback only.
 e.respondWith(fetch(e.request,{cache:'no-store'}).then(n=>{
   const c=n.clone();caches.open(C).then(x=>x.put(e.request,c));return n;
 }).catch(()=>caches.match(e.request,{ignoreSearch:true}).then(r=>r||caches.match('index.html'))));
});
