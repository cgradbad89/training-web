import { crc32, deflateRawSync } from "node:zlib";
import { activityId } from "../providerResponses";

function fitChecksum(bytes: Uint8Array) {
  const table = [0, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
    0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400];
  let crc = 0;
  for (const byte of bytes) {
    crc = (crc >>> 4) ^ table[(crc ^ byte) & 15];
    crc = (crc >>> 4) ^ table[(crc ^ (byte >>> 4)) & 15];
  }
  return crc;
}

export function fitFrame(data: Buffer, profile = 21184, headerSize = 14) {
  const header = Buffer.alloc(headerSize);
  header[0] = headerSize;
  header[1] = 0x10;
  header.writeUInt16LE(profile, 2);
  header.writeUInt32LE(data.length, 4);
  header.write(".FIT", 8, "ascii");
  if (headerSize === 14) header.writeUInt16LE(fitChecksum(header.subarray(0, 12)), 12);
  const frame = Buffer.concat([header, data, Buffer.alloc(2)]);
  frame.writeUInt16LE(fitChecksum(frame.subarray(0, -2)), frame.length - 2);
  return frame;
}

export function definition(local: number, global: number, fields: number[][]) {
  return Buffer.from([0x40 | local, 0, 0, global & 255, global >>> 8, fields.length, ...fields.flat()]);
}

export const fileId = Buffer.concat([definition(15, 0, [[0, 1, 0]]), Buffer.from([15, 4])]);

export function activityFit() {
  const stamp = Buffer.alloc(4);
  stamp.writeUInt32LE(1_100_000_000);
  const record = Buffer.concat([Buffer.from([2]), stamp, Buffer.from([129])]);
  return fitFrame(Buffer.concat([
    fileId,
    definition(1, 18, [[2, 4, 0x86], [5, 1, 0], [7, 4, 0x86], [8, 4, 0x86]]),
    Buffer.concat([Buffer.from([1]), stamp, Buffer.from([1, 0x10, 0x27, 0, 0, 0x10, 0x27, 0, 0])]),
    definition(2, 20, [[253, 4, 0x86], [3, 1, 2]]), record, record,
    definition(3, 21, [[253, 4, 0x86], [0, 1, 0], [1, 1, 0]]),
    Buffer.concat([Buffer.from([3]), stamp, Buffer.from([0, 0])]),
  ]));
}

export type ZipOptions = {
  name?: string;
  method?: number;
  flags?: number;
  attributes?: number;
  count?: number;
  expanded?: number;
  descriptor?: "signed" | "unsigned";
  extra?: Buffer;
  trailingCompressed?: boolean;
  dosTime?: number;
};

export function makeZip(fit: Buffer, options: ZipOptions = {}) {
  const { name = "synthetic.fit", method = 0, flags = 0, attributes = 0, count = 1,
    expanded = fit.length, descriptor, extra = Buffer.alloc(0), trailingCompressed, dosTime = 0 } = options;
  const raw = method === 8 ? deflateRawSync(fit) : fit;
  const compressed = trailingCompressed ? Buffer.concat([raw, Buffer.from([1])]) : raw;
  const fileName = Buffer.from(name);
  const checksum = crc32(fit);
  const local = Buffer.alloc(30);
  const central = Buffer.alloc(46);
  const end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  central.writeUInt32LE(0x02014b50);
  end.writeUInt32LE(0x06054b50);
  central.writeUInt16LE(0x314, 4);
  const bitFlags = flags | (descriptor ? 8 : 0);
  for (const [header, start] of [[local, 4], [central, 6]] as const) {
    header.writeUInt16LE(20, start);
    header.writeUInt16LE(bitFlags, start + 2);
    header.writeUInt16LE(method, start + 4);
    header.writeUInt32LE(dosTime, start + 6);
    if (header === central || !descriptor) {
      header.writeUInt32LE(checksum, start + 10);
      header.writeUInt32LE(compressed.length, start + 14);
      header.writeUInt32LE(expanded, start + 18);
    }
    header.writeUInt16LE(fileName.length, start + 22);
    header.writeUInt16LE(extra.length, start + 24);
  }
  central.writeUInt32LE(attributes, 38);

  const afterData = Buffer.alloc(descriptor ? (descriptor === "signed" ? 16 : 12) : 0);
  if (descriptor) {
    if (descriptor === "signed") afterData.writeUInt32LE(0x08074b50);
    const offset = afterData.length - 12;
    afterData.writeUInt32LE(checksum, offset);
    afterData.writeUInt32LE(compressed.length, offset + 4);
    afterData.writeUInt32LE(expanded, offset + 8);
  }
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(central.length + fileName.length + extra.length, 12);
  end.writeUInt32LE(local.length + fileName.length + extra.length + compressed.length + afterData.length, 16);

  return Buffer.concat([local, fileName, extra, compressed, afterData, central, fileName, extra, end]);
}

