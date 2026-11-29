import Foundation

enum CausticShader {
    static let source = #"""
#include <metal_stdlib>
using namespace metal;

constant float PI_ = 3.14159265;
constant float TAU_ = 6.2831853;
constant float LIGHT_SUBTRACTIVE_ = 0.75;

struct Orb {
    float2 res;
    float time, phase, ss, theme, px, K, gain, fringe;
    float3 hue, inkC;
    float zoom, split, sharp, medium;
    float gather, blur, sheen, sheenPos, glint, light;
    float2 aim, shiftV, turn;
    float3 specCol;
};

struct Globals {
    float specA;
    float3 specC;
    float2 qoff;
};

// GLSL: x - y * floor(x / y). Metal's fmod truncates, which differs below zero.
static float glmod(float x, float y) { return x - y * floor(x / y); }
static float2 glmod(float2 x, float y) { return x - y * floor(x / y); }

// GLSL smoothstep, which the shader calls with edge0 > edge1; Metal leaves that undefined.
static float sstep(float e0, float e1, float x) {
    float t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

static float caust(float2 uv, float t, float scale, float sharp) {
    float2 p = glmod(uv * scale * TAU_, TAU_) - 250.0;
    float2 i = p;
    float c = 1.0;
    float inten = 0.005;
    for (int n = 0; n < 4; n++) {
        float tt = t * (1.0 - (3.5 / float(n + 1)));
        i = p + float2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
        c += 1.0 / length(float2(p.x / (sin(i.x + tt) / inten), p.y / (cos(i.y + tt) / inten)));
    }
    c /= 4.0;
    c = 1.17 - pow(c, 1.4);
    return pow(abs(c), sharp);
}

static float3 poolScene(float2 p, thread const Orb &u, thread Globals &g) {
    float tt = u.phase + 3.0;
    float sc = 0.30 * mix(0.7, 1.0, clamp(u.px / 120.0, 0.0, 1.0)) * u.zoom;
    float small = 1.0 - clamp((u.px - 48.0) / 150.0, 0.0, 1.0);
    float r = length(p);
    float lat = 0.018 * (1.0 + 0.5 * small) * u.split;
    float loca = 0.35 * min(u.split, 2.5);
    float2 q = p + g.qoff;
    float3 c;
    float3 pool;
    float R = 0.62;
    for (int k = 0; k < 3; k++) {
        float fk = float(k) - 1.0;
        float m = 1.0 + fk * lat * (0.35 + r * 1.3);
        float2 qk = q * m + u.shiftV * fk;
        float dz = 0.022 * loca * step(0.5, fk);
        if (k < 2) c[k] = caust(qk, tt, sc, u.sharp);
        else c[k] = 0.5 * (caust(qk * (1.0 + dz), tt, sc, u.sharp) + caust(qk * (1.0 - dz), tt, sc, u.sharp));
        float rk = length(p * m + u.shiftV * fk);
        float soft = 0.2 + 0.08 * loca * max(fk, 0.0);
        pool[k] = sstep(R, R - soft, rk);
    }
    c = clamp(c, 0.0, 3.0);
    float3 col = (float3(0.05) + c * 0.6 * 2.6) * pool;
    for (int k = 0; k < 3; k++) {
        float fk = float(k) - 1.0;
        float m = 1.0 + fk * lat * 1.1;
        float rk = length(p * m + u.shiftV * fk);
        col[k] += exp(-pow((rk - (R - 0.1)) / 0.035, 2.0)) * 0.025;
    }
    float3 tint = float3(1.0, 0.97, 0.93);
    if (u.theme > 0.5) tint = 2.0 - tint;
    return col * 0.8 * tint;
}

static float h21(float2 p) { return fract(sin(dot(p, float2(127.1, 311.7))) * 43758.5453); }
static float vn2(float2 p) {
    float2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h21(i), h21(i + float2(1, 0)), f.x), mix(h21(i + float2(0, 1)), h21(i + float2(1, 1)), f.x), f.y);
}
static float fbm(float2 p) {
    float s = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) { s += a * vn2(p); p = p * 2.03 + float2(1.7, 9.2); a *= 0.5; }
    return s;
}
static float mediumTime(thread const Orb &u) { return u.time * 0.9 + u.phase * 2.0; }

