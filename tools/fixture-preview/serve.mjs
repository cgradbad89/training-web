import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { contentSecurityPolicy, verifySealedExport } from "./verify.mjs";

const directory = dirname(fileURLToPath(import.meta.url));
const exported = join(directory, ".project", "out");
const types = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".txt": "text/plain; charset=utf-8", ".json": "application/json",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".png": "image/png", ".woff2": "font/woff2",
};

export function makeReviewServer(root = exported, observe = () => {}) {
  const trustedRoot = resolve(root) + sep;
  return createServer(async (req, res) => {
    res.setHeader("Content-Security-Policy", contentSecurityPolicy);
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    const finish = (status, content = "") => {
      observe({ method: req.method, target: req.url, status });
      res.statusCode = status;
      res.end(req.method === "HEAD" ? undefined : content);
    };
    const address = req.socket.localAddress;
    if (address !== "127.0.0.1" || req.headers.host !== `127.0.0.1:${req.socket.localPort}`) return finish(421);
    if (!["GET", "HEAD"].includes(req.method)) return finish(405);
    let pathname;
    try {
      const rawPath = (req.url ?? "").split("?")[0];
      if (!rawPath.startsWith("/") || rawPath.startsWith("//")) return finish(404);
      pathname = decodeURIComponent(rawPath);
      if (pathname.split("/").some((part) => part === ".." || part === ".") || /[\\\u0000]/.test(pathname)) return finish(404);
    } catch { return finish(404); }
    if (/^\/(?:api|_vercel)(?:\/|$)/i.test(pathname)) return finish(404);
    const route = pathname.replace(/\/$/, "");
    const file = resolve(trustedRoot, "." + (route ? (extname(route) ? route : route + ".html") : "/index.html"));
    if (!file.startsWith(trustedRoot)) return finish(404);
    try {
      if (!(await stat(file)).isFile()) return finish(404);
      const mime = types[extname(file)];
      if (!mime) return finish(404);
      const content = await readFile(file);
      res.setHeader("Content-Type", mime);
      return finish(200, content);
    } catch {
      res.setHeader("Content-Type", types[".html"]);
      return finish(404, await readFile(join(trustedRoot, "404.html")));
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2 || process.env.VERCEL || process.env.VERCEL_ENV) {
    throw new Error("The generated review server is loopback-only.");
  }
  await verifySealedExport(exported);
  makeReviewServer().listen(38123, "127.0.0.1", () => console.log("Generated review at http://127.0.0.1:38123/login/"));
}
