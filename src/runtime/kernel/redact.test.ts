import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import { isCredentialKey, redactAndBound, redactCredentials } from "./redact";

describe("isCredentialKey", () => {
  // AC1: detection is broadened well beyond the original four suffixes.
  const detected = [
    "AWS_SECRET_ACCESS_KEY",
    "AWS_ACCESS_KEY_ID",
    "STRIPE_SECRET_KEY",
    "DB_PASSWORD",
    "PASSPHRASE",
    "SSH_PRIVATE_KEY",
    "SERVICE_CREDENTIALS",
    // Original four suffixes still match.
    "ANTHROPIC_API_KEY",
    "GITHUB_TOKEN",
    "SOME_SECRET",
    "OPENAI_API_TOKEN",
    // Short whole-key suffixes.
    "GITHUB_PAT",
    "SENTRY_DSN",
  ];
  for (const key of detected) {
    it(`detects ${key}`, () => {
      assert.equal(isCredentialKey(key), true);
    });
  }

  it("is case-insensitive", () => {
    assert.equal(isCredentialKey("db_password"), true);
  });

  // Ordinary keys stay untouched; short suffix markers only match at the end.
  const notDetected = ["HOME", "PATH", "USER", "JAIPH_SOURCE_FILE", "NODE_ENV", "PATTERN"];
  for (const key of notDetected) {
    it(`does not flag ${key}`, () => {
      assert.equal(isCredentialKey(key), false);
    });
  }
});

describe("redactCredentials", () => {
  it("redacts a raw credential value", () => {
    const env = { STRIPE_SECRET_KEY: "sk_live_abcdef123456" };
    assert.equal(
      redactCredentials("key is sk_live_abcdef123456 done", env),
      "key is [REDACTED] done",
    );
  });

  // AC2: a base64-encoded form of a known secret is caught.
  it("redacts the base64-encoded form of a known secret", () => {
    const secret = "sk_live_abcdef123456";
    const env = { STRIPE_SECRET_KEY: secret };
    const encoded = Buffer.from(secret, "utf8").toString("base64");
    const out = redactCredentials(`payload=${encoded}`, env);
    assert.ok(!out.includes(encoded), "base64 form should be redacted");
    assert.equal(out, "payload=[REDACTED]");
  });

  it("redacts hex and url-encoded forms of a known secret", () => {
    const secret = "p@ss word/with+special";
    const env = { DB_PASSWORD: secret };
    const hex = Buffer.from(secret, "utf8").toString("hex");
    const url = encodeURIComponent(secret);
    const out = redactCredentials(`h=${hex} u=${url}`, env);
    assert.ok(!out.includes(hex), "hex form should be redacted");
    assert.ok(!out.includes(url), "url-encoded form should be redacted");
  });

  // AC3: the 8-char floor is lowered so short secrets are redacted.
  it("redacts a short known secret (below the old 8-char floor)", () => {
    const env = { DB_PASSWORD: "s3cr" }; // 4 chars — the old floor was 8.
    assert.equal(redactCredentials("pw=s3cr!", env), "pw=[REDACTED]!");
  });

  it("does not redact values of non-credential keys", () => {
    const env = { GREETING: "hello world" };
    assert.equal(redactCredentials("say hello world", env), "say hello world");
  });

  it("ignores values below the minimum length floor", () => {
    const env = { DB_PASSWORD: "ab" };
    assert.equal(redactCredentials("ab cd ab", env), "ab cd ab");
  });

  it("redacts a value detected only by a broadened key (STRIPE_SECRET_KEY)", () => {
    // STRIPE_SECRET_KEY ends in _KEY, missed by the original four-suffix rule.
    const env = { STRIPE_SECRET_KEY: "topsecretvalue" };
    assert.equal(redactCredentials("v=topsecretvalue", env), "v=[REDACTED]");
  });
});

describe("redactAndBound", () => {
  const env = { DB_PASSWORD: "supersecretvalue123" }; // 19 chars

  // Rule 1: in-memory text is redacted in full first, THEN shortened, so a
  // credential that would straddle the limit is matched before the cut rather
  // than losing its tail to a plain `slice`.
  it("redacts in-memory text before bounding (credential straddling the limit)", () => {
    const text = "x".repeat(10) + "supersecretvalue123" + "y";
    const out = redactAndBound(text, env, 15);
    assert.equal(out, "xxxxxxxxxx[REDA");
    assert.ok(!out.includes("supe"), "no credential prefix survives the cut");
    assert.ok(out.length <= 15, "result is bounded to the limit");
  });

  // Rule 2: a bounded read that FILLED its limit may end in the head of a
  // credential whose tail was never read; that trailing fragment is dropped
  // before redaction.
  it("drops a trailing credential prefix on a bounded read that filled its limit", () => {
    const text = "x".repeat(10) + "superse"; // read cut mid-credential
    const out = redactAndBound(text, env, text.length, true);
    assert.equal(out, "xxxxxxxxxx");
    assert.ok(!out.includes("supe"), "the split credential head is gone");
  });

  // A filled bounded read whose trailing text is NOT a credential prefix keeps
  // everything (only full forms are redacted).
  it("keeps a filled bounded read whose tail is not a credential prefix", () => {
    const text = "hello world";
    assert.equal(redactAndBound(text, env, text.length, true), "hello world");
  });

  // The task's exact counter-example: an UNCUT read ending in a character that
  // merely starts a credential must keep that character.
  it("keeps trailing text that only looks like a credential's first char on an uncut read", () => {
    const text = "Send the report to d"; // 'd' is the first char of the credential below
    const creds = { DB_PASSWORD: "dontleakme123" };
    assert.equal(redactAndBound(text, creds, 100, false), "Send the report to d");
  });

  it("still redacts a complete credential form inside an uncut read", () => {
    const text = "token supersecretvalue123 end";
    assert.equal(redactAndBound(text, env, 100, false), "token [REDACTED] end");
  });
});
