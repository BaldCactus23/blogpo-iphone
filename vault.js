'use strict'
// Shared by the installed launcher and its scoped service worker.
// Keep ciphertext in storage. Decrypted data exists only while it is used.
self.BlogPOVault = (() => {
  const format = {name:'ECDH', namedCurve:'P-256'}
  function database(name, store) {
    return new Promise((resolve,reject) => {
      const open = indexedDB.open(name,1)
      open.onupgradeneeded = () => open.result.createObjectStore(store)
      open.onblocked = () => reject(new Error('blocked'))
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        open.result.onversionchange = () => open.result.close()
        resolve(open.result)
      }
    })
  }
  async function get(dbName,store,name) {
    const db = await database(dbName,store)
    try {
      return await new Promise((resolve,reject) => {
        const tx = db.transaction(store,'readonly')
        const r = tx.objectStore(store).get(name)
        tx.oncomplete = () => resolve(r.result)
        tx.onabort = () => reject(tx.error)
      })
    } finally { db.close() }
  }
  const databaseName = 'blogpo.iphone.encrypted.v1'
  const read = name => get(databaseName,'content',name)
  function bytes(s) {
    return Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')), c => c.charCodeAt(0))
  }
  async function decrypt(key,id,name,content) {
    const data = new Uint8Array(content)
    const additionalData = new TextEncoder().encode('BlogPO/1/'+id+'/'+name)
    return crypto.subtle.decrypt({name:'AES-GCM',iv:data.subarray(0,12),additionalData},key,data.subarray(12))
  }
  async function unlock(entry) {
    if (entry?.format !== 1 || !/^[a-f0-9]{24}$/.test(entry.id) ||
        typeof entry.catalog !== 'string' || entry.catalog.length > 65536) throw Error('format')
    const device = await get('blogpo.iphone.enrollment.v1','devices','current')
    if (!device?.privateKey || device.privateKey.extractable) return null
    const peer = await crypto.subtle.importKey('raw',bytes(entry.epk),format,false,[])
    const key = await crypto.subtle.deriveKey({name:'ECDH',public:peer},device.privateKey,{name:'AES-GCM',length:256},false,['decrypt'])
    let data
    try { data = await decrypt(key,entry.id,'catalog',bytes(entry.catalog)) }
    catch (e) { if(e.name === 'OperationError') return null; throw e }
    const manifest = JSON.parse(new TextDecoder().decode(data))
    const {files,bytes:size,sha256} = manifest
    if(!Array.isArray(files) || !Number.isSafeInteger(size) || size<=0 || size>100000000 ||
       !/^[a-f0-9]{64}$/.test(sha256)) throw Error('manifest')
    const names = new Set()
    let total=0
    for(const [name,n] of files) {
      if(!/^[\w.\/-]+$/.test(name) || name.includes('..') || names.has(name) ||
         !Number.isSafeInteger(n) || n<=28) throw Error('file')
      total+=n
      names.add(name)
    }
    if(total!==size || !names.has('index.html')) throw Error('incomplete')
    return {entry,key,manifest,names}
  }
  async function save(session,body) {
    const {entry,manifest} = session
    if(body.byteLength!==manifest.bytes) throw Error('size')
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',body))
    if(Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')!==manifest.sha256) throw Error('digest')
    // A failed download or transaction leaves the last working package intact.
    const db = await database(databaseName,'content')
    try {
      await new Promise((resolve,reject)=>{
        const tx = db.transaction('content','readwrite')
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error || Error('write'))
        try {
          const store = tx.objectStore('content')
          store.clear()
          let i=0
          for(const [name,n] of manifest.files){
            store.put(body.slice(i,i+n),entry.id+'/'+name)
            i+=n
          }
          store.put(entry,'current')
        } catch(e) { tx.abort(); reject(e) }
      })
    } finally { db.close() }
  }
  return {unlock,read,save,decrypt}
})()
