// Only the Next build and the server classify the platform. Never read requests,
// cookies or NEXT_PUBLIC_* flags here. A partial hosting identity is not local.
export type Deployment = "production" | "preview" | "local" | "closed";

export function deployment(env: Record<string, string | undefined>, devServer = false): Deployment {
  // A dev server must never compile live clients from inherited hosting flags.
  if (devServer) {
    return Object.keys(env).some(key => key === "VERCEL" || key.startsWith("VERCEL_")) ? "closed" : "local";
  }
  const { VERCEL: platform, VERCEL_ENV: tier, VERCEL_TARGET_ENV: target } = env;
  if (platform === "1" && (target === undefined || target === tier)) {
    if (tier === "preview") return "preview";
    if (tier === "production" && (env.VERCEL_GIT_COMMIT_REF ?? "main") === "main") return "production";
  }
  return "closed";
}

// Replaced by Next from next.config.ts, including when no platform exists.
// This is a rendering decision only. Server admission independently checks runtime.
export function buildDeployment(): Deployment {
  switch (process.env.TW_BUILD_DEPLOYMENT) {
    case "production": return "production";
    case "preview": return "preview";
    case "local": return "local";
    default: return "closed";
  }
}
