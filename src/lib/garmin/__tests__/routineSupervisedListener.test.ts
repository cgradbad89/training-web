// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { expect, it } from "vitest";
import * as contracts from "../routineContracts.server";

const repo = createRequire(import.meta.url);
const firestore = createRequire(repo.resolve("@google-cloud/firestore"));
const gax = createRequire(firestore.resolve("google-gax"));
const { credentials }: typeof import("@grpc/grpc-js") = gax("@grpc/grpc-js");
const service_url = "https://listener.invalid/google.firestore.v1.Firestore";
const listen = { service_url, method_name: "Listen" };
type HeaderSource = { getRequestHeaders(url?: string): Promise<Headers | Record<string, string>> };

// Expose the private factory only in this in-memory module. Keep its real constructor
// call and cache, without needing a live signed registration or loading either SDK.
const source = readFileSync(new URL("../routineSupervisedRegistration.server.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const loadFactory = compileFunction(outputText + "\nreturn getSupervisedFirestoreClient;", ["require", "exports"]);

function listener(client: HeaderSource) {
  class Firestore {
    constructor(readonly settings: {
      projectId: string;
      databaseId: string;
      authClient: { getRequestHeaders(url?: string): Promise<Record<string, string>> };
    }) {}
  }
  const modules = new Map<string, unknown>([
    ["./routineContracts.server", contracts],
    ["google-auth-library", { ExternalAccountClient: { fromJSON: () => client } }],
    ["@google-cloud/firestore", { Firestore }],
  ]);
  const getClient: (supplier: () => string) => Firestore = loadFactory(
    (id: string) => modules.get(id) ?? {}, {},
  );
  const db = getClient(() => "fixture");
  expect(getClient(() => "unused") === db).toBe(true);
  expect(db.settings.projectId).toBe(contracts.supervisedTarget.project);
  expect(db.settings.databaseId).toBe(contracts.supervisedTarget.database);
  return db.settings.authClient;
}

function metadata(client: ReturnType<typeof listener>) {
  return credentials.createFromGoogleCredential(client).generateMetadata(listen);
}

it("delivers Fetch authorization and additional metadata via Firestore's nested gRPC adapter", async () => {
  const fields = { authorization: "Bearer fixture", "x-goog-user-project": "fixture-project" };
  const control = await metadata({ getRequestHeaders: async () => fields });
  expect(control.get("authorization")[0] === fields.authorization).toBe(true);
  const client = listener({ getRequestHeaders: async () => new Headers(fields) });
  const result = await metadata(client);
  expect(result.get("authorization")).toHaveLength(1);
  expect(result.get("authorization")[0] === fields.authorization).toBe(true);
  expect(result.get("x-goog-user-project")).toEqual([fields["x-goog-user-project"]]);
});

it("preserves native records and never adds missing authorization", async () => {
  const fields = { "x-goog-user-project": "fixture-project", entries: "also-a-header" };
  const client = listener({ getRequestHeaders: async () => fields });
  expect((await client.getRequestHeaders()) === fields).toBe(true);
  const result = await metadata(client);
  expect(result.get("authorization")).toHaveLength(0);
  expect(result.get("entries")).toEqual(["also-a-header"]);
  const authorized = { ...fields, authorization: "Bearer record" };
  const delivered = await metadata(listener({ getRequestHeaders: async () => authorized }));
  expect(delivered.get("authorization")[0] === authorized.authorization).toBe(true);
});

it("forwards the URL and refreshes on the original receiver without stale fallback", async () => {
  const failure = new Error("fixture refresh failed");
  class Source {
    #requests: (string | undefined)[] = [];
    get count() { return this.#requests.length; }
    urls() { return this.#requests; }
    async getRequestHeaders(url?: string) {
      this.#requests.push(url);
      if (this.count === 3) throw failure;
      return new Headers({ authorization: "Bearer fixture-" + this.count });
    }
  }
  const source = new Source();
  const original = source.getRequestHeaders;
  const client = listener(source);
  const calls = credentials.createFromGoogleCredential(client);
  const generate = () => calls.generateMetadata(listen);
  for (const n of [1, 2]) {
    const result = await generate();
    expect(result.get("authorization")[0] === "Bearer fixture-" + n).toBe(true);
  }
  await expect(generate()).rejects.toBe(failure);
  expect(source.getRequestHeaders === original).toBe(true);
  expect(client).toBeInstanceOf(Source);
  if (client instanceof Source) {
    expect(client.count).toBe(3);
    expect(client.urls()).toEqual([service_url, service_url, service_url]);
  }
});
