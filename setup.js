'use strict'
// Only the installed web app enrolls. Safari and a Home Screen install can
// have separate storage. No public key is registered by the page itself.
const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches
const el = id => document.getElementById(id)
const storeName = 'devices'
const slot = 'current'
const algorithm = {name: 'ECDH', namedCurve: 'P-256'}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('blogpo.iphone.enrollment.v1', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onblocked = () => reject(new Error('blocked'))
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
}

// Generate outside a transaction, then atomically add only if the slot
// is still empty. A retry or a second window must never replace a key.
function loadOrAdd(db, candidate) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, candidate ? 'readwrite' : 'readonly')
    const store = tx.objectStore(storeName)
    const request = store.get(slot)
    tx.onabort = () => reject(tx.error)
    tx.oncomplete = () => resolve(request.result)
    request.onsuccess = () => {
      if (request.result === undefined && candidate) {
        try { store.add(candidate, slot) } catch { tx.abort() }
      }
    }
  })
}

async function deviceCode() {
  const db = await openDatabase()
  try {
    let entry = await loadOrAdd(db)
    if (entry === undefined) {
      const pair = await crypto.subtle.generateKey(algorithm, false, ['deriveKey'])
      const publicKey = await crypto.subtle.exportKey('raw', pair.publicKey)
      await loadOrAdd(db, {privateKey: pair.privateKey, publicKey})
      entry = await loadOrAdd(db)
    }
    const key = entry.privateKey
    const raw = new Uint8Array(entry.publicKey)
    if (!key || key.extractable || key.type !== 'private' ||
        key.algorithm.name !== algorithm.name || key.algorithm.namedCurve !== algorithm.namedCurve ||
        !key.usages.includes('deriveKey') || raw.length !== 65 || raw[0] !== 4) {
      throw new Error('incomplete enrollment')
    }
    await crypto.subtle.importKey('raw', raw, algorithm, false, [])
    const id = btoa(String.fromCharCode(...raw)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
    return 'BPO1.' + id
  } finally { db.close() }
}

function selectCode() {
  const code = el('code')
  code.focus()
  code.select()
  code.setSelectionRange(0, code.value.length)
}

function progress(title,message,percent) {
  el('code-heading').textContent=title
  el('status').textContent=message
  el('ready').hidden=true
  el('refresh').hidden=true
  el('meter').hidden=percent==null
  if(percent!=null) el('meter').value=percent
}
async function request(path,timeout,consume) {
  const controller = new AbortController()
  const timer = setTimeout(()=>controller.abort(),timeout)
  try {
    const response = await fetch(path,{signal:controller.signal,cache:'no-store',credentials:'omit',redirect:'error'})
    if(!response.ok) throw Error('network')
    return await consume(response)
  } finally { clearTimeout(timer) }
}
async function install(session){
  const vault=self.BlogPOVault
  const size=session.manifest.bytes
  const mb=(size/1048576).toFixed(1).replace('.',',')
  const show=p=>progress('Загружаем игры',p+'% из '+mb+' МБ. Не закрывай Cactus Land.',p)
  show(0)
  const data=await request('./bundle-'+session.entry.id+'.bin',240000,async response=>{
    if(!response.body?.getReader) return response.arrayBuffer()
    const reader=response.body.getReader()
    const bytes=new Uint8Array(size)
    let offset=0,last=0
    while(true){
      const {value,done}=await reader.read()
      if(done) break
      bytes.set(value,offset)
      offset+=value.length
      const pct=Math.floor(offset*100/size)
      if(pct!==last){show(pct);last=pct}
    }
    if(offset!==size) throw Error('incomplete')
    return bytes.buffer
  })
  progress('Проверяем файлы','Почти готово…',100)
  await vault.save(session,data)
}
async function connect() {
  const sw=navigator.serviceWorker
  if(!sw) throw Error('worker')
  let timer
  try {
    await Promise.race([
      (async()=>{
        await sw.register('./worker.js',{scope:'./',updateViaCache:'none'})
        await sw.ready
        if(!sw.controller){
          await new Promise(resolve=>sw.addEventListener('controllerchange',resolve,{once:true}))
        }
      })(),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('worker')),25000)})
    ])
  } finally {clearTimeout(timer)}
}
async function launch() {
  const vault=self.BlogPOVault
  const previous=await vault.read('current')
  let offer
  try{
    offer=await request('./edition.json?check='+Date.now(),previous?5000:20000,r=>r.json())
  }catch(e){
    if(!previous) throw e
    offer=previous
  }
  const session=await vault.unlock(offer)
  if(!session) return false
  progress('Открываем Cactus Land','Готовим игры на этом iPhone…')
  await connect()
  if(previous?.id!==offer.id || !(await vault.read(offer.id+'/index.html'))) await install(session)
  progress('Открываем Cactus Land','Запускаем меню игр…')
  const ready=await request('./play/index.html?check='+Date.now(),15000,r=>r.headers.get('X-BlogPO-Package'))
  if(ready!==offer.id) throw Error('worker')
  location.replace('./play/')
  return true
}

async function enroll() {
  el('install').hidden = true
  el('device').hidden = false
  el('refresh').onclick = () => location.replace('./?check=' + Date.now())
  try {
    const code = await deviceCode()
    if(!self.BlogPOVault){
      if(!location.search.includes('upgrade=')) return location.replace('./?upgrade='+Date.now())
      throw Error('reload')
    }
    try {
      if(await launch()) return
    } catch (e) {
      const storage=e?.name==='QuotaExceededError'
      progress(storage?'Мало места':'Не удалось открыть игру',storage?
        'Освободи место на iPhone. Сохрани значок Cactus Land и данные сайта.':
        'Проверь интернет и повтори запуск. Если это не поможет, закрой Cactus Land и открой с экрана «Домой».')
      el('refresh').textContent='Повторить запуск'
      el('refresh').hidden=false
      return
    }
    el('status').textContent = 'Скопируй код и отправь его в чат, где мы настраиваем Cactus Land.'
    el('code').value = code
    el('code').onclick = selectCode
    el('ready').hidden = false
    el('copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText(code)
        el('copy').querySelector('span').textContent = 'Код скопирован'
        el('feedback').textContent = 'Вставь код в чат. После подтверждения снова открой Cactus Land с этого значка.'
      } catch {
        selectCode()
        el('feedback').textContent = 'Код выделен. Нажми «Скопировать» в меню iPhone и вставь его в чат.'
      }
    }
  } catch {
    el('status').textContent = 'Не удалось прочитать или сохранить ключ. Закрой Cactus Land, проверь свободное место и попробуй снова. Сохрани значок и данные сайта.'
    el('refresh').textContent = 'Повторить'
  }
  el('refresh').hidden = false
}
if (installed) enroll()