static float swellLight(float2 p, thread const Orb &u) {
    float t = mediumTime(u);
    float L = 0.0;
    float2 q = p + 0.15 * float2(fbm(p * 1.6 + t * 0.05), fbm(p * 1.6 + float2(4.0, 1.0) - t * 0.05));
    for (int i = 0; i < 6; i++) {
        float fi = float(i);
        float ang = 0.6 + 0.22 * (h21(float2(fi, 2.0)) * 2.0 - 1.0);
        float k = 10.0 + fi * 3.0;
        float ph = dot(float2(cos(ang), sin(ang)), q) * k - sqrt(9.8 * k) * 0.2 * t + fi * 1.7;
        L += exp(u.sharp * 0.8 * (sin(ph) - 1.0)) / (1.0 + fi * 0.15);
    }
    L *= 0.75 + 0.35 * 0.35;
    return 0.05 + L * 0.65 + L * L * 0.22;
}

static float3 mediumLight(float2 p, thread const Orb &u, thread Globals &g) {
    if (u.medium < 0.5) return poolScene(p, u, g);
    float r = length(p);
    float lat = 0.025 * u.split;
    float3 c;
    for (int k = 0; k < 3; k++) {
        float2 pk = (p + g.qoff) * u.zoom * (1.0 + (float(k) - 1.0) * lat * (0.35 + r * 1.3));
        c[k] = swellLight(pk, u);
    }
    float3 tint = float3(1.0, 0.97, 0.93);
    if (u.theme > 0.5) tint = 2.0 - tint;
    return c * sstep(0.62, 0.42, r) * tint * 0.85;
}

static float3 blurred(float2 p, thread const Orb &u, thread Globals &g) {
    float3 s = mediumLight(p, u, g);
    if (u.blur < 0.002) return s;
    float2 o = u.blur * float2(0.8, 0.6);
    return (s + mediumLight(p + o, u, g) + mediumLight(p - o, u, g)) / 3.0;
}

static void addSpec(float3 col, float a, thread Globals &g) { g.specA += a; g.specC += col * a; }

static float3 turnInv(float3 P, float2 t) {
    float ca = cos(-t.x), sa = sin(-t.x), cb = cos(-t.y), sb = sin(-t.y);
    float3 a = float3(P.x, P.y * cb - P.z * sb, P.y * sb + P.z * cb);
    return float3(a.x * ca + a.z * sa, a.y, -a.x * sa + a.z * ca);
}
static float3 turnFwd(float3 P, float2 t) {
    float ca = cos(t.x), sa = sin(t.x), cb = cos(t.y), sb = sin(t.y);
    float3 a = float3(P.x * ca + P.z * sa, P.y, -P.x * sa + P.z * ca);
    return float3(a.x, a.y * cb - a.z * sb, a.y * sb + a.z * cb);
}

static float3 scene(float2 p, thread const Orb &u, thread Globals &g) {
    g.specA = 0.0;
    g.specC = float3(0.0);
    float r = length(p);
    float2 d = u.aim - p;
    float f = exp(-dot(d, d) / 0.42);
    g.qoff = d * u.gather * f;
    if (abs(u.turn.x) + abs(u.turn.y) > 0.002) {
        float3 P = float3(p, sqrt(max(0.36 - dot(p, p), 0.0)));
        g.qoff += turnFwd(P, u.turn).xy - p;
    }
    float3 c = blurred(p, u, g);
    if (u.medium > 0.5) c = max(c - 0.1, 0.0) / 0.9 * 1.6;
    float inside = sstep(0.6, 0.44, r);
    c *= max(0.0, 1.0 + u.light * (u.theme > 0.5 ? -0.22 : 0.5) * dot(p, normalize(u.aim + float2(1e-4))) / 0.62);
    if (u.glint > 0.002) {
        float3 gp = turnInv(float3(0.0, 0.2, 0.5), u.turn);
        float2 e = p - gp.xy;
        float vis = sstep(0.02, 0.25, gp.z);
        addSpec(u.specCol, u.glint * vis * inside * (0.5 * exp(-dot(e, e) / 0.03) + 0.3 * exp(-dot(e, e) / 0.14)), g);
    }
    if (u.sheen > 0.002) {
        float s = dot(p, float2(0.857, -0.514)) / 0.62;
        float x = (s - u.sheenPos) / 0.3;
        float band = exp(-x * x) * inside * u.sheen;
        float3 irid = 0.64 + 0.36 * cos(6.2832 * (s * 0.7 + float3(0.0, 0.33, 0.67)));
        addSpec(mix(float3(1.0), irid, 0.5), band * 0.6, g);
    }
    return c;
}

