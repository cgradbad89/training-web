// Single-run local interlock. No credential, provider access or command dispatch.
// The designated operator authenticates the original chat message and re-reads
// state independently. Local files cannot authenticate a human or prove a write.
import { createHash } from "node:crypto";
import { readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { digest, exact, requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { encodeBackupValue, isHiddenCopy, newYorkDay, type ReplaceEvidence } from "../../src/utils/appleRunReplacement";
import { createPrivateFile, privateDirectory, privateRead } from "./d29Backup.mts";
import { approvedRecovery, type Selection } from "./d29Recovery.mts";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const fingerprint = (s: unknown) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const validDay = (s: string) => /^2026-(11-30|12-(0[1-9]|1[0-9]|20))$/.test(s);
type Group = {
  fromDate: string; throughDate: string; sources: string[]; originals: string[];
  content: string; opens: number; closes: number;
};
type Manifest = {
  schema: "GAR-HISTORY-TARGETED-01/v1"; run: string; thread: string; code: string;
  ownerUid: string; ownerAccount: string; issued: number; initialShared: string;
  protectedDigest: string; groups: Group[]; plan: unknown;
};
type Action = "remove" | "arm" | "link";
type Observation = {
  run: string; manifest: string; code: string; ownerUid: string; ownerAccount: string;
  index: number; action: Action; fromDate: string; throughDate: string;
  sources: string[]; originals: string[]; content: string; protectedDigest: string;
  shared: string; predicted: string; observed: number; idle: boolean; capacity: boolean; sharingOff: boolean;
  proof?: { primary: string; secondary: string; confirmation: string };
};

const eastern = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/New_York", dateStyle: "short", timeStyle: "short",
});
export function easternWindows(groups: Group[]) {
  const when = (ms: number) => eastern.format(ms);
  return groups.map(g => when(g.opens) + " to " + when(g.closes)).join(", ") +
    " Eastern, expiring " + when(groups.at(-1)!.closes) + " Eastern";
}

// A recovery refresh can legitimately lose an invalidated shared cache. Keep
// those values in the shared comparison. Never mask a per-parent dependency.
export function targetContent(selection: Selection) {
  return digest(encodeBackupValue(selection.runs.map(r => ({ ...r, related: (r.related ?? []).filter(d =>
    d.path !== "insights/aggregatedStats" && d.path !== "performanceState/current") }))));
}

function validate(m: Manifest) {
  requireR1(m.schema === "GAR-HISTORY-TARGETED-01/v1" && m.thread && m.thread === process.env.CODEX_THREAD_ID &&
    /^[a-f0-9-]{36}$/.test(m.run) && /^[a-f0-9]{40}$/.test(m.code) &&
    Array.isArray(m.groups) && typeof m.ownerUid === "string" && m.ownerUid && typeof m.ownerAccount === "string" &&
    m.ownerAccount.includes("@") && !m.ownerAccount.endsWith(".gserviceaccount.com") && m.plan && typeof m.plan === "object" && Object.keys(m.plan).length > 0 && fingerprint(m.initialShared) && fingerprint(m.protectedDigest) &&
    Number.isSafeInteger(m.issued) && m.issued > 0 && m.groups.length === 11);
  const parents = m.groups.flatMap(g => g.originals), sources = m.groups.flatMap(g => g.sources);
  requireR1(parents.length === 35 && new Set(parents).size === 35 && sources.length === 14 &&
    new Set(sources).size === 14 && [...parents, ...sources].every(id => typeof id === "string" && id.length > 0));
  const days = new Set<string>();
  let last = m.issued;
  for (const [i, g] of m.groups.entries()) {
    requireR1(Array.isArray(g.sources) && Array.isArray(g.originals) && Number.isSafeInteger(g.opens) && Number.isSafeInteger(g.closes) &&
      g.opens % 60000 === 0 && g.closes % 60000 === 0 && last <= g.opens && g.opens < g.closes &&
      validDay(g.fromDate) && validDay(g.throughDate) && fingerprint(g.content) &&
      (i === 0 ? g.fromDate === "2026-12-12" && g.originals.length === 1 : true) &&
      (i < 8 ? g.fromDate === g.throughDate && g.originals.length > 0 && g.sources.length === 1 :
        g.originals.length === 0 && g.sources.length === [2, 3, 1][i - 8] &&
        Date.parse(g.throughDate) - Date.parse(g.fromDate) === (i === 9 ? 86_400_000 : 0)));
    for (const day of new Set([g.fromDate, g.throughDate])) {
      requireR1(!days.has(day));
      days.add(day);
    }
    last = g.closes;
  }
}

