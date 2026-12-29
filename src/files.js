import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

const MAX_INPUT_BYTES = { image: 20 * 1024 * 1024, video: 500 * 1024 * 1024 };
const PREVIEW_MAX_BYTES = 500 * 1024;
const PREVIEW_MAX_PIXELS = 20e6; // decoding 4K+/8K in pure JS would be slow and memory-hungry
const PREVIEW_EDGE = 1024;

// Detects the type from the content. This also ensures that only real media files
// are ever uploaded, whatever path the model passes in.
export function sniff(b) {
  const ascii = (from, to) => b.toString('latin1', from, to);
  if (b.length < 12) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (/^(heic|heix|hevc|mif1|msf1)$/.test(brand)) return 'image/heic';
    if (brand === 'avif') return null;
    return brand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  }
  if (b.readUInt32BE(0) === 0x1a45dfa3) return 'video/webm';
  return null;
}

export function resolvePath(p) {
  let s = p.trim().replace(/^"(.*)"$/, '$1');
  if (s === '~' || /^~[\\/]/.test(s)) s = path.join(os.homedir(), s.slice(1));
  return path.resolve(s);
}

export async function readMedia(p, kind) {
  const file = resolvePath(p);
  let stat;
  try {
    stat = await fs.stat(file);
  } catch {
    throw new Error(`File not found: ${file}. The path must exist on the computer running this server.`);
  }
  if (!stat.isFile()) throw new Error(`Not a file: ${file}`);
  if (stat.size > MAX_INPUT_BYTES[kind]) {
    throw new Error(`${file} is too large (limit ${MAX_INPUT_BYTES[kind] / 1024 / 1024} MB)`);
  }
  const bytes = await fs.readFile(file);
  const mimeType = sniff(bytes);
  if (!mimeType?.startsWith(`${kind}/`)) throw new Error(`${file} is not a supported ${kind} file`);
  return { bytes, mimeType };
}

const EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
};

export function safeName(text) {
  const base = text
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '');
  // CON, NUL, COM1 ... are reserved device names on Windows
  return !base || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base) ? `media-${base}`.replace(/-$/, '') : base;
}

// Never overwrites: "wx" fails on an existing file and the next number is tried.
export async function save(dir, name, bytes, declaredType) {
  await fs.mkdir(dir, { recursive: true });
  const mimeType = sniff(bytes) ?? declaredType;
  const ext = EXT[mimeType] ?? 'bin';
  for (let n = 1; ; n++) {
    const file = path.join(dir, `${name}${n > 1 ? `-${n}` : ''}.${ext}`);
    try {
      await fs.writeFile(file, bytes, { flag: 'wx' });
      return { file, mimeType };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
}

function pixelCount(bytes, mimeType) {
  if (mimeType === 'image/png') return bytes.readUInt32BE(16) * bytes.readUInt32BE(20);
  for (let i = 2; i + 9 < bytes.length; ) {
    if (bytes[i] !== 0xff) return Infinity;
    const marker = bytes[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return bytes.readUInt16BE(i + 5) * bytes.readUInt16BE(i + 7);
    }
    i += 2 + bytes.readUInt16BE(i + 2);
  }
  return Infinity;
}

// Small inline copy so Claude can see the result (tool results are limited to ~1 MB).
export function preview(bytes, mimeType) {
  if (!['image/png', 'image/jpeg'].includes(mimeType)) return null;
  if (bytes.length <= PREVIEW_MAX_BYTES) return { data: bytes, mimeType };
  try {
    if (pixelCount(bytes, mimeType) > PREVIEW_MAX_PIXELS) return null;
    const src = mimeType === 'image/png'
      ? PNG.sync.read(bytes)
      : jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 1024 });
    const scale = Math.min(1, PREVIEW_EDGE / Math.max(src.width, src.height));
    const width = Math.max(1, Math.round(src.width * scale));
    const height = Math.max(1, Math.round(src.height * scale));
    const out = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
      const y0 = Math.floor((y * src.height) / height);
      const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * src.height) / height));
      for (let x = 0; x < width; x++) {
        const x0 = Math.floor((x * src.width) / width);
        const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * src.width) / width));
        let r = 0, g = 0, b = 0, n = 0;
        for (let sy = y0; sy < y1; sy++) {
          for (let sx = x0; sx < x1; sx++) {
            const i = (sy * src.width + sx) * 4;
            const a = src.data[i + 3] / 255; // JPEG has no alpha: blend onto white
            r += src.data[i] * a + 255 * (1 - a);
            g += src.data[i + 1] * a + 255 * (1 - a);
            b += src.data[i + 2] * a + 255 * (1 - a);
            n++;
          }
        }
        const o = (y * width + x) * 4;
        out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
      }
    }
    for (const quality of [80, 55, 30]) {
      const { data } = jpeg.encode({ data: out, width, height }, quality);
      if (data.length <= PREVIEW_MAX_BYTES) return { data: Buffer.from(data), mimeType: 'image/jpeg' };
    }
    return null;
  } catch {
    return null; // the preview is optional, the saved file is what counts
  }
}
