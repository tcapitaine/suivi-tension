// Stockage chiffré : tout le contenu tient dans un seul coffre AES-GCM dans IndexedDB.

const DB_NAME = 'suivi-tension';
const STORE = 'vault';
const ITERATIONS = 600000;

const toB64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function deriveKey(password, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
  return { key, salt };
}

export async function seal({ key, salt }, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(value)));
  return { format: 'suivi-tension', version: 1, salt: toB64(salt), iv: toB64(iv), data: toB64(new Uint8Array(data)) };
}

/** Lève une erreur si le mot de passe est faux ou le fichier abîmé. */
export async function open(password, box) {
  if (box?.format !== 'suivi-tension' || box.version !== 1) throw new Error('format');
  const secret = await deriveKey(password, fromB64(box.salt));
  const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, secret.key, fromB64(box.data));
  return { secret, value: JSON.parse(new TextDecoder().decode(clear)) };
}

function withStore(mode, action) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(STORE, mode);
      const result = action(tx.objectStore(STORE));
      tx.oncomplete = () => { db.close(); resolve(result.result); };
      tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}

export const loadBox = () => withStore('readonly', (s) => s.get('main'));
export const saveBox = (box) => withStore('readwrite', (s) => s.put(box, 'main'));
export const eraseBox = () => withStore('readwrite', (s) => s.delete('main'));
