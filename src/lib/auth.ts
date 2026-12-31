import {
  GoogleAuthProvider,
  signInWithPopup,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  type User,
} from "firebase/auth";
import { clientAuth } from "./firebase";
import { clearClientPerformanceSamples } from "@/utils/clientPerformanceStore";

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(clientAuth(), new GoogleAuthProvider());
  return result.user;
}

export async function signOut(): Promise<void> {
  clearClientPerformanceSamples();
  await firebaseSignOut(clientAuth());
}

export function onAuthChange(callback: (user: User | null) => void) {
  try {
    return onAuthStateChanged(clientAuth(), callback);
  } catch {
    // Missing configuration must leave the shell signed out, including on hydration.
    callback(null);
    return () => {};
  }
}
