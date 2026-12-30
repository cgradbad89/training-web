import { afterEach, beforeEach, vi } from "vitest";

// Exercise the existing route contracts behind the new deployment boundary.
// Individual tests still supply their own mocked identity and data services.
beforeEach(() => {
  vi.stubEnv("TW_BUILD_DEPLOYMENT", "production");
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("VERCEL_TARGET_ENV", "production");
  vi.stubEnv("VERCEL_GIT_COMMIT_REF", "main");
});
afterEach(() => vi.unstubAllEnvs());
