import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../../", import.meta.url));
const [role, requestedOutput, sdk] = process.argv.slice(2);
if (!["worker", "publisher"].includes(role) || !isAbsolute(requestedOutput ?? "") || existsSync(requestedOutput))
  throw Error("Supply worker or publisher and a fresh absolute context path");
const output = resolve(requestedOutput);
if (!output.startsWith("/private/tmp/")) throw Error("Use a private temporary build context");
mkdirSync(output, { mode: 0o700 });
const provenance = new Set();
function copy(source, path) {
  const destination = join(output, path);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
}
function include(source) {
  const full = realpathSync(source);
  const path = relative(root, full);
  if (!/^(src|tools)\//.test(path)) throw Error("Unexpected source dependency");
  if (provenance.has(path)) return;
  provenance.add(path);
  copy(full, path);
  const text = readFileSync(full, "utf8");
  for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) {
    const absolute = fileName.startsWith("@/") ? join(root, "src", fileName.slice(2)) :
      fileName.startsWith(".") ? resolve(dirname(full), fileName) : undefined;
    if (!absolute) continue;
    const dependency = [absolute, absolute + ".ts", absolute + ".mts", absolute + ".mjs"]
      .find(path => existsSync(path) && /\.(ts|mts|mjs)$/.test(path));
    if (!dependency) throw Error("Missing runtime dependency " + fileName + " in " + path);
    include(dependency);
  }
}

for (const file of ["package.json", "package-lock.json"])
  copy(join(root, "tools/garmin-hosted/worker-" + file), file);
copy(join(root, role === "worker" ? "tools/garmin-private-worker/Dockerfile.d27" : "tools/garmin-hosted/Dockerfile.d27-publisher"), "Dockerfile");
include(join(root, "tools/garmin-hosted/bootstrap.mjs"));
include(join(root, role === "worker" ? "tools/garmin-private-worker/d27Main.mts" : "tools/garmin-hosted/d27Publisher.mts"));
// Include the same reviewed sources in both contexts. The owner CLI is
// never imported by a service entry point or run at image build time.
include(join(root, "tools/garmin-hosted/d27Backfill.mts"));
include(join(root, "tools/garmin-private-worker/d27RunClaims.mts"));
if (role === "worker") {
  if (!sdk || !isAbsolute(sdk) || JSON.parse(readFileSync(join(sdk, "package.json"), "utf8")).version !== "21.222.0")
    throw Error("Supply the approved standalone Garmin FIT SDK 21.222.0 directory");
  include(join(root, "src/lib/garmin/fitIntakeWorker.mjs"));
  copy(join(root, "tools/garmin-fit-local/package-lock.json"), "tools/garmin-fit-local/package-lock.json");
  cpSync(sdk, join(output, "tools/garmin-fit-local/node_modules/@garmin/fitsdk"), { recursive: true });
}
console.log(role + " context prepared with " + provenance.size + " runtime source files");
