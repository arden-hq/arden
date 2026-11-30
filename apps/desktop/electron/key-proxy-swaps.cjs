const crypto = require("node:crypto");
const { Transform } = require("node:stream");

/**
 * @param {string} real
 * @param {(size: number) => Buffer} [random]
 */
function fakeShapedLike(real, random = crypto.randomBytes) {
  const preserveSeparators = !/^[-_.]+$/.test(real);
  for (;;) {
    const bytes = random(real.length);
    const fake = [...real]
      .map((char, index) => {
        const byte = bytes[index] ?? 0;
        if (/[a-z]/.test(char)) return String.fromCharCode(97 + (byte % 26));
        if (/[A-Z]/.test(char)) return String.fromCharCode(65 + (byte % 26));
        if (/[0-9]/.test(char)) return String.fromCharCode(48 + (byte % 10));
        return preserveSeparators && /[-_.]/.test(char)
          ? char
          : String.fromCharCode(97 + (byte % 26));
      })
      .join("");
    if (fake !== real) return fake;
  }
}

/** @param {string} text @param {string} from @param {string} to */
const replaceAll = (text, from, to) => text.split(from).join(to);

const SWAP_SIDE = Object.freeze({ fake: "fake", real: "real" });

/**
 * @param {string | string[]} value
 * @param {{ fake: string, value: string }[]} swaps
 * @param {"fake" | "real"} from
 * @returns {string | string[]}
 */
function swapped(value, swaps, from) {
  const one = (/** @type {string} */ text) =>
    swaps.reduce(
      (out, swap) =>
        from === SWAP_SIDE.fake
          ? replaceAll(out, swap.fake, swap.value)
          : replaceAll(out, swap.value, swap.fake),
      text
    );
  return Array.isArray(value) ? value.map(one) : one(value);
}

/** @param {{ fake: string, value: string }[]} swaps */
function realToFake(swaps) {
  const keep = Math.max(...swaps.map((swap) => Buffer.byteLength(swap.value))) - 1;
  let carry = Buffer.alloc(0);
  const scrub = (/** @type {Buffer} */ bytes) => {
    let text = bytes.toString("latin1");
    for (const swap of swaps)
      text = replaceAll(
        text,
        Buffer.from(swap.value).toString("latin1"),
        Buffer.from(swap.fake).toString("latin1")
      );
    return Buffer.from(text, "latin1");
  };
  return new Transform({
    transform(chunk, _encoding, done) {
      const joined = scrub(Buffer.concat([carry, chunk]));
      const cut = Math.max(0, joined.length - keep);
      carry = joined.subarray(cut);
      done(null, joined.subarray(0, cut));
    },
    flush(done) {
      done(null, scrub(carry));
    }
  });
}

/** @param {string} text */
function decodeSafe(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

module.exports = { SWAP_SIDE, decodeSafe, fakeShapedLike, realToFake, swapped };
