const path = require("node:path");
const { clipLine } = require("./vendor/std.cjs");

const MAX_SECTION_ITEMS = 5;
const NAME_MAX = 28;
const DETAIL_MAX = 38;

/**
 * @typedef {"idle" | "working" | "needs-you" | "listening" | "listening-needs-you"} TrayIconState
 * @typedef {Readonly<{ id: string, name: string, detail?: string }>} TrayWorkChat
 * @typedef {Readonly<{ needsYou: readonly TrayWorkChat[], working: readonly TrayWorkChat[] }>} TrayWork
 */

const IDLE_ALPHA_SCALE = 0.48;
const LOGICAL_SIZE = 18;
const DOT_RADIUS = 2.4;
const DOT_HALO = 0.85;
const NEEDS_YOU_CENTER = { x: 14.8, y: 3.2 };
const LISTENING_CENTER = { x: 14.8, y: 14.8 };

const PALETTE = Object.freeze({
  dark: Object.freeze({
    ink: /** @type {const} */ ([255, 255, 255]),
    needsYou: /** @type {const} */ ([221, 171, 85]),
    listening: /** @type {const} */ ([145, 140, 255])
  }),
  light: Object.freeze({
    ink: /** @type {const} */ ([29, 29, 31]),
    needsYou: /** @type {const} */ ([217, 119, 6]),
    listening: /** @type {const} */ ([91, 85, 238])
  })
});

/**
 * @param {{
 *   workingCount: number,
 *   needsYouCount: number,
 *   listening: boolean,
 *   muted: boolean
 * }} input
 * @returns {TrayIconState}
 */
function resolveTrayIconState({ workingCount, needsYouCount, listening, muted }) {
  const activeListen = listening && !muted;
  const hasNeedsYou = needsYouCount > 0;
  if (activeListen && hasNeedsYou) return "listening-needs-you";
  if (activeListen) return "listening";
  if (hasNeedsYou) return "needs-you";
  if (workingCount > 0) return "working";
  return "idle";
}

/**
 * @param {Buffer} mask
 * @param {number} width
 * @param {number} height
 * @param {number} alphaScale
 * @returns {Buffer}
 */
function scaleTemplateBitmap(mask, width, height, alphaScale) {
  const out = Buffer.alloc(width * height * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i + 3] = Math.round((mask[i + 3] ?? 0) * alphaScale);
  }
  return out;
}

/**
 * @param {number} dx
 * @param {number} dy
 * @param {number} radius
 * @param {number} aaWidth
 */
function circleCoverage(dx, dy, radius, aaWidth) {
  const dist = Math.hypot(dx, dy);
  if (dist <= radius - aaWidth) return 1;
  if (dist >= radius + aaWidth) return 0;
  return (radius + aaWidth - dist) / (2 * aaWidth);
}

/**
 * @param {{
 *   mask: Buffer,
 *   width: number,
 *   height: number,
 *   scaleFactor: number,
 *   theme: "dark" | "light",
 *   needsYou: boolean,
 *   listening: boolean
 * }} input
 * @returns {Buffer}
 */
function composeColoredBitmap({ mask, width, height, scaleFactor, theme, needsYou, listening }) {
  const out = Buffer.alloc(width * height * 4);
  const colors = PALETTE[theme];
  const aa = 0.65 / scaleFactor;
  /** @type {Array<{ x: number, y: number, rgb: readonly [number, number, number] }>} */
  const dots = [];
  if (needsYou) dots.push({ ...NEEDS_YOU_CENTER, rgb: colors.needsYou });
  if (listening) dots.push({ ...LISTENING_CENTER, rgb: colors.listening });

  for (let y = 0; y < height; y += 1) {
    const ly = (y + 0.5) / scaleFactor;
    for (let x = 0; x < width; x += 1) {
      const lx = (x + 0.5) / scaleFactor;
      const idx = (y * width + x) * 4;
      let baseAlpha = (mask[idx + 3] ?? 0) / 255;

      let dotAlpha = 0;
      let dotR = 0;
      let dotG = 0;
      let dotB = 0;
      for (const dot of dots) {
        const dx = lx - dot.x;
        const dy = ly - dot.y;
        const cutout = circleCoverage(dx, dy, DOT_RADIUS + DOT_HALO, aa);
        if (cutout > 0) baseAlpha *= 1 - cutout;
        const cov = circleCoverage(dx, dy, DOT_RADIUS, aa);
        if (cov > dotAlpha) {
          dotAlpha = cov;
          [dotR, dotG, dotB] = dot.rgb;
        }
      }

      const [inkR, inkG, inkB] = colors.ink;
      const outA = dotAlpha + baseAlpha * (1 - dotAlpha);
      if (outA <= 0) continue;
      const r = (dotR * dotAlpha + inkR * baseAlpha * (1 - dotAlpha)) / outA;
      const g = (dotG * dotAlpha + inkG * baseAlpha * (1 - dotAlpha)) / outA;
      const b = (dotB * dotAlpha + inkB * baseAlpha * (1 - dotAlpha)) / outA;

      out[idx] = Math.round(b * outA);
      out[idx + 1] = Math.round(g * outA);
      out[idx + 2] = Math.round(r * outA);
      out[idx + 3] = Math.round(outA * 255);
    }
  }
  return out;
}

