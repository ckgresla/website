let connection;
function db() {
  if (!connection)
    connection = new Promise((resolve, reject) => {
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
    tx.onerror = tx.onabort = () =>
      reject(tx.error || new Error('Storage interrupted'));
  });
  const [value] = await Promise.all([work(tx), done]);
  return value;
}
export const session = () =>
  transaction('state', 'readonly', (tx) =>
    result(tx.objectStore('state').get('session')),
  );
export function activate(value) {
  return transaction(['state', 'records'], 'readwrite', async (tx) => {
    const state = tx.objectStore('state');
    const prior = await result(state.get('session'));
    if (prior?.email !== value?.email || !value)
      tx.objectStore('records').clear();
    if (value) state.put(value, 'session');
    else state.delete('session');
  });
}
// Reject stale callbacks, including service-worker fetches that finish after logout.
export function save(owner, entries, remove = [], condition) {
  return transaction(['state', 'records'], 'readwrite', async (tx) => {
    const current = await result(tx.objectStore('state').get('session'));
    if (current?.id !== owner?.id)
      throw new Error('Mailbox changed. Reopen the current mailbox.');
    const records = tx.objectStore('records');
    if (condition) {
      const previous = await result(records.get(condition.key));
      if (previous?.revision !== condition.revision)
        throw new Error(
          'This draft changed in another tab. Reopen it from Drafts before sending.',
        );
    }
    const ledger = (await result(records.get('cache-ledger'))) || {};
    for (const [key, value] of entries) {
      const type = key.split(':', 1)[0];
      const limits = {
        row: [480, 2 * 1024 * 1024],
        detail: [40, 16 * 1024 * 1024],
        page: [24, 2 * 1024 * 1024],
      };
      if (limits[type]) {
        const [maxCount, maxBytes] = limits[type];
        const list = (ledger[type] || []).filter((item) => item.key !== key);
        const size = JSON.stringify(value).length * 2;
        if (size > maxBytes) {
          records.delete(key);
          ledger[type] = list;
          continue;
        }
        list.push({ key, size });
        let total = list.reduce((sum, item) => sum + item.size, 0);
        while (list.length > maxCount || total > maxBytes) {
          const oldest = list.shift();
          records.delete(oldest.key);
          total -= oldest.size;
        }
        ledger[type] = list;
      }
      records.put(value, key);
    }
    records.put(ledger, 'cache-ledger');
    for (const key of remove) records.delete(key);
  });
}
export const read = (key) =>
  transaction('records', 'readonly', (tx) =>
    result(tx.objectStore('records').get(key)),
  );
export const values = (prefix) =>
  transaction('records', 'readonly', (tx) =>
    result(
      tx
        .objectStore('records')
        .getAll(IDBKeyRange.bound(prefix, prefix + '\uffff')),
    ),
  );
