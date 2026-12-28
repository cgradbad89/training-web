import { createHash } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import { crc32, inflateRawSync } from "node:zlib";
import { fitLimits, supportsFitProfile, fitProtocolVersions } from "./fitLimits.mjs";

const endSignature = 0x06054b50;
const directorySignature = 0x02014b50;
const localSignature = 0x04034b50;
const descriptorSignature = 0x08074b50;

class IntakeFailure extends Error {}
function ensure(condition, code = "invalid-archive") {
  if (!condition) throw new IntakeFailure(code);
}

function checkExtraFields(extra) {
  // Only non-path, non-size metadata is admitted. Local and central extras
  // may differ (e.g. the extended timestamp field).
  const allowed = new Set([0x000a, 0x5455, 0x7875]);
  while (extra.length) {
    ensure(extra.length >= 4);
    const kind = extra.readUInt16LE(0);
    const size = extra.readUInt16LE(2);
    ensure(size <= extra.length - 4);
    ensure(allowed.delete(kind), "unsupported-archive");
    extra = extra.subarray(4 + size);
  }
}

function extractFit(zip) {
  ensure(zip.length <= fitLimits.archiveBytes, "limit");
  // Require an exact end record, a single central entry and no leading or
  // trailing material. There is no backwards scan or ambiguous directory.
  const end = zip.length - 22;
  ensure(end >= 46 + 30 && zip.readUInt32LE(end) === endSignature);
  ensure(zip.readUInt16LE(end + 4) === 0 && zip.readUInt16LE(end + 6) === 0 &&
    zip.readUInt16LE(end + 8) === 1 && zip.readUInt16LE(end + 10) === 1 &&
    zip.readUInt16LE(end + 20) === 0);
  const central = zip.readUInt32LE(end + 16);
  ensure(central >= 30 && central + 46 <= end && central + zip.readUInt32LE(end + 12) === end);
  ensure(zip.readUInt32LE(central) === directorySignature && zip.readUInt32LE(0) === localSignature);

  const directory = zip.subarray(central, end);
  const version = directory.readUInt16LE(6);
  const flags = directory.readUInt16LE(8);
  const method = directory.readUInt16LE(10);
  ensure(method === 0 || method === 8, "unsupported-archive");
  ensure(version >= 10 && version <= 20 && (method === 0 || version === 20), "unsupported-archive");
  const allowedFlags = 0x0808 | (method === 8 ? 0x0006 : 0);
  ensure((flags & ~allowedFlags) === 0, "unsupported-archive");
  const attributes = directory.readUInt32LE(38);
  const unixType = attributes >>> 28;
  ensure((attributes & 0xff58) === 0 && (unixType === 0 || unixType === 8), "unsupported-archive");
  ensure(directory.readUInt16LE(32) === 0 && directory.readUInt16LE(34) === 0 &&
    directory.readUInt32LE(42) === 0);

  const nameSize = directory.readUInt16LE(28);
  const extraSize = directory.readUInt16LE(30);
  ensure(46 + nameSize + extraSize === directory.length && nameSize <= 255);
  const name = directory.subarray(46, 46 + nameSize);
  ensure(/^[A-Za-z0-9_][A-Za-z0-9_. -]*\.fit$/i.test(name.toString("latin1")), "unsupported-archive");
  checkExtraFields(directory.subarray(46 + nameSize));

  ensure(zip.readUInt16LE(4) === version && zip.readUInt16LE(6) === flags &&
    zip.readUInt16LE(8) === method && zip.readUInt32LE(10) === directory.readUInt32LE(12) &&
    zip.readUInt16LE(26) === nameSize);
  const extraStart = 30 + nameSize;
  const dataStart = extraStart + zip.readUInt16LE(28);
  ensure(dataStart <= central && name.equals(zip.subarray(30, extraStart)));
  checkExtraFields(zip.subarray(extraStart, dataStart));

  const checksum = directory.readUInt32LE(16);
  const packed = directory.readUInt32LE(20);
  const expanded = directory.readUInt32LE(24);
  const dataEnd = dataStart + packed;
  ensure(packed > 0 && expanded > 0 && dataEnd <= central);
  const descriptor = (flags & 8) !== 0;
  for (const [offset, expected] of [[14, checksum], [18, packed], [22, expanded]]) {
    const local = zip.readUInt32LE(offset);
    ensure(local === expected || (descriptor && local === 0));
  }
  if (descriptor) {
    const size = central - dataEnd;
    ensure(size === 12 || (size === 16 && zip.readUInt32LE(dataEnd) === descriptorSignature));
    const offset = central - 12;
    ensure(zip.readUInt32LE(offset) === checksum && zip.readUInt32LE(offset + 4) === packed &&
      zip.readUInt32LE(offset + 8) === expanded);
  } else {
    ensure(dataEnd === central);
  }

  const maxExpanded = Math.min(packed * fitLimits.expansionRatio, fitLimits.expandedBytes);
  ensure(expanded <= maxExpanded, "limit");
  const compressed = zip.subarray(dataStart, dataEnd);
  let fit = compressed;
  if (method === 8) {
    try {
      const inflated = inflateRawSync(compressed, { maxOutputLength: expanded, info: true });
      ensure(inflated.engine.bytesWritten === packed);
      fit = inflated.buffer;
    } catch (error) {
      // The runtime enforces the ceiling while inflating, even when every ZIP
      // header agrees on an understated size.
      ensure(false, error?.code === "ERR_BUFFER_TOO_LARGE" && expanded === maxExpanded ? "limit" : "invalid-archive");
    }
  }
  ensure(fit.length === expanded && crc32(fit) === checksum);
  return { fit, compressedBytes: packed };
}

