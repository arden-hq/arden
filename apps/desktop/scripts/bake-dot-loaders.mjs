#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const OUT_DIR = fileURLToPath(new URL("../src/components/ui/dot-loader/", import.meta.url));
const FPS = 30;
const SIZES = [16, 20];
const DENSITY = 2;
const SUPER = 4;

const TAU = Math.PI * 2;
const clamp = (x) => Math.min(1, Math.max(0, x));
const lerp = (a, b, t) => a + (b - a) * t;
const easeIO = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const keys = (t, ks) => {
  for (let k = 0; k < ks.length - 1; k++) {
    if (t <= ks[k + 1][0])
      return lerp(ks[k][1], ks[k + 1][1], easeIO((t - ks[k][0]) / (ks[k + 1][0] - ks[k][0])));
  }
  return ks.at(-1)[1];
};
const polar = (a, r) => [Math.cos(a) * r, Math.sin(a) * r];

const DRIP_LOOP = 3.6;
const drip = (T) => {
  const t = T / DRIP_LOOP;
  const rot = t * (TAU / 3);
  return Array.from({ length: 6 }, (_, i) => {
    const go = keys(t, [
      [0, 0],
      [0.04 + i * 0.04, 0],
      [0.14 + i * 0.04, 1],
      [0.88, 1],
      [0.98, 0],
      [1, 0]
    ]);
    return [...polar((i / 6) * TAU + rot, lerp(0.8, 9, go)), lerp(3.2, 2.4, go)];
  });
};

const CLICK_LOOP = 1.1;
const click = (T) => {
  const f = T / CLICK_LOOP;
  const rot = easeIO(clamp(f / 0.55)) * (TAU / 6);
  const squeeze = f < 0.55 ? Math.sin((Math.PI * f) / 0.55) : 0;
  return Array.from({ length: 6 }, (_, i) => [
    ...polar((i / 6) * TAU + rot, 9 - squeeze * 0.9),
    2.4 + squeeze * 0.2
  ]);
};

const WAVE_LAP = 2.4;
const WAVE_LOOP = WAVE_LAP;
const wave = (T) => {
  const head = (T / WAVE_LAP) * TAU;
  return Array.from({ length: 6 }, (_, i) => {
    const a = (i / 6) * TAU;
    const near = Math.cos(a - head);
    const swell = Math.pow(Math.max(0, near), 4);
    return [...polar(a, 9 + swell * 0.6), 2.2 + swell * 1.0];
  });
};

const deg = (d) => (d * Math.PI) / 180;
const ring = (a, r, s) => [...polar(a, r), s];

const SLOT = (i) => -TAU / 4 + (i / 6) * TAU;
const home = (i, rad = 9, size = 2.4) => ring(SLOT(i), rad, size);

const DING_LOOP = 2.0;
const ding = (T) => {
  const t = T / DING_LOOP;
  const p = keys(t, [
    [0, 0],
    [0.1, 1],
    [0.24, 0.12],
    [0.34, 0.62],
    [0.58, 0],
    [1, 0]
  ]);
  const drift = 0.25 * Math.sin(t * TAU);
  return Array.from({ length: 6 }, (_, i) => home(i, 9 + p * 1.4 + drift));
};

const BREATHE_LOOP = 4.0;
const breathe = (T) => {
  const s = (1 - Math.cos((T / BREATHE_LOOP) * TAU)) / 2;
  return Array.from({ length: 6 }, (_, i) => home(i, 9 - easeIO(s) * 1.1));
};

const RELAY_LOOP = 2.4;
const relay = (T) => {
  const t = T / RELAY_LOOP;
  const j = Math.min(3, Math.floor(t * 4));
  const u = easeIO((t * 4) % 1);
  const step = TAU / 12;
  const a = (Math.ceil(j / 2) + (j % 2 === 0 ? u : 0)) * step;
  const b = (Math.floor(j / 2) + (j % 2 === 1 ? u : 0)) * step;
  return Array.from({ length: 6 }, (_, i) => ring(SLOT(i) + (i % 2 === 0 ? a : b), 9, 2.4));
};

