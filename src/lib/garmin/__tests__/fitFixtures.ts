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
