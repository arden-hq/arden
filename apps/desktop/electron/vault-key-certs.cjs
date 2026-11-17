// The key proxy's own certificate authority. Made fresh in memory each time the app starts: its
// private key never touches the disk, and only its certificate is written for commands to trust.
// Node has no certificate writer, so this module writes the few DER structures X.509 needs and
// signs with node:crypto (ECDSA P-256, SHA-256).

const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { writeAtomicSync } = require("./vendor/std.cjs");

const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;
const CA_DAYS = 365;
const LEAF_DAYS = 7;

/** @param {number} length */
function derLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  const bytes = [];
  for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

/** @param {number} tag @param {Buffer[]} parts */
function tlv(tag, ...parts) {
  const content = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

const sequence = (/** @type {Buffer[]} */ ...parts) => tlv(0x30, ...parts);
const set = (/** @type {Buffer[]} */ ...parts) => tlv(0x31, ...parts);
const octets = (/** @type {Buffer} */ bytes) => tlv(0x04, bytes);
const utf8 = (/** @type {string} */ text) => tlv(0x0c, Buffer.from(text, "utf8"));
const explicit = (/** @type {number} */ n, /** @type {Buffer} */ inner) => tlv(0xa0 + n, inner);
const TRUE = tlv(0x01, Buffer.from([0xff]));

/** @param {Buffer} magnitude unsigned big-endian */
function integer(magnitude) {
  const trimmed = magnitude.subarray(
    Math.max(
      0,
      magnitude.findIndex((byte) => byte !== 0)
    )
  );
  const bytes = trimmed.length === 0 ? Buffer.from([0]) : trimmed;
  return tlv(0x02, (bytes[0] ?? 0) & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
}

/** @param {string} dotted */
function oid(dotted) {
  const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
  const bytes = [first * 40 + second];
  for (const arc of rest) {
    const chunk = [arc & 0x7f];
    for (let value = arc >>> 7; value > 0; value >>>= 7) chunk.unshift((value & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** @param {Buffer} bytes @param {number} [unused] */
const bitString = (bytes, unused = 0) => tlv(0x03, Buffer.from([unused]), bytes);

/** UTCTime until 2049, GeneralizedTime after, as RFC 5280 asks. @param {Date} date */
function time(date) {
  const iso = date.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return date.getUTCFullYear() < 2050
    ? tlv(0x17, Buffer.from(`${iso.slice(2)}Z`, "ascii"))
    : tlv(0x18, Buffer.from(`${iso}Z`, "ascii"));
}

/** @param {string} commonName */
const name = (commonName) =>
  sequence(
    set(sequence(oid("2.5.4.10"), utf8("Arden"))),
    set(sequence(oid("2.5.4.3"), utf8(commonName)))
  );

/** @param {string} id @param {boolean} critical @param {Buffer} value */
const extension = (id, critical, value) =>
  critical ? sequence(oid(id), TRUE, octets(value)) : sequence(oid(id), octets(value));

const ECDSA_SHA256 = sequence(oid("1.2.840.10045.4.3.2"));

/** @param {crypto.KeyObject} publicKey */
const keyIdentifier = (publicKey) =>
  crypto
    .createHash("sha1")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest();

/**
 * @param {{
 *   subject: string,
 *   issuer: string,
 *   publicKey: crypto.KeyObject,
 *   signingKey: crypto.KeyObject,
 *   issuerKeyId: Buffer,
 *   extensions: Buffer[],
 *   notBefore: Date,
 *   notAfter: Date,
 * }} input
 */
function certificate(input) {
  const tbs = sequence(
    explicit(0, integer(Buffer.from([2]))),
    integer(Buffer.concat([Buffer.from([0x01]), crypto.randomBytes(15)])),
    ECDSA_SHA256,
    name(input.issuer),
    sequence(time(input.notBefore), time(input.notAfter)),
    name(input.subject),
    input.publicKey.export({ type: "spki", format: "der" }),
    explicit(
      3,
      sequence(
        ...input.extensions,
        extension("2.5.29.14", false, octets(keyIdentifier(input.publicKey))),
        extension("2.5.29.35", false, sequence(tlv(0x80, input.issuerKeyId)))
      )
    )
  );
  const signature = crypto.sign("sha256", tbs, { key: input.signingKey, dsaEncoding: "der" });
  return sequence(tbs, ECDSA_SHA256, bitString(signature));
}

/** @param {Buffer} der */
const pem = (der) =>
  `-----BEGIN CERTIFICATE-----\n${der
    .toString("base64")
    .replace(/.{64}/g, "$&\n")
    .replace(/\n$/, "")}\n-----END CERTIFICATE-----\n`;

/** @param {string} host a host name or an IP address (IPv6 with or without brackets) */
function subjectAltName(host) {
  const bare = host.replace(/^\[|\]$/g, "");
  const family = net.isIP(bare);
  if (family === 4) return tlv(0x87, Buffer.from(bare.split(".").map(Number)));
  if (family === 6) {
    const socket = new net.SocketAddress({ address: bare, family: "ipv6" });
    const groups = expandIpv6(socket.address);
    return tlv(0x87, Buffer.from(groups.flatMap((group) => [group >> 8, group & 0xff])));
  }
  return tlv(0x82, Buffer.from(host, "ascii"));
}

/** @param {string} address @returns {number[]} */
function expandIpv6(address) {
  const [head = "", tail] = address.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const fill = tail === undefined ? [] : Array(8 - left.length - right.length).fill("0");
  return [...left, ...fill, ...right].map((group) => Number.parseInt(group, 16));
}

/**
 * A new certificate authority, and a cache of the host certificates it signs.
 * @param {{ now?: () => Date }} [options]
 */
function createCertificateAuthority({ now = () => new Date() } = {}) {
  const ca = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const caKeyId = keyIdentifier(ca.publicKey);
  const started = now();
  const caSubject = `Arden key proxy ${crypto.randomBytes(4).toString("hex")}`;
  const caDer = certificate({
    subject: caSubject,
    issuer: caSubject,
    publicKey: ca.publicKey,
    signingKey: ca.privateKey,
    issuerKeyId: caKeyId,
    notBefore: new Date(started.getTime() - HOUR_MS),
    notAfter: new Date(started.getTime() + CA_DAYS * DAY_MS),
    extensions: [
      extension("2.5.29.19", true, sequence(TRUE)),
      // digitalSignature, keyCertSign, cRLSign
      extension("2.5.29.15", true, bitString(Buffer.from([0x86]), 1))
    ]
  });
  /** @type {Map<string, { key: string, cert: string, until: number }>} */
  const leaves = new Map();

  /**
   * The key and certificate a connection to `host` is served with, signed by this authority.
   * @param {string} host
   */
  function hostCertificate(host) {
    const held = leaves.get(host);
    const at = now().getTime();
    if (held !== undefined && held.until > at + HOUR_MS) return held;
    const leaf = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const until = at + LEAF_DAYS * DAY_MS;
    const der = certificate({
      subject: host.replace(/^\[|\]$/g, ""),
      issuer: caSubject,
      publicKey: leaf.publicKey,
      signingKey: ca.privateKey,
      issuerKeyId: caKeyId,
      notBefore: new Date(at - HOUR_MS),
      notAfter: new Date(until),
      extensions: [
        extension("2.5.29.19", true, sequence()),
        // digitalSignature
        extension("2.5.29.15", true, bitString(Buffer.from([0x80]), 7)),
        extension("2.5.29.37", false, sequence(oid("1.3.6.1.5.5.7.3.1"))),
        extension("2.5.29.17", false, sequence(subjectAltName(host)))
      ]
    });
    const issued = {
      key: /** @type {string} */ (leaf.privateKey.export({ type: "pkcs8", format: "pem" })),
      cert: pem(der) + pem(caDer),
      until
    };
    if (leaves.size >= 256) leaves.clear();
    leaves.set(host, issued);
    return issued;
  }

  return Object.freeze({ certificate: pem(caDer), hostCertificate });
}

/**
 * The folder the certificate files go in, in the shared temp directory. Made with owner-only
 * permissions when it is not there; an existing path is used only when it is a real folder (not
 * a symlink) owned by this user, and is then made owner-only. Anything else is refused, so
 * another user cannot hand the proxy a folder or a link to write through.
 * @param {string} directory
 */
function prepareCertificateFolder(directory) {
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
  }
  const stat = fs.lstatSync(directory);
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  if (stat.isSymbolicLink() || !stat.isDirectory())
    throw new Error(`The key proxy's certificate folder is not a folder: ${directory}`);
  if (uid !== undefined && stat.uid !== uid)
    throw new Error(`The key proxy's certificate folder belongs to another user: ${directory}`);
  fs.chmodSync(directory, 0o700);
}

/**
 * Writes one certificate file in the prepared folder without following a link: the shared atomic
 * write makes a new file exclusively (O_EXCL never opens an existing link) and renames it over
 * the name, so a link planted there is replaced, not written through.
 * @param {string} directory @param {string} name @param {string} text
 * @returns {string} the file's path
 */
function writeCertificateFile(directory, name, text) {
  const file = path.join(directory, name);
  writeAtomicSync(file, text, { mode: 0o644 });
  return file;
}

module.exports = { createCertificateAuthority, prepareCertificateFolder, writeCertificateFile };
