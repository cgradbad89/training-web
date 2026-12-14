import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";

export const contentSecurityPolicy = [
  "default-src 'none'", "connect-src 'self'", "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'", "font-src 'self'", "img-src 'self' data: blob:",
  "worker-src 'none'", "frame-src 'none'", "frame-ancestors 'none'", "form-action 'none'",
  "object-src 'none'", "base-uri 'none'",
].join("; ");

const disallowedContent = [
  /firestore\.googleapis\.com/i, /securetoken\.googleapis\.com/i,
  /identitytoolkit\.googleapis\.com/i, /firebaseio\.com/i,
  /googleapis\.com\/auth\//i, /oidc\.vercel\.com/i, /ai-gateway\.vercel\.sh/i,
  /connectapi\.garmin\.com/i, /archive-api\.open-meteo\.com/i,
  /tile\.openstreetmap\.org/i, /maps\.googleapis\.com/i,
  /budget-web-rose\.vercel\.app/i, /training-web-rho\.vercel\.app/i,
  /fixture-secret-canary/i,
];

export async function verifyExport(root) {
  const entries = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => !entry.isDirectory())
    .map((entry) => ({ entry, file: join(entry.parentPath, entry.name) }))
    .sort((left, right) => left.file.localeCompare(right.file, "en"));
  const digest = createHash("sha256");
  for (const { entry, file } of entries) {
    const path = relative(root, file).split(sep);
    if (!entry.isFile() || path[0] === "api" ||
        !/\.(?:html|js|css|txt|json|svg|ico|png|woff2)$/.test(entry.name)) {
      throw new Error(`Unexpected generated artifact: ${path.join("/")}`);
    }
    const content = await readFile(file);
    digest.update(path.join("/") + "\0" + createHash("sha256").update(content).digest("hex") + "\n");
    if (/\.(?:html|js|css|txt|json|svg)$/.test(entry.name) &&
        disallowedContent.some((pattern) => pattern.test(content.toString("utf8")))) {
      throw new Error(`A service or credential marker reached the generated artifact: ${path.join("/")}`);
    }
  }
  for (const route of ["login", "dashboard", "health", "settings", "annual-insights", "routes"]) {
    await readFile(join(root, route + ".html"));
  }
  const sha = digest.digest("hex");
  console.log(`Verified ${entries.length} generated artifact files. SHA-256 ${sha}. No service route or scanned provider/credential marker.`);
  return sha;
}

export async function verifySealedExport(root) {
  const expected = (await readFile(join(root, "..", ".verified-export"), "utf8")).trim();
  const actual = await verifyExport(root);
  if (!/^[a-f0-9]{64}$/.test(expected) || actual !== expected) {
    throw new Error("The static fixture changed after verification.");
  }
  return actual;
}
