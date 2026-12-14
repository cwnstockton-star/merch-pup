// What the pickup scanner keeps on the promoter's phone, so it keeps working
// when venue signal drops:
//   orders  — copy of this event's orders (refreshed whenever there's signal)
//   queue   — pickups scanned with no signal, waiting to be sent
//   flags   — problems found when the queue was sent (e.g. double pickups)
// Each event has its own copy. Storage can be blocked (private mode), so every
// read/write is wrapped and the scanner still works online without it.

const key = (eventId, part) => `mp-scan:${eventId}:${part}`;

function read(eventId, part, fallback) {
  try {
    const raw = localStorage.getItem(key(eventId, part));
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(eventId, part, value) {
  try {
    localStorage.setItem(key(eventId, part), JSON.stringify(value));
  } catch {
    // storage full or blocked — fine, online scanning still works
  }
}

export const loadCachedOrders = (eventId) => read(eventId, 'orders', null); // { savedAt, orders }
export const saveCachedOrders = (eventId, orders, savedAt) =>
  write(eventId, 'orders', { savedAt, orders });

export const loadQueue = (eventId) => read(eventId, 'queue', []); // [{ code, scannedAt }]
export const saveQueue = (eventId, queue) => write(eventId, 'queue', queue);

export const loadFlags = (eventId) => read(eventId, 'flags', []); // [{ code, name, reason, at }]
export const saveFlags = (eventId, flags) => write(eventId, 'flags', flags);

// "Failed to fetch" (Chrome), "Load failed" (Safari), "NetworkError" (Firefox)
export function isNetworkError(error) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return /fetch|load failed|network/i.test(error?.message || '');
}
