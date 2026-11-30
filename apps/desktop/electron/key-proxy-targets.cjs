const dns = require("node:dns/promises");
const net = require("node:net");
const os = require("node:os");

const ROOT_PATH = "/";

/**
 * @param {string} target
 * @returns {string | undefined}
 */
function originForm(target) {
  if (target.startsWith("/")) return target;
  if (!/^https?:\/\//i.test(target) || !URL.canParse(target)) return undefined;
  const parsed = new URL(target);
  return `${parsed.pathname}${parsed.search}`;
}

/** @param {{ host: string, port: number, secure: boolean }} target */
function hostHeader(target) {
  const host =
    target.host.includes(":") && !target.host.startsWith("[") ? `[${target.host}]` : target.host;
  return target.port === (target.secure ? 443 : 80) ? host : `${host}:${target.port}`;
}

/**
 * @param {string} authority
 * @param {number} fallback
 * @returns {{ host: string, port: number } | undefined}
 */
function targetOf(authority, fallback) {
  if (/[/@?#]/.test(authority) || !URL.canParse(`http://${authority}`)) return undefined;
  const url = new URL(`http://${authority}`);
  if (url.pathname !== ROOT_PATH || !url.hostname) return undefined;
  const portText = /:(\d+)$/.exec(authority)?.[1];
  const port = portText === undefined ? fallback : Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  return {
    host: url.hostname.toLowerCase(),
    port
  };
}

/** @param {string} input */
function isLocalAddress(input) {
  const bare = input.split("%")[0] ?? input;
  const address = ipv4Inside(bare) ?? bare;
  const list = new net.BlockList();
  list.addSubnet("127.0.0.0", 8, "ipv4");
  list.addSubnet("0.0.0.0", 8, "ipv4");
  list.addSubnet("169.254.0.0", 16, "ipv4");
  list.addAddress("::1", "ipv6");
  list.addAddress("::", "ipv6");
  list.addSubnet("fe80::", 10, "ipv6");
  for (const entries of Object.values(os.networkInterfaces())) {
    if (!entries) continue;
    for (const entry of entries) {
      const ifaceBare = entry.address.split("%")[0] ?? entry.address;
      const ifaceAddr = ipv4Inside(ifaceBare) ?? ifaceBare;
      if (net.isIPv6(ifaceAddr)) list.addAddress(ifaceAddr, "ipv6");
      else if (net.isIPv4(ifaceAddr)) list.addAddress(ifaceAddr, "ipv4");
    }
  }
  return list.check(address, net.isIPv6(address) ? "ipv6" : "ipv4");
}

/**
 * @param {string} address
 * @returns {string | undefined}
 */
function ipv4Inside(address) {
  if (!net.isIPv6(address)) return undefined;
  const lower = address.toLowerCase();
  const dotted = /^(?:0{0,4}:){0,5}(?:0{0,4}|ffff):((?:\d{1,3}\.){3}\d{1,3})$/.exec(
    lower.replace(/^::/, "0::")
  );
  const [head = "", tail] = lower.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  if (right.some((group) => group.includes(".")) || left.some((group) => group.includes(".")))
    return dotted?.[1];
  const fill = tail === undefined ? [] : Array(8 - left.length - right.length).fill("0");
  const groups = [...left, ...fill, ...right].map((group) => Number.parseInt(group, 16));
  if (groups.length !== 8 || groups.slice(0, 5).some((group) => group !== 0)) return undefined;
  if (groups[5] !== 0xffff && groups[5] !== 0) return undefined;
  const high = groups[6] ?? 0;
  const low = groups[7] ?? 0;
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

/** @param {string} host */
async function defaultLookup(host) {
  return (await dns.lookup(host)).address;
}

module.exports = { defaultLookup, hostHeader, isLocalAddress, originForm, targetOf };
