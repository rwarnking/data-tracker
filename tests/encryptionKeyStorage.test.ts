import { describe, expect, it } from "vitest";
import {
  LocalStorageEncryptionKeyStorage,
  type StoredEncryptionKey,
} from "../src/services/encryptionKeyStorage";

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.values.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

describe("local encryption-key storage", () => {
  it("keeps database keys separate and deletion does not affect another database", () => {
    const storage = new MemoryStorage();
    const keyStorage = new LocalStorageEncryptionKeyStorage(() => storage);
    const first: StoredEncryptionKey = { passphrase: "first key", salt: "first-salt" };
    const second: StoredEncryptionKey = { passphrase: "second key", salt: "second-salt" };
    keyStorage.save("database-a", first);
    keyStorage.save("database-b", second);

    keyStorage.delete("database-a");

    expect(keyStorage.get("database-a")).toBeNull();
    expect(keyStorage.get("database-b")).toEqual(second);
  });

  it("refuses to silently replace a saved key", () => {
    const storage = new MemoryStorage();
    const keyStorage = new LocalStorageEncryptionKeyStorage(() => storage);
    keyStorage.save("database-a", { passphrase: "first key", salt: "salt-a" });

    expect(() =>
      keyStorage.save("database-a", { passphrase: "different key", salt: "salt-b" }),
    ).toThrow(/already stored/i);
  });
});
