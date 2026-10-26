import { deflateRawSync } from "node:zlib";

/**
 * L-02: a minimal ZIP writer (no new dependency): deflate entries, CRC-32, central directory.
 * ZIP64 and encryption are deliberately not supported; the file is encrypted as a whole
 * (AES-256-GCM, D-46) and refuses archives beyond the classic 4 GiB / 65,535-entry limits.
 */
export interface ZipEntry {
  readonly name: string;
  readonly data: Buffer;
  /** Fixed so the same input always gives the same bytes (tests compare them). */
  readonly modifiedAt: Date;
}

const MAX_CLASSIC = 0xffff_ffff;
const MAX_ENTRIES = 0xffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1)
      value = value & 1 ? 0xedb8_8320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffff_ffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffff_ffff) >>> 0;
}

/** MS-DOS date/time (local fields are written as UTC so the archive is reproducible). */
function dosDateTime(date: Date): { time: number; day: number } {
  const year = Math.max(date.getUTCFullYear(), 1980);
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    day: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

function assertSafeName(name: string): Buffer {
  if (
    name.length === 0 ||
    name.length > 200 ||
    name.startsWith("/") ||
    name.includes("\\") ||
    name.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error("DATA_EXPORT_ENTRY_NAME_INVALID");
  }
  return Buffer.from(name, "utf8");
}

export function createZip(entries: readonly ZipEntry[]): Buffer {
  if (entries.length > MAX_ENTRIES) throw new Error("DATA_EXPORT_TOO_LARGE");
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (const entry of entries) {
    if (seen.has(entry.name)) throw new Error("DATA_EXPORT_ENTRY_NAME_INVALID");
    seen.add(entry.name);
    const name = assertSafeName(entry.name);
    const compressed = deflateRawSync(entry.data, { level: 9 });
    const deflated = compressed.length < entry.data.length;
    const body = deflated ? compressed : entry.data;
    const method = deflated ? 8 : 0;
    const checksum = crc32(entry.data);
    const { time, day } = dosDateTime(entry.modifiedAt);
    // General-purpose flag bit 11: the name is UTF-8.
    const flags = 0x0800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x0403_4b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x0201_4b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(0, 34);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
    if (offset > MAX_CLASSIC || entry.data.length > MAX_CLASSIC)
      throw new Error("DATA_EXPORT_TOO_LARGE");
  }
  const centralSize = centrals.reduce((total, part) => total + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x0605_4b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  if (offset + centralSize > MAX_CLASSIC) throw new Error("DATA_EXPORT_TOO_LARGE");
  return Buffer.concat([...locals, ...centrals, end]);
}
