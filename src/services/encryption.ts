export const ENCRYPTION_FORMAT_VERSION = 1;
export const PBKDF2_ITERATIONS = 600_000;
const AES_GCM_IV_BYTES = 12;
const PBKDF2_SALT_BYTES = 16;
const AES_GCM_KEY_LENGTH = 256;

export interface EncryptionEnvelope {
  version: 1;
  kdf: {
    name: "PBKDF2";
    hash: "SHA-256";
    iterations: 600_000;
    salt: string;
  };
  cipher: {
    name: "AES-GCM";
    iv: string;
    ciphertext: string;
  };
}

export interface EncryptionContext {
  key: CryptoKey;
  salt: string;
}

export class IncorrectPassphraseError extends Error {
  constructor() {
    super("Incorrect passphrase/key or encrypted data is corrupted.");
    this.name = "IncorrectPassphraseError";
  }
}

export async function createEncryptionContext(
  passphrase: string,
  salt?: string,
): Promise<EncryptionContext> {
  assertPassphrase(passphrase);
  getCryptoApi();
  const saltBytes = salt === undefined ? randomBytes(PBKDF2_SALT_BYTES) : decodeBase64(salt);
  if (saltBytes.length !== PBKDF2_SALT_BYTES) {
    throw new TypeError("PBKDF2 salt must be exactly 16 bytes.");
  }

  return {
    key: await deriveKey(passphrase, saltBytes),
    salt: encodeBase64(saltBytes),
  };
}

export async function encryptJson(
  value: unknown,
  context: EncryptionContext,
): Promise<string> {
  const cryptoApi = getCryptoApi();
  const saltBytes = decodeBase64(context.salt);
  if (saltBytes.length !== PBKDF2_SALT_BYTES) {
    throw new TypeError("PBKDF2 salt must be exactly 16 bytes.");
  }

  const plaintext = JSON.stringify(canonicalize(value), null, 2);
  if (plaintext === undefined) {
    throw new TypeError("Only JSON-serializable values can be encrypted.");
  }

  const iv = randomBytes(AES_GCM_IV_BYTES);
  const ciphertext = await cryptoApi.subtle.encrypt(
    { name: "AES-GCM", iv },
    context.key,
    new TextEncoder().encode(plaintext),
  );

  const envelope: EncryptionEnvelope = {
    version: ENCRYPTION_FORMAT_VERSION,
    kdf: {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations: PBKDF2_ITERATIONS,
      salt: context.salt,
    },
    cipher: {
      name: "AES-GCM",
      iv: encodeBase64(iv),
      ciphertext: encodeBase64(new Uint8Array(ciphertext)),
    },
  };
  return JSON.stringify(envelope, null, 2);
}

export async function decryptJson<T = unknown>(
  serializedEnvelope: string,
  passphrase: string,
): Promise<T> {
  const envelope = parseEncryptionEnvelope(serializedEnvelope);
  const context = await createEncryptionContext(passphrase, envelope.kdf.salt);
  return decryptJsonWithContext<T>(serializedEnvelope, context);
}

export async function decryptJsonWithContext<T = unknown>(
  serializedEnvelope: string,
  context: EncryptionContext,
): Promise<T> {
  const envelope = parseEncryptionEnvelope(serializedEnvelope);
  if (envelope.kdf.salt !== context.salt) {
    throw new TypeError("Encrypted object uses a different database key setup.");
  }

  const cryptoApi = getCryptoApi();
  const iv = decodeBase64(envelope.cipher.iv);
  const ciphertext = decodeBase64(envelope.cipher.ciphertext);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await cryptoApi.subtle.decrypt(
      { name: "AES-GCM", iv },
      context.key,
      ciphertext,
    );
  } catch (error) {
    if (error instanceof DOMException || error instanceof TypeError) {
      throw new IncorrectPassphraseError();
    }
    throw error;
  }

  const decoded = new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
  try {
    return JSON.parse(decoded) as T;
  } catch (error) {
    throw new TypeError("Decrypted data is not valid JSON.", { cause: error });
  }
}

