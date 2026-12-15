import type { SessionSecrets } from '@/stores/config'

const DATABASE_NAME = 'mobish-secrets'
const STORE_NAME = 'secrets'
const RECORD_KEY = 'current'

interface RememberedSecrets {
  key: CryptoKey
  ciphertext: { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }
}

export function rememberSecretsAvailable(): boolean {
  return Boolean(globalThis.indexedDB && globalThis.crypto?.subtle)
}

async function accessSecrets<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode)
      const request = action(transaction.objectStore(STORE_NAME))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

function readRememberedSecrets(): Promise<RememberedSecrets | undefined> {
  return accessSecrets('readonly', store => store.get(RECORD_KEY))
}

export async function saveRememberedSecrets(secrets: SessionSecrets): Promise<void> {
  const saved = await readRememberedSecrets()
  const key = saved?.key ?? await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  )
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = new TextEncoder().encode(JSON.stringify(secrets))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext)
  await accessSecrets('readwrite', store => store.put({ key, ciphertext: { iv, data } } satisfies RememberedSecrets, RECORD_KEY))
}

export async function loadRememberedSecrets(): Promise<SessionSecrets | null> {
  const saved = await readRememberedSecrets()
  if (saved === undefined) return null

  try {
    const { key, ciphertext: { iv, data } } = saved
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data)
    return JSON.parse(new TextDecoder().decode(plaintext)) as SessionSecrets
  } catch {
    await forgetRememberedSecrets()
    return null
  }
}

export async function forgetRememberedSecrets(): Promise<void> {
  await accessSecrets('readwrite', store => store.delete(RECORD_KEY))
}
