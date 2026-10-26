import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { crc32, createZip, type ZipEntry } from "./zip-writer.js";

const MODIFIED = new Date("2026-10-25T12:34:56.000Z");
const entry = (name: string, text: string): ZipEntry => ({
  name,
  data: Buffer.from(text, "utf8"),
  modifiedAt: MODIFIED,
});

/** A strict reader for the subset the writer produces: it trusts nothing but the central directory. */
function readZip(zip: Buffer): Map<string, Buffer> {
  const endOffset = zip.length - 22;
  expect(zip.readUInt32LE(endOffset)).toBe(0x0605_4b50);
  const count = zip.readUInt16LE(endOffset + 10);
  expect(zip.readUInt16LE(endOffset + 8)).toBe(count);
  let cursor = zip.readUInt32LE(endOffset + 16);
  expect(cursor + zip.readUInt32LE(endOffset + 12)).toBe(endOffset);
  const files = new Map<string, Buffer>();
  for (let index = 0; index < count; index += 1) {
    expect(zip.readUInt32LE(cursor)).toBe(0x0201_4b50);
    const method = zip.readUInt16LE(cursor + 10);
    const checksum = zip.readUInt32LE(cursor + 16);
    const compressedSize = zip.readUInt32LE(cursor + 20);
    const size = zip.readUInt32LE(cursor + 24);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const localOffset = zip.readUInt32LE(cursor + 42);
    const name = zip.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    expect(zip.readUInt32LE(localOffset)).toBe(0x0403_4b50);
    expect(zip.readUInt32LE(localOffset + 14)).toBe(checksum);
    const dataStart =
      localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
    const raw = zip.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    expect(data.length).toBe(size);
    expect(crc32(data)).toBe(checksum);
    files.set(name, Buffer.from(data));
    cursor += 46 + nameLength;
  }
  return files;
}

describe("L-02 createZip", () => {
  it("matches the CRC-32 check value", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf4_3926);
    expect(crc32(Buffer.alloc(0))).toBe(0);
  });

  it("round-trips deflated and stored entries, including non-ASCII names and empty files", () => {
    const big = "personal data row\n".repeat(500);
    const zip = createZip([
      entry("profile.json", big),
      entry("tiny.txt", "x"),
      entry("empty.json", ""),
      entry("sub/ünïcode.json", '{"ok":true}'),
    ]);
    const files = readZip(zip);
    expect([...files.keys()]).toEqual([
      "profile.json",
      "tiny.txt",
      "empty.json",
      "sub/ünïcode.json",
    ]);
    expect(files.get("profile.json")?.toString("utf8")).toBe(big);
    expect(files.get("tiny.txt")?.toString("utf8")).toBe("x");
    expect(files.get("empty.json")?.length).toBe(0);
    expect(files.get("sub/ünïcode.json")?.toString("utf8")).toBe('{"ok":true}');
    // Compressible content really is compressed.
    expect(zip.length).toBeLessThan(big.length / 4);
  });

  it("is deterministic for the same input", () => {
    const entries = [entry("a.json", '{"a":1}'), entry("b.json", '{"b":2}')];
    expect(createZip(entries).equals(createZip(entries))).toBe(true);
  });

  it("refuses names that could escape an extraction directory and duplicate names", () => {
    for (const name of [
      "",
      "/etc/passwd",
      "../x",
      "a/../x",
      "a//b",
      "a\\b",
      "./x",
      "x".repeat(201),
    ]) {
      expect(() => createZip([entry(name, "x")]), name).toThrow("DATA_EXPORT_ENTRY_NAME_INVALID");
    }
    expect(() => createZip([entry("a.json", "1"), entry("a.json", "2")])).toThrow(
      "DATA_EXPORT_ENTRY_NAME_INVALID",
    );
  });
});