struct VOut { float4 position [[position]]; };
vertex VOut causticVertex(uint vid [[vertex_id]]) {
    float2 p = float2((vid << 1) & 2, vid & 2) * 2.0 - 1.0;
    VOut o; o.position = float4(p, 0.0, 1.0);
    return o;
}

fragment float4 causticFragment(VOut in [[stage_in]], constant float *a [[buffer(0)]]) {
    Orb u;
    u.res = float2(a[0], a[0]);
    u.time = a[1]; u.phase = a[2]; u.ss = a[3]; u.theme = a[4]; u.px = a[5]; u.K = a[6];
    u.gain = a[7]; u.fringe = a[8];
    u.hue = float3(a[9], a[10], a[11]);
    u.inkC = float3(a[12], a[13], a[14]);
    u.zoom = a[15]; u.split = a[16]; u.sharp = a[17]; u.medium = a[18];
    u.gather = a[19]; u.blur = a[20]; u.sheen = a[21]; u.sheenPos = a[22]; u.glint = a[23]; u.light = a[24];
    u.aim = float2(a[25], a[26]);
    u.shiftV = float2(a[27], a[28]);
    u.turn = float2(a[29], a[30]);
    u.specCol = float3(a[31], a[32], a[33]);

    // gl_FragCoord: pixel centres in device pixels, y up.
    float2 fc = float2(in.position.x, u.res.y - in.position.y);
    float3 acc = float3(0.0);
    float spA = 0.0;
    float3 spC = float3(0.0);
    Globals g;
    g.specA = 0.0; g.specC = float3(0.0); g.qoff = float2(0.0);
    for (int i = 0; i < 2; i++) for (int j = 0; j < 2; j++) {
        if (float(i) >= u.ss || float(j) >= u.ss) continue;
        float2 o = (float2(float(i), float(j)) + 0.5) / u.ss;
        float2 q = (((fc - 0.5 + o) / u.res) * 2.0 - 1.0) * u.K;
        float ang = atan2(q.y, q.x);
        float rr = length(q) + 0.012 * sin(ang * 3.0 + u.time * 0.5) * sin(ang * 2.0 - u.time * 0.4);
        float3 sc = scene(q, u, g);
        float edge = sstep(0.66, 0.36, rr);
        acc += max(sc, 0.0) * edge;
        spA += g.specA * edge;
        spC += g.specC * edge;
    }
    acc *= u.gain / (u.ss * u.ss);
    float4 out;
    if (u.theme < 0.5) {
        float3 col = 1.0 - exp(-mix(float3(dot(acc, float3(0.333))), acc, u.fringe / 0.3) * u.hue);
        out = float4(col, max(col.r, max(col.g, col.b)));
    } else {
        float lum = dot(acc, float3(0.2126, 0.7152, 0.0722));
        float al = 1.0 - exp(-pow(lum, 1.05) * 2.4);
        float3 chroma = acc / (lum + 1e-3);
        float3 ink = clamp(u.inkC * (1.0 - 0.28 * sstep(0.45, 0.98, al)) + (chroma - 1.0) * u.fringe, 0.0, 1.0);
        out = float4(ink * al, al);
    }
    float n = u.ss * u.ss;
    float A = min(spA / n, 0.92);
    float3 C = (spC / n) / max(spA / n, 1e-4);
    out = float4(out.rgb * (1.0 - A) + C * A, out.a * (1.0 - A) + A);
    return out;
}
"""#
}
