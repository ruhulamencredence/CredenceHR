/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// A small ZIP writer, so a chat export (ChatExport.ts) needs no extra package. Files are put in as they are (photos and
// PDFs do not shrink), one at a time, so the server never holds more than one of them. Sizes are known beforehand:
// zipLength() is the exact size of the whole ZIP, sent as Content-Length for the progress bar. No ZIP64: keep the
// whole under 4 GB and 65,535 entries (the export's own limits are far below).

import zlib from "zlib";

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const slowCrc = (b: Buffer) => {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
// Node's own (22.2 and newer) is many times faster.
const crc32 = (b: Buffer): number => (typeof (zlib as any).crc32 === "function" ? (zlib as any).crc32(b) >>> 0 : slowCrc(b));

interface Done { name: Buffer; crc: number; packed: number; size: number; method: number; at: number }

export const zipLength = (entries: { name: string; size: number }[]): number =>
  entries.reduce((sum, e) => sum + 76 + 2 * Buffer.byteLength(e.name) + e.size, 22);

export class ZipWriter {
  private at = 0;
  private done: Done[] = [];
  private time: number;
  private date: number;
  constructor(private write: (chunk: Buffer) => Promise<void> | void, when = new Date()) {
    this.time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
    this.date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  }
  private async put(b: Buffer) {
    this.at += b.length;
    await this.write(b);
  }
  // `deflate`: shrink it (the text parts of an .xlsx).
  async add(name: string, data: Buffer, deflate = false) {
    const body = deflate ? await new Promise<Buffer>((ok, no) => zlib.deflateRaw(data, (e, r) => (e ? no(e) : ok(r)))) : data;
    const d: Done = { name: Buffer.from(name), crc: crc32(data), packed: body.length, size: data.length, method: deflate ? 8 : 0, at: this.at };
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    this.common(h, 4, d);
    this.done.push(d);
    await this.put(Buffer.concat([h, d.name]));
    await this.put(body);
  }
  // The fields the entry's own header and the list at the end share. 0x0800: the name is UTF-8.
  private common(b: Buffer, o: number, d: Done) {
    b.writeUInt16LE(20, o);
    b.writeUInt16LE(0x0800, o + 2);
    b.writeUInt16LE(d.method, o + 4);
    b.writeUInt16LE(this.time, o + 6);
    b.writeUInt16LE(this.date, o + 8);
    b.writeUInt32LE(d.crc, o + 10);
    b.writeUInt32LE(d.packed, o + 14);
    b.writeUInt32LE(d.size, o + 18);
    b.writeUInt16LE(d.name.length, o + 22);
  }
  async end() {
    const from = this.at;
    for (const d of this.done) {
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE(20, 4);
      this.common(c, 6, d);
      c.writeUInt32LE(d.at, 42);
      await this.put(Buffer.concat([c, d.name]));
    }
    const e = Buffer.alloc(22);
    e.writeUInt32LE(0x06054b50, 0);
    e.writeUInt16LE(this.done.length, 8);
    e.writeUInt16LE(this.done.length, 10);
    e.writeUInt32LE(this.at - from, 12);
    e.writeUInt32LE(from, 16);
    await this.put(e);
  }
}
