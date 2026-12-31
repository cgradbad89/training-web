import { initializeApp } from "firebase/app";
import { buildDeployment } from "./deployment";
import {
  connectFirestoreEmulator,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from "firebase/firestore";
import { getAuth, connectAuthEmulator, type Auth } from "firebase/auth";

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? "placeholder",
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ?? "",
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "",
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET ?? "",
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID ?? "",
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID ?? "",
};

// Live ES module bindings are populated by the one auth observer, before
// authorized children and their Firestore readers can mount. Imports are inert.
export let db: Firestore;
export let auth: Auth;

type Client = { auth: Auth; db: Firestore; project: string; local: boolean };
const state = globalThis as typeof globalThis & { __trainingClient?: Client };

export function clientAuth(): Auth {
  const mode = buildDeployment();
  const local = mode === "local";
  const project = firebaseConfig.projectId;
  if (typeof window === "undefined" || (!local && mode !== "production") ||
      !project || (!local && (project !== "malignant-metro" ||
        !firebaseConfig.authDomain || !firebaseConfig.apiKey || firebaseConfig.apiKey === "placeholder"))) {
    throw new Error("Training client unavailable");
  }
  const cached = state.__trainingClient;
  if (cached) {
    if (cached.project !== project || cached.local !== local) throw new Error("Training client mismatch");
    db = cached.db;
    auth = cached.auth;
    return auth;
  }

  const app = initializeApp(firebaseConfig);
  const firestore = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
  const identity = getAuth(app);
  if (local) {
    connectFirestoreEmulator(firestore, "localhost", 8080);
    connectAuthEmulator(identity, "http://localhost:9099", { disableWarnings: true });
  }
  state.__trainingClient = { auth: identity, db: firestore, project, local };
  db = firestore;
  auth = identity;
  return auth;
}