export function parseEncryptionEnvelope(serializedEnvelope: string): EncryptionEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(serializedEnvelope);
  } catch (error) {
    throw new TypeError("Encrypted envelope is not valid JSON.", { cause: error });
  }

  if (!isRecord(value)) {
    throw new TypeError("Encrypted envelope must be a JSON object.");
  }
  if (!hasOnlyKeys(value, ["version", "kdf", "cipher"])) {
    throw new TypeError("Encrypted envelope contains unsupported fields.");
  }
  if (value.version !== ENCRYPTION_FORMAT_VERSION) {
    throw new TypeError(`Unsupported encryption format version: ${String(value.version)}.`);
  }
  if (!isRecord(value.kdf) || !isRecord(value.cipher)) {
    throw new TypeError("Encrypted envelope is missing KDF or cipher parameters.");
  }
  if (
    !hasOnlyKeys(value.kdf, ["name", "hash", "iterations", "salt"]) ||
    value.kdf.name !== "PBKDF2" ||
    value.kdf.hash !== "SHA-256" ||
    value.kdf.iterations !== PBKDF2_ITERATIONS
  ) {
    throw new TypeError("Unsupported PBKDF2 parameters in encrypted envelope.");
  }
  if (
    !hasOnlyKeys(value.cipher, ["name", "iv", "ciphertext"]) ||
    value.cipher.name !== "AES-GCM"
  ) {
    throw new TypeError(`Unsupported cipher: ${String(value.cipher.name)}.`);
  }
  if (
    typeof value.kdf.salt !== "string" ||
    typeof value.cipher.iv !== "string" ||
    typeof value.cipher.ciphertext !== "string"
  ) {
    throw new TypeError("Encrypted envelope contains invalid binary fields.");
  }

  const salt = decodeBase64(value.kdf.salt);
  const iv = decodeBase64(value.cipher.iv);
  const ciphertext = decodeBase64(value.cipher.ciphertext);
  if (salt.length !== PBKDF2_SALT_BYTES) {
    throw new TypeError("PBKDF2 salt must be exactly 16 bytes.");
  }
  if (iv.length !== AES_GCM_IV_BYTES) {
    throw new TypeError("AES-GCM IV must be exactly 12 bytes.");
  }
  if (ciphertext.length < 16) {
    throw new TypeError("AES-GCM ciphertext is missing its authentication tag.");
  }

  return {
    version: 1,
    kdf: {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations: PBKDF2_ITERATIONS,
      salt: value.kdf.salt,
    },
    cipher: {
      name: "AES-GCM",
      iv: value.cipher.iv,
      ciphertext: value.cipher.ciphertext,
    },
  };
}

export function generateSecurePassphrase(): string {
  const random = randomBytes(24);
  return encodeBase64(random).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function deriveKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const cryptoApi = getCryptoApi();
  const material = await cryptoApi.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return cryptoApi.subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt,
      iterations: PBKDF2_ITERATIONS,
    },
    material,
    { name: "AES-GCM", length: AES_GCM_KEY_LENGTH },
    false,
    ["encrypt", "decrypt"],
  );
}

function assertPassphrase(passphrase: string): void {
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new TypeError("Enter an encryption passphrase.");
  }
}

function randomBytes(length: number): Uint8Array {
  const cryptoApi = getCryptoApi();
  return cryptoApi.getRandomValues(new Uint8Array(length));
}

function getCryptoApi(): Crypto {
  if (!globalThis.crypto?.subtle || !globalThis.crypto.getRandomValues) {
    throw new Error("Web Crypto is unavailable; use a secure browser context.");
  }
  return globalThis.crypto;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64(value: string): Uint8Array {
  if (
    !value ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  ) {
    throw new TypeError("Encrypted envelope contains invalid base64 data.");
  }
  let binary: string;
  try {
    binary = atob(value);
  } catch (error) {
    throw new TypeError("Encrypted envelope contains invalid base64 data.", { cause: error });
  }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (encodeBase64(bytes) !== value) {
    throw new TypeError("Encrypted envelope contains non-canonical base64 data.");
  }
  return bytes;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (isRecord(value)) {
    const result = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) {
      result[key] = canonicalize(value[key]);
    }
    return result;
  }
  return value;
}
