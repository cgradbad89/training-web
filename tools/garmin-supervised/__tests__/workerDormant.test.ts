// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  initSupervisedKeys,
  signSupervisedRegistration,
} from "../operatorCli.mts";
import {
  startSupervisedWorkerProcess,
  WORKER_PROJECT_NUMBER,
  type WorkerBootPorts,
  type WorkerMetadata,
} from "../workerEntry.mts";
import { supervisedTarget } from "../../../src/lib/garmin/routineContracts.server";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

function listenEphemeral(server: ReturnType<typeof import("node:http").createServer>): Promise<number> {
  return new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", rejectPromise);
      resolvePromise((server.address() as AddressInfo).port);
    });
  });
}

function closeServer(server: ReturnType<typeof import("node:http").createServer>): Promise<void> {
  return new Promise((resolvePromise) => {
    server.close(() => resolvePromise());
  });
}

describe("workerEntry dormant-without-registration and pre/post-window behavior", () => {
  it("binds dormant HTTP server returning 404 with zero secrets read when both registration and admission are ABSENT (HTTP 404 from Firestore)", async () => {
    const baseDir = mkdtempSync(join(tmpdir(), "gar-r1-dormant-absent-"));
    const stop = new AbortController();
    try {
      const manifest = initSupervisedKeys(join(baseDir, "keys"), { allowTempDir: true });
      const revision = "r1-supervised-p5-v1";
      const metadata: WorkerMetadata = {
        project: supervisedTarget.project,
        numericProjectId: WORKER_PROJECT_NUMBER,
        region: supervisedTarget.region,
        service: supervisedTarget.service,
        revision,
        runtimePrincipal: supervisedTarget.runtimePrincipal,
      };

      let secretAccessCalls = 0;
      let secretVersionCalls = 0;
      let objectReadCalls = 0;
      let objectCreateCalls = 0;
      const fetchedUrls: string[] = [];

      // Exercise the real readWorkerControlDoc path returning Firestore HTTP 404 for both docs
      const fakeTransport: typeof fetch = async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        fetchedUrls.push(url);
        if (url.includes("/documents/r1Control/registration") || url.includes("/documents/r1Control/admission")) {
          return new Response(
            JSON.stringify({ error: { code: 404, message: "Document not found", status: "NOT_FOUND" } }),
            { status: 404, headers: { "content-type": "application/json" } },
          );
        }
        throw Error(`Unexpected network call in dormant mode: ${url}`);
      };

      const ports: WorkerBootPorts = {
        rootPublicKeySpki: manifest.keysSpki.root,
        env: { K_SERVICE: supervisedTarget.service, K_REVISION: revision, PORT: "8080" },
        readMetadata: async () => metadata,
        firestoreAccess: async () => "fake-worker-firestore-token",
        objectReadAccess: async () => {
          objectReadCalls++;
          throw Error("must not request objectReadAccess while dormant");
        },
        objectCreateAccess: async () => {
          objectCreateCalls++;
          throw Error("must not request objectCreateAccess while dormant");
        },
        secretAccess: async () => {
          secretAccessCalls++;
          throw Error("must not request secretAccess while dormant");
        },
        readSecretVersion: async () => {
          secretVersionCalls++;
          throw Error("must not read secrets while dormant");
        },
        transport: fakeTransport,
      };

      const started = await startSupervisedWorkerProcess(ports, stop.signal);
      expect(started.mode).toBe("dormant");
      expect(secretAccessCalls).toBe(0);
      expect(secretVersionCalls).toBe(0);
      expect(objectReadCalls).toBe(0);
      expect(objectCreateCalls).toBe(0);
      expect(fetchedUrls.some((u) => u.endsWith("/documents/r1Control/registration"))).toBe(true);

      // Actually bind and answer 404 on GET /, GET /r1/run, and POST /r1/run without initializing routineEntry
      const port = await listenEphemeral(started.server);
      try {
        const getRoot = await fetch(`http://127.0.0.1:${port}/`);
        expect(getRoot.status).toBe(404);
        expect(getRoot.headers.get("cache-control")).toBe("private, no-store");

        const postRun = await fetch(`http://127.0.0.1:${port}/r1/run`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ test: true }),
        });
        expect(postRun.status).toBe(404);
        expect(postRun.headers.get("cache-control")).toBe("private, no-store");
      } finally {
        stop.abort();
        await closeServer(started.server);
      }

      expect(secretAccessCalls).toBe(0);
      expect(secretVersionCalls).toBe(0);
      expect(objectReadCalls).toBe(0);
      expect(objectCreateCalls).toBe(0);
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  });

  it("stays dormant (no exit 78, zero secrets) when a valid registration is signed 15m before opensAt or after endsAt, and still rejects tampered registration or forbidden env", async () => {
    const baseDir = mkdtempSync(join(tmpdir(), "gar-r1-dormant-prewindow-"));
    const stop = new AbortController();
    try {
      const keyDir = join(baseDir, "keys");
      const manifest = initSupervisedKeys(keyDir, { allowTempDir: true });
      const revision = "r1-supervised-p5-v1";
      const opensAt = Date.parse("2026-12-20T12:00:00Z");
      const endsAt = opensAt + 45 * 60_000;

      const signed = signSupervisedRegistration({
        keyDir,
        outFile: join(baseDir, "registration.json"),
        ownerUid: "test-owner-uid-001",
        accountLineage: "garmin-owner-r1-supervised",
        bindingRevision: "bind-20261219-v1",
        accountDigest: "c".repeat(64),
        webSha: "d".repeat(40),
        ociDigest: "sha256:" + "6".repeat(64),
        revision,
        audience: "https://r1-supervised-725145536328.us-east1.run.app",
        invokerSubject: "109876543210987654321",
        opensAtMs: opensAt,
        secretVersions: {
          garminImport: "1",
          garminDiscovery: "1",
          claimHmac: "1",
          claimKeyVersion: "claim-v1",
          dispatchKey: "1",
        },
        allowTempDir: true,
      });

      const metadata: WorkerMetadata = {
        project: supervisedTarget.project,
        numericProjectId: WORKER_PROJECT_NUMBER,
        region: supervisedTarget.region,
        service: supervisedTarget.service,
        revision,
        runtimePrincipal: supervisedTarget.runtimePrincipal,
        ociDigest: "sha256:" + "6".repeat(64),
      };

      let secretCalls = 0;
      const basePorts = (nowMs: number, overrides?: Partial<WorkerBootPorts>): WorkerBootPorts => ({
        rootPublicKeySpki: manifest.keysSpki.root,
        env: { K_SERVICE: supervisedTarget.service, K_REVISION: revision, PORT: "8080" },
        readMetadata: async () => metadata,
        firestoreAccess: async () => "fake-worker-firestore-token",
        objectReadAccess: async () => "fake-worker-object-read-token",
        objectCreateAccess: async () => "fake-worker-object-create-token",
        secretAccess: async () => {
          secretCalls++;
          throw Error("must not request secretAccess");
        },
        readControlDoc: async (docId) => (docId === "registration" ? signed.envelope : undefined),
        readAlreadyConsumed: async () => false,
        readSecretVersion: async () => {
          secretCalls++;
          throw Error("must not read secrets");
        },
        now: () => nowMs,
        ...overrides,
      });

      // 1. Pre-window (15 minutes before opensAt): valid registration boots dormant with zero secrets
      const preWindow = await startSupervisedWorkerProcess(basePorts(opensAt - 15 * 60_000), stop.signal);
      expect(preWindow.mode).toBe("dormant");
      expect(secretCalls).toBe(0);

      // 2. Post-window (10 minutes after endsAt): valid registration boots dormant with zero secrets
      const postWindow = await startSupervisedWorkerProcess(basePorts(endsAt + 10 * 60_000), stop.signal);
      expect(postWindow.mode).toBe("dormant");
      expect(secretCalls).toBe(0);

      // 3. Tampered signature MUST throw (causes exit 78 in process entrypoint)
      await expect(
        startSupervisedWorkerProcess(
          basePorts(opensAt - 15 * 60_000, {
            readControlDoc: async (docId) =>
              docId === "registration"
                ? { ...signed.envelope, signature: "A".repeat(86) }
                : undefined,
          }),
          stop.signal,
        ),
      ).rejects.toThrow("Routine sync held");

      // 4. Mismatched revision MUST throw (causes exit 78)
      await expect(
        startSupervisedWorkerProcess(
          basePorts(opensAt - 15 * 60_000, {
            readMetadata: async () => ({ ...metadata, revision: "r1-supervised-wrong" }),
          }),
          stop.signal,
        ),
      ).rejects.toThrow("Routine sync held");

      // 5. Wrong target project MUST throw (causes exit 78)
      await expect(
        startSupervisedWorkerProcess(
          basePorts(opensAt - 15 * 60_000, {
            readMetadata: async () => ({ ...metadata, project: "malignant-metro" }),
          }),
          stop.signal,
        ),
      ).rejects.toThrow("Routine sync held");

      // 6. Forbidden secret env var MUST throw (causes exit 78)
      await expect(
        startSupervisedWorkerProcess(
          basePorts(opensAt - 15 * 60_000, {
            env: {
              K_SERVICE: supervisedTarget.service,
              K_REVISION: revision,
              PORT: "8080",
              GARMIN_API_KEY: "forbidden-env-secret",
            },
          }),
          stop.signal,
        ),
      ).rejects.toThrow("Routine sync held");
    } finally {
      stop.abort();
      rmSync(baseDir, { recursive: true, force: true });
    }
  });

  it("exits with code 78 when launched as a process with a forbidden secret env var", () => {
    const res = spawnSync(
      process.execPath,
      [
        "--experimental-transform-types",
        "--disable-warning=ExperimentalWarning",
        "--import",
        "./tools/garmin-hosted/bootstrap.mjs",
        "./tools/garmin-supervised/workerEntry.mts",
      ],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        env: {
          ...process.env,
          GARMIN_API_KEY: "forbidden-env-secret",
        },
        timeout: 10_000,
      },
    );
    expect(res.status).toBe(78);
  });
});
