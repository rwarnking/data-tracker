export interface StoredEncryptionKey {
  passphrase: string;
  salt: string;
}

export interface EncryptionKeyStorage {
  get(databaseId: string): StoredEncryptionKey | null;
  save(databaseId: string, key: StoredEncryptionKey): void;
  delete(databaseId: string): void;
}

const STORAGE_KEY = "personal-data-tracker.encryption-keys.v1";

export class LocalStorageEncryptionKeyStorage implements EncryptionKeyStorage {
  constructor(private readonly storageProvider: () => Storage = () => globalThis.localStorage) {}

  get(databaseId: string): StoredEncryptionKey | null {
    assertDatabaseId(databaseId);
    const key = this.readAll()[databaseId];
    return key ? { passphrase: key.passphrase, salt: key.salt } : null;
  }

  save(databaseId: string, key: StoredEncryptionKey): void {
    assertDatabaseId(databaseId);
    if (!key.passphrase || !key.salt) {
      throw new TypeError("A passphrase and salt are required to store an encryption key.");
    }

    const keys = this.readAll();
    const existing = keys[databaseId];
    if (
      existing &&
      (existing.passphrase !== key.passphrase || existing.salt !== key.salt)
    ) {
      throw new Error(
        "A different encryption key is already stored for this database. Delete it before replacing it.",
      );
    }
    keys[databaseId] = { passphrase: key.passphrase, salt: key.salt };
    this.storageProvider().setItem(STORAGE_KEY, JSON.stringify(keys));
  }

  delete(databaseId: string): void {
    assertDatabaseId(databaseId);
    const keys = this.readAll();
    delete keys[databaseId];
    if (Object.keys(keys).length === 0) {
      this.storageProvider().removeItem(STORAGE_KEY);
      return;
    }
    this.storageProvider().setItem(STORAGE_KEY, JSON.stringify(keys));
  }

  private readAll(): Record<string, StoredEncryptionKey> {
    const stored = this.storageProvider().getItem(STORAGE_KEY);
    if (stored === null) {
      return {};
    }

    let value: unknown;
    try {
      value = JSON.parse(stored);
    } catch (error) {
      throw new Error("Local encryption-key configuration is corrupt.", { cause: error });
    }
    if (!isRecord(value)) {
      throw new TypeError("Local encryption-key configuration is invalid.");
    }
    const keys = Object.create(null) as Record<string, StoredEncryptionKey>;
    for (const [databaseId, key] of Object.entries(value)) {
      if (
        !databaseId.trim() ||
        !isRecord(key) ||
        typeof key.passphrase !== "string" ||
        key.passphrase.length === 0 ||
        typeof key.salt !== "string" ||
        key.salt.length === 0
      ) {
        throw new TypeError("Local encryption-key configuration contains an invalid entry.");
      }
      keys[databaseId] = { passphrase: key.passphrase, salt: key.salt };
    }
    return keys;
  }
}

function assertDatabaseId(databaseId: string): void {
  if (!databaseId.trim()) {
    throw new TypeError("A database ID is required for local key storage.");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
