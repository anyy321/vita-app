self.addEventListener('install',e=>self.skipWaiting());
self.addEventListener('activate',e=>self.clients.claim());
self.addEventListener('fetch',e=>{if(e.request.method!=='GET'||e.request.url.indexOf('/api/')>-1)return;e.respondWith(fetch(e.request).catch(()=>caches.match(e.request)))});