// Keep the owner's verbatim message separate from the manifest. There is no
// approval generator or default affirmative answer.
function consent(text: string, m: Manifest, sha: string) {
  const match = /^I approve GAR-HISTORY-TARGETED-01 run ([a-f0-9-]+), manifest SHA-256 ([a-f0-9]+), for GAR-HISTORY-FINAL in malignant-metro production during ([^.]+)\. I accept the listed losses, source uncertainty, limits and conditional recovery\. I authorize removal of only the 35 listed Apple copies in eight groups, the eight Garmin replacements, six import-only activities, the listed maintenance and sync effects, fresh per-group backup verification, linking and reconciliation\. Start with December 12 and continue automatically only after it passes\. Garmin sharing to Apple Health remains off\.$/.exec(text);
  requireR1(typeof text === "string" && match && match[1] === m.run && match[2] === sha && match[3] === easternWindows(m.groups));
}

function parse(bytes: string) {
  const value = JSON.parse(bytes);
  requireR1(JSON.stringify(value) + "\n" === bytes);
  return value;
}

// Called separately before the corresponding existing CLI invocation. A spent
// marker with no matching reconciliation is a stop, including after a crash.
export function consumeTargetedStep(directory: string, live: Observation) {
  requireR1(directory === join(homedir(), "training-web-audits", "GAR-HISTORY-TARGETED-01", "execution"));
  privateDirectory(directory);
  requireR1(realpathSync(directory) === directory && !readdirSync(directory).includes("STOP"));
  const read = (name: string) => privateRead(join(directory, name));
  const bytes = read("manifest.json"), sha = hash(bytes);
  const m: Manifest = parse(bytes);
  validate(m);
  const decisionBytes = read("decision-2.json");
  const decision = parse(decisionBytes);
  exact(decision, "received message");
  const now = Date.now();
  requireR1(sha === live.manifest && m.run === live.run && m.code === live.code &&
    m.ownerUid === live.ownerUid && m.ownerAccount === live.ownerAccount &&
    Number.isSafeInteger(decision.received) && m.issued < decision.received && decision.received <= now &&
    Number.isSafeInteger(live.observed) && decision.received <= live.observed &&
    live.observed <= now && now - live.observed < 60_000 && live.idle === true &&
    live.sharingOff === true && live.capacity === true && m.protectedDigest === live.protectedDigest);
  consent(decision.message, m, sha);
  const g = m.groups[live.index];
  requireR1(Number.isInteger(live.index) && g && now >= g.opens && now < g.closes &&
    g.fromDate === live.fromDate && g.throughDate === live.throughDate && live.content === g.content &&
    isDeepStrictEqual(live.sources, g.sources) && isDeepStrictEqual(live.originals, g.originals));

  let shared = m.initialShared;
  for (const [index, group] of m.groups.entries()) {
    for (const action of group.originals.length ? ["remove", "arm", "link"] : ["arm"]) {
      const key = index + "-" + action;
      const stamp = { sha, key, shared, decision: hash(decisionBytes) };
      if (index === live.index && action === live.action) {
        requireR1(live.shared === shared && fingerprint(live.predicted));
        if (action === "remove") {
          const proof = live.proof;
          requireR1(proof && dirname(proof.primary) !== dirname(proof.secondary) &&
            realpathSync(proof.primary) === proof.primary && realpathSync(proof.secondary) === proof.secondary);
          const evidence: ReplaceEvidence = { ownerUid: m.ownerUid, ownerAccount: m.ownerAccount,
            fromDate: g.fromDate, throughDate: g.throughDate, onlyDate: g.fromDate };
          const selection = approvedRecovery(proof.primary, evidence, proof.confirmation);
          requireR1(isDeepStrictEqual(selection, approvedRecovery(proof.secondary, evidence, proof.confirmation)) &&
            privateRead(proof.primary) === privateRead(proof.secondary) &&
            privateRead(proof.primary + ".verified") === privateRead(proof.secondary + ".verified") &&
            targetContent(selection) === g.content &&
            isDeepStrictEqual(selection.runs.map(r => r.workoutId), g.originals) &&
            selection.runs.every((r, i) => newYorkDay(r.startMs) === g.fromDate &&
              isHiddenCopy(r) === (i < selection.runs.length - 1)));
        } else requireR1(live.proof === undefined);
        requireR1(Date.now() < g.closes && Date.now() - live.observed < 60_000);
        createPrivateFile(join(directory, key + ".spent"), JSON.stringify({ ...stamp, predicted: live.predicted }) + "\n");
        return;
      }
      const spent = parse(read(key + ".spent"));
      requireR1(isDeepStrictEqual(spent, { ...stamp, predicted: spent.predicted }));
      const result = parse(read(key + ".result"));
      if (result.outcome !== "pass") throw Error("Prior step not reconciled");
      exact(result, "sha key before predicted after outcome evidence");
      requireR1(result.sha === sha && result.key === key && result.before === shared &&
        fingerprint(result.evidence) && fingerprint(result.after) &&
        spent.predicted === result.predicted && result.predicted === result.after);
      shared = result.after;
    }
  }
  throw Error("Unlisted operation");
}
