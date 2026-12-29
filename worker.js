'use strict'
importScripts('./vault.js?v=1')
const vault = self.BlogPOVault
const root = new URL(self.registration.scope)
const game = new URL('play/',root).pathname
const types = {html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',bin:'application/octet-stream',jpg:'image/jpeg',webp:'image/webp',wav:'audio/wav',txt:'text/plain; charset=utf-8'}
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

let current
async function serve(request,url) {
  let name = url.pathname.slice(game.length)
  if(!name || name.endsWith('/')) name+='index.html'
  const entry = await vault.read('current')
  if(!entry) return unavailable(request)
  if(current?.entry.id!==entry.id) current = await vault.unlock(entry)
  const session=current
  if(!session) return unavailable(request)
  if(!session.names.has(name)) return new Response(null,{status:404})
  const encrypted = await vault.read(entry.id+'/'+name)
  if(!encrypted) return unavailable(request)
  const data = await vault.decrypt(session.key,entry.id,name,encrypted)
  const headers = new Headers({
    'Content-Type':types[name.split('.').pop()] || 'application/octet-stream',
    'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer', 'X-Frame-Options':'SAMEORIGIN',
    'Cross-Origin-Resource-Policy':'same-origin', 'Accept-Ranges':'bytes',
    'X-BlogPO-Package':entry.id
  })
  let from=0,to=data.byteLength-1,status=200
  const range = request.headers.get('Range')
  if(range){
    const match=/^bytes=(\d*)-(\d*)$/.exec(range)
    if(!match || (!match[1]&&!match[2])) return new Response(null,{status:416})
    if(match[1]){
      from=Number(match[1])
      if(match[2]) to=Math.min(to,Number(match[2]))
    } else from=Math.max(0,data.byteLength-Number(match[2]))
    if(from>to) return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+data.byteLength}})
    headers.set('Content-Range','bytes '+from+'-'+to+'/'+data.byteLength)
    status=206
  }
  headers.set('Content-Length',String(to-from+1))
  return new Response(request.method==='HEAD'?null:new Uint8Array(data,from,to-from+1),{status,headers})
}
function unavailable(request){
  if(request.mode==='navigate' && request.destination!=='iframe') return Response.redirect(root.href,302)
  return new Response(null,{status:403})
}
self.addEventListener('fetch',event=>{
  const request = event.request
  const url = new URL(request.url)
  if(url.origin!==root.origin || !url.pathname.startsWith(game)) return
  if(!['GET','HEAD'].includes(request.method)) return
  event.respondWith(serve(request,url).catch(()=>unavailable(request)))
})
