import { type IncomingMessage, type ServerResponse } from "node:http";
import { metadataGoogle } from "../../src/lib/garmin/ownerCloud.server";
import { requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { ownerCaller } from "./ownerCaller.mts";

export const account = (name: string) => "r1-owner-" + name + "@malignant-metro.iam.gserviceaccount.com";
export function environment(name: string, pattern: RegExp) {
  const value = process.env[name];
  requireR1(value && pattern.test(value));
  return value;
}

const cloudRunURL = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.run\.app$/;
export async function serviceIdentity(role: "worker" | "coverage", expectedService: string, signal: AbortSignal) {
  const google = metadataGoogle();
  const observed = await google.observe(signal);
  requireR1(observed.service === expectedService && observed.email === account(role) && observed.region === "us-east1");
  const audience = environment("GARMIN_D27_AUDIENCE", cloudRunURL);
  const uid = environment("GARMIN_D27_OWNER_UID", /^[A-Za-z0-9_-]{1,128}$/);
  return { google, audience, uid };
}

export function verifyCaller(email: string, subject: string, audience: string) {
  return (request: IncomingMessage, signal: AbortSignal) => {
    const header = request.headers.authorization;
    requireR1(typeof header === "string" && /^Bearer [\w.-]{1,8192}$/.test(header) &&
      request.method === "POST" && request.headers["content-type"] === "application/json" &&
      !request.headers["content-encoding"]);
    return ownerCaller({ audience, invokerPrincipal: email, subject, issuer: "https://accounts.google.com" }, Date.now, fetch)(
      header.slice(7), audience, signal,
    );
  };
}

export async function requestJson(request: IncomingMessage, signal: AbortSignal, limit: number): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) {
    signal.throwIfAborted();
    requireR1(Buffer.isBuffer(part) && (size += part.length) <= limit);
    parts.push(part);
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
}
export function reply(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "private, no-store" });
  response.end(JSON.stringify(body));
}

export function coverageURL() {
  return environment("GARMIN_D27_COVERAGE_URL", cloudRunURL);
}