export function original(bytes = makeZip(activityFit())) {
  return { activityId: activityId("585858"), contentType: "application/x-zip-compressed" as const, bytes };
}

const sessionFields = [[254, 2, 0x84], [253, 4, 0x86], [2, 4, 0x86], [5, 1, 0], [6, 1, 0],
  [7, 4, 0x86], [8, 4, 0x86], [9, 4, 0x86], [25, 2, 0x84], [26, 2, 0x84]];
const lapFields = [[254, 2, 0x84], [253, 4, 0x86], [2, 4, 0x86], [7, 4, 0x86], [8, 4, 0x86], [9, 4, 0x86]];
const eventFields = [[253, 4, 0x86], [0, 1, 0], [1, 1, 0], [4, 1, 2]];
const recordFields = [[253, 4, 0x86], [0, 4, 0x85], [1, 4, 0x85], [5, 4, 0x86],
  [3, 1, 2], [2, 2, 0x84], [78, 4, 0x86], [6, 2, 0x84], [73, 4, 0x86],
  [4, 1, 2], [53, 1, 2], [7, 2, 0x84], [85, 2, 0x84], [41, 2, 0x84], [39, 2, 0x84], [83, 2, 0x84]];
const activityFields = [[253, 4, 0x86], [1, 2, 0x84]];
const absent = 0xffffffff;
const noCoordinate = 0x7fffffff;

function data(local: number, fields: number[][], values: number[]) {
  const bytes = Buffer.alloc(1 + fields.reduce((sum, [, width]) => sum + width, 0));
  bytes[0] = local;
  let offset = 1;
  for (const [i, [, width, type]] of fields.entries()) {
    if (type === 0x85) bytes.writeIntLE(values[i], offset, width);
    else bytes.writeUIntLE(values[i], offset, width);
    offset += width;
  }
  return bytes;
}

type FixtureOptions = {
  start?: number; kcal?: [number, number]; sessionDynamics?: boolean;
  distance?: number; sport?: number; subtype?: number; reportedSessions?: number;
  secondSession?: boolean; reverseRecords?: boolean; ambiguousPause?: boolean; missingLap?: boolean;
  pauseTimes?: readonly [stop: number, resume: number, terminal?: number];
  repeatRecords?: number; structured?: boolean; routeLess?: boolean; fileType?: number; profile?: number;
};

