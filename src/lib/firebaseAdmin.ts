import { initializeApp, cert, type App } from "firebase-admin/app";
import { getAuth as adminAuth } from "firebase-admin/auth";
import { getFirestore as adminFirestore } from "firebase-admin/firestore";
import { serverDeployment } from "./deployment.server";

// Separate route bundles can share one SDK registry. Cache only this module's
// own explicitly initialized app across bundles, never an arbitrary SDK app.
type AdminCache = { app: App; project: string; mode: "production" | "local" };
const state = globalThis as typeof globalThis & { __trainingAdmin?: AdminCache };

function adminApp(emulator: string | undefined) {
  const mode = serverDeployment();
  const unavailable = () => new Error("Training Admin unavailable");
  if (mode !== "production" && mode !== "local") throw unavailable();
  if (mode === "local" && !/^(localhost|127\.0\.0\.1):[1-9]\d{0,4}$/.test(emulator ?? "")) throw unavailable();
  const project = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  if (!project || !process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
      (mode === "production" && (project !== "malignant-metro" ||
        process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST)) ||
      (mode === "local" && !project.startsWith("demo-"))) throw unavailable();
  if (state.__trainingAdmin) {
    const cached = state.__trainingAdmin;
    if (cached.project !== project || cached.mode !== mode) throw unavailable();
    return cached.app;
  }
  // Never adopt a default app, a Garmin verifier or application default credentials.
  // Keep parser and SDK error messages (which may include input) out of responses.
  try {
    const account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON ?? "");
    if (account.project_id !== project || !account.private_key || !account.client_email) throw unavailable();
    const app = initializeApp({ credential: cert(account), projectId: project }, "training-admin");
    state.__trainingAdmin = { app, mode, project };
    return app;
  } catch {
    throw unavailable();
  }
}

export const getAuth = () => adminAuth(adminApp(process.env.FIREBASE_AUTH_EMULATOR_HOST));
export const getFirestore = () => adminFirestore(adminApp(process.env.FIRESTORE_EMULATOR_HOST));
