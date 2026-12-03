import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const SIZE = 512;
const AREA = SIZE * SIZE;
const SEED = 35;
const AMP = 15;
const CLIP = 2.2;

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng) {
  const out = new Float32Array(AREA);
  for (let i = 0; i < AREA; i += 2) {
    const r = Math.sqrt(-2 * Math.log(1 - rng()));
    const theta = 2 * Math.PI * rng();
    out[i] = r * Math.cos(theta);
    out[i + 1] = r * Math.sin(theta);
  }
  return out;
}

function boxWrap(field, radius) {
  const n = SIZE;
  const width = radius * 2 + 1;
  const mid = new Float32Array(AREA);
  const out = new Float32Array(AREA);
  for (let y = 0; y < n; y++) {
    const row = y * n;
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += field[row + ((k + n) % n)];
    for (let x = 0; x < n; x++) {
      mid[row + x] = sum / width;
      sum += field[row + ((x + radius + 1) % n)] - field[row + ((x - radius + n) % n)];
    }
  }
  for (let x = 0; x < n; x++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += mid[((k + n) % n) * n + x];
    for (let y = 0; y < n; y++) {
      out[y * n + x] = sum / width;
      sum += mid[((y + radius + 1) % n) * n + x] - mid[((y - radius + n) % n) * n + x];
    }
  }
  return out;
}

function film() {
  const white = gaussian(mulberry32(SEED));
  const soft = boxWrap(white, 1);
  const mixed = new Float32Array(AREA);
  for (let i = 0; i < AREA; i++)
    mixed[i] = Math.fround(Math.fround(white[i] * 0.8) + soft[i] * 0.6);
  let mean = 0;
  for (let i = 0; i < AREA; i++) mean += mixed[i];
  mean /= AREA;
  let variance = 0;
  for (let i = 0; i < AREA; i++) variance += (mixed[i] - mean) ** 2;
  const scale = 1 / Math.sqrt(variance / AREA || 1);
  const out = new Uint8ClampedArray(AREA);
  for (let i = 0; i < AREA; i++) {
    const normal = Math.fround((mixed[i] - mean) * scale);
    const clipped = Math.fround(CLIP * Math.tanh(normal / CLIP));
    out[i] = 128 + clipped * AMP;
  }
  return out;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function grayPng(pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIZE, 0);
  header.writeUInt32BE(SIZE, 4);
  header[8] = 8;
  header[9] = 0;
  const raw = Buffer.alloc(SIZE * (SIZE + 1));
  for (let y = 0; y < SIZE; y++)
    raw.set(pixels.subarray(y * SIZE, (y + 1) * SIZE), y * (SIZE + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

writeFileSync(
  fileURLToPath(new URL("../src/design/grain-film.png", import.meta.url)),
  grayPng(film())
);
