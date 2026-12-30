import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";
import { deployment } from "./src/lib/deployment";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = dirname(fileURLToPath(import.meta.url));

export default function nextConfig(phase: string): NextConfig {
  return {
    env: {
      TW_BUILD_DEPLOYMENT: deployment(process.env, phase === PHASE_DEVELOPMENT_SERVER),
      // Share the deployment identity with client and server gate evaluations.
      NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV: process.env.VERCEL_ENV ?? "",
    },
    // Avoid Next inferring an unrelated parent lockfile as the Turbopack root.
    turbopack: {
      root: repositoryRoot,
    },
    // firebase-admin is external by default and supplies FieldValue. Load the
    // Firestore client from the same installed copy, or it rejects those values.
    serverExternalPackages: ["@google-cloud/firestore"],
    // Keep Next's production build aligned with the repository typecheck gate.
    typescript: {
      tsconfigPath: "tsconfig.build.json",
    },
  };
}
