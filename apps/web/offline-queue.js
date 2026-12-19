const DB_NAME = 'bussola-offline-db';
const DB_VERSION = 1;
const STORE_NAME = 'pending_events';
const DEVICE_ID_KEY = 'bussola_device_id';
const DEVICE_SEQ_KEY = 'bussola_device_seq';

export function getDeviceId() {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = `web-${crypto.randomUUID()}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

function nextDeviceSeq() {
  const prev = Number(localStorage.getItem(DEVICE_SEQ_KEY) || '0');
  const next = prev + 1;
  localStorage.setItem(DEVICE_SEQ_KEY, String(next));
  return next;
}

export function canonicalizeJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((x) => (x === undefined ? 'null' : canonicalizeJson(x))).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const entries = [];
  for (const k of keys) {
    if (value[k] !== undefined) {
      entries.push(`${JSON.stringify(k)}:${canonicalizeJson(value[k])}`);
    }
  }
  return `{${entries.join(',')}}`;
}

export async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'event_id' });
        store.createIndex('by_seq', 'device_seq', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getAllPending() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      const rows = (req.result || []).sort((a, b) => a.device_seq - b.device_seq);
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}

async function putPending(envelope) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(envelope);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

async function deletePendingIds(ids) {
  if (!ids.length) return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const id of ids) {
      store.delete(id);
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

let statusListener = null;
let syncing = false;
let lastSyncError = null;

export function setSyncStatusListener(fn) {
  statusListener = fn;
}

export async function notifySyncStatus() {
  if (!statusListener) return;
  const pending = await getAllPending().catch(() => []);
  statusListener({
    pendingCount: pending.length,
    online: navigator.onLine,
    syncing,
    lastError: lastSyncError,
  });
}

export async function enqueueOfflineEvent({ event_table, student_id = null, payload, occurred_at_device }) {
  const device_id = getDeviceId();
  const device_seq = nextDeviceSeq();
  const nowIso = occurred_at_device || new Date().toISOString();
  const payload_hash = await sha256Hex(canonicalizeJson(payload));

  const envelope = {
    event_id: crypto.randomUUID(),
    event_table,
    student_id,
    device_id,
    device_seq,
    occurred_at_device: nowIso,
    payload_hash,
    payload,
  };

  await putPending(envelope);
  await notifySyncStatus();
  return envelope;
}

export async function flushOfflineQueue(getAuthCtx, onSynced) {
  const auth = getAuthCtx();
  if (!auth || !auth.accountId || !auth.familyId) return { flushed: 0, pending: 0 };

  const pending = await getAllPending();
  if (pending.length === 0) {
    lastSyncError = null;
    await notifySyncStatus();
    return { flushed: 0, pending: 0 };
  }

  if (syncing) return { flushed: 0, pending: pending.length };
  syncing = true;
  await notifySyncStatus();

  try {
    const batch = pending.slice(0, 500);
    const headers = {
      'content-type': 'application/json',
      'x-account-id': auth.accountId,
      'x-family-id': auth.familyId,
    };
    if (auth.token) {
      headers['authorization'] = `Bearer ${auth.token}`;
    }
    const res = await fetch('/v1/sync/events', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        device_id: getDeviceId(),
        device_clock_at_send: new Date().toISOString(),
        client_rules_version: '1.1.0',
        app_version: 'web-0.2.0',
        events: batch,
      }),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.message || `HTTP ${res.status}`);
    }

    const data = await res.json();
    const ackIds = (data.ingestRows || [])
      .filter((r) => r.status === 'ACCEPTED' || r.status === 'DUPLICATE')
      .map((r) => r.eventId || r.event_id);

    await deletePendingIds(ackIds);
    lastSyncError = null;
    if (onSynced && ackIds.length > 0) {
      await onSynced(data);
    }
    return { flushed: ackIds.length, pending: Math.max(0, pending.length - ackIds.length), response: data };
  } catch (err) {
    lastSyncError = err instanceof Error ? err.message : 'Sem conexão';
    return { flushed: 0, pending: pending.length, error: lastSyncError };
  } finally {
    syncing = false;
    await notifySyncStatus();
  }
}

export function startAutoSync(getAuthCtx, onSynced) {
  window.addEventListener('online', () => {
    void flushOfflineQueue(getAuthCtx, onSynced);
  });
  window.addEventListener('offline', () => {
    void notifySyncStatus();
  });
  setInterval(() => {
    if (navigator.onLine) {
      void flushOfflineQueue(getAuthCtx, onSynced);
    } else {
      void notifySyncStatus();
    }
  }, 30_000);
}
