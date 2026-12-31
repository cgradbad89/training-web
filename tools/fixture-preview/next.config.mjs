import { fileURLToPath } from "node:url";
import { dirname, resolve, sep } from "node:path";

const project = dirname(fileURLToPath(import.meta.url));
const fixture = resolve(project, "../src/fixture");
const source = resolve(project, "../../../src");
const alias = {
  "@/contexts/AuthContext": "auth.tsx",
  "@/components/layout/HubBanner": "auth.tsx",
  "@/lib/firebase": "firestore.ts",
  "firebase/firestore": "firestore.ts",
  "firebase/auth": "auth.tsx",
  "@/components/AutoMatchRunner": "denied.tsx",
  "@/components/PRComputerRunner": "denied.tsx",
  "@/components/WeatherBackfillRunner": "denied.tsx",
  "@/components/RunMap": "denied.tsx",
  "@/components/RouteDrawModal": "denied.tsx",
  "@/components/CreatedRouteDetailModal": "denied.tsx",
  "@/components/StaticRouteMap": "denied.tsx",
  "@/components/CreatedRouteCanvas": "denied.tsx",
  "@/lib/weather": "denied.tsx",
  "@/hooks/useEnrichTrainingLoads": "denied.tsx",
};

const forbiddenPackages = /^(?:firebase(?:-admin)?|@firebase\/[^/]+|@google-cloud\/[^/]+|google-auth-library|@react-google-maps\/[^/]+|@googlemaps\/[^/]+|ai|@ai-sdk\/[^/]+|@vercel\/(?:oidc|functions|analytics|blob|kv|speed-insights))(?:\/|$)/;
const forbiddenResource = [
  /^app\/api\//,
  /^contexts\/AuthContext\./,
  /^hooks\/useEnrichTrainingLoads\./,
  /^components\/(?:layout\/HubBanner|AutoMatchRunner|PRComputerRunner|WeatherBackfillRunner|RunMap|RouteDrawModal|GoogleMapsProvider|CreatedRouteDetailModal|StaticRouteMap|CreatedRouteCanvas)\./,
  /^app\/\(app\)\/settings\/(?:GarminWorkoutControls|Training265Controls)\./,
  /^lib\/(?:auth|firebase|firebaseAdmin|hubOwnerAuth|weather)\./,
  /\.server\.[jt]sx?$/,
];

class GeneratedReviewBoundary {
  apply(compiler) {
    compiler.hooks.normalModuleFactory.tap("GeneratedReviewBoundary", (factory) => {
      factory.hooks.beforeResolve.tap("GeneratedReviewBoundary", (entry) => {
        if (!entry) return;
        const named = Object.hasOwn(alias, entry.request) && alias[entry.request];
        const settingsControl = /^(?:\.\/)(?:Training265Controls|GarminWorkoutControls)$/.test(entry.request)
          && entry.context === resolve(source, "app/(app)/settings");
        if (named || settingsControl) {
          entry.request = resolve(fixture, named || "denied.tsx");
        } else if (forbiddenPackages.test(entry.request)) {
          throw new Error(`Generated review cannot import ${entry.request}`);
        }
      });
      factory.hooks.afterResolve.tap("GeneratedReviewBoundary", (entry) => {
        const resource = entry?.createData?.resource;
        if (!resource) return;
        if (resource.startsWith(source + sep)) {
          const local = resource.slice(source.length + 1);
          if (forbiddenResource.some((pattern) => pattern.test(local))) {
            throw new Error(`Generated review cannot include ${local}`);
          }
        }
        const dependency = resource.split("/node_modules/").at(-1);
        if (dependency !== resource && forbiddenPackages.test(dependency)) {
          throw new Error(`Generated review cannot include package ${dependency}`);
        }
      });
    });
  }
}

if (process.env.TW_FIXTURE_BUILD_CONTEXT !== "local-export-v1" ||
    ["VERCEL", "VERCEL_ENV", "VERCEL_TARGET_ENV", "VERCEL_GIT_COMMIT_REF", "VERCEL_GIT_COMMIT_SHA"]
      .some((key) => Object.hasOwn(process.env, key))) {
  throw new Error("Use the explicit local generated-review build command.");
}

const config = {
  env: { TW_BUILD_DEPLOYMENT: "local" }, // The guarded local compiler substitutes its own AuthProvider.
  output: "export",
  outputFileTracingRoot: resolve(source, ".."),
  experimental: { cpus: 2, externalDir: true },
  trailingSlash: false,
  images: { unoptimized: true },
  // The normal repository build still checks every original app source. The
  // generated project resolves its SDK-shaped imports at bundling time.
  typescript: { ignoreBuildErrors: true },
  webpack(config) {
    config.resolve.alias["@"] = source;
    config.plugins.push(new GeneratedReviewBoundary());
    return config;
  },
};

export default config;