const QUEUE_LOOP = 1.6;
const queue = (T) => {
  const t = T / QUEUE_LOOP;
  const u = t - Math.sin(t * TAU) / TAU;
  return Array.from({ length: 4 }, (_, k) => {
    const x = 16 - (k + u) * 8;
    const enter = clamp((16 - x) / 8);
    const leave = clamp((x + 16) / 8);
    const kk = Math.min(enter, leave);
    return kk < 1 ? [x, 0, 2.4, Math.max(0.0001, kk)] : [x, 0, 2.4];
  });
};

const TIGHTEN_LOOP = 3.0;
const tighten = (T) => {
  const t = T / TIGHTEN_LOOP;
  const p = easeIO((1 - Math.cos(t * TAU)) / 2);
  return Array.from({ length: 6 }, (_, i) => ring(SLOT(i) + t * (TAU / 6), 9 - p * 2.4, 2.4));
};

const FLICKER_LOOP = 2.4;
const flicker = (T) => {
  const t = T / FLICKER_LOOP;
  const rot = t * (TAU / 6);
  const gap = -t * TAU;
  return Array.from({ length: 6 }, (_, i) => {
    const a = SLOT(i) + rot;
    const d = Math.abs(Math.atan2(Math.sin(a - SLOT(0) - gap), Math.cos(a - SLOT(0) - gap)));
    const k =
      1 -
      0.95 *
        Math.pow(Math.max(0, Math.cos((d / deg(55)) * (Math.PI / 2))), 2) *
        (d < deg(55) ? 1 : 0);
    const [x, y, r] = ring(a, 9, 2.4);
    return k < 1 ? [x, y, r, Math.max(0.0001, k)] : [x, y, r];
  });
};

const FILL_LOOP = 2.6;
const fill = (T) => {
  const t = T / FILL_LOOP;
  const rot = t * (TAU / 6);
  const head = t * TAU;
  return Array.from({ length: 6 }, (_, i) => {
    const a = SLOT(i) + rot;
    const behind = (((head - (a - SLOT(0))) % TAU) + TAU) % TAU;
    const k = keys(behind / TAU, [
      [0, 0],
      [0.12, 1],
      [0.55, 1],
      [0.75, 0],
      [1, 0]
    ]);
    const [x, y, r] = ring(a, 9, 2.4);
    return k < 1 ? [x, y, r, Math.max(0.0001, k)] : [x, y, r];
  });
};

const UNREAD_LOOP = DING_LOOP;
const unread = (T) => [...ding(T), [0, 0, 2.6]];

const LOADERS = [
  { name: "drip", loop: DRIP_LOOP, pose: drip, rest: 0.6 },
  { name: "click", loop: CLICK_LOOP, pose: click, rest: 0.8 },
  { name: "wave", loop: WAVE_LOOP, pose: wave, rest: 0, fps: 60 },
  { name: "relay", loop: RELAY_LOOP, pose: relay, rest: 0 },
  { name: "fill", loop: FILL_LOOP, pose: fill, rest: 0.4, fps: 60 },
  { name: "tighten", loop: TIGHTEN_LOOP, pose: tighten, rest: 0 },
  { name: "flicker", loop: FLICKER_LOOP, pose: flicker, rest: 0.4, fps: 60 },
  { name: "breathe", loop: BREATHE_LOOP, pose: breathe, rest: 0 },
  { name: "unread", loop: UNREAD_LOOP, pose: unread, rest: 0.7, fps: 60 },
  { name: "queue", loop: QUEUE_LOOP, pose: queue, rest: 0, fps: 60 }
];

const SMALL_TUNE = { r: 1.08, pull: 0.96, blur: 1.5 };

function gaussianKernel(sigma) {
  const radius = Math.ceil(sigma * 3);
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++)
    sum += kernel[i + radius] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  return { kernel, radius };
}

function blur(src, n, { kernel, radius }) {
  const tmp = new Float32Array(n * n);
  const out = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const xx = x + k;
        if (xx >= 0 && xx < n) acc += src[y * n + xx] * kernel[k + radius];
      }
      tmp[y * n + x] = acc;
    }
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const yy = y + k;
        if (yy >= 0 && yy < n) acc += tmp[yy * n + x] * kernel[k + radius];
      }
      out[y * n + x] = acc;
    }
  }
  return out;
}

