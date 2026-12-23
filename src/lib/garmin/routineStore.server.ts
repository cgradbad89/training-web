import { firestoreRevisionInstant, millisecondInstant } from "./routineFirestoreTime.server";
import {
  digest,
  requireR1,
  type Ledger,
  type Policy,
  type RoutineStore,
  type ReadScope,
  type Interval,
  type Attempt,
  type Search,
} from "./routineContracts.server";
import { readRoutinePendingHold, routineRelease } from "./routineOperationalHold.server";
import { routineEasternDay } from "./routineManualAdmission.server";
import { derive, readRoutineTicket } from "./routinePrivateRows.server";

export type Row = { value: string; revision: string };
export type Mutation = { path: string; value: string; expected?: string };
export type Transaction = {
  get(paths: string[]): Promise<Map<string, Row>>;
  commitOnce(writes: Mutation[], beforeSend: () => void): Promise<void>;
};
export type Broker = {
  database: string;
  transact<T>(write: boolean, run: (tx: Transaction) => Promise<T>): Promise<T>;
};
export function emptyLedger(p: Policy): Ledger {
  return {
    policyHash: digest(p),
    paused: false,
    fence: 0,
    version: 0,
    lastMs: p.opensAt,
    barrier: null,
    active: null,
    current: null,
    latest: null,
    searches: {},
    intents: {},
    commands: {},
    claims: {},
    epochs: {},
    days: {},
    aliases: {},
    mappings: {},
    reverse: {},
    heads: {},
    tombstones: [],
    discoveryDays: {},
  };
}
export const ownerRoot = (uid: string) => "garminPrivateRoutineOwners/" + derive("owner-slot", uid);
const pageSize = 100;
const rowLimit = 196608;
const key = (v: string) => {
  requireR1(typeof v === "string" && /^[\w-]{1,128}$/.test(v) && !Object.hasOwn(Object.prototype, v));
  return v;
};
function encode(v: unknown) {
  const body = JSON.stringify({ v: 1, data: v });
  requireR1(Buffer.byteLength(body) <= rowLimit);
  return body;
}
export function routineStore(p: Policy, broker: Broker): RoutineStore {
  const uid = key(p.ownerUid),
    owner = ownerRoot(uid) + "/",
    root = "garminPrivate/" + uid + "/";
  requireR1(broker.database === p.database && /^[a-z][a-z0-9-]{2,62}$/.test(p.database));
  const authority = owner + "authority/",
    meta = authority + "control",
    slot = authority + "active",
    guard = authority + "operationalGuard";
  const epochKey = derive("epoch", uid, p.epoch);
  const claim = (id: string) => derive("canonical-claim", uid, p.accountLineage, id);
  const direct = (id: string) =>
    "garminDirectClaims/" + digest(["direct-active-garmin-claim-v1", uid, p.accountLineage, id]);
  const searchPath = (ref: string) => owner + "discoveryUsage/" + key(ref);
  const cmd = (k: string) => owner + "commands/" + key(k);
  const page = (n: number) => root + "intervalPages/" + n;
  const journal = (k: string) => root + "publicationJournal/" + key(k);
  const days = new Set([routineEasternDay(p.endsAt - 1)]);
  requireR1(p.endsAt > p.opensAt && p.endsAt - p.opensAt <= 7 * 86400000);
  for (let t = p.opensAt; t < p.endsAt; t += 43200000) days.add(routineEasternDay(t));
  const dayKeys = Array.from(days, (d) => derive("date", uid, d));
  async function load(tx: Transaction, scope: ReadScope = {}) {
    const cache = new Map<string, Row>(),
      seen = new Set<string>();
    async function get(paths: string[]) {
      const missing = [...new Set(paths)].filter((path) => !seen.has(path));
      for (let n = 0; n < missing.length; n += 64) {
        const batch = missing.slice(n, n + 64);
        requireR1(seen.size + batch.length <= 640);
        const rows = await tx.get(batch);
        for (const [path, row] of rows) {
          requireR1(
            batch.includes(path) &&
              firestoreRevisionInstant(row.revision) !== undefined &&
              Buffer.byteLength(row.value) <= rowLimit,
          );
          cache.set(path, row);
        }
        batch.forEach((path) => seen.add(path));
      }
    }
    function read(path: string) {
      requireR1(seen.has(path));
      const row = cache.get(path);
      if (!row) return;
      const raw = JSON.parse(row.value);
      requireR1(raw.v === 1 && encode(raw.data) === row.value);
      return raw.data;
    }
    const revision = (path: string) => {
      const r = cache.get(path);
      requireR1(r);
      return r.revision;
    };
    const s = emptyLedger(p);
    const epoch = owner + "epochs/" + epochKey,
      searchIndex = owner + "searchEpochs/" + epochKey;
    const intentPath = scope.intent && owner + "intents/" + key(scope.intent);
    const selectionPath = scope.selection && owner + "selections/" + key(scope.selection);
    await get([
      meta,
      slot,
      guard,
      ...(scope.controlOnly
        ? []
        : [
            epoch,
            searchIndex,
            ...dayKeys.map((k) => owner + "days/" + k),
            ...Array.from(days, (d) => owner + "discoveryDays/" + d),
            ...(intentPath ? [intentPath] : []),
            ...(selectionPath ? [selectionPath] : []),
          ]),
    ]);
    const control = read(meta);
    const marker = owner + "transitions/" + epochKey;
    await get([marker]);
    if (control) requireR1(read(marker)?.next === digest(p));
    if (scope.transitionApproval!==undefined)
      requireR1(control && scope.controlOnly && read(marker)?.approval===scope.transitionApproval);
    let count = 0;
    if (control) {
      requireR1(
        control.policyHash === digest(p) &&
          read(guard) &&
          read(slot) &&
          Number.isSafeInteger(control.count) &&
          control.count >= 0 &&
          control.count <= 3200,
      );
      count = control.count;
      const { version, paused, barrier, lastMs, current, latest, held } = control;
      const { active, fence } = read(slot);
      requireR1(
        [fence, lastMs, version].every(Number.isSafeInteger) &&
          typeof paused === "boolean" &&
          typeof held === "boolean",
      );
      Object.assign(s, {
        version,
        paused,
        barrier,
        lastMs,
        current,
        latest,
        held,
        active,
        fence,
        guard: read(guard),
        controlRevisions: { guard: revision(guard), active: revision(slot) },
      });
    } else requireR1(!cache.size);
    if (scope.controlOnly) return { s, save: undefined };
    if (read(epoch)) s.epochs[epochKey] = read(epoch);
    for (const k of dayKeys) if (read(owner + "days/" + k) !== undefined) s.days[k] = read(owner + "days/" + k);
    for (const d of days)
      if (read(owner + "discoveryDays/" + d) !== undefined)
        s.discoveryDays![d] = read(owner + "discoveryDays/" + d);
    const indexed: string[] = read(searchIndex) ?? [];
    requireR1(Array.isArray(indexed) && indexed.length <= 14 && new Set(indexed).size === indexed.length);
    function charges(refs: string[], carry?: string) {
      const day = carry && derive("date", uid, carry);
      const totals = Object.entries(s.days)
        .filter(([k]) => !carry || k === day)
        .sort();
      const searches = Object.entries(s.discoveryDays!)
        .filter(([d]) => !carry || d === carry)
        .sort();
      return digest([carry ? null : (s.epochs[epochKey] ?? null), totals, searches, refs]);
    }
    requireR1(!control || control.charges === charges(indexed));
    const refs = new Set(indexed);
    if (scope.intent && intentPath && read(intentPath)) s.intents[scope.intent] = read(intentPath);
    for (const ref of [s.latest, s.current, scope.search, selectionPath && read(selectionPath)?.ref])
      if (ref) refs.add(key(ref));
    const pagePaths = Array.from({ length: Math.ceil(count / pageSize) }, (_, i) => page(i));
    await get([...Array.from(refs, searchPath), ...pagePaths]);
    const intervals: Interval[] = pagePaths.flatMap((path) => {
      const values = read(path);
      requireR1(Array.isArray(values) && values.length <= pageSize);
      return values;
    });
    requireR1(
      intervals.length === count &&
        new Set(intervals.map((x) => x.id)).size === count &&
        intervals.every(
          (x) =>
            key(x.id) &&
            key(x.key) &&
            Number.isSafeInteger(x.start) &&
            Number.isSafeInteger(x.end) &&
            x.end > x.start &&
            typeof x.removed === "boolean",
        ) &&
        (!control || control.indexDigest === digest(intervals)),
    );
    s.intervals = intervals;
    const keys = new Set<string>();
    if (s.active) keys.add(key(s.active));
    for (const ref of refs) {
      const q: Search = read(searchPath(ref));
      requireR1(q && q.ref === ref && q.pages.length <= 4);
      s.searches[ref] = q;
      if (q.key) keys.add(key(q.key));
      if (q.existing) keys.add(key(q.existing));
    }
    // Pending publication is not a member of qualified history. Use the
    // server updateTime of the settled slot to exclude a late clear as well.
    const unsettled = new Set<string>();
    if (s.active) unsettled.add(s.active);
    const release = routineRelease(s.guard, uid);
    if (
      release?.terminalFence &&
      firestoreRevisionInstant(revision(guard))! >= millisecondInstant(release.releaseBefore)
    )
      unsettled.add(release.commandKey);
    if (scope.workout || scope.offset !== undefined) {
      const relevant = intervals
        .filter((x) =>
          scope.workout
            ? x.id === scope.workout
            : !x.removed && !unsettled.has(x.key) && x.start >= scope.from! && x.start < scope.through!,
        )
        .sort((a, b) => a.id.localeCompare(b.id));
      const offset = scope.offset ?? 0;
      for (const entry of relevant.slice(offset, offset + 20)) keys.add(entry.key);
      s.nextOffset = offset + 20 < relevant.length ? offset + 20 : null;
    }
    s.unsettled = unsettled;
    const current = s.current ? s.searches[s.current] : undefined;
    const candidates =
      current && !current.key ? current.pages.flatMap((x) => x.rows.map((r) => claim(r.activityId))) : [];
    await get(candidates.map((k) => owner + "claims/" + k));
    for (const k of candidates) {
      const row = read(owner + "claims/" + k);
      if (row) {
        const t = readRoutineTicket(row, uid);
        requireR1(t.claimKey === k);
        s.claims[k] = t;
        keys.add(t.commandKey);
      }
    }
    requireR1(keys.size <= 40);
    await get(
      [...keys].flatMap((k) => [
        cmd(k),
        journal(k),
        owner + "completions/" + k,
        root + "withdrawals/" + k,
        owner + "recoveryJournal/" + k,
        ...(p.database==="training-garmin-private" ? [owner+"rejections/"+k, owner+"eligibility/"+k] : []),
      ]),
    );
    const pending = readRoutinePendingHold(s.guard, uid);
    if (pending && !s.active) {
      const selected = Object.values(s.searches).find(
        (q) => q.selection?.selected.dispatchId === pending.dispatchId,
      )?.selection?.selected;
      requireR1(selected && pending.claimKey === claim(selected.activityId) && pending.epoch === p.epoch);
      const k = key(pending.commandKey);
      const absent = [
        cmd(k),
        journal(k),
        owner + "claims/" + pending.claimKey,
        direct(selected.activityId),
        owner + "completions/" + k,
        owner + "publications/" + k,
      ];
      await get(absent);
      requireR1(absent.every((path) => !cache.has(path)));
      s.unreserved = k;
    }
    const tickets = [...keys].map((k) => {
      const t = readRoutineTicket(read(cmd(k)), uid);
      requireR1(t.commandKey === k && claim(t.activityId) === t.claimKey);
      return t;
    });
    await get(tickets.flatMap((t) => [direct(t.activityId), owner + "claims/" + t.claimKey]));
    for (const t of tickets) {
      const k = t.commandKey,
        body = read(direct(t.activityId)),
        pub = read(journal(k));
      requireR1(
        body && body.ticketHash === digest(t) && digest(read(owner + "claims/" + t.claimKey)) === digest(t),
      );
      const { ticketHash, ...state } = body;
      requireR1(ticketHash);
      const a: Attempt = { ...state, ticket: t, reservationRevision: revision(cmd(k)) };
      requireR1(a.reservationRevision === revision(owner + "claims/" + t.claimKey));
      if (s.active === k) {
        a.guardRevision = revision(guard);
        requireR1(
          firestoreRevisionInstant(a.guardRevision)! < firestoreRevisionInstant(a.reservationRevision)! &&
            a.reservationRevision === revision(slot) &&
            digest(s.guard) === digest(a.pending),
        );
      }
      if (a.prepared) a.accepted = revision(direct(t.activityId));
      if (p.database==="training-garmin-private") a.decision = read(owner + "eligibility/" + k);
      if (a.decision) {
        a.decisionRevision = revision(owner + "eligibility/" + k);
        if (a.decision.payload.state!=="eligible")
          requireR1(!pub && !a.meterSeal && !a.exact && !a.prepared && !a.proofs.length);
      }
      if (p.database==="training-garmin-private") a.rejected = read(owner + "rejections/" + k);
      if (a.rejected) requireR1(!pub && a.decision?.payload.state==="ineligible" && !a.proofs.length &&
        !a.prepared && !a.meterSeal && !a.exact && a.rejected.proof===digest(a.decision) && s.active!==k);
      a.quarantine = read(owner + "recoveryJournal/" + k);
      a.withdrawn = read(root + "withdrawals/" + k);
      a.receipt = read(owner + "completions/" + k);
      if (pub) {
        requireR1(a.prepared && pub.workoutId === a.workoutId && pub.claimKey === t.claimKey);
        a.publication = pub;
        a.published = true;
        a.revision = revision(journal(k));
        const index = intervals.find((x) => x.id === a.workoutId);
        requireR1(
          index &&
            index.key === k &&
            index.start === pub.startMs &&
            index.end === pub.endMs &&
            index.removed === !!(a.withdrawn || a.quarantine),
        );
        s.heads[a.workoutId] = k;
        s.reverse[a.workoutId] = key(pub.canonicalKey);
        if (a.receipt) {
          a.completionRevision = revision(owner + "completions/" + k);
          if (!a.quarantine && firestoreRevisionInstant(a.completionRevision)! >= millisecondInstant(t.cutoff))
            s.held = true;
        }
      } else requireR1(!a.receipt && !a.withdrawn);
      s.commands[k] = a;
      s.claims[t.claimKey] = t;
    }
    const mappingPaths = Object.values(s.reverse).map((k) => root + "activityMappings/" + k);
    await get(mappingPaths);
    for (const k of Object.values(s.reverse)) {
      const m = read(root + "activityMappings/" + k);
      requireR1(m && m.canonicalKey === k);
      s.mappings[k] = m;
    }
    const initialRefs = new Set(Object.keys(s.searches));
    function encodeRows() {
      const docs = new Map<string, string>();
      function put(path: string, data: unknown) {
        requireR1(!docs.has(path) && path.split("/").every(key));
        docs.set(path, encode(data));
      }
      const { policyHash, version, paused, barrier, lastMs, current, latest, active, fence } = s;
      put(slot, { active, fence });
      put(guard, s.guard ?? { state: "ready", ownerUid: uid, sequence: 0 });
      for (const [k, v] of Object.entries(s.intents)) put(owner + "intents/" + key(k), v);
      for (const [k, v] of Object.entries(s.epochs)) put(owner + "epochs/" + key(k), v);
      for (const [k, v] of Object.entries(s.days)) put(owner + "days/" + key(k), v);
      for (const [d, v] of Object.entries(s.discoveryDays!)) put(owner + "discoveryDays/" + d, v);
      for (const [k, v] of Object.entries(s.aliases)) put(root + "activityAliases/" + key(k), v);
      const updated = [...indexed, ...Object.keys(s.searches).filter((ref) => !initialRefs.has(ref))];
      requireR1(updated.length <= 14);
      put(searchIndex, updated);
      for (const q of Object.values(s.searches)) {
        put(searchPath(q.ref), q);
        if (q.complete) put(owner + "discoveryReceipts/" + q.ref, { hash: q.complete, through: q.through });
        if (q.selection) put(owner + "selections/" + q.selection.ref, { ref: q.ref, hash: digest(q.selection) });
      }
      for (const [k, a] of Object.entries(s.commands)) {
        const {
          ticket,
          ref,
          pending,
          workoutId,
          dispatched,
          started,
          acquired, decision,
          steps,
          bytes,
          proofs,
          exact,
          meterSeal,
          prepared,
          publication: pub,
          receipt,
          withdrawn,
          rejected,
          quarantine,
        } = a;
        put(cmd(k), ticket);
        put(owner + "claims/" + ticket.claimKey, s.claims[ticket.claimKey]);
        if (decision) put(owner + "eligibility/" + k,decision);
        put(direct(ticket.activityId), {
          ticketHash: digest(ticket),
          ref,
          pending,
          workoutId,
          dispatched,
          started,
          acquired,
          steps,
          bytes,
          proofs,
          exact,
          meterSeal,
          prepared,
        });
        if (rejected) put(owner + "rejections/" + k,rejected);
        if (quarantine) {
          put(owner + "recoveryJournal/" + k, quarantine);
          put(owner + "recoveryReceipts/" + quarantine.permit, k);
        }
        if (!pub) continue;
        const entry = {
          id: workoutId,
          key: k,
          start: pub.startMs,
          end: pub.endMs,
          removed: !!(withdrawn || quarantine),
        };
        const i = intervals.findIndex((x) => x.id === workoutId);
        if (i < 0) {
          requireR1(intervals.length < 3200);
          intervals.push(entry);
        } else intervals[i] = entry;
        put(root + "activityMappings/" + pub.canonicalKey, s.mappings[pub.canonicalKey]);
        put(root + "workoutClaims/" + workoutId, s.reverse[workoutId]);
        put(root + "workouts/" + workoutId, {
          key: k,
          generation: pub.detailGeneration,
          revision: pub.headRevision,
        });
        put(root + "publicationJobs/" + k, { command: pub.commandHash, manifestHash: pub.manifestHash });
        put(journal(k), pub);
        put(owner + "publications/" + k, pub.terminal);
        put(root + "visibility/" + workoutId, {
          key: k,
          settled: !!receipt,
          quarantined: !!quarantine,
          withdrawn: withdrawn ?? null,
        });
        if (receipt) put(owner + "completions/" + k, receipt);
        if (withdrawn) put(root + "withdrawals/" + k, withdrawn);
      }
      for (let i = 0; i < intervals.length; i += pageSize)
        put(page(i / pageSize), intervals.slice(i, i + pageSize));
      for (const ref of s.tombstones) put(owner + "tombstones/" + key(ref), { ref, fence, version });
      if (!control) put(marker, { next: policyHash, epoch: epochKey });
      if (s.guardRetired) {
        put(owner + "recoveryJournal/" + key(s.guardRetired.command), s.guardRetired);
        put(owner + "recoveryReceipts/" + key(s.guardRetired.permit), s.guardRetired.command);
      }
      if (s.transition) {
        put(owner + "transitions/" + key(s.transition.epoch), s.transition);
        put(owner + "searchEpochs/" + key(s.transition.epoch), []);
      }
      put(meta, {
        charges: s.transition ? charges([], s.transition.carryDay) : charges(updated),
        policyHash,
        version,
        paused,
        barrier,
        lastMs,
        current,
        latest,
        held: !!s.held,
        count: intervals.length,
        indexDigest: digest(intervals),
      });
      return docs;
    }
    const before = encodeRows();
    await get([...before.keys()]);
    if (control) {
      requireR1(read(searchIndex) !== undefined);
      for (const [path, value] of before)
        if (path !== meta && path !== searchIndex) requireR1(cache.get(path)?.value === value);
      for (const [k, a] of Object.entries(s.commands))
        if (a.publication) {
          for (const path of [
            owner + "publications/" + k,
            root + "workouts/" + a.workoutId,
            root + "workoutClaims/" + a.workoutId,
            root + "activityMappings/" + a.publication.canonicalKey,
            root + "publicationJobs/" + k,
          ])
            requireR1(a.revision === revision(path));
          if (a.receipt && !a.withdrawn && !a.quarantine)
            requireR1(a.completionRevision === revision(root + "visibility/" + a.workoutId));
        }
    }
    async function save(beforeSend: () => void) {
      const docs = encodeRows(),
        writes: Mutation[] = [];
      await get([...docs.keys()]);
      for (const [path, value] of docs) {
        const row = cache.get(path);
        requireR1(!row || before.has(path));
        if (row?.value === value) continue;
        requireR1(
          !row ||
            (before.has(path) &&
              (path.startsWith(authority) ||
                path === searchIndex ||
                path.startsWith(owner + "days/") ||
                path.startsWith(owner + "epochs/") ||
                path.startsWith(owner + "discoveryDays/") ||
                path.startsWith(owner + "discoveryUsage/") ||
                path.startsWith(root + "intervalPages/") ||
                path.startsWith(root + "visibility/") ||
                path.startsWith("garminDirectClaims/"))),
        );
        writes.push({ path, value, expected: row?.revision });
      }
      requireR1(writes.length <= 48);
      await tx.commitOnce(writes, beforeSend);
    }
    return { s, save };
  }
  return {
    database: p.database,
    read: (scope) => broker.transact(false, async (tx) => (await load(tx, scope)).s),
    once: (guard, mutate, scope) =>
      broker.transact(true, async (tx) => {
        const { s, save } = await load(tx, scope);
        requireR1(save);
        const result = mutate(s);
        await save(guard);
        return result;
      }),
  };
}
