// Build 9f0e193e444afc44
import {shell,version} from './shell.js';
import {session} from './storage.js';
import {fresh,syncInbox} from './gmail.js';
const prefix='magicmail-shell:'+self.registration.scope+':';
const key=prefix+version;
const scope=self.registration.scope;
const files=new Set(shell.map(p=>new URL(p,scope).href));
self.addEventListener('install',event=>{
  event.waitUntil((async()=>{
    const cache=await caches.open(key);
    await cache.addAll(shell.map(p=>new Request(new URL(p,scope),{cache:'reload'})));
  })());
});
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  await Promise.all((await caches.keys()).filter(k=>k.startsWith(prefix) && k!==key).map(k=>caches.delete(k)));
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  const req=event.request;
  if(req.method!=='GET')return;
  const url=new URL(req.url);
  if(req.mode==='navigate' && url.origin===new URL(scope).origin && (url.pathname===new URL(scope).pathname || url.href.split('?')[0]===new URL('index.html',scope).href)){
    event.respondWith(caches.open(key).then(cache=>cache.match(new URL('index.html',scope).href)).then(r=>r||fetch(req)));return;
  }
  if(files.has(url.href))event.respondWith(caches.open(key).then(cache=>cache.match(req)).then(r=>r||fetch(req)));
});
self.addEventListener('periodicsync',event=>{
  if(event.tag!=='mail-inbox')return;
  event.waitUntil((async()=>{
    const owner=await session();
    if(!fresh(owner))return;
    await syncInbox(owner);
    for(const client of await self.clients.matchAll({type:'window'}))client.postMessage('inbox-refreshed');
  })());
});

