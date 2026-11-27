/** IndexedDB 封装：模型库 / 工程 / 树脂库三个对象仓 */
const DB_NAME = 'sla-support-studio';
const DB_VERSION = 1;

export type StoreName = 'models' | 'projects' | 'resins';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('models')) db.createObjectStore('models', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('resins')) db.createObjectStore('resins', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(db => new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

export const idb = {
  put<T>(store: StoreName, value: T): Promise<IDBValidKey> {
    return tx(store, 'readwrite', s => s.put(value as unknown as object));
  },
  get<T>(store: StoreName, key: string): Promise<T | undefined> {
    return tx<T | undefined>(store, 'readonly', s => s.get(key) as IDBRequest<T | undefined>);
  },
  getAll<T>(store: StoreName): Promise<T[]> {
    return tx<T[]>(store, 'readonly', s => s.getAll() as IDBRequest<T[]>);
  },
  delete(store: StoreName, key: string): Promise<void> {
    return tx(store, 'readwrite', s => s.delete(key) as IDBRequest<undefined>).then(() => undefined);
  },
};

export function uid(prefix = 'id'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}