function renderFrame(dots, px, kernel) {
  const n = px * SUPER;
  const unit = n / 32;
  const field = new Float32Array(n * n);
  const loose = [];
  for (const dot of dots) {
    const [cx, cy, r] = dot;
    if (dot.length > 3) {
      loose.push(dot);
      continue;
    }
    const x = (cx * SMALL_TUNE.pull + 16) * unit;
    const y = (cy * SMALL_TUNE.pull + 16) * unit;
    const rr = r * SMALL_TUNE.r * unit;
    for (let gy = Math.max(0, Math.floor(y - rr)); gy <= Math.min(n - 1, Math.ceil(y + rr)); gy++) {
      for (
        let gx = Math.max(0, Math.floor(x - rr));
        gx <= Math.min(n - 1, Math.ceil(x + rr));
        gx++
      ) {
        if ((gx + 0.5 - x) ** 2 + (gy + 0.5 - y) ** 2 <= rr * rr) field[gy * n + gx] = 1;
      }
    }
  }
  const soft = blur(field, n, kernel);
  const alpha = new Uint8Array(px * px);
  for (let y = 0; y < px; y++) {
    for (let x = 0; x < px; x++) {
      let acc = 0;
      for (let sy = 0; sy < SUPER; sy++) {
        for (let sx = 0; sx < SUPER; sx++)
          acc += clamp(18 * soft[(y * SUPER + sy) * n + x * SUPER + sx] - 7);
      }
      let a = acc / (SUPER * SUPER);
      for (const [cx, cy, r, k] of loose) {
        const lx = (cx * SMALL_TUNE.pull + 16) * (px / 32);
        const ly = (cy * SMALL_TUNE.pull + 16) * (px / 32);
        const lr = (r * SMALL_TUNE.r + 0.08) * (0.15 + 0.85 * k) * (px / 32);
        const feather = Math.max(0.6, (1 - k) * 2.2 * (px / 32));
        const dist = Math.hypot(x + 0.5 - lx, y + 0.5 - ly);
        const cover = clamp((lr - dist) / feather + 0.5) * Math.pow(k, 0.8);
        a = 1 - (1 - a) * (1 - cover);
      }
      alpha[y * px + x] = Math.round(a * 255);
    }
  }
  return alpha;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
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
function encodePng(width, height, alphaAt) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 4;
  const raw = Buffer.alloc(height * (1 + width * 2));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 2);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 2] = 255;
      raw[row + 2 + x * 2] = alphaAt(x, y);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

mkdirSync(OUT_DIR, { recursive: true });
const manifest = [];
for (const loader of LOADERS) {
  const frames = Math.round(loader.loop * (loader.fps ?? FPS));
  for (const size of SIZES) {
    const px = size * DENSITY;
    const kernel = gaussianKernel(SMALL_TUNE.blur * ((px * SUPER) / 32));
    const strip = Array.from({ length: frames }, (_, f) =>
      renderFrame(loader.pose((f / frames) * loader.loop), px, kernel)
    );
    const png = encodePng(px * frames, px, (x, y) => strip[Math.floor(x / px)][y * px + (x % px)]);
    const file = `${loader.name}-${size}.png`;
    writeFileSync(`${OUT_DIR}${file}`, png);
    console.log(`${file}  ${frames} frames  ${(png.length / 1024).toFixed(1)} KB`);
  }
  manifest.push({
    name: loader.name,
    frames,
    durationMs: Math.round(loader.loop * 1000),
    rest: Math.round(loader.rest * frames)
  });
}

const ident = (name, size) => `${name}${size}`;
const ts = [
  "// Generated by scripts/bake-dot-loaders.mjs. Do not edit; re-run the script.",
  ...manifest.flatMap(({ name }) =>
    SIZES.map((size) => `import ${ident(name, size)} from "./${name}-${size}.png";`)
  ),
  "",
  "export const DOT_LOADER_STRIPS = {",
  manifest
    .map(
      ({ name, frames, durationMs, rest }) =>
        `  ${name}: { frames: ${frames}, durationMs: ${durationMs}, rest: ${rest}, urls: { ${SIZES.map((size) => `${size}: ${ident(name, size)}`).join(", ")} } }`
    )
    .join(",\n"),
  "} as const;",
  ""
].join("\n");
writeFileSync(`${OUT_DIR}strips.ts`, ts);
console.log("strips.ts");
