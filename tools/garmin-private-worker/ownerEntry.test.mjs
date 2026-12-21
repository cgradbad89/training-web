import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
  assert.equal(new Set(files).size,46);
  for (const path of files) {
    assert.match(path,/^(src|tools)\/[\w./-]+$/);
    assert.doesNotMatch(path,/\.\.|supervised|node_modules|\.test\./i);
    mkdirSync(dirname(join(dir,path)),{recursive:true});
    copyFileSync(path,join(dir,path));
  }
  const image = readFileSync(root+"Dockerfile.owner","utf8");
  const [node,...args] = JSON.parse(image.match(/^CMD (.+)$/m)[1]);
  assert.equal(node,"node");
  assert.equal(args.at(-1),"./"+root+"ownerMain.mts");
  const run = spawnSync(process.execPath,args,{ cwd:dir,encoding:"utf8",timeout:10000 });
  assert.equal(run.status,78,run.stderr);
});
