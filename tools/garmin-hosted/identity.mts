import type { GoogleAuth } from "google-auth-library";

export function workerIdentity(auth: GoogleAuth, projectId: string, role: "stage" | "read" | "acquire" | "claim") {
  const principal = "gar-live-" + role + "@" + projectId + ".iam.gserviceaccount.com";
  let cached: { token: string; expires: number } | undefined;
  return {
    principal,
    async accessToken(signal: AbortSignal) {
      signal.throwIfAborted();
      if (cached && cached.expires > Date.now() + 45_000) return cached.token;
      const token = await auth.getAccessToken();
      signal.throwIfAborted();
      if (!token) throw new Error("Worker identity unavailable");
      const result = await fetch("https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/" + principal + ":generateAccessToken", {
        method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ scope: [role === "stage" || role === "read" ? "https://www.googleapis.com/auth/devstorage.read_write" : "https://www.googleapis.com/auth/cloud-platform"], lifetime: "600s" }),
      });
      if (!result.ok) {
        void result.body?.cancel().catch(() => undefined);
        throw new Error("Worker identity unavailable");
      }
      const value = await result.json();
      const expires = Date.parse(value.expireTime);
      if (typeof value.accessToken !== "string" || !Number.isFinite(expires)) throw new Error("Worker identity unavailable");
      cached = { token: value.accessToken, expires };
      return cached.token;
    },
  };
}