/**
 * @param {{
 *   nativeImage: typeof import("electron").nativeImage,
 *   iconDir: string
 * }} deps
 */
function createTrayIcons({ nativeImage, iconDir }) {
  const path1x = path.join(iconDir, "trayTemplate.png");
  const workingTemplate = nativeImage.createFromPath(path1x);
  workingTemplate.setTemplateImage(true);

  const logical = workingTemplate.getSize();
  const logicalW = logical.width || LOGICAL_SIZE;
  const logicalH = logical.height || LOGICAL_SIZE;
  const reps = [1, 2].map((scaleFactor) => {
    const mask = workingTemplate.toBitmap({ scaleFactor });
    const width = logicalW * scaleFactor;
    const height = logicalH * scaleFactor;
    return { scaleFactor, width, height, mask };
  });

  /** @param {(rep: typeof reps[number]) => Buffer} render @param {boolean} template */
  function buildImage(render, template) {
    const image = nativeImage.createEmpty();
    for (const rep of reps) {
      if (rep.mask.length !== rep.width * rep.height * 4) continue;
      const bitmap = render(rep);
      const png = nativeImage
        .createFromBitmap(bitmap, { width: rep.width, height: rep.height })
        .toPNG();
      image.addRepresentation({
        scaleFactor: rep.scaleFactor,
        width: logicalW,
        height: logicalH,
        buffer: png
      });
    }
    image.setTemplateImage(template);
    return image;
  }

  /** @type {Map<string, import("electron").NativeImage>} */
  const cache = new Map();

  /** @param {TrayIconState} state @param {boolean} dark */
  function iconFor(state, dark) {
    if (state === "working") return workingTemplate;
    const theme = dark ? "dark" : "light";
    const key = state === "idle" ? "idle" : `${state}:${theme}`;
    const existing = cache.get(key);
    if (existing !== undefined) return existing;

    const built =
      state === "idle"
        ? buildImage(
            (rep) => scaleTemplateBitmap(rep.mask, rep.width, rep.height, IDLE_ALPHA_SCALE),
            true
          )
        : buildImage(
            (rep) =>
              composeColoredBitmap({
                mask: rep.mask,
                width: rep.width,
                height: rep.height,
                scaleFactor: rep.scaleFactor,
                theme,
                needsYou: state === "needs-you" || state === "listening-needs-you",
                listening: state === "listening" || state === "listening-needs-you"
              }),
            false
          );
    cache.set(key, built);
    return built;
  }

  return { iconFor };
}

/** @param {TrayWorkChat} chat */
function formatWorkLabel(chat) {
  const title = clipLine(chat.name, NAME_MAX) || "Untitled chat";
  const detail = chat.detail ? clipLine(chat.detail, DETAIL_MAX) : "";
  if (detail === "" || detail === title) return title;
  return `${title} — ${detail}`;
}

/**
 * @param {TrayWork} work
 * @param {(sessionId: string) => void} openChat
 * @returns {import("electron").MenuItemConstructorOptions[]}
 */
function buildTrayWorkItems(work, openChat) {
  /** @type {import("electron").MenuItemConstructorOptions[]} */
  const items = [];
  const seen = new Set();

  /** @param {string} header @param {readonly TrayWorkChat[]} rows */
  const appendSection = (header, rows) => {
    /** @type {TrayWorkChat[]} */
    const picked = [];
    for (const chat of rows) {
      if (picked.length === MAX_SECTION_ITEMS || seen.has(chat.id)) continue;
      seen.add(chat.id);
      picked.push(chat);
    }
    if (picked.length === 0) return;
    items.push({ label: header, enabled: false });
    for (const chat of picked) {
      items.push({
        label: formatWorkLabel(chat),
        click: () => openChat(chat.id)
      });
    }
  };

  appendSection("Needs you", work.needsYou);
  appendSection("Working", work.working);
  if (items.length > 0) items.push({ type: "separator" });
  return items;
}

/**
 * @param {{
 *   work: TrayWork,
 *   asideState: "off" | "listening" | "stopped",
 *   muted: boolean
 * }} input
 */
function trayTooltip({ work, asideState, muted }) {
  /** @type {string[]} */
  const parts = [];
  if (work.needsYou.length > 0) parts.push(`${work.needsYou.length} needs you`);
  if (work.working.length > 0) parts.push(`${work.working.length} working`);
  if (asideState === "listening") parts.push(muted ? "Listening (Muted)" : "Listening");
  else if (asideState === "stopped") parts.push("Listening paused");
  return parts.length > 0 ? `Arden — ${parts.join(", ")}` : "Arden";
}

module.exports = { buildTrayWorkItems, createTrayIcons, resolveTrayIconState, trayTooltip };
