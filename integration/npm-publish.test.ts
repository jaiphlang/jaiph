import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Acceptance for "Publish jaiph to npm from the release workflow; make
// `jaiph use` npm-aware". Each check turns an acceptance bullet into a guard
// that fails when the contract is violated:
//   1. package.json carries the publish metadata (engines, license, repository,
//      homepage, bugs, keywords, prepublishOnly) and a lean `files` list.
//   2. release.yml has a `publish-npm` job gated like `release`, OIDC trusted
//      publishing (no NPM_TOKEN), a tag/version check, only on v* tags (never
//      nightly), fork-guarded.
//   3. ci.yml packs the tarball and exercises the installed bin on Linux+macOS.

const REPO_ROOT = process.cwd();
const PKG = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
const LICENSE = readFileSync(join(REPO_ROOT, "LICENSE"), "utf8");
const RELEASE_YML = readFileSync(join(REPO_ROOT, ".github/workflows/release.yml"), "utf8");
const CI_YML = readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");

function sliceBetween(text: string, start: string, end: string | null): string {
  const from = text.indexOf(start);
  assert.notEqual(from, -1, `expected to find "${start}"`);
  const to = end === null ? text.length : text.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `expected to find "${end}" after "${start}"`);
  return text.slice(from, to === text.length ? text.length : to);
}

// ── Acceptance 1: package.json publish metadata ───────────────────────────────

test("package.json declares the minimum Node version (>=20, the real floor)", () => {
  // The runtime uses String.prototype.isWellFormed (ES2024), present on Node 20+
  // but not Node 18, so typed-record validation needs >=20 — the version CI runs.
  assert.equal(PKG.engines?.node, ">=20.0.0");
});

test("package.json license matches the LICENSE file (Apache-2.0)", () => {
  assert.equal(PKG.license, "Apache-2.0");
  assert.match(LICENSE, /Apache License\s*\n\s*Version 2\.0/);
});

test("package.json has repository, homepage, and bugs pointing at the project", () => {
  assert.equal(PKG.repository?.type, "git");
  assert.match(PKG.repository?.url ?? "", /github\.com\/jaiphlang\/jaiph/);
  assert.equal(PKG.homepage, "https://jaiph.org");
  assert.match(PKG.bugs?.url ?? "", /github\.com\/jaiphlang\/jaiph\/issues/);
});

test("package.json has a non-placeholder description and discoverable keywords", () => {
  assert.ok(typeof PKG.description === "string" && PKG.description.length > 20);
  assert.notEqual(PKG.description, "jaiph compiler/transpiler");
  for (const kw of ["jaiph", "workflow", "llm", "cli"]) {
    assert.ok((PKG.keywords ?? []).includes(kw), `keywords include ${kw}`);
  }
});

test("package.json builds before publish and ships a lean files list", () => {
  assert.equal(PKG.scripts?.prepublishOnly, "npm run build");
  assert.equal(PKG.bin?.jaiph, "dist/src/cli.js");
  const files: string[] = PKG.files ?? [];
  assert.ok(files.includes("dist/src/"), "ships the compiled tree");
  assert.ok(files.includes("!dist/src/**/*.test.js"), "excludes compiled tests");
  assert.ok(files.includes("!dist/src/**/*.map"), "excludes source maps");
  assert.ok(files.includes("!dist/src/**/*.d.ts"), "excludes declaration files");
});

// ── Acceptance 2: release.yml publish-npm job ─────────────────────────────────

test("publish-npm is gated like release and fork-guarded", () => {
  const job = sliceBetween(RELEASE_YML, "\n  publish-npm:", null);
  assert.match(
    job,
    /needs:\s*\[build, sanity-windows, release\]/,
    "same gates as the release job, and after it, so npm never gets a version without its GitHub Release",
  );
  assert.match(
    job,
    /if:\s*github\.repository == 'jaiphlang\/jaiph'/,
    "a fork or PR never publishes",
  );
});

test("publish-npm uses OIDC trusted publishing with no NPM_TOKEN", () => {
  const job = sliceBetween(RELEASE_YML, "\n  publish-npm:", null);
  assert.match(job, /id-token:\s*write/, "requests an OIDC token");
  assert.match(job, /contents:\s*read/, "read-only contents");
  assert.doesNotMatch(job, /NPM_TOKEN|NODE_AUTH_TOKEN|_authToken/, "no stored npm auth token");
  // Trusted publishing needs npm >= 11.5; Node 22 + an npm upgrade in the job.
  assert.match(job, /node-version:\s*"22"/, "Node 22 (bundled npm then upgraded)");
  assert.match(job, /npm install -g npm@latest/, "upgrades npm for trusted publishing");
  assert.match(job, /11\.5/, "comment documents the npm >= 11.5 requirement");
});

test("publish-npm checks the tag matches package.json and publishes stable to latest", () => {
  const job = sliceBetween(RELEASE_YML, "\n  publish-npm:", null);
  assert.match(job, /does not match tag/, "fails when version != tag");
  assert.match(
    job,
    /npm publish --provenance --access public --tag latest\n/,
    "publishes with provenance, always as latest",
  );
  assert.equal((job.match(/npm publish/g) ?? []).length, 1, "exactly one publish step");
});

test("publish-npm skips prereleases and versions not newer than npm latest", () => {
  const job = sliceBetween(RELEASE_YML, "\n  publish-npm:", null);
  assert.match(job, /\^\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$/, "only a stable X.Y.Z publishes");
  assert.match(job, /npm view jaiph version/, "reads the current npm latest");
  assert.match(job, /sort -V/, "compares versions");
  assert.match(job, /if: steps\.decide\.outputs\.publish == 'true'\n\s+run: npm publish/, "publish is gated on the decision");
});

test("publish-npm runs only on release tags, never on nightly", () => {
  const job = sliceBetween(RELEASE_YML, "\n  publish-npm:", null);
  assert.match(job, /if: .*startsWith\(github\.ref, 'refs\/tags\/v'\)/, "job is gated to v* tags");
  assert.doesNotMatch(job, /refs\/heads\/nightly/, "no nightly channel");
  assert.doesNotMatch(job, /--tag nightly/, "never publishes a nightly dist-tag");
});

// ── Acceptance 3: ci.yml npm package smoke test ───────────────────────────────

test("ci.yml smoke-tests the packed tarball on Linux and macOS via the installed bin", () => {
  const job = sliceBetween(CI_YML, "\n  npm-smoke:", "\n  e2e:");
  assert.match(job, /os:\s*\[ubuntu-latest, macos-latest\]/, "runs on Linux and macOS");
  assert.match(job, /npm pack/, "packs the tarball");
  assert.match(job, /npm install -g --prefix/, "installs globally into a temp prefix");
  assert.match(job, /jaiph --version/, "runs the installed bin's --version");
  assert.match(job, /does not equal 'jaiph \$\{version\}'/, "asserts --version equals package.json");
  assert.match(job, /jaiph run smoke\.jh World/, "runs a real workflow through the installed bin");
  assert.match(job, /const greeting = .*printf/, "the workflow has a script step");
  assert.match(job, /main\(name: string\)/, "the workflow has a typed parameter");
  assert.match(job, /hello World from script/, "asserts the workflow output");
});
