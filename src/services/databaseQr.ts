import { parseGitHubRepositoryUrl } from "./githubRepository";

export interface DatabaseQrCredentials {
  url: string;
  token: string;
  passphrase: string;
}

export function encodeDatabaseQr(credentials: DatabaseQrCredentials): string {
  const { url, token, passphrase } = validateCredentials(credentials);
  return JSON.stringify({ type: "daymark-database", version: 1, url, token, passphrase });
}

export function decodeDatabaseQr(value: string): DatabaseQrCredentials {
  let data: unknown;
  try {
    data = JSON.parse(value);
  } catch {
    throw new TypeError("This is not a valid Daymark database QR code.");
  }
  if (
    typeof data !== "object" ||
    data === null ||
    Array.isArray(data) ||
    !("type" in data) ||
    data.type !== "daymark-database" ||
    !("version" in data) ||
    data.version !== 1 ||
    !("url" in data) ||
    typeof data.url !== "string" ||
    !("token" in data) ||
    typeof data.token !== "string" ||
    !("passphrase" in data) ||
    typeof data.passphrase !== "string"
  ) {
    throw new TypeError("This is not a valid Daymark database QR code.");
  }
  return validateCredentials({
    url: data.url,
    token: data.token,
    passphrase: data.passphrase,
  });
}

function validateCredentials(credentials: DatabaseQrCredentials): DatabaseQrCredentials {
  const url = parseGitHubRepositoryUrl(credentials.url).url;
  const token = credentials.token.trim();
  if (!token || !credentials.passphrase) {
    throw new TypeError("A repository URL, GitHub token, and encryption passphrase are required.");
  }
  return { url, token, passphrase: credentials.passphrase };
}
