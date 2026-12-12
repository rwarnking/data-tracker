import type { LocalDatabaseState } from "../types/localDatabase";

export interface LocalDatabaseStorage {
  load(): Promise<LocalDatabaseState | undefined>;
  update<T>(
    mutate: (
      state: LocalDatabaseState | undefined,
    ) => { state: LocalDatabaseState; result: T },
  ): Promise<{ state: LocalDatabaseState; result: T }>;
}

const DATABASE_NAME = "personal-data-tracker";
const DATABASE_VERSION = 1;
const STORE_NAME = "working-copy";
const LOCAL_STATE_KEY = "local-state";

export class IndexedDbLocalDatabaseStorage implements LocalDatabaseStorage {
  private readonly stateKey: string;

  constructor(databaseId = "local-database") {
    if (!databaseId.trim()) {
      throw new TypeError("A local database ID is required.");
    }
    this.stateKey =
      databaseId === "local-database"
        ? LOCAL_STATE_KEY
        : `database:${encodeURIComponent(databaseId)}`;
  }

  async load(): Promise<LocalDatabaseState | undefined> {
    const database = await this.openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readonly");
      const request = transaction.objectStore(STORE_NAME).get(this.stateKey);
      let state: LocalDatabaseState | undefined;
      request.onsuccess = () => {
        state = request.result?.state as LocalDatabaseState | undefined;
      };
      transaction.oncomplete = () => {
        database.close();
        resolve(state);
      };
      transaction.onerror = () => {
        database.close();
        reject(transaction.error ?? new Error("Could not read local data."));
      };
      transaction.onabort = () => {
        database.close();
        reject(transaction.error ?? new Error("Reading local data was interrupted."));
      };
    });
  }

  async update<T>(
    mutate: (
      state: LocalDatabaseState | undefined,
    ) => { state: LocalDatabaseState; result: T },
  ): Promise<{ state: LocalDatabaseState; result: T }> {
    const database = await this.openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const objectStore = transaction.objectStore(STORE_NAME);
      const request = objectStore.get(this.stateKey);
      let updated: { state: LocalDatabaseState; result: T } | undefined;
      let mutationError: unknown;

      const rejectTransaction = (fallbackMessage: string) => {
        database.close();
        reject(
          mutationError ??
            transaction.error ??
            new Error(fallbackMessage),
        );
      };

      request.onsuccess = () => {
        try {
          updated = mutate(
            request.result?.state as LocalDatabaseState | undefined,
          );
          objectStore.put({ key: this.stateKey, state: updated.state });
        } catch (error) {
          mutationError = error;
          transaction.abort();
        }
      };
      transaction.oncomplete = () => {
        database.close();
        if (!updated) {
          reject(new Error("Local data update completed without a result."));
          return;
        }
        resolve(updated);
      };
      transaction.onerror = () => {
        rejectTransaction("Could not update local data.");
      };
      transaction.onabort = () => {
        rejectTransaction("Updating local data was interrupted.");
      };
    });
  }

  private openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) {
        reject(new Error("IndexedDB is unavailable in this browser."));
        return;
      }

      const request = globalThis.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      let settled = false;
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      };
      request.onsuccess = () => {
        if (settled) {
          request.result.close();
          return;
        }
        settled = true;
        resolve(request.result);
      };
      request.onerror = () => {
        if (!settled) {
          settled = true;
          reject(request.error ?? new Error("Could not open local data storage."));
        }
      };
      request.onblocked = () => {
        if (!settled) {
          settled = true;
          reject(new Error("Local data storage is blocked by another open application tab."));
        }
      };
    });
  }
}
