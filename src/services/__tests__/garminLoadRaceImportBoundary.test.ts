import { readdirSync, readFileSync } from "node:fs";
import { join, posix, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const repository = resolve(__dirname, "../../..");
const internalFiles = new Set([
  "src/lib/garmin/exerciseLoadEvidence.ts",
  "src/lib/garmin/racePredictionEvidence.ts",
  "src/services/exerciseLoadReporting.ts",
  "src/services/garminTrainingInsights.ts",
]);
const sourceExtension = /\.[cm]?[jt]sx?$/;
const internalNames = new Set([...internalFiles].map(file => posix.basename(file, ".ts")));
const skippedDirectories = new Set([".git", ".next", ".vercel", ".claude", ".codex", "node_modules", "coverage", "dist", "__tests__"]);

function runtimeFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) {
      return skippedDirectories.has(entry.name) || file === join(repository, "docs") ? [] : runtimeFiles(file);
    }
    return entry.isFile() && sourceExtension.test(entry.name) && !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name) ? [file] : [];
  });
}

function foundationImports(source: string): string[] {
  return ts.preProcessFile(source, true, true).importedFiles.map(({ fileName }) => fileName).filter(specifier => {
    const modulePath = specifier.split(/[?#]/, 1)[0];
    return internalNames.has(posix.basename(modulePath).replace(sourceExtension, ""));
  });
}

it("recognizes aliased, relative, re-exported, lazy, and CommonJS references to the foundations", () => {
  expect(foundationImports(`
    import type { ExerciseLoadReport } from "@/services/exerciseLoadReporting";
    export * from "../services/garminTrainingInsights.js";
    const load = import("../lib/garmin/exerciseLoadEvidence");
    const race = require("../lib/garmin/racePredictionEvidence.ts");
    // import "@/services/garminTrainingInsights";
  `)).toEqual([
    "@/services/exerciseLoadReporting", "../services/garminTrainingInsights.js",
    "../lib/garmin/exerciseLoadEvidence", "../lib/garmin/racePredictionEvidence.ts",
  ]);
});

it("keeps Garmin load and race foundations out of application, script, and tool entry points", () => {
  const files = runtimeFiles(repository).map(file => relative(repository, file).split(sep).join("/"));
  expect(files).toEqual(expect.arrayContaining([...internalFiles]));
  const violations = files.flatMap(path => {
    if (internalFiles.has(path)) return [];
    return foundationImports(readFileSync(join(repository, path), "utf8")).map(specifier => ({ path, specifier }));
  });
  expect(violations).toEqual([]);
});