export function syntheticFit({
  distance = 2221, sport = 1, subtype = 0, reportedSessions = 1, secondSession = false,
  reverseRecords = false, ambiguousPause = false, repeatRecords, structured = false, routeLess = false, fileType = 4,
  start = 1_100_000_000, kcal, sessionDynamics, profile = 21222, pauseTimes = [3, 5], missingLap = false,
}: FixtureOptions = {}) {
  const fields = [...sessionFields];
  if (sessionDynamics) {
    for (const number of [20, 21, 134, 91, 89, 132]) fields.push([number, 2, 0x84]);
  }
  if (kcal) fields.push([11, 2, 0x84], [196, 2, 0x84]);
  const summary = (index: number) => data(0, fields,
    [index, start, start, sport, subtype, 10250, 8250, routeLess ? absent : distance, missingLap ? 0 : 1, 1,
      ...(sessionDynamics ? [0, 350, 11350, 2330, 860, 740] : []), ...(kcal ?? [])]);
  const timer = (time: number, type: number, group = 0) => data(2, eventFields, [start + time, 0, type, group]);
  const denseRecord = data(3, recordFields,
    [start, 0, -(2 ** 30), 0, 0, 2480, 2475, 4200, 0, 82, 64, 0, 11350, 2330, 860, 740]);
  const sparseRecord = (time: number, meters: number, hr: number) => data(3, recordFields,
    [start + time, noCoordinate, noCoordinate, meters, hr, 2480, absent, 3210, absent, 255, 255,
      65535, 65535, 65535, 65535, 65535]);
  const hrOnly = (time: number, hr: number) => data(3, recordFields, [start + time, noCoordinate, noCoordinate, absent,
    hr, 65535, absent, 65535, absent, 255, 255, 65535, 65535, 65535, 65535, 65535]);
  const records = routeLess ? [hrOnly(0, 140), hrOnly(2, 141), hrOnly(10, 143)] :
    [denseRecord, sparseRecord(0, 420, 140), sparseRecord(2, absent, 141), sparseRecord(4, 210, 142), sparseRecord(10, distance, 143)];
  const unknown = [[0, 1, 2]];
  const sessionRows = secondSession ? [summary(7), summary(8)] : [summary(7)];
  const id = Buffer.from(fileId);
  id[id.length - 1] = fileType;
  return fitFrame(Buffer.concat([
    id, definition(0, 18, fields), ...sessionRows,
    ...(missingLap ? [] : [definition(1, 19, lapFields),
      data(1, lapFields, [1, start, start, 10250, 8250, routeLess ? absent : distance])]),
    definition(2, 21, eventFields), timer(0, 0),
    definition(4, 999, unknown), data(4, unknown, [1]),
    definition(3, 20, recordFields),
    ...(repeatRecords === undefined ? reverseRecords ? records.reverse() : records :
      Array.from({ length: repeatRecords }, () => denseRecord)),
    timer(pauseTimes[0], 1), timer(pauseTimes[1], 0, ambiguousPause ? 7 : 0), timer(pauseTimes[2] ?? 10, 4),
    ...(structured ? [definition(5, 26, [[6, 2, 0x84]]), data(5, [[6, 2, 0x84]], [0])] : []),
    definition(6, 34, activityFields), data(6, activityFields, [start, reportedSessions]),
  ]), profile);
}

/** Valid FIT with every normalized Record channel and an independently specified timer. */
export function recordingFit({ start, elapsed, samples, pause }: {
  start: number;
  elapsed: number;
  samples: readonly number[];
  pause?: readonly [stop: number, resume: number];
}) {
  const timer = elapsed - (pause ? pause[1] - pause[0] : 0);
  const activeSecond = (second: number) => pause && second >= pause[1] ? second - (pause[1] - pause[0]) : second;
  const distance = activeSecond(samples.at(-1)!) * 351;
  const event = (second: number, type: number) => data(2, eventFields, [start + second, 0, type, 0]);
  return { timer, distanceM: distance / 100, fit: fitFrame(Buffer.concat([
    fileId, definition(0, 18, sessionFields),
    data(0, sessionFields, [0, start, start, 1, 0, elapsed * 1_000, timer * 1_000, distance, 0, 1]),
    definition(1, 19, lapFields),
    data(1, lapFields, [0, start, start, elapsed * 1_000, timer * 1_000, distance]),
    definition(2, 21, eventFields), event(0, 0),
    definition(3, 20, recordFields),
    ...samples.map((second, i) => {
      const active = activeSecond(second);
      return data(3, recordFields, [
        start + second, 431_212_345 + active * 221, -916_543_211 + active * 301, active * 351,
        132 + i % 34, 3100, 3000 + i % 311, 3510, 3510 + i % 79,
        81 + i % 9, i % 128, 180 + i % 70, 11000 + i % 201, 2300 + i % 101, 800 + i % 97, 700 + i % 51,
      ]);
    }),
    ...(pause ? [event(pause[0], 1), event(pause[1], 0)] : []),
    event(Math.floor(elapsed), 4), definition(6, 34, activityFields), data(6, activityFields, [start, 1]),
  ]), 21222) };
}
