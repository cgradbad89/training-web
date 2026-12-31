import { afterEach, expect, it, vi } from "vitest";
const sdk = vi.hoisted(() => ({
  app: vi.fn(() => ({})), auth: vi.fn(() => ({})), store: vi.fn(() => ({})),
  authEmulator: vi.fn(), dbEmulator: vi.fn(), cert: vi.fn(), admin: vi.fn(() => ({})),
}));
vi.mock("firebase/app", () => ({ initializeApp: sdk.app }));
vi.mock("firebase/firestore", () => ({
  connectFirestoreEmulator: sdk.dbEmulator, initializeFirestore: sdk.store,
  persistentLocalCache: vi.fn(), persistentMultipleTabManager: vi.fn(),
}));
vi.mock("firebase/auth", () => ({ getAuth: sdk.auth, connectAuthEmulator: sdk.authEmulator }));
vi.mock("firebase-admin/app", () => ({ initializeApp: sdk.admin, cert: sdk.cert }));
vi.mock("firebase-admin/firestore", () => ({ getFirestore: sdk.store }));
vi.mock("firebase-admin/auth", () => ({ getAuth: sdk.auth }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.resetModules();
  Reflect.deleteProperty(globalThis, "__trainingClient");
  Reflect.deleteProperty(globalThis, "__trainingAdmin");
});

it("never initializes Preview clients or falls back to ambient credentials", async () => {
  vi.stubEnv("TW_BUILD_DEPLOYMENT", "preview");
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("NEXT_PUBLIC_USE_PROD_FIRESTORE", "true");
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "malignant-metro");
  const client = await import("../firebase");
  const admin = await import("../firebaseAdmin");
  expect(client.clientAuth).toThrow();
  expect(admin.getAuth).toThrow();
  expect(admin.getFirestore).toThrow();
  for (const fn of Object.values(sdk)) expect(fn).not.toHaveBeenCalled();
});

it("defers client initialization to auth and connects both emulators once", async () => {
  vi.stubEnv("TW_BUILD_DEPLOYMENT", "local");
  vi.stubEnv("NEXT_PUBLIC_USE_PROD_FIRESTORE", "true");
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "demo-training");
  const client = await import("../firebase");
  expect(sdk.app).not.toHaveBeenCalled();
  expect(client.clientAuth()).toBe(client.clientAuth());
  expect(sdk.app).toHaveBeenCalledOnce();
  expect(sdk.dbEmulator).toHaveBeenCalledWith(client.db, "localhost", 8080);
  expect(sdk.authEmulator).toHaveBeenCalledOnce();
});

it("requires separate loopback hosts for local Admin and never adopts a live project", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("TW_BUILD_DEPLOYMENT", "local");
  const project = "demo-training";
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", project);
  vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", JSON.stringify({
    project_id: project, private_key: "mock", client_email: "fixture@example.invalid",
  }));
  const admin = await import("../firebaseAdmin");
  expect(admin.getAuth).toThrow();
  vi.stubEnv("FIREBASE_AUTH_EMULATOR_HOST", "127.0.0.1:9099");
  admin.getAuth();
  vi.stubEnv("FIRESTORE_EMULATOR_HOST", "remote.invalid:8080");
  expect(admin.getFirestore).toThrow();
  vi.stubEnv("FIRESTORE_EMULATOR_HOST", "localhost:8080");
  admin.getFirestore();
  expect(sdk.admin).toHaveBeenCalledOnce();
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "malignant-metro");
  expect(admin.getAuth).toThrow();
  expect(admin.getFirestore).toThrow();
});

it("uses only explicit production configuration and checks admission even after caching", async () => {
  vi.stubEnv("TW_BUILD_DEPLOYMENT", "production");
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "malignant-metro");
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN", "demo.invalid");
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_API_KEY", "mock");
  const client = await import("../firebase");
  const admin = await import("../firebaseAdmin");
  for (const invalid of [undefined, "invalid", "{}", '{"project_id":"demo-test"}']) {
    vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", invalid);
    expect(admin.getAuth).toThrow("Training Admin unavailable");
  }
  expect(sdk.admin).not.toHaveBeenCalled();
  vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", JSON.stringify({
    project_id: "malignant-metro", private_key: "mock", client_email: "fixture@example.invalid",
  }));
  admin.getAuth();
  vi.resetModules();
  (await import("../firebaseAdmin")).getFirestore();
  client.clientAuth();
  expect(sdk.cert).toHaveBeenCalledOnce();
  expect(sdk.admin).toHaveBeenCalledOnce();
  expect(sdk.dbEmulator).not.toHaveBeenCalled();
  vi.stubEnv("VERCEL_ENV", "preview");
  expect(admin.getFirestore).toThrow();
});
