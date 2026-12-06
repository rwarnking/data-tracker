import { describe, expect, it } from "vitest";
import { createTimestampEvent } from "../src/services/events";
import {
  createEncryptionContext,
  decryptJson,
  encryptJson,
  generateSecurePassphrase,
  parseEncryptionEnvelope,
} from "../src/services/encryption";
import { decryptDatabase, encryptDatabase } from "../src/services/encryptedDatabase";
import { createDatabaseSnapshot } from "../src/services/database";
import { createTracker } from "../src/services/trackers";

describe("Web Crypto encryption", () => {
  it("encrypts JSON with a versioned envelope and rejects a wrong passphrase", async () => {
    const passphrase = "a long enough example passphrase";
    const context = await createEncryptionContext(passphrase);
    const payload = { label: "Private tracker name", count: 4 };
    const first = await encryptJson(payload, context);
    const second = await encryptJson(payload, context);

    expect(first).not.toContain(payload.label);
    expect(parseEncryptionEnvelope(first)).toMatchObject({
      version: 1,
      kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 600_000 },
      cipher: { name: "AES-GCM" },
    });
    expect(JSON.parse(first).cipher.iv).not.toBe(JSON.parse(second).cipher.iv);
    await expect(decryptJson(first, passphrase)).resolves.toEqual(payload);
    await expect(decryptJson(first, "incorrect passphrase")).rejects.toThrow(
      /incorrect passphrase\/key/i,
    );
  });

  it("rejects unsupported envelope versions and KDF parameters", async () => {
    const context = await createEncryptionContext("passphrase for format tests");
    const serialized = await encryptJson({ valid: true }, context);
    const unsupportedVersion = JSON.parse(serialized) as { version: number };
    unsupportedVersion.version = 2;
    await expect(decryptJson(JSON.stringify(unsupportedVersion), "anything")).rejects.toThrow(
      /unsupported encryption format version/i,
    );

    const unsupportedKdf = JSON.parse(serialized) as {
      kdf: { iterations: number };
    };
    unsupportedKdf.kdf.iterations = 10;
    expect(() => parseEncryptionEnvelope(JSON.stringify(unsupportedKdf))).toThrow(
      /unsupported PBKDF2 parameters/i,
    );

    const extraKdfParameter = JSON.parse(serialized) as {
      kdf: Record<string, unknown>;
    };
    extraKdfParameter.kdf.keyLength = 128;
    expect(() => parseEncryptionEnvelope(JSON.stringify(extraKdfParameter))).toThrow(
      /unsupported PBKDF2 parameters/i,
    );
  });

  it("encrypts metadata and per-tracker files without exposing tracker labels", async () => {
    const tracker = createTracker(
      { type: "timestamp", label: "Private medication" },
      "2026-12-01T00:00:00Z",
    );
    const event = createTimestampEvent(tracker.id, "2026-12-01T07:00:00Z");
    const snapshot = createDatabaseSnapshot("Europe/Berlin", [tracker], [event]);
    const context = await createEncryptionContext("long secure database passphrase");
    const bundle = await encryptDatabase(snapshot, context);
    const decrypted = await decryptDatabase(
      bundle.metadata,
      bundle.trackerFiles,
      "long secure database passphrase",
    );

    expect(bundle.metadata).not.toContain(tracker.label);
    const salt = parseEncryptionEnvelope(bundle.metadata).kdf.salt;
    expect(
      Object.values(bundle.trackerFiles).map(
        (file) => parseEncryptionEnvelope(file).kdf.salt,
      ),
    ).toEqual([salt]);
    const fileName = Object.keys(bundle.trackerFiles)[0];
    expect(fileName).toMatch(/^[0-9a-f-]+\.enc$/i);
    expect(fileName).not.toContain(tracker.label);
    expect(Object.values(bundle.trackerFiles).join("")).not.toContain(tracker.label);
    expect(decrypted.snapshot).toEqual(snapshot);
    expect(decrypted.trackerFileIds[tracker.id]).toBe(fileName.replace(/\.enc$/, ""));
    await expect(
      decryptDatabase(bundle.metadata, bundle.trackerFiles, "wrong passphrase"),
    ).rejects.toThrow(/incorrect passphrase\/key/i);
  });

  it("generates a long random passphrase", () => {
    const first = generateSecurePassphrase();
    const second = generateSecurePassphrase();

    expect(first).toHaveLength(32);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});
