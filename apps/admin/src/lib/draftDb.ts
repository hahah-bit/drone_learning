// IndexedDB 本地草稿恢复存储：键为 userId:docId，仅用于断网/刷新后的本地恢复提示。

export interface LocalDraftPayload {
  title: string;
  slug: string;
  chapter_id: string;
  summary: string;
  tagsText: string;
  body_md: string;
  cover_asset_id?: string;
  issue_status?: string;
  environment?: string;
}

export interface LocalDraftRecord {
  key: string;
  userId: string;
  docId: string;
  baseVersion: number;
  updatedAt: number;
  draft: LocalDraftPayload;
}

const DB_NAME = "drone_admin_local_drafts";
const DB_VERSION = 1;
const STORE_NAME = "drafts";

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function draftKey(userId: string, docId: string): string {
  return `${userId}:${docId}`;
}

export async function saveLocalDraft(record: LocalDraftRecord): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

export async function getLocalDraft(
  userId: string,
  docId: string,
): Promise<LocalDraftRecord | null> {
  const db = await openDb();
  if (!db) return null;
  const result = await new Promise<LocalDraftRecord | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(draftKey(userId, docId));
      req.onsuccess = () => resolve((req.result as LocalDraftRecord) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  db.close();
  return result;
}

export async function deleteLocalDraft(userId: string, docId: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(draftKey(userId, docId));
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

export async function clearUserLocalDrafts(userId: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const val = cursor.value as LocalDraftRecord;
        if (val && val.userId === userId) {
          cursor.delete();
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}
