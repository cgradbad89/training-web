import { getVercelOidcTokenSync } from "@vercel/oidc";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { bearer, cachedAccess, deadline, json, now, scopes, type Google } from "./ownerCloud.server";
import { digest, exact, requireR1 } from "./routineContracts.server";
import { ownerOrigin, ownerProject } from "./routineOwnerAuthority.server";
import type { Trust } from "./ownerHost.server";
import { ownerCaller } from "../../../tools/garmin-private-worker/ownerCaller.mts";

const project = "prj_4SL79DFdWu56fzRrLSzxCQeA8fRd";
const team = "folstromjohn-1883s-projects";
const iam = "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/";
const cloud = "https://www.googleapis.com/auth/";

type WebIdentity = Pick<Trust, "provider" | "web"> & { callers?: Pick<Trust["callers"], "web"> };

export function webIdentity(trust: WebIdentity) {
  const assertion = getVercelOidcTokenSync();
  requireR1(assertion && assertion.length <= 16384 && assertion.split(".").length === 3);
  const claims = JSON.parse(Buffer.from(assertion.split(".")[1], "base64url").toString("utf8"));
  const sha = process.env.VERCEL_GIT_COMMIT_SHA;
  const fresh = () =>
    Number.isSafeInteger(claims.exp) &&
    claims.exp * 1000 > now() &&
    (!("nbf" in claims) || (Number.isSafeInteger(claims.nbf) && claims.nbf * 1000 <= now()));
  requireR1(
    process.env.VERCEL === "1" &&
      process.env.VERCEL_ENV === "production" &&
      sha &&
      /^[a-f0-9]{40}$/.test(sha) &&
      claims.iss === "https://oidc.vercel.com/" + team &&
      claims.aud === "https://vercel.com/" + team &&
      claims.owner_id === "team_tsBCiUJBISkxn8eXQuT6EXkx" &&
      claims.project_id === project &&
      claims.environment === "production" &&
      /^dpl_[A-Za-z0-9]+$/.test(claims.deployment_id) &&
      fresh(),
  );
  // Only an exchange against the independently pinned provider authenticates the claims.
  let sts: { token: string; until: number } | undefined;
  async function federate(signal: AbortSignal) {
    requireR1(fresh());
    if (sts && sts.until > now() + 30000) return sts.token;
    const start = now();
    const result = await json(
      "https://sts.googleapis.com/v1/token",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
          audience: trust.provider,
          scope: cloud + scopes.cloud,
          requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
          subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
          subject_token: assertion,
        }),
      },
      signal,
    );
    requireR1(
      result.token_type === "Bearer" &&
        result.issued_token_type === "urn:ietf:params:oauth:token-type:access_token" &&
        Number.isSafeInteger(result.expires_in) &&
        result.expires_in > 30 &&
        result.expires_in <= 3600 &&
        fresh(),
    );
    sts = { token: bearer(result.access_token), until: start + 1000 * result.expires_in };
    return sts.token;
  }
  async function issue(principal: string, method: string, body: object, signal: AbortSignal) {
    const token = await federate(signal);
    return json(
      iam + encodeURIComponent(principal) + ":" + method,
      {
        method: "POST",
        body: JSON.stringify(body),
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      },
      signal,
    );
  }
  const google: Google = {
    access: cachedAccess(async (scope, signal) => {
      requireR1(scope !== "create");
      const value = await issue(
        trust.web,
        "generateAccessToken",
        { scope: [cloud + scopes[scope]], lifetime: "600s" },
        signal,
      );
      exact(value, "accessToken expireTime");
      const expires = Date.parse(value.expireTime);
      requireR1(expires <= now() + 601000);
      return { token: value.accessToken, expires };
    }),
    async id(audience, parent) {
      const signal = deadline(parent);
      requireR1(/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.run\.app$/.test(audience));
      requireR1(trust.callers);
      const { email, subject } = trust.callers.web;
      const value = await issue(email, "generateIdToken", { audience, includeEmail: true }, signal);
      exact(value, "token");
      const verified = await ownerCaller(
        { audience, subject, invokerPrincipal: email, issuer: "https://accounts.google.com" },
        now,
        fetch,
      )(bearer(value.token), audience, signal);
      requireR1(verified.expires > now() + 30000);
      return value.token;
    },
  };
  return {
    google,
    deploymentId: claims.deployment_id,
    assertionIsCurrent: fresh,
    observedWeb: () => {
      requireR1(sts && sts.until > now() && fresh());
      return { sha, origin: ownerOrigin, project, environment: "production" };
    },
  };
}

// Use a dedicated Firebase verifier with token revocation checks. No default app.
export async function firebaseOwner(trust: WebIdentity, identity: () => Google = () => webIdentity(trust).google) {
  requireR1(!process.env.FIREBASE_AUTH_EMULATOR_HOST);
  const name = "r1-" + digest(trust);
  const app =
    getApps().find((a) => a.name === name) ??
    initializeApp(
      {
        projectId: ownerProject,
        credential: {
          async getAccessToken() {
            const access_token = await identity().access("auth", AbortSignal.timeout(4000));
            return { access_token, expires_in: 30 };
          },
        },
      },
      name,
    );
  return { verifyIdToken: (token: string) => getAuth(app).verifyIdToken(token, true) };
}
