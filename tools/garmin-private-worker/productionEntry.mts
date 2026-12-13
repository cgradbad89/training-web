import { createPublicKey, type KeyObject } from "node:crypto";
import { constants, open } from "node:fs/promises";
import { privateWorkerReleaseAnchorSpki } from "../../src/lib/garmin/privateWorkerReleaseAnchor.mjs";
import { buildProductionWorker } from "./productionComposition.mts";
import { createProductionGooglePorts } from "./productionIdentity.mts";
import { createProductionHttpServer, initializeProductionWorker, productionWorkerTarget } from "./productionStartup.mts";

const manifestRoot = "/var/run/garmin-private-release";
const shutdown = new AbortController();
let ownerTrustAnchor: KeyObject | undefined;
try {
  if (/^[A-Za-z0-9_-]{59}$/.test(privateWorkerReleaseAnchorSpki)) {
    const bytes = Buffer.from(privateWorkerReleaseAnchorSpki, "base64url");
    if (bytes.length === 44 && bytes.toString("base64url") === privateWorkerReleaseAnchorSpki) {
      const key = createPublicKey({ key: bytes, type: "spki", format: "der" });
      if (key.asymmetricKeyType === "ed25519") ownerTrustAnchor = key;
    }
  }
} catch { /* An invalid build anchor must not enable any adapters. */ }

async function readBounded(name: "manifest.json" | "manifest.signature", cap: number) {
  // Cloud Run's exact sealed version is mounted at this fixed root; callers cannot pick a path.
  const file = await open(manifestRoot + "/" + name, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > cap) throw Error("Private release configuration unavailable");
    const bytes = Buffer.alloc(stat.size + 1);
    let n = 0;
    for (;;) {
      const item = await file.read(bytes, n, bytes.length - n, n);
      if (!item.bytesRead) break;
      n += item.bytesRead;
      if (n > stat.size) throw Error("Private release configuration unavailable");
    }
    if (n !== stat.size) throw Error("Private release configuration unavailable");
    return bytes.subarray(0, n);
  } finally { await file.close(); }
}

const deployment = await (async () => {
  if (!ownerTrustAnchor) return undefined;
  try {
    const [manifest, sigBytes] = await Promise.all([readBounded("manifest.json", 8192), readBounded("manifest.signature", 86)]);
    const encoded = sigBytes.toString("ascii");
    if (!/^[A-Za-z0-9_-]{86}$/.test(encoded)) return undefined;
    const signature = Buffer.from(encoded, "base64url");
    if (signature.length !== 64 || signature.toString("base64url") !== encoded) return undefined;
    return { manifest, signature };
  } catch { return undefined; }
})();
const handler = await initializeProductionWorker(deployment, {
  ownerTrustAnchor,
  identifyRuntime: signal => createProductionGooglePorts({ request: fetch }).identifyRuntime(signal),
  buildHandler: (manifest, signal) => {
    if (!ownerTrustAnchor) throw Error("Private release configuration unavailable");
    return buildProductionWorker(manifest, ownerTrustAnchor, signal);
  },
}, shutdown.signal);

const server = createProductionHttpServer(handler, shutdown.signal);
server.on("error", () => { shutdown.abort(); process.exitCode = 1; });
for (const signame of ["SIGTERM", "SIGINT"] as const) process.once(signame, () => {
  shutdown.abort();
  server.close();
  server.closeAllConnections();
});
server.listen(productionWorkerTarget.port, "0.0.0.0");
