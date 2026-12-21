export const GUEST_BOOTSTRAP = `
(() => {
  const call = globalThis.__ardenCall;
  const parseUrl = globalThis.__ardenParseUrl;
  const getNowMs = globalThis.__ardenNowMs;
  delete globalThis.__ardenCall;
  delete globalThis.__ardenParseUrl;
  delete globalThis.__ardenNowMs;
  const rawCall = async (name, args = {}) => {
    let encoded;
    try { encoded = JSON.stringify(args); }
    catch { throw new TypeError("Tool arguments must be JSON-serializable"); }
    if (encoded === undefined) throw new TypeError("Tool arguments must be JSON-serializable");
    const response = JSON.parse(await call(String(name), encoded));
    if (response.ok) return response.result;
    throw new Error(response.error?.message || "Tool call failed");
  };
  Object.defineProperty(globalThis, "tools", {
    value: Object.freeze({ call: rawCall }),
    configurable: true,
    writable: true,
    enumerable: true
  });
  const form = (t) => encodeURIComponent(t).replace(/%20/g, "+").replace(/[!'()~]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  const dec = (s) => { try { return decodeURIComponent(s.replace(/\\+/g, " ")); } catch { return s; } };
  class URLSearchParams {
    #p = [];
    constructor(init = "") {
      if (typeof init === "object" && init !== null) {
        const es = typeof init[Symbol.iterator] === "function" ? [...init] : Object.entries(init);
        this.#p = es.map(([k, v]) => [String(k), String(v)]);
      } else {
        for (const part of String(init).replace(/^\\?/, "").split("&")) {
          if (!part) continue;
          const at = part.indexOf("=");
          this.#p.push(at === -1 ? [dec(part), ""] : [dec(part.slice(0, at)), dec(part.slice(at + 1))]);
        }
      }
    }
    get size() { return this.#p.length; }
    get(n) { const h = this.#p.find(([k]) => k === n); return h ? h[1] : null; }
    getAll(n) { return this.#p.filter(([k]) => k === n).map(([, v]) => v); }
    has(n) { return this.#p.some(([k]) => k === n); }
    append(n, v) { this.#p.push([String(n), String(v)]); }
    set(n, v) {
      const i = this.#p.findIndex(([k]) => k === n);
      if (i === -1) return this.append(n, v);
      this.#p[i][1] = String(v);
      this.#p = this.#p.filter(([k], idx) => k !== n || idx === i);
    }
    delete(n) { this.#p = this.#p.filter(([k]) => k !== n); }
    keys() { return this.#p.map(([k]) => k)[Symbol.iterator](); }
    values() { return this.#p.map(([, v]) => v)[Symbol.iterator](); }
    entries() { return this.#p.map(([k, v]) => [k, v])[Symbol.iterator](); }
    [Symbol.iterator]() { return this.entries(); }
    forEach(fn) { for (const [k, v] of this.#p) fn(v, k, this); }
    toString() { return this.#p.map(([k, v]) => form(k) + "=" + form(v)).join("&"); }
  }
  class URL {
    #raw; #base; #origin; #prefix;
    constructor(input, base) {
      const json = parseUrl(String(input), base === undefined ? "" : String(base));
      if (!json) throw new TypeError("Invalid URL: " + String(input).slice(0, 200));
      const p = JSON.parse(json);
      this.protocol = p[0]; this.username = p[1]; this.password = p[2];
      this.hostname = p[3]; this.port = p[4]; this.pathname = p[5];
      this.#raw = p[6]; this.hash = p[7]; this.#origin = p[8]; this.#prefix = p[9];
      this.searchParams = new URLSearchParams(this.#raw);
      this.#base = this.searchParams.toString();
    }
    get search() { const s = this.searchParams.toString(); return s === this.#base ? this.#raw : s ? "?" + s : ""; }
    get host() { return this.port ? this.hostname + ":" + this.port : this.hostname; }
    get origin() { return this.#origin; }
    get href() { return this.#prefix + this.pathname + this.search + this.hash; }
    toString() { return this.href; }
    toJSON() { return this.href; }
  }
  globalThis.URL = URL;
  globalThis.URLSearchParams = URLSearchParams;
  globalThis.console = undefined;
  const NativeDate = globalThis.Date;
  const nativeProto = NativeDate.prototype;
  const utcDateSlice = (date) => {
    const text = nativeProto.toUTCString.call(date);
    return text === "Invalid Date" ? text : text.slice(0, 16);
  };
  const utcTimeSlice = (date) => {
    const text = nativeProto.toUTCString.call(date);
    return text === "Invalid Date" ? text : text.slice(17);
  };
  Object.defineProperties(nativeProto, {
    getTimezoneOffset: { value: () => 0, writable: true, configurable: true },
    getFullYear: { value: nativeProto.getUTCFullYear, writable: true, configurable: true },
    getMonth: { value: nativeProto.getUTCMonth, writable: true, configurable: true },
    getDate: { value: nativeProto.getUTCDate, writable: true, configurable: true },
    getDay: { value: nativeProto.getUTCDay, writable: true, configurable: true },
    getHours: { value: nativeProto.getUTCHours, writable: true, configurable: true },
    getMinutes: { value: nativeProto.getUTCMinutes, writable: true, configurable: true },
    getSeconds: { value: nativeProto.getUTCSeconds, writable: true, configurable: true },
    getMilliseconds: { value: nativeProto.getUTCMilliseconds, writable: true, configurable: true },
    setFullYear: { value: nativeProto.setUTCFullYear, writable: true, configurable: true },
    setMonth: { value: nativeProto.setUTCMonth, writable: true, configurable: true },
    setDate: { value: nativeProto.setUTCDate, writable: true, configurable: true },
    setHours: { value: nativeProto.setUTCHours, writable: true, configurable: true },
    setMinutes: { value: nativeProto.setUTCMinutes, writable: true, configurable: true },
    setSeconds: { value: nativeProto.setUTCSeconds, writable: true, configurable: true },
    setMilliseconds: { value: nativeProto.setUTCMilliseconds, writable: true, configurable: true },
    toString: { value: nativeProto.toUTCString, writable: true, configurable: true },
    toDateString: { value: function () { return utcDateSlice(this); }, writable: true, configurable: true },
    toTimeString: { value: function () { return utcTimeSlice(this); }, writable: true, configurable: true },
    toLocaleString: { value: nativeProto.toUTCString, writable: true, configurable: true },
    toLocaleDateString: { value: function () { return utcDateSlice(this); }, writable: true, configurable: true },
    toLocaleTimeString: { value: function () { return utcTimeSlice(this); }, writable: true, configurable: true }
  });
  function DeterministicDate(...dateArgs) {
    if (!new.target) return new NativeDate(getNowMs()).toUTCString();
    const resolved =
      dateArgs.length === 0
        ? [getNowMs()]
        : dateArgs.length === 1
          ? [dateArgs[0]]
          : [NativeDate.UTC(...dateArgs)];
    return Reflect.construct(NativeDate, resolved, new.target);
  }
  DeterministicDate.prototype = nativeProto;
  Object.defineProperty(nativeProto, "constructor", {
    value: DeterministicDate,
    writable: true,
    configurable: true
  });
  DeterministicDate.now = () => getNowMs();
  DeterministicDate.parse = NativeDate.parse;
  DeterministicDate.UTC = NativeDate.UTC;
  Object.defineProperty(DeterministicDate, "name", { value: "Date" });
  Object.defineProperty(DeterministicDate, "length", { value: 7 });
  globalThis.Date = DeterministicDate;
  Math.random = undefined;
  return rawCall;
})()
`
