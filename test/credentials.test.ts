import { describe, expect, it } from "vitest";
import { apiKeyFromCredential, resolveApiKey } from "../src/credentials";

describe("apiKeyFromCredential", () => {
  it("reads pi's resolved api_key credential", () => {
    expect(apiKeyFromCredential({ type: "api_key", key: "resolved" })).toBe(
      "resolved",
    );
    expect(apiKeyFromCredential({ type: "api_key", key: "" })).toBeUndefined();
    expect(apiKeyFromCredential({ type: "oauth" })).toBeUndefined();
    expect(apiKeyFromCredential(undefined)).toBeUndefined();
  });
});

describe("resolveApiKey", () => {
  it("prefers the credential pi already resolved (including !command)", () => {
    expect(
      resolveApiKey("!op read op://vault/key", { key: "from-command" }, {}),
    ).toEqual({ key: "from-command" });
    expect(resolveApiKey("literal", { key: "credential" }, {})).toEqual({
      key: "credential",
    });
  });

  it("resolves $VAR and ${VAR}", () => {
    const env = { TOKEN: "secret-value" };
    expect(resolveApiKey("$TOKEN", undefined, env)).toEqual({
      key: "secret-value",
    });
    expect(resolveApiKey("${TOKEN}", undefined, env)).toEqual({
      key: "secret-value",
    });
  });

  it("reports a missing $VAR instead of sending the literal", () => {
    expect(resolveApiKey("$MISSING", undefined, {})).toMatchObject({
      error: expect.stringContaining("MISSING"),
    });
  });

  it("never executes !command without a resolved credential", () => {
    expect(resolveApiKey("!echo should-not-run", undefined, {})).toMatchObject({
      error: expect.stringContaining("!command"),
    });
  });

  it("supports pi's $$ and $! escapes", () => {
    expect(resolveApiKey("$$literal", undefined, {})).toEqual({
      key: "$literal",
    });
    expect(resolveApiKey("$!command", undefined, {})).toEqual({
      key: "!command",
    });
  });

  it("passes literal keys through and treats absent keys as unauthenticated", () => {
    expect(resolveApiKey("sk-literal", undefined, {})).toEqual({
      key: "sk-literal",
    });
    expect(resolveApiKey(undefined, undefined, {})).toEqual({});
    expect(resolveApiKey("", undefined, {})).toEqual({});
  });
});
