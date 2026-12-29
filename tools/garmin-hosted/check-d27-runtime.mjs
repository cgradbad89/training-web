// Run from the repository root. Only the host-side source collector uses TypeScript.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const shared = "src/lib/garmin/d27Detail.server.ts";
const roles = {
  publisher: {
    entry: "tools/garmin-hosted/d27Publisher.mts",
    imports: {
      [shared]: "parseStoredDetail",
      "src/lib/garmin/d27Metrics.server.ts": "deriveMetrics",
      "src/services/ownerWorkoutInventory.server.ts": "standingOwnerInventory",
    },
  },
  worker: {
    entry: "tools/garmin-private-worker/d27Main.mts",
    imports: {
      [shared]: "parseStoredDetail",
      "tools/garmin-private-worker/d27Provider.mts": "acquireScheduled",
      "tools/garmin-private-worker/d27RunClaims.mts": "settleRun",
    },
  },
};
const manifests = ["package.json", "package-lock.json"];
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

async function prepare(context) {
  const { default: ts } = await import("typescript");
  const tracked = new Set(execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0"));
  function read(path) {
    assert(tracked.has(path) && realpathSync(path) === resolve(path), "Expected tracked, non-symlink file: " + path);
    return readFileSync(path);
  }
  function copy(path, target = path) {
    const bytes = read(path);
    mkdirSync(dirname(join(context, target)), { recursive: true });
    writeFileSync(join(context, target), bytes);
    return bytes;
  }
  const dockerfile = copy("tools/garmin-hosted/Dockerfile.d27-runtime-check", "Dockerfile");
  const base = dockerfile.toString().split("\n")[0];
  assert.match(base, /^FROM docker\.io\/library\/node@sha256:[a-f0-9]{64}$/);
  for (const path of ["tools/garmin-hosted/Dockerfile.d27-publisher", "tools/garmin-private-worker/Dockerfile.d27"]) {
    assert.equal(read(path).toString().split("\n")[0], base, "Node pin differs from " + path);
  }
  console.log(base);
  copy("tools/garmin-hosted/check-d27-runtime.mjs", "check-d27-runtime.mjs");
  copy("tools/garmin-hosted/bootstrap.mjs");

  // Follow static local imports and re-exports from reviewed roots. Keep inline
  // type specifiers in the graph because Node can preserve their side effects.
  const entries = new Set(Object.values(roles).map(role => role.entry));
  const seen = new Set();
  function include(path) {
    if (seen.has(path)) return;
    assert.match(path, /^(?:src|tools\/garmin-private-worker)\/[\w./-]+\.(?:ts|mts|mjs)$/);
    assert(!entries.has(path), "Cannot import a service entrypoint: " + path);
    assert(!path.split("/").includes("node_modules"));
    seen.add(path);
    const source = ts.createSourceFile(path, copy(path).toString(), ts.ScriptTarget.Latest);
    for (const statement of source.statements) {
      if (!statement.moduleSpecifier || statement.importClause?.isTypeOnly || statement.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier.text;
      const local = specifier.startsWith("@/") ? join("src", specifier.slice(2)) :
        specifier.startsWith(".") ? join(dirname(path), specifier) : undefined;
      if (local) include(tracked.has(local) ? local : local + ".ts");
    }
  }
  for (const { entry, imports } of Object.values(roles)) {
    copy(entry); // Syntax only. Never evaluate a service entrypoint.
    for (const path of Object.keys(imports)) include(path);
  }
  console.log("Tracked import sources:", seen.size);
  return manifests.map(name => sha256(copy("tools/garmin-hosted/worker-" + name, name)));
}

async function check() {
  const context = mkdtempSync(join(tmpdir(), "d27-runtime-"));
  const image = "d27-runtime-check:" + randomUUID();
  try {
    const hashes = await prepare(context);
    execFileSync("docker", ["build", "--platform=linux/amd64", "--tag", image, context], { stdio: "inherit" });
    try {
      for (const role of Object.keys(roles)) {
        const result = spawnSync("docker", [
          "run", "--rm", "--pull=never", "--platform=linux/amd64", "--network=none", "--read-only",
          "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user=node", image, role, ...hashes,
        ], { stdio: "inherit" });
        if (result.status !== 0) {
          console.error(role, "runtime check failed", result.error ?? result.signal ?? result.status);
          process.exitCode = 1;
        }
      }
    } finally {
      execFileSync("docker", ["image", "rm", image], { stdio: "inherit" });
    }
  } finally {
    rmSync(context, { recursive: true, force: true });
  }
}

// Inside the test image, in a separate process per role with the shipped bootstrap.
async function probe(role, hashes) {
  assert(Object.hasOwn(roles, role));
  assert.equal(process.version, "v24.24.0");
  assert.equal(process.platform, "linux");
  assert.equal(process.arch, "x64");
  assert.notEqual(process.getuid(), 0);
  assert(!Object.values(networkInterfaces()).flat().some(address => !address.internal));
  assert.deepEqual(manifests.map(name => sha256(readFileSync(name))), hashes);
  assert(!process.env.NODE_PATH && !existsSync("/node_modules") && !existsSync("node_modules/firebase"));
  for (const id of ["firebase", "firebase/firestore"]) {
    assert.throws(() => import.meta.resolve(id), { code: "ERR_MODULE_NOT_FOUND" });
  }
  console.log(role, process.version, "linux/amd64, offline, no Firebase client, hosted lock", hashes[1]);
  const { entry, imports } = roles[role];
  execFileSync(process.execPath, ["--experimental-transform-types", "--disable-warning=ExperimentalWarning", "--check", entry],
    { stdio: "inherit" });
  console.log(role, "syntax passed", entry);
  for (const [path, name] of Object.entries(imports)) {
    try {
      const loaded = await import("./" + path);
      assert.equal(typeof loaded[name], "function", path + " missing " + name);
      console.log(role, "import passed", path, name);
    } catch (error) {
      console.error(role, "import failed", path, error);
      process.exitCode = 1;
    }
  }
}

if (process.argv.length === 2) await check();
else await probe(process.argv[2], process.argv.slice(3));
