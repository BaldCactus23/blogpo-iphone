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

async function enroll() {
  el('install').hidden = true
  el('device').hidden = false
  el('refresh').onclick = () => location.replace('./?check=' + Date.now())
  try {
    const code = await deviceCode()
    el('status').textContent = 'Скопируй код и отправь его в чат, где мы настраиваем BlogPO.'
    el('code').value = code
    el('code').onclick = selectCode
    el('ready').hidden = false
    el('copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText(code)
        el('copy').querySelector('span').textContent = 'Код скопирован'
        el('feedback').textContent = 'Вставь код в чат. После подтверждения снова открой BlogPO с этого значка.'
      } catch {
        selectCode()
        el('feedback').textContent = 'Код выделен. Нажми «Скопировать» в меню iPhone и вставь его в чат.'
      }
    }
  } catch {
    el('status').textContent = 'Не удалось прочитать или сохранить ключ. Закрой BlogPO, проверь свободное место и попробуй снова. Сохрани значок и данные сайта.'
    el('refresh').textContent = 'Повторить'
  }
  el('refresh').hidden = false
}
if (installed) enroll()
