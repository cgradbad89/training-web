import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { registerRoutineWorker } from "./routineEntry.mts";

test("rejects an absent or legacy worker binding before any listener", () => {
  for (const binding of [undefined, {kind:"supervised"}, {kind:"owner-sync/v1"}])
    assert.throws(()=>registerRoutineWorker(binding,new AbortController().signal));
});

test("boots disabled using exactly the owner worker closure without supervised code or SDK", (t) => {
  const dir = mkdtempSync(join(tmpdir(),"owner-worker-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = "tools/garmin-private-worker/";
  const files = readFileSync(root+"owner-context-files.txt","utf8").trim().split("\n");
  assert.equal(new Set(files).size,59);
  for (const path of files) {
    assert.match(path,/^(src|tools)\/[\w./-]+$/);
    assert.doesNotMatch(path,/\.\.|supervised|node_modules|\.test\./i);
    mkdirSync(dirname(join(dir,path)),{recursive:true});
    copyFileSync(path,join(dir,path));
  }
  const image = readFileSync(root+"Dockerfile.owner","utf8");
  const [node,...args] = JSON.parse(image.match(/^CMD (.+)$/m)[1]);
  assert.equal(node,"node");
  assert.deepEqual(args.slice(-3,-1),["--import","./"+root+"ownerPreload.mts"]);
  assert.equal(args.at(-1),"./"+root+"ownerMain.mts");
  const run = spawnSync(process.execPath,args,{ cwd:dir,encoding:"utf8",timeout:10000 });
  assert.equal(run.status,78,run.stderr);
  const invalid = spawnSync(process.execPath,args,{cwd:dir,encoding:"utf8",timeout:10000,
    env:{GARMIN_OWNER_TRUST:"{}",GARMIN_R1_WORKER:"true"}});
  assert.equal(invalid.status,78,invalid.stderr);
});

test("owner host refuses unqualified SDK and conflicting installations", async () => {
  const { qualifyOwnerSdk } = await import("./ownerSdk.mts");
  const { existsSync } = await import("node:fs");
  if (!existsSync("tools/garmin-fit-local/node_modules/@garmin/fitsdk/package.json")) {
    await assert.rejects(qualifyOwnerSdk());
  }
  const { installOwnerBinding, takeOwnerBinding } = await import("./ownerBinding.mts");
  assert.throws(() => installOwnerBinding({ kind:"owner-sync/v1" }));
  assert.throws(() => installOwnerBinding({ kind:"production-owner-worker/v1" }));
  assert.equal(takeOwnerBinding(), undefined);
});

test("the owner preflight rejects missing and mismatched SDK packages in a fresh layer", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "owner-sdk-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = [
    "tools/garmin-fit-local/package-lock.json",
    "tools/garmin-hosted/bootstrap.mjs",
    "tools/garmin-private-worker/ownerSdk.mts",
    "src/lib/garmin/routineContracts.server.ts",
    "src/lib/garmin/fitLimits.mjs",
  ];
  for (const path of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    copyFileSync(path, join(dir, path));
  }
  const args = ["--experimental-transform-types", "--import", "./tools/garmin-hosted/bootstrap.mjs",
    "--input-type=module", "-e", `
      import { qualifyOwnerSdk } from "./tools/garmin-private-worker/ownerSdk.mts";
      try { await qualifyOwnerSdk(); }
      catch (error) { console.log(error.code ?? error.message); process.exitCode = 78; }
    `];
  const run = () => spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8", timeout: 10000 });
  const missing = run();
  assert.equal(missing.status, 78, missing.stderr);
  assert.equal(missing.stdout.trim(), "ENOENT");
  const sdk = join(dir, "tools/garmin-fit-local/node_modules/@garmin/fitsdk");
  mkdirSync(sdk, { recursive: true });
  writeFileSync(join(sdk, "package.json"), JSON.stringify({ name: "@garmin/fitsdk", version: "0.0.0" }));
  writeFileSync(join(sdk, "LICENSE.txt"), "synthetic SDK mismatch");
  const mismatched = run();
  assert.equal(mismatched.status, 78, mismatched.stderr);
  assert.equal(mismatched.stdout.trim(), "Routine sync held");
});

test("a conflicting owner preload cancels a consumed factory", async () => {
  const { installOwnerBinding, takeOwnerBinding, bindingConflict } = await import("./ownerBinding.mts?conflict");
  const factory={
    kind:"production-owner-factory/v1",
    ready:async()=>assert.fail("no readiness"),
    load:async()=>assert.fail("no acquisition"),
  };
  installOwnerBinding(factory);
  assert.equal(takeOwnerBinding(),factory);
  assert.equal(takeOwnerBinding(),undefined);
  assert.equal(bindingConflict.aborted,false);
  assert.throws(()=>installOwnerBinding(factory));
  assert.equal(bindingConflict.aborted,true);
});
