import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const project = join(here, ".project");

export function allowsLocalExport(env, args) {
  // The checkout defines a separate local artifact. Hosted environments require
  // separately reviewed deployment entry points and currently fail closed.
  return args.length === 1 && args[0] === "--local"
    && !["VERCEL", "VERCEL_ENV", "VERCEL_TARGET_ENV", "VERCEL_GIT_COMMIT_REF", "VERCEL_GIT_COMMIT_SHA"]
      .some((key) => Object.hasOwn(env, key));
}

export function buildEnvironment(directory) {
  // No process/application/provider environment is inherited by Next.
  return {
    PATH: "/opt/homebrew/bin:/usr/bin:/bin",
    HOME: join(directory, "home"),
    TMPDIR: join(directory, "tmp"),
    TZ: "America/New_York",
    NODE_ENV: "production",
    NODE_OPTIONS: `--import "${join(here, "network-deny.mjs")}"`,
    NEXT_TELEMETRY_DISABLED: "1",
    TW_FIXTURE_BUILD_CONTEXT: "local-export-v1",
    NEXT_FONT_GOOGLE_MOCKED_RESPONSES: join(directory, "offline-fonts.cjs"),
  };
}

async function write(path, content) {
  const file = join(project, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

const directPages = [
  "dashboard", "runs", "workouts", "health", "routes", "shoes", "plans", "races",
  "personal-insights", "plan-insights", "annual-insights", "settings", "coach",
];

async function exportLocal() {
  await rm(project, { recursive: true, force: true });
  const environment = buildEnvironment(project);
  const fontRoot = join(root, "node_modules/next/dist/next-devtools/server/font");
  const fonts = [["Geist", "geist-latin.woff2"], ["Geist Mono", "geist-mono-latin.woff2"]];
  const responses = {};
  for (const [family, file] of fonts) {
    const path = join(fontRoot, file);
    await readFile(path);
    responses[`https://fonts.googleapis.com/css2?family=${family.replace(" ", "+")}:wght@100..900&display=swap`] =
      `/* latin */\n@font-face { font-family: '${family}'; font-style: normal; font-weight: 100 900; font-display: swap; src: url(${path}) format('woff2'); }`;
  }
  await write("offline-fonts.cjs", `module.exports = ${JSON.stringify(responses)};\n`);
  await mkdir(environment.HOME, { recursive: true });
  await mkdir(environment.TMPDIR, { recursive: true });
  await write("next.config.mjs", await readFile(join(here, "next.config.mjs")));
  await write("postcss.config.mjs", `import { resolve } from "node:path";
export default { plugins: { "@tailwindcss/postcss": { base: resolve("../../..") } } };\n`);
  await write("tsconfig.json", JSON.stringify({
    extends: "../../../tsconfig.json", compilerOptions: { paths: { "@/*": ["../../../src/*"] } },
    include: ["app/**/*.tsx", "next-env.d.ts"],
  }));
  await write("app/layout.tsx", 'export { default, metadata } from "@/app/layout";\n');
  await write("app/page.tsx", 'export { default } from "@/app/page";\n');
  await write("app/login/page.tsx", 'export { FixtureSignIn as default } from "../../../src/fixture/auth";\n');
  await write("app/(app)/layout.tsx", `import { Suspense, type ReactNode } from "react";
import OriginalLayout from "@/app/(app)/layout";
export default function Layout({ children }: { children: ReactNode }) {
  return <Suspense fallback={null}><OriginalLayout>{children}</OriginalLayout></Suspense>;
}\n`);
  for (const page of directPages) {
    await write(`app/(app)/${page}/page.tsx`, `export { default } from "@/app/(app)/${page}/page";\n`);
  }
  await write("app/(app)/runs/[id]/page.tsx", `import { fixtureWorkoutIds } from "../../../../../src/fixture/records";
import OriginalPage from "@/app/(app)/runs/[id]/page";
export default function Page() { return <OriginalPage />; }
export const dynamicParams = false;
export function generateStaticParams() { return fixtureWorkoutIds.map((id) => ({ id })); }\n`);
  await write("app/(app)/workout/[planId]/[weekIndex]/[weekday]/[[...sessionIndex]]/page.tsx", `import { workoutPlanId } from "../../../../../../../../src/fixture/records";
import OriginalPage from "@/app/(app)/workout/[planId]/[weekIndex]/[weekday]/[[...sessionIndex]]/page";
export default function Page() { return <OriginalPage />; }
export const dynamicParams = false;
export function generateStaticParams() {
  return [
    { weekday: "1", sessionIndex: [] },
    { weekday: "1", sessionIndex: ["0"] },
    { weekday: "7", sessionIndex: ["0"] },
  ].map((session) => ({ planId: workoutPlanId, weekIndex: "0", ...session }));
}\n`);
  const result = spawnSync(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "build", project, "--webpack"], {
    cwd: project, env: environment, stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    return;
  }
  const { verifyExport } = await import("./verify.mjs");
  const digest = await verifyExport(join(project, "out"));
  await write(".verified-export", digest + "\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!allowsLocalExport(process.env, process.argv.slice(2))) {
    throw new Error("An explicit local generated-review build is required. Hosted builds are disabled.");
  }
  await exportLocal();
}