function fitCrc(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xa001 : 0);
  }
  return crc;
}

// Wire framing and allocation preflight. This deliberately extracts no
// measurements. The SDK must still independently verify and decode the FIT.
function scanFit(fit, ordinals, source) {
  const header = fit[0];
  const protocolVersion = fit[1];
  const end = fit.length - 2;
  const valid = (condition, code = "invalid-fit") => ensure(condition, code);
  valid(fit.length >= 14 && fit.toString("latin1", 8, 12) === ".FIT");
  valid(header === 12 || header === 14, "unsupported-fit");
  valid(fitProtocolVersions.includes(protocolVersion), "unsupported-fit");
  const fitProfileVersion = fit.readUInt16LE(2);
  // Only legacy outdoor and standalone inspection retain the narrow version list.
  valid(supportsFitProfile(fitProfileVersion, !!(source?.run || source?.routine?.kind)), "unsupported-fit");
  valid(end > header && header + fit.readUInt32LE(4) === end);
  if (header === 14) {
    const crc = fit.readUInt16LE(12);
    valid(crc === 0 || crc === fitCrc(fit.subarray(0, 12)));
  }
  valid(fitCrc(fit.subarray(0, end)) === fit.readUInt16LE(end));

  const widths = new Map([[0, 1], [1, 1], [2, 1], [0x83, 2], [0x84, 2],
    [0x85, 4], [0x86, 4], [7, 1], [0x88, 4], [0x89, 8], [10, 1],
    [0x8b, 2], [0x8c, 4], [13, 1], [0x8e, 8], [0x8f, 8], [0x90, 8]]);
  const sections = new Map([[18, "sessions"], [19, "laps"], [20, "records"], [21, "events"]]);
  const counts = { definitions: 0, messages: 0, fieldValues: 0, sessions: 0, laps: 0, records: 0, events: 0 };
  const definitions = new Array(16);
  let offset = header;
  while (offset < end) {
    const flag = fit[offset++];
    // Compressed timestamp headers and developer fields are held for SDK
    // interoperability evidence before broadening this preflight.
    valid((flag & 0x80) === 0, "unsupported-fit");
    valid((flag & 0x10) === 0);
    const local = flag & 0x0f;
    if (flag & 0x40) {
      valid((flag & 0x20) === 0, "unsupported-fit");
      valid(++counts.definitions <= fitLimits.definitions, "limit");
      valid(offset + 5 <= end && fit[offset] === 0 && fit[offset + 1] <= 1);
      const global = fit[offset + 1] === 0 ? fit.readUInt16LE(offset + 2) : fit.readUInt16BE(offset + 2);
      const fields = fit[offset + 4];
      offset += 5;
      valid(fields > 0 && offset + fields * 3 <= end);
      const seen = new Set();
      let bytes = 0;
      let values = 0;
      for (let i = 0; i < fields; i++) {
        const field = fit[offset++];
        const size = fit[offset++];
        const width = widths.get(fit[offset++]);
        valid(width && size > 0 && size % width === 0 && !seen.has(field));
        seen.add(field);
        bytes += size;
        values += size / width;
      }
      definitions[local] = { global, bytes, values };
      continue;
    }
    valid((flag & 0x20) === 0);
    const layout = definitions[local];
    valid(layout && offset + layout.bytes <= end);
    // The file ID is the first data message and occurs once per FIT frame.
    valid((layout.global === 0) === (counts.messages === 0));
    valid(layout.global !== 206 && layout.global !== 207, "unsupported-fit");
    valid(++counts.messages <= fitLimits.messages, "limit");
    counts.fieldValues += layout.values;
    valid(counts.fieldValues <= fitLimits.fieldValues, "limit");
    const section = sections.get(layout.global);
    if (section) valid(++counts[section] <= fitLimits[section], "limit");
    if (section === "records" || section === "events") ordinals?.[section].push(counts.messages - 1);
    offset += layout.bytes;
  }
  valid(counts.messages > 0);
  return { protocolVersion, fitProfileVersion, counts };
}

try {
  const { bytes, source } = workerData;
  const archive = Buffer.from(bytes);
  const { fit, compressedBytes } = extractFit(archive);
  const ordinals = source ? { records: [], events: [] } : undefined;
  const preflight = scanFit(fit, ordinals, source);
  const evidence = {
    ...preflight,
    archiveBytes: archive.length,
    compressedBytes,
    uncompressedBytes: fit.length,
    archiveSha256: createHash("sha256").update(archive).digest("hex"),
    fitSha256: createHash("sha256").update(fit).digest("hex"),
  };
  if (source) {
    const { decodeFit } = await import("./fitSdkDecoder.mjs");
    parentPort.postMessage(await decodeFit(fit, evidence, ordinals, source));
  } else {
    parentPort.postMessage({ status: "checked", evidence });
  }
} catch (error) {
  parentPort.postMessage({ status: "rejected", code: error instanceof IntakeFailure ? error.message : "worker" });
} finally {
  parentPort.close();
}
