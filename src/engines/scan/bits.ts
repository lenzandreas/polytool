// Black and white pages with one bit per pixel, a fraction of the size of a JPEG.
import { zlibSync } from 'fflate';
import type { Pixels } from '../ink';

/** A page packed the way PNG and PDF both understand: rows with PNG filter "Up", deflated. */
export interface BitPage {
  bits: Uint8Array;
  width: number;
  height: number;
}

export function packBits({ data, width, height }: Pixels): BitPage {
  const row = Math.ceil(width / 8);
  const plain = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) if (data[(y * width + x) * 4] > 127) plain[y * row + (x >> 3)] |= 128 >> (x & 7);
  }
  const raw = new Uint8Array((row + 1) * height);
  for (let y = 0; y < height; y++) {
    const at = y * (row + 1);
    raw[at] = 2;
    for (let i = 0; i < row; i++) raw[at + 1 + i] = plain[y * row + i] - (y ? plain[(y - 1) * row + i] : 0);
  }
  return { bits: zlibSync(raw, { level: 9 }), width, height };
}

export function bitsToPng({ bits, width, height }: BitPage): Uint8Array {
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head[8] = 1; // bits per pixel; the zeros after it mean grey, deflate, no interlacing
  const parts = [Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10), chunk('IHDR', head), chunk('IDAT', bits), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length + 12);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  let crc = ~0;
  for (let i = 4; i < data.length + 8; i++) {
    crc ^= out[i];
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(data.length + 8, ~crc >>> 0);
  return out;
}
