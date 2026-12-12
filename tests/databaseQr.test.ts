import { describe, expect, it } from "vitest";
import { decodeDatabaseQr, encodeDatabaseQr } from "../src/services/databaseQr";

describe("database QR credentials", () => {
  it("round-trips the repository, token and exact passphrase", () => {
    const encoded = encodeDatabaseQr({
      url: "owner/repository",
      token: " token ",
      passphrase: "  example passphrase 🔑  ",
    });
    expect(decodeDatabaseQr(encoded)).toEqual({
      url: "https://github.com/owner/repository",
      token: "token",
      passphrase: "  example passphrase 🔑  ",
    });
  });

  it.each([
    "not-json",
    JSON.stringify({ type: "daymark-database", version: 2, url: "owner/repo", token: "t", passphrase: "p" }),
    JSON.stringify({ type: "daymark-database", version: 1, url: "https://evil.example/owner/repo", token: "t", passphrase: "p" }),
    JSON.stringify({ type: "daymark-database", version: 1, url: "owner/repo", token: " ", passphrase: "p" }),
    JSON.stringify({ type: "daymark-database", version: 1, url: "owner/repo", token: "t", passphrase: "" }),
  ])("rejects malformed or incomplete credentials", (payload) => {
    expect(() => decodeDatabaseQr(payload)).toThrow();
  });
});
