let connection;
function db() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const request = indexedDB.open('magicmail-v1', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('state');
      request.result.createObjectStore('records');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return connection;
}
function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function transaction(names, mode, work) {
  const tx = (await db()).transaction(names, mode);
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('Storage interrupted'));
  });
  const [value] = await Promise.all([work(tx), done]);
  return value;
}
export const session = () => transaction('state', 'readonly', tx => result(tx.objectStore('state').get('session')));
export function activate(value) {
  return transaction(['state','records'], 'readwrite', async tx => {
    const state = tx.objectStore('state');
    const prior = await result(state.get('session'));
    if (prior?.email !== value?.email || !value) tx.objectStore('records').clear();
    if (value) state.put(value,'session');
    else state.delete('session');
  });
}
// Reject stale callbacks, including service-worker fetches that finish after logout.
export function save(owner, entries, remove = []) {
  return transaction(['state','records'], 'readwrite', async tx => {
    const current = await result(tx.objectStore('state').get('session'));
    if (current?.id !== owner?.id) throw new Error('Mailbox changed. Reopen the current mailbox.');
    const records = tx.objectStore('records');
    for (const [key, value] of entries) records.put(value, key);
    for (const key of remove) records.delete(key);
  });
}
export const read = key => transaction('records','readonly', tx => result(tx.objectStore('records').get(key)));
export const values = prefix => transaction('records','readonly', tx => result(tx.objectStore('records').getAll(IDBKeyRange.bound(prefix,prefix+'\uffff'))));

