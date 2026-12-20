/** IndexedDB: PDFs enviados pelo usuário e seus metadados.
 *  Nesta v1 tudo é local ao navegador (sem conta/servidor). O caminho para
 *  acervo compartilhado é o backend em server/ (Google Drive) ou um banco
 *  multiusuário — ver README. */
import type { LibraryBook } from "./library";

const DB_NAME = "bibliotheca";
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("books")) db.createObjectStore("books", { keyPath: "id" });
      if (!db.objectStoreNames.contains("files")) db.createObjectStore("files");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const request = run(db.transaction(store, mode).objectStore(store));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }),
  );
}

export async function listUploadedBooks(): Promise<LibraryBook[]> {
  try {
    return (await tx<LibraryBook[]>("books", "readonly", (s) => s.getAll())) ?? [];
  } catch {
    return [];
  }
}

export async function saveUploadedBook(book: LibraryBook, file: Blob): Promise<void> {
  await tx("books", "readwrite", (s) => s.put(book));
  await tx("files", "readwrite", (s) => s.put(file, book.id));
}

export async function updateUploadedBook(book: LibraryBook): Promise<void> {
  await tx("books", "readwrite", (s) => s.put(book));
}

export async function deleteUploadedBook(id: string): Promise<void> {
  await tx("books", "readwrite", (s) => s.delete(id));
  await tx("files", "readwrite", (s) => s.delete(id));
}

export async function getUploadedFile(id: string): Promise<Blob | null> {
  try {
    return (await tx<Blob | undefined>("files", "readonly", (s) => s.get(id))) ?? null;
  } catch {
    return null;
  }
}
