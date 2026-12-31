import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";
import { deployment } from "./src/lib/deployment";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = dirname(fileURLToPath(import.meta.url));

const fixture = "./tools/fixture-preview/src/fixture/";
const session = fixture + "preview-session.tsx";
const denied = fixture + "denied.tsx";
const previewAliases = {
  "@/contexts/AuthContext": session,
  "@/components/layout/HubBanner": session,
  "@/lib/auth": session,
  "@/lib/firebase": fixture + "firestore.ts",
  "firebase/firestore": fixture + "firestore.ts",
  "firebase/auth": session,
  "@/components/manualActivity/AddActivityButton": denied,
  "@/components/AutoMatchRunner": denied,
  "@/components/PRComputerRunner": denied,
  "@/components/WeatherBackfillRunner": denied,
  "@/hooks/useEnrichTrainingLoads": denied,
  "@/hooks/useClientPerformanceMark": denied,
  "@/utils/clientPerformanceStore": denied,
  "@/lib/weather": denied,
  "@/components/RunMap": denied,
  "@/components/RouteDrawModal": denied,
  "@/components/CreatedRouteDetailModal": denied,
  "@/components/StaticRouteMap": denied,
  "@/components/CreatedRouteCanvas": denied,
};

export default function nextConfig(phase: string): NextConfig {
  const mode = deployment(process.env, phase === PHASE_DEVELOPMENT_SERVER);
  const preview = mode === "preview";
  return {
    env: {
      TW_BUILD_DEPLOYMENT: mode,
      ...(preview ? {
        NEXT_PUBLIC_GARMIN_D27: "false",
        NEXT_PUBLIC_GARMIN_R1_WEB: "false",
        NEXT_PUBLIC_GARMIN_R1_FIXTURE: "false",
        NEXT_PUBLIC_GARMIN_GUARDED_MANUAL: "false",
        NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE: "false",
        NEXT_PUBLIC_ENABLE_MANUAL_PERFORMANCE: "false",
        NEXT_PUBLIC_TRAINING_265_SETTINGS: "false",
        NEXT_PUBLIC_TRAINING_265_API_ORIGIN: "",
      } : {}),
      // Share the deployment identity with client and server gate evaluations.
      NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV: process.env.VERCEL_ENV ?? "",
    },
    // Avoid Next inferring an unrelated parent lockfile as the Turbopack root.
    turbopack: {
      root: repositoryRoot,
      ...(preview ? { resolveAlias: previewAliases } : {}),
    },
    webpack(config) {
      if (preview) {
        for (const [name, file] of Object.entries(previewAliases)) {
          config.resolve.alias[name + "$"] = repositoryRoot + "/" + file;
        }
      }
      return config;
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
