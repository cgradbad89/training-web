import { createPublicKey, verify } from "node:crypto";
import { parseProviderJson, providerObject, utf8 } from "../../src/lib/garmin/providerResponses";
import { requireR1, type Release } from "../../src/lib/garmin/routineContracts.server";

function decode(raw: string) {
  const bytes = Buffer.from(raw,"base64url");
  requireR1(bytes.length && bytes.toString("base64url") === raw);
  return bytes;
}

// Same Google ID token boundary as the supervised verifier, with no legacy
// principal, optional subject, ambient discovery or caller-selected key URL.
export function ownerCaller(release: Pick<Release,"audience"|"subject"|"invokerPrincipal"|"issuer">, now: () => number, transport: typeof fetch) {
  return async (token: string, audience: string, parent: AbortSignal) => {
    const signal = AbortSignal.any([parent,AbortSignal.timeout(3000)]);
    signal.throwIfAborted();
    const parts = token.split(".");
    requireR1(token.length <= 8192 && parts.length === 3 && audience === release.audience);
    const [header,body,sig] = parts;
    const { kid,alg,typ } = providerObject(parseProviderJson(utf8(decode(header))));
    const claims = providerObject(parseProviderJson(utf8(decode(body))));
    requireR1(alg === "RS256" && typeof kid === "string" && /^[\w-]{1,128}$/.test(kid) &&
      (typ === undefined || typ === "JWT") && claims.aud === audience && claims.iss === release.issuer &&
      claims.email_verified === true && claims.email === release.invokerPrincipal && claims.sub === release.subject);
    const response = await transport("https://www.googleapis.com/oauth2/v3/certs",{
      signal, redirect:"error", cache:"no-store", credentials:"omit",
    });
    requireR1(response.status === 200 && !response.redirected && response.body);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        signal.throwIfAborted();
        size += item.value.length;
        requireR1(size <= 65536);
        chunks.push(item.value);
      }
    } finally { void reader.cancel().catch(() => {}); }
    const { keys } = providerObject(parseProviderJson(utf8(Buffer.concat(chunks))));
    requireR1(Array.isArray(keys) && keys.length <= 32);
    const found = keys.map(providerObject).filter(k => k.kid === kid);
    requireR1(found.length === 1);
    const { kty,n,e,use } = found[0];
    requireR1(kty === "RSA" && found[0].alg === "RS256" && use === "sig" &&
      typeof n === "string" && decode(n).length >= 256 && n.length <= 683 && e === "AQAB");
    const key = createPublicKey({key:{kty,n,e},format:"jwk"});
    requireR1(verify("RSA-SHA256",Buffer.from(header+"."+body,"ascii"),key,decode(sig)));
    const { iat,exp,nbf } = claims;
    const at = now();
    requireR1(!signal.aborted && typeof iat === "number" && typeof exp === "number" &&
      Number.isSafeInteger(iat) && Number.isSafeInteger(exp) && iat > 0 && exp-iat <= 3600 &&
      iat*1000 <= at && at < exp*1000 &&
      (nbf === undefined || (typeof nbf === "number" && Number.isSafeInteger(nbf) && nbf*1000 <= at)));
    return { issuer:claims.iss, subject:claims.sub, email:claims.email, audience, expires:exp*1000, verified:true };
  };
}
