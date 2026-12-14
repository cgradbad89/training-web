import assert from "node:assert/strict";
import test from "node:test";
import { allowsLocalExport, buildEnvironment } from "./export.mjs";
import { contentSecurityPolicy } from "./verify.mjs";

test("export requires the exact local argument, excluding every deployment identity even when blank", () => {
  assert.equal(allowsLocalExport({}, ["--local"]), true);
  for (const args of [[], ["--preview"], ["--local", "--preview"]]) {
    assert.equal(allowsLocalExport({}, args), false);
  }
  for (const key of ["VERCEL", "VERCEL_ENV", "VERCEL_TARGET_ENV", "VERCEL_GIT_COMMIT_REF", "VERCEL_GIT_COMMIT_SHA"]) {
    assert.equal(allowsLocalExport({ [key]: "" }, ["--local"]), false);
    assert.equal(allowsLocalExport({ [key]: "untrusted" }, ["--local"]), false);
  }
});

test("build environment has no caller-controlled app env, credentials or platform identities", () => {
  const env = buildEnvironment("/tmp/generated");
  assert.deepEqual(Object.keys(env).sort(), [
    "HOME", "NEXT_FONT_GOOGLE_MOCKED_RESPONSES", "NEXT_TELEMETRY_DISABLED",
    "NODE_ENV", "NODE_OPTIONS", "PATH", "TMPDIR", "TW_FIXTURE_BUILD_CONTEXT", "TZ",
  ]);
  assert.equal(env.HOME, "/tmp/generated/home");
  assert.equal(env.NODE_ENV, "production");
  assert.equal(env.NEXT_TELEMETRY_DISABLED, "1");
});

test("fixture response policy disallows remote requests, executable third-party content, framing and forms", () => {
  for (const directive of [
    "default-src 'none'", "connect-src 'self'", "object-src 'none'", "frame-ancestors 'none'",
    "form-action 'none'", "worker-src 'none'",
  ]) assert.ok(contentSecurityPolicy.split("; ").includes(directive));
  assert.doesNotMatch(contentSecurityPolicy, /https?:|\*/);
});
