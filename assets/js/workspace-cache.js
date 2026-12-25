const DATABASE = "viz-toolbox";
const VERSION = 1;
const FILES = "files";
const STATE = "state";
const LAST_WORKSPACE = "last";
const RESTORING_FLAG = "viz-toolbox:restoring";

let opening = null;

function promised(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function open() {
  opening ??= new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error("This browser has no IndexedDB."));
      return;
    }
    const request = indexedDB.open(DATABASE, VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(FILES);
      request.result.createObjectStore(STATE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opening;
}

async function store(name, mode) {
  const database = await open();
  return database.transaction(name, mode).objectStore(name);
}

/** Keeps the original bytes of an image source, keyed by its SHA-256. */
export async function cacheFile(hash, file) {
  const files = await store(FILES, "readwrite");
  if (await promised(files.getKey(hash))) return;
  await promised(
    (await store(FILES, "readwrite")).put(
      { name: file.name, type: file.type, blob: file },
      hash,
    ),
  );
}

export async function cachedFile(hash) {
  const entry = await promised((await store(FILES, "readonly")).get(hash));
  return entry
    ? new File([entry.blob], entry.name, { type: entry.type })
    : null;
}

export async function saveLastWorkspace(workspace, keepHashes) {
  await promised(
    (await store(STATE, "readwrite")).put(workspace, LAST_WORKSPACE),
  );
  const files = await store(FILES, "readwrite");
  for (const hash of await promised(files.getAllKeys())) {
    if (!keepHashes.has(hash)) files.delete(hash);
  }
}

export async function lastWorkspace() {
  return await promised((await store(STATE, "readonly")).get(LAST_WORKSPACE)) ??
    null;
}

export async function clearCache() {
  const database = await open();
  const transaction = database.transaction([FILES, STATE], "readwrite");
  transaction.objectStore(FILES).clear();
  transaction.objectStore(STATE).clear();
  await new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
}

/**
 * Marks a restore in progress. A flag left over from the previous page load
 * means that restore never finished, so the next load skips it.
 */
export function beginRestore() {
  try {
    if (sessionStorage.getItem(RESTORING_FLAG)) return false;
    sessionStorage.setItem(RESTORING_FLAG, "1");
  } catch {
    // Storage may be unavailable; restoring is still worth attempting.
  }
  return true;
}

export function endRestore() {
  try {
    sessionStorage.removeItem(RESTORING_FLAG);
  } catch {
    // Nothing to clear.
  }
}
