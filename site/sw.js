'use strict';
const BUILD_VERSION='0.4.2';
const STATIC_CACHE='czn-static-'+BUILD_VERSION;
self.addEventListener('install', e=>e.waitUntil(self.skipWaiting()));
// Activate clears all cached ?v= entries so updated builds never serve stale assets (rev 54).
self.addEventListener('activate', e=>e.waitUntil((async()=>{
  if (typeof caches!=='undefined') {
    const keys=await caches.keys();
    await Promise.all(keys.filter(k=>k.startsWith('czn-')).map(k=>caches.delete(k)));
  }
  await self.clients.claim();
})()));
function isImmutableStatic(u, scopePath){
  if (u.hostname==='localhost' || u.hostname==='127.0.0.1' || u.hostname==='::1') return false;
  if (!u.pathname.startsWith(scopePath)) return false;
  const rel=u.pathname.slice(scopePath.length);
  if (!rel || rel==='index.html' || rel==='app.html' || rel==='main.js' || rel==='relay.js' || rel==='sw.js' || rel==='version.json' || rel.startsWith('api/')) return false;
  if (u.searchParams.get('v')===BUILD_VERSION && /\.(?:wasm|bin|mjs|js|css|json|svg|png|webp|woff2?)$/i.test(rel)) return true;
  return false;
}
const scopePath=new URL(self.registration.scope).pathname;
const appPath=new URL('app.html',self.registration.scope).pathname;
const prefix=scopePath + 'api/';
self.addEventListener('fetch', event=>{
  const u=new URL(event.request.url);
  // Explicitly pass the app navigation through the worker: Firefox otherwise may create a
  // controlled iframe whose subresource requests bypass the worker on first load.
  if (u.origin===self.location.origin && u.pathname===appPath) {
    event.respondWith(fetch(event.request,{cache:'no-cache'}).catch(()=>fetch(event.request)).catch(()=>Response.error())); return;
  }
  if (u.origin!==self.location.origin) return;
  if (!u.pathname.startsWith(prefix)) {
    if (event.request.method==='GET' && typeof caches!=='undefined' && isImmutableStatic(u, scopePath)) {
      event.respondWith((async()=>{
        const cache=await caches.open(STATIC_CACHE);
        const hit=await cache.match(event.request);
        if (hit) return hit;
        const res=await fetch(event.request,{cache:'no-cache'});
        if (res && res.ok && res.type==='basic') event.waitUntil(cache.put(event.request, res.clone()).catch(()=>{}));
        return res;
      })());
    }
    return;
  }
  event.respondWith((async()=>{
    const client=await self.clients.get(event.clientId);
    if (!client) return new Response('No active app tab',{status:503});
    const path='/api/'+u.pathname.slice(prefix.length)+u.search;
    const body=event.request.method==='GET' || event.request.method==='HEAD' ? '' : await event.request.text();
    const chan=new MessageChannel();
    const reply=new Promise((resolve,reject)=>{
      const timeoutMs=path.startsWith('/api/compare_rotation') ? 600000 : 120000;
      const timer=setTimeout(()=>{try{chan.port1.close();}catch(_){}reject(Error('Local engine timed out'));},timeoutMs);
      chan.port1.onmessage=({data})=>{clearTimeout(timer);chan.port1.close();resolve(data);};
    });
    client.postMessage({kind:'czn-local-request',path,method:event.request.method,body},[chan.port2]);
    try {const res=await reply;if(res.error)return new Response(res.error,{status:503});
      const headers=new Headers(res.headers); headers.delete('content-length'); headers.delete('content-encoding');
      return new Response([204,205,304].includes(res.status)?null:res.body,{status:res.status,headers});
    } catch(e) {return new Response(String(e),{status:503});}
  })());
});
