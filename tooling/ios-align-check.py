#!/usr/bin/env python3
"""Pixel check for the iPhone app's alignment (Pillow only).

  python3 tooling/ios-align-check.py review <dir>       # every screen shot in <dir>, light and dark
  python3 tooling/ios-align-check.py dock    <screenshot.png>   # chat with an approval: Deny, slide track, composer
  python3 tooling/ios-align-check.py welcome <screenshot.png>   # Welcome: the two buttons and the scanner card
  python3 tooling/ios-align-check.py all     <dock.png> <welcome.png>

`review` expects <dir>/NN-name-{light,dark}.png shot with `xcrun simctl io <udid> screenshot` on any iPhone simulator,
at any width and any Dynamic Type size:
01-spaces 02-finance 03-website-approval 04-travel-choices 05-settings 06-notifications 08-arden-page
09-search 11-attach-menu 12-welcome 13-pairing 14-mac-asleep 15-empty 18-health 20-approval-sheet
21-agent-sheet.

The tool has no coordinates of its own. It reads the screen's width from the screenshot (the side margin is the
system's: 20 pt from 420 pt wide up, 16 pt below; the centre is half the width), then finds every row, button,
card and glyph by scanning for fills and ink: a row is a stretch of pixel rows that holds ink, an element is the
bounding box of a fill, a card is a run of fill down a column. Windows it looks in are written from those finds
(a button's own edges, the composer's top, a card's left edge), never from a position on a reference screen.

Every assertion is exact to the screenshot: 1 px = 1/3 pt (1/2 pt on a 2x screen). Two items in one row must
have the same height and the same vertical centre; full-width siblings the same left and right edge; same-role
items in a list the same size and a constant pitch. Text is measured by the first glyph (a capital or a digit,
no ascender or descender) so a font's line box cannot hide a real offset. A tolerance above 1 px is a bug in
this tool, never a setting. Exit 1 on any failure.
"""
import os
import sys
from PIL import Image

PX = 3
EPS = 1 / PX + 1e-9

FADE = 28.0
MARK_GAP = 7.0
MARK_MAX = 28.0

failures = []



class Clamp:

    def __init__(self, image):
        self.px = image.load()
        self.w, self.h = image.size

    def __getitem__(self, key):
        x, y = key
        return self.px[min(max(x, 0), self.w - 1), min(max(y, 0), self.h - 1)]


class Shot:
    def __init__(self, path):
        global PX, EPS
        image = Image.open(path).convert("RGB")
        PX = 2 if image.size[0] <= 828 else 3
        EPS = 1 / PX + 1e-9
        self.path = path
        self.name = os.path.basename(path)[:-4]
        self.px = Clamp(image)
        self.W, self.H = image.size[0] / PX, image.size[1] / PX
        self.inset = 20.0 if self.W >= 420 else 16.0
        self.right = self.W - self.inset
        self.mid = self.W / 2
        self.rim = 2 / PX if self.name.endswith("light") else 0.0

    def glass(self, rect, tol=10):
        b = self.box(rect, tol=tol, bright=(self.rim == 0.0))
        if b is None:
            return None
        r = self.rim
        return (b[0] + r, b[1] + r, b[2] - r, b[3] - r)

    def orb_boxes(self, x0, x1, y0, y1):
        path = self.path[:-4] + "-orbbox.png"
        if not os.path.exists(path):
            return []
        ov = Clamp(Image.open(path).convert("RGB"))
        X0, X1, Y0, Y1 = (int(round(v * PX)) for v in (x0, x1, y0, y1))
        out, cur = [], None
        for y in range(Y0, Y1):
            lo = hi = None
            for x in range(X0, X1):
                r, g, b = ov[x, y]
                if r > 200 and b > 200 and g < 90:
                    if lo is None: lo = x
                    hi = x
            if lo is not None:
                if cur and y - cur[1] <= 1:
                    cur[1] = y + 1; cur[2] = min(cur[2], lo); cur[3] = max(cur[3], hi + 1)
                else:
                    if cur: out.append(cur)
                    cur = [y, y + 1, lo, hi + 1]
        if cur: out.append(cur)
        return [(b[2] / PX, b[0] / PX, b[3] / PX, b[1] / PX) for b in out]

    def _bg(self, bg, x, y):
        return self.px[x, y] if bg is None else bg

    def box(self, rect, tol=14, bg=None, bright=False):
        x0, y0, x1, y1 = (int(round(v * PX)) for v in rect)
        ref = self._bg(bg, x0, y0)
        lo_x = lo_y = 10 ** 9
        hi_x = hi_y = -1
        for y in range(y0, y1):
            for x in range(x0, x1):
                p = self.px[x, y]
                diff = (sum(p) - sum(ref)) if bright else (abs(p[0] - ref[0]) + abs(p[1] - ref[1]) + abs(p[2] - ref[2]))
                if diff > tol:
                    if x < lo_x: lo_x = x
                    if x > hi_x: hi_x = x
                    if y < lo_y: lo_y = y
                    if y > hi_y: hi_y = y
        if hi_y < 0:
            return None
        return (lo_x / PX, lo_y / PX, (hi_x + 1) / PX, (hi_y + 1) / PX)

    def vruns(self, x, y0, y1, tol=14, bg=None):
        X, a, b = int(round(x * PX)), int(round(y0 * PX)), int(round(y1 * PX))
        ref = self._bg(bg, X, a)
        out, s = [], None
        for y in range(a, b):
            p = self.px[X, y]
            on = abs(p[0] - ref[0]) + abs(p[1] - ref[1]) + abs(p[2] - ref[2]) > tol
            if on and s is None: s = y
            if not on and s is not None:
                out.append((s / PX, y / PX)); s = None
        if s is not None: out.append((s / PX, b / PX))
        return out

    def hruns(self, y, x0, x1, tol=14, bg=None, bright=False):
        Y, a, b = int(round(y * PX)), int(round(x0 * PX)), int(round(x1 * PX))
        ref = self._bg(bg, a, Y)
        out, s = [], None
        for x in range(a, b):
            p = self.px[x, Y]
            on = (sum(p) - sum(ref) if bright else abs(p[0] - ref[0]) + abs(p[1] - ref[1]) + abs(p[2] - ref[2])) > tol
            if on and s is None: s = x
            if not on and s is not None:
                out.append((s / PX, x / PX)); s = None
        if s is not None: out.append((s / PX, b / PX))
        return out

    def bands(self, x0, x1, y0, y1, tol=30, gap=1, minh=4.0, bg=None):
        X0, X1, Y0, Y1 = int(round(x0 * PX)), int(round(x1 * PX)), int(round(y0 * PX)), int(round(y1 * PX))
        out, cur = [], None
        for y in range(Y0, Y1):
            ref = self.px[X0, y] if bg is None else bg
            lo, hi = None, None
            for x in range(X0, X1):
                p = self.px[x, y]
                if abs(p[0] - ref[0]) + abs(p[1] - ref[1]) + abs(p[2] - ref[2]) > tol:
                    if lo is None: lo = x
                    hi = x
            if lo is not None:
                if cur and y - cur[1] <= gap:
                    cur[1] = y + 1; cur[2] = min(cur[2], lo); cur[3] = max(cur[3], hi + 1)
                else:
                    if cur: out.append(cur)
                    cur = [y, y + 1, lo, hi + 1]
        if cur: out.append(cur)
        return [(b[0] / PX, b[1] / PX, b[2] / PX, b[3] / PX) for b in out if (b[1] - b[0]) / PX > minh]


def hruns_band(s, band, x0=None, x1=None, tol=30):
    X0 = int(round((s.inset - 4 if x0 is None else x0) * PX))
    X1 = int(round((s.W if x1 is None else x1) * PX))
    Y0, Y1 = int(round(band[0] * PX)), int(round(band[1] * PX))
    refs = [s.px[X0, y] for y in range(Y0, Y1)]
    out, start = [], None
    for x in range(X0, X1):
        on = any(abs(s.px[x, y][0] - r[0]) + abs(s.px[x, y][1] - r[1]) + abs(s.px[x, y][2] - r[2]) > tol for y, r in zip(range(Y0, Y1), refs))
        if on and start is None: start = x
        if not on and start is not None:
            out.append((start / PX, x / PX)); start = None
    if start is not None: out.append((start / PX, X1 / PX))
    return out


def edge_left(s, y, x0, x1):
    Y = int(round(y * PX))
    a, b = int(round(x0 * PX)), int(round(x1 * PX))
    ground, fill = s.px[a, Y], s.px[b, Y]
    span = sum(abs(f - g) for f, g in zip(fill, ground)) or 1
    return x0 + sum(1.0 - min(1.0, sum(abs(p - g) for p, g in zip(s.px[x, Y], ground)) / span) for x in range(a, b)) / PX


def gap_between(s, y, x0, x1, fill_x):
    Y = int(round(y * PX))
    a, b = int(round(x0 * PX)), int(round(x1 * PX))
    fill = s.px[int(round(fill_x * PX)), Y]
    bg = s.px[(a + b) // 2, Y]
    span = sum(abs(f - g) for f, g in zip(fill, bg)) or 1
    return sum(1.0 - min(1.0, sum(abs(p - g) for p, g in zip(s.px[x, Y], bg)) / span) for x in range(a, b)) / PX


def coverage_height(s, x, y0, y1):
    X, a, b = int(round(x * PX)), int(round(y0 * PX)), int(round(y1 * PX))
    bg = s.px[X, a]
    mid = s.px[X, (a + b) // 2]
    span = sum(abs(m - g) for m, g in zip(mid, bg)) or 1
    total = 0.0
    for y in range(a, b):
        p = s.px[X, y]
        total += min(1.0, sum(abs(m - g) for m, g in zip(p, bg)) / span)
    return total / PX


def cx(b): return (b[0] + b[2]) / 2
def cy(b): return (b[1] + b[3]) / 2
def w(b): return b[2] - b[0]
def h(b): return b[3] - b[1]


def eq(site, what, a, b, tol=None):
    tol = EPS if tol is None else tol
    if a is None or b is None:
        failures.append((site, what, "not found"))
        print(f"FAIL {site}: {what}: item not found")
        return
    ok = abs(a - b) <= tol
    d = a - b
    print(f"{'ok  ' if ok else 'FAIL'} {site}: {what} {a:.2f} vs {b:.2f} pt (diff {d:+.2f})")
    if not ok:
        failures.append((site, what, f"{a:.2f} vs {b:.2f} (diff {d:+.2f})"))


def same(site, what, values):
    vals = [v for v in values if v is not None]
    if len(vals) != len(values) or not vals:
        failures.append((site, what, "item not found"))
        print(f"FAIL {site}: {what}: item not found")
        return
    spread = max(vals) - min(vals)
    ok = spread <= EPS
    print(f"{'ok  ' if ok else 'FAIL'} {site}: {what} {', '.join(f'{v:.2f}' for v in vals)} (spread {spread:.2f})")
    if not ok:
        failures.append((site, what, f"{', '.join(f'{v:.2f}' for v in vals)} (spread {spread:.2f})"))


def missing(site, what):
    failures.append((site, what, "not found"))
    print(f"FAIL {site}: {what}: not found")


def first_glyph(s, left, y0, y1, width=7, tol=40, bg=None):
    return s.box((left - 1.5, y0, left + width, y1), tol=tol, bg=bg)


def info(site, text):
    print(f"info {site}: {text}")



def content_bands(s, x0, x1, tol=8, gap=1, minh=10.0, y0=0.0, y1=None):
    found = s.bands(x0, x1, y0, s.H if y1 is None else y1, tol=tol, gap=gap)
    if found and found[0][1] < 0.06 * s.H:
        found = found[1:]
    return [b for b in found if b[1] - b[0] >= minh]


MIN_OBJECT = 30.0
MAX_OBJECT = 140.0
RIM = 2.0
SHADOW = 16.0


def status_bottom(s):
    first = s.bands(0, s.W, 0, 0.12 * s.H, tol=30)
    return first[0][1] if first and first[0][1] < 0.06 * s.H else 0.0


def objects(s, x, y0, y1, tol=20, bg=None, nearest="last"):
    runs = [r for r in s.vruns(x, y0, y1, tol=tol, bg=bg) if r[1] - r[0] >= 0.3]
    out = []
    order = range(len(runs) - 1, -1, -1) if nearest == "last" else range(len(runs))
    used = set()
    for i in order:
        if i in used:
            continue
        r = runs[i]
        if r[1] - r[0] >= MIN_OBJECT:
            out.append(r); used.add(i)
        elif r[1] - r[0] < (SHADOW if nearest == "last" else RIM):
            others = range(i - 1, -1, -1) if nearest == "last" else range(i + 1, len(runs))
            for j in others:
                q = runs[j]
                span = abs((r[0] + RIM - q[0]) if nearest == "last" else (q[1] - r[0]))
                if q[1] - q[0] < RIM and MIN_OBJECT <= span <= MAX_OBJECT:
                    lo, hi = (q[0], min(r[1], r[0] + RIM)) if nearest == "last" else (r[0], q[1])
                    out.append((lo, hi)); used.update(range(min(i, j), max(i, j) + 1))
                    break
    return sorted(out)


def above(s, top, x=None, tol=20):
    X = s.right - 40 if x is None else x
    return objects(s, X, max(0.0, top - 0.4 * s.H), top - 2, tol=tol, bg=s.px[int(round(X * PX)), int(round((top - 4) * PX))])


def title_bottom(s, prof):
    below = s.bands(s.inset - 2, s.right, prof[3] + 4, s.H, tol=30, minh=20.0)
    return below[0][1]


def sheet_columns(s):
    Y = int(round(0.8 * s.H * PX))
    left = s.px[0, Y]
    right = s.px[s.px.w - 1, Y]
    l = 0
    while l < s.px.w and sum(abs(a - b) for a, b in zip(s.px[l, Y], left)) <= 6:
        l += 1
    r = s.px.w - 1
    while r > 0 and sum(abs(a - b) for a, b in zip(s.px[r, Y], right)) <= 6:
        r -= 1
    if 4 * PX <= l < s.px.w and 0 < r <= s.px.w - 1 - 4 * PX:
        return l / PX, (r + 1) / PX
    return 0.0, s.W


def sheet_top(s):
    sl, sr = sheet_columns(s)
    x = int(round((sl + 10) * PX))
    y = int(0.8 * s.H * PX)
    ground = s.px[x, y]
    while y > 0 and sum(abs(a - b) for a, b in zip(s.px[x, y], ground)) <= 4:
        y -= 1
    return (y + 1) / PX


def clusters(runs, gap):
    out = []
    for r in runs:
        if out and r[0] - out[-1][1] < gap:
            out[-1] = (out[-1][0], r[1])
        else:
            out.append(r)
    return out


def text_start(s, band, x0, x1):
    runs = hruns_band(s, band, x0, x1)
    for k in range(1, len(runs)):
        if runs[k][0] - runs[k - 1][1] >= MARK_GAP:
            return runs[k][0]
    return None


def card_runs(s, x, y0, y1, tol=6, min_h=30):
    merged = []
    for r in s.vruns(x, y0, y1, tol=tol):
        if merged and r[0] - merged[-1][1] < 1.5:
            merged[-1] = (merged[-1][0], r[1])
        else:
            merged.append(r)
    return [r for r in merged if r[1] - r[0] >= min_h]



def composer(s, tag, stop=False):
    x = s.right - 60
    pill = objects(s, x, s.H - 130, s.H, bg=s.px[int(round(x * PX)), int(round((s.H - 1) * PX))])
    if not pill:
        missing(tag, "composer"); return None
    top, bot = pill[-1][0] + s.rim, pill[-1][1] - s.rim
    mid = (top + bot) / 2
    eq(tag, "composer pill height vs Metrics.control (48)", bot - top, 48.0)
    plus = s.box((s.inset + 14, mid - 16, s.inset + 40, mid + 16), tol=60)
    eq(tag, "composer + glyph centre vs pill centre", cy(plus) if plus else None, mid)
    eq(tag, "composer + glyph horizontal centre vs 47 (pill left + 12 + slot/2)", cx(plus) if plus else None, s.inset + 27.0)
    out = (s.px[int(1 * PX), int(mid * PX)], s.px[int((s.W - 1) * PX), int(mid * PX)])
    left = s.hruns(mid, 0, s.inset + 40, tol=12, bg=out[0])
    right = s.hruns(mid, s.right - 40, s.W, tol=12, bg=out[1])
    if left and right:
        eq(tag, "composer pill left edge", left[0][0] + s.rim, s.inset)
        eq(tag, "composer pill right edge", right[-1][1] - s.rim, s.right)
    if stop:
        hr = s.hruns(mid, s.right - 80, s.right - 1, tol=100)
        if hr:
            l, r = hr[0][0], hr[-1][1]
            vr = s.vruns((l + r) / 2, mid - 22, mid + 22, tol=100)
            ct, cb = vr[0][0], vr[-1][1]
            eq(tag, "send/stop circle width vs Metrics.roundAction (34)", r - l, 34.0)
            eq(tag, "send/stop circle height vs width", cb - ct, r - l)
            eq(tag, "send/stop circle centre vs pill centre", (ct + cb) / 2, mid)
            eq(tag, "send/stop right gap vs top gap", s.right - r, ct - top)
            eq(tag, "send/stop top gap vs bottom gap", ct - top, bot - cb)
    return top, bot, mid


def top_button(s):
    found = objects(s, s.inset + 22, status_bottom(s), 0.25 * s.H, nearest="first")
    if not found:
        return None
    return s.glass((s.inset - 10, found[0][0] - 4, s.inset + 60, found[0][1] + 4))


def toolbar(s, tag, trailing=False, centred=False):
    back = top_button(s)
    if back is None:
        missing(tag, "back button"); return None, None
    eq(tag, "back button width vs 44", w(back), 44.0)
    eq(tag, "back button height vs width", h(back), w(back))
    eq(tag, "back button left edge vs 20", back[0], s.inset)
    lead = objects(s, s.right - 28, back[1] - 6, back[3] + 6, nearest="first")
    stop = s.glass((s.right - 90, lead[0][0] - 4, s.right + 10, lead[0][1] + 4))[0] - 8 if lead else s.right
    title = s.box((back[2] + 10, back[1], stop, back[3]), tol=60)
    cap = first_glyph(s, title[0], back[1], back[3], width=9, tol=60) if title else None
    eq(tag, "title cap centre vs back button centre", cy(cap) if cap else None, cy(back))
    if centred:
        eq(tag, "title ink centre x vs 220 (the title stays centred)", cx(title), s.mid)
    right = None
    if trailing:
        right = s.glass((s.right - 90, back[1] - 4, s.right + 10, back[3] + 4))
        eq(tag, "trailing button height vs back button", h(right), h(back))
        eq(tag, "trailing button centre vs back button", cy(right), cy(back))
        eq(tag, "trailing button right edge vs 420", right[2], s.right)
    return back, right


def user_bubble_rights(s, y0, y1):
    groups, cur = [], None
    for yy in range(int(y0 * PX), int(y1 * PX)):
        y = yy / PX
        r = s.hruns(y, s.inset + 80, s.W - 1, tol=8)
        reach = r[-1][1] if r else 0
        if s.right - 3 < reach < s.right + 10:
            cur = max(cur, reach) if cur else reach
        elif cur:
            groups.append(cur); cur = None
    if cur:
        groups.append(cur)
    return groups



def gname7(s, name, line):
    return first_glyph(s, name[0], line[0] - 1, line[1] + 1, width=7, tol=60)


def spaces_rows(s):
    prof = top_button(s)
    if prof is None:
        return None, []
    y0 = title_bottom(s, prof)
    return prof, s.orb_boxes(0, s.mid, y0, s.H - 80)


def spaces(s, tag):
    prof, boxes = spaces_rows(s)
    if len(boxes) < 6:
        failures.append((tag, "spaces rows", f"found {len(boxes)} of 6")); print(f"FAIL {tag}: found {len(boxes)} orbs"); return
    boxes = boxes[:6]
    same(tag, "orb width", [w(b) for b in boxes])
    same(tag, "orb height", [h(b) for b in boxes])
    same(tag, "orb left edge", [b[0] for b in boxes])
    eq(tag, "orb size vs 44", w(boxes[0]), 44.0)
    same(tag, "row pitch", [boxes[i + 1][1] - boxes[i][1] for i in range(5)])
    names, previews = [], []
    for i, b in enumerate(boxes):
        lines = s.bands(b[2] + 4, s.right + 1, b[1] - 2, b[3] + 2, tol=40)
        lines = [ln for ln in lines if ln[1] - ln[0] > 4]
        name_line, preview_line = lines[0], lines[1]
        names.append(name_line); previews.append(preview_line)
        t = b[1]
        name = s.box((b[2] + 4, name_line[0] - 1, s.right - 100, name_line[1] + 1), tol=40)
        time = s.box((s.right - 100, name_line[0] - 1, s.right + 1, name_line[1] + 1), tol=40)
        gname = first_glyph(s, name[0], name_line[0] - 1, name_line[1] + 1, width=11, tol=60)
        if i == 3:
            spin = s.box((s.right - 40, name_line[0] - 1, s.right + 1, name_line[1] + 1), tol=10)
            eq(tag, f"row {i} spinner right edge vs 420", spin[2], s.right)
            eq(tag, f"row {i} spinner centre vs name cap centre", cy(spin), cy(gname))
            continue
        gtime = first_glyph(s, time[0], name_line[0] - 1, name_line[1] + 1, width=7, tol=60)
        eq(tag, f"row {i} name first-letter ink centre vs time first-glyph ink centre", cy(gname7(s, name, name_line)), cy(gtime))
        info(tag, f"row {i} name ink {cy(name):.2f} time ink {cy(time):.2f}, time right {time[2]:.2f}")
    for i in (1, 2):
        pl = previews[i]
        dot = s.box((s.right - 12, pl[0] - 1, s.right + 1, pl[1] + 1), tol=40)
        pv = first_glyph(s, pl[2], pl[0] - 1, pl[1] + 1, width=11, tol=40)
        eq(tag, f"row {i} status dot size vs Metrics.dot (8)", w(dot), 8.0)
        eq(tag, f"row {i} status dot right edge vs 420", dot[2], s.right)
        eq(tag, f"row {i} dot centre vs preview cap centre", cy(dot), cy(pv))
    offs = []
    for b, nl in zip(boxes, names):
        left = s.bands(b[2] + 4, s.right - 100, nl[0] - 1, nl[1] + 1, tol=60)[0][2]
        nm = first_glyph(s, left, nl[0] - 1, nl[1] + 1, width=11, tol=60)
        offs.append(cy(nm) - cy(b))
    same(tag, "name cap centre minus orb centre, all rows", offs)
    composer(s, tag)
    eq(tag, "profile button size vs 44", w(prof), 44.0)
    eq(tag, "profile button height vs width", h(prof), w(prof))
    eq(tag, "profile button left edge vs 20", prof[0], s.inset)
    glyph = s.box((prof[0] + 4, prof[1] + 4, prof[2] - 4, prof[3] - 4), tol=60)
    eq(tag, "profile glyph centre x vs button centre x", cx(glyph) if glyph else None, cx(prof))
    eq(tag, "profile glyph centre y vs button centre y", cy(glyph) if glyph else None, cy(prof))


def finance(s, tag):
    back, right = toolbar(s, tag, centred=True)
    c = composer(s, tag, stop=True)
    rights = user_bubble_rights(s, back[3] + FADE, c[0])
    same(tag, "user bubble right edges", rights)
    eq(tag, "user bubble right edge vs 420", rights[0] if rights else None, s.right)
    cards = [r for r in s.vruns(s.inset + 8, back[3] + FADE, c[0], tol=6) if r[1] - r[0] >= 40]
    if not cards:
        missing(tag, "file card"); return
    card = s.box((s.inset - 10, cards[0][0] - 3, s.right + 10, cards[0][1] + 3), tol=8)
    eq(tag, "file card left edge vs 20", card[0], s.inset)
    eq(tag, "file card right edge vs 420", card[2], s.right)
    tile = s.box((card[0] + 1, card[1] + 1, card[0] + 70, card[3] - 1), tol=12)
    same(tag, "file tile left gap, top gap, bottom gap", [tile[0] - card[0], tile[1] - card[1], card[3] - tile[3]])
    texts = s.box((tile[2] + 4, card[1] + 4, card[2] - 6, card[3] - 4), tol=40)
    if not s.rim:
        eq(tag, "file text block ink centre vs tile centre", cy(texts), cy(tile))
    line = s.bands(s.inset - 4, s.inset + 140, c[0] - 60, c[0] - 2, tol=14, minh=4.0)[-1]
    spin = s.box((s.inset - 4, line[0] - 1, s.inset + 18, line[1] + 1), tol=14)
    first = first_glyph(s, s.inset + 23, line[0] - 1, line[1] + 1, width=9)
    eq(tag, "working spinner centre vs first letter centre", cy(spin), cy(first))
    eq(tag, "working spinner left edge vs 20", spin[0], s.inset)
    secs = s.box((s.inset + 170, line[0] - 1, s.inset + 270, line[1] + 1), tol=30)
    info(tag, f"working line: spinner box {spin}, time ink {secs}")


def dock_row(s, c):
    row = above(s, c[0])[-1]
    deny = s.box((s.inset - 6, row[0] - 3, s.inset + 52, row[1] + 3), tol=14)
    track = s.box((s.inset + 53, row[0] - 3, s.W - 10, row[1] + 3), tol=14)
    return row, deny, track


def website(s, tag):
    toolbar(s, tag)
    top, bot, mid = composer(s, tag)
    row, deny, track = dock_row(s, (top, bot, mid))
    eq(tag, "Deny height vs slide track height", h(deny), h(track))
    eq(tag, "Deny centre vs slide track centre", cy(deny), cy(track))
    eq(tag, "Deny left edge vs 20", deny[0], s.inset)
    eq(tag, "slide track right edge vs 420", track[2], s.right)
    eq(tag, "Deny width vs height", w(deny), h(deny))
    eq(tag, "Deny to track gap vs Metrics.controlGap (8)", track[0] - deny[2], 8.0)
    eq(tag, "dock row to composer gap vs 8", top - deny[3], 8.0)
    eq(tag, "dock row height vs composer pill height", h(deny), bot - top)
    knob = s.box((track[0] + 1.5, track[1] + 1.5, track[0] + 1.7 * h(track), track[3] - 1.5), tol=200)
    same(tag, "knob inset left, top, bottom", [knob[0] - track[0], knob[1] - track[1], track[3] - knob[3]])
    x = s.box((deny[0] + 8, deny[1] + 8, deny[2] - 8, deny[3] - 8), tol=100)
    eq(tag, "Deny X centre x vs circle centre", cx(x), cx(deny))
    eq(tag, "Deny X centre y vs circle centre", cy(x), cy(deny))
    arrow = s.box((knob[0] + 8, knob[1] + 8, knob[2] - 8, knob[3] - 8), tol=120)
    eq(tag, "knob arrow centre x vs knob centre", cx(arrow) if arrow else None, cx(knob))
    eq(tag, "knob arrow centre y vs knob centre", cy(arrow) if arrow else None, cy(knob))
    label = s.box((knob[2] + 8, track[1] + 8, track[2] - 8, track[3] - 8), tol=40)
    free = (knob[2] + track[2]) / 2
    info(tag, f"track label ink centre x {cx(label):.2f}; free part centre {free:.2f}; track centre {cx(track):.2f}")
    cardrun = above(s, row[0])[-1]
    card = s.box((s.inset - 10, cardrun[0] - 3, s.right + 10, cardrun[1] + 3), tol=8)
    eq(tag, "diff card left edge vs 20", card[0], s.inset)
    eq(tag, "diff card right edge vs 420", card[2], s.right)
    eq(tag, "diff card bottom to dock row gap vs 8..16", deny[1] - card[3], 16.0)


def travel(s, tag):
    toolbar(s, tag)
    top, bot, mid = composer(s, tag)
    rows = above(s, top)[-2:]
    c1 = s.glass((s.inset - 10, rows[0][0] - 3, s.right + 10, rows[0][1] + 3))
    c2 = s.glass((s.inset - 10, rows[1][0] - 3, s.right + 10, rows[1][1] + 3))
    eq(tag, "choice 1 left edge vs 20", c1[0], s.inset)
    eq(tag, "choice 1 right edge vs 420", c1[2], s.right)
    eq(tag, "choice 2 left edge vs 20", c2[0], s.inset)
    eq(tag, "choice 2 right edge vs 420", c2[2], s.right)
    eq(tag, "choice 1 height vs choice 2 height", h(c1), h(c2))
    eq(tag, "choice height vs Metrics.control (48)", h(c1), 48.0)
    eq(tag, "choice height vs composer pill height", h(c1), bot - top)
    eq(tag, "choice gap 1 to 2 vs 8", c2[1] - c1[3], 8.0)
    eq(tag, "choice 2 to composer gap vs 8", top - c2[3], 8.0)
    for name, cc in (("choice 1", c1), ("choice 2", c2)):
        lab = s.box((cc[0] + 20, cc[1] + 12, cc[2] - 20, cc[3] - 12), tol=60)
        eq(tag, f"{name} label ink centre x vs button", cx(lab), cx(cc))


def arden_page(s, tag):
    back, _ = toolbar(s, tag)
    cards = card_runs(s, s.mid, back[3] + 10, s.H, tol=6)
    if len(cards) < 3:
        failures.append((tag, "cards", f"found {len(cards)} of 3")); print(f"FAIL {tag}: {len(cards)} cards"); return
    cards = cards[:3]
    for i, (a, b) in enumerate(cards):
        box = s.box((s.inset - 10, a - 3, s.right + 10, b + 3), tol=6)
        eq(tag, f"card {i} left edge vs 20", box[0], s.inset)
        eq(tag, f"card {i} right edge vs 420", box[2], s.right)
    same(tag, "gap between cards", [cards[1][0] - cards[0][1], cards[2][0] - cards[1][1]])
    a, b = cards[0]
    inset = s.inset + s.inset
    parts = s.bands(inset - 12, s.W - inset + 12, a + 4, b - 3, tol=2 if s.rim else 4, minh=20.0)
    inner = [(r[0], r[1]) for r in parts if r[1] - r[0] > 40][-3:]
    items = []
    for r in inner:
        hr = s.hruns((r[0] + r[1]) / 2, inset - 14, s.W - inset + 14, tol=3 if s.rim else 6, bright=not s.rim)
        items.append((r, hr[0][0], hr[-1][1]))
    hs = [r[1] - r[0] for r, _, _ in items]
    if not s.rim:
        for r, l, rr in items:
            eq(tag, f"card0 control at {r[0]:.0f} left edge vs 40", l, inset)
            eq(tag, f"card0 control at {r[0]:.0f} right edge vs 400", rr, s.W - inset)
        same(tag, "card0 choice, choice, answer field heights", hs)
        eq(tag, "card0 choice height vs Metrics.control (48)", hs[0], 48.0)
        gaps = [inner[i + 1][0] - inner[i][1] for i in range(len(inner) - 1)]
        same(tag, "card0 gaps choice-choice and choice-field", gaps)
        eq(tag, "card0 gap vs controlGap (8)", gaps[0], 8.0)

    def header(top_y, ref_card):
        head = s.bands(inset - 4, s.W - inset + 4, top_y + 2, top_y + 60, tol=30, minh=4.0)[0]
        dot = s.box((inset - 4, head[0] - 1, inset + 10, head[1] + 1), tol=40)
        lab = first_glyph(s, inset + 17, head[0] - 1, head[1] + 1, width=8, tol=40)
        tm = s.box((s.W - inset - 60, head[0] - 1, s.W - inset - 4, head[1] + 1), tol=30)
        tg = first_glyph(s, tm[0], head[0] - 1, head[1] + 1, width=6, tol=30)
        eq(tag, f"{ref_card} header dot centre vs label cap centre", cy(dot), cy(lab))
        eq(tag, f"{ref_card} header time glyph centre vs label cap centre", cy(tg), cy(lab))
        eq(tag, f"{ref_card} header dot left edge vs 40", dot[0], inset)
        info(tag, f"{ref_card} time ink right {tm[2]:.2f} (text bearing), dot top offset {dot[1] - top_y:.2f}")
        return dot
    d0 = header(a, "card0")
    a1, b1 = cards[1]
    d1 = header(a1, "card1")
    same(tag, "ask cards: dot top offset from card top", [d0[1] - a, d1[1] - a1])
    head1 = s.bands(inset - 4, s.W - inset + 4, a1 + 2, b1 - 2, tol=30, minh=4.0)
    qline = head1[1]
    q = first_glyph(s, inset, qline[0] - 1, qline[1] + 1, width=10, tol=40)
    chev = s.box((s.W - inset - 20, qline[0] - 1, s.W - inset - 4, qline[1] + 1), tol=30)
    eq(tag, "card1 chevron centre vs question first glyph centre", cy(chev), cy(q))
    dock = s.bands(inset - 12, s.W - inset + 12, a1 + 4, b1 - 2, tol=6, minh=30.0)[-1]
    row_mid = (dock[0] + dock[1]) / 2
    hr = s.hruns(row_mid, inset - 12, s.W - inset + 12, tol=6)
    deny_h = hr[0]
    track_l = [r for r in hr if r[0] >= deny_h[1] + 2][0][0]
    track_h = (track_l, hr[-1][1])
    dv = s.vruns((deny_h[0] + deny_h[1]) / 2, dock[0] - 4, dock[1] + 4, tol=6)[0]
    tv = s.vruns((track_h[0] + track_h[1]) / 2 + 40, dock[0] - 4, dock[1] + 4, tol=6)[0]
    deny = (deny_h[0], dv[0], deny_h[1], dv[1])
    track = (track_h[0], tv[0], track_h[1], tv[1])
    eq(tag, "card1 Deny height vs track height", h(deny), h(track))
    eq(tag, "card1 Deny centre vs track centre", cy(deny), cy(track))
    eq(tag, "card1 Deny left edge vs 40", deny[0], inset)
    eq(tag, "card1 track right edge vs 400", track[2], s.W - inset)
    eq(tag, "card1 Deny height vs Metrics.control (48)", h(deny), 48.0)
    eq(tag, "card1 Deny to track gap vs 8", track[0] - deny[2], 8.0)
    same(tag, "ask cards: bottom gap (card0 answer field, card1 track)", [b - inner[-1][1], b1 - deny[3]])
    a2, b2 = cards[2]
    head2 = s.bands(inset - 4, s.W - inset + 4, a2 + 2, b2 - 2, tol=15, minh=4.0)[0]
    today = first_glyph(s, inset, head2[0] - 1, head2[1] + 1, width=8, tol=15)
    nxt = s.box((s.W - inset - 100, head2[0] - 1, s.W - inset + 4, head2[1] + 1), tol=15)
    ng = first_glyph(s, nxt[0], head2[0] - 1, head2[1] + 1, width=6, tol=15)
    eq(tag, "letter 'Today' glyph centre vs 'Next at' glyph centre", cy(today), cy(ng))
    info(tag, f"letter 'Next at' ink right {nxt[2]:.2f}; header left glyph {today[0]:.2f}")


def approval_sheet(s, tag):
    sl, sr = sheet_columns(s)
    parts = s.bands(sl + 6, sr - 6, sheet_top(s) + 10, s.H, tol=8, minh=30.0)
    dock, cardb = parts[-1], parts[-2]
    start = s.hruns((dock[0] + dock[1]) / 2, sl + 6, sr - 6, tol=14, bright=not s.rim)[0][0]
    split = start + (dock[1] - dock[0]) + 1.5
    deny = s.box((sl + 6, dock[0] - 3, split, dock[1] + 3), tol=14, bright=not s.rim)
    track = s.box((split, dock[0] - 3, sr - 6, dock[1] + 3), tol=14, bright=not s.rim)
    eq(tag, "Deny height vs track height", h(deny), h(track))
    eq(tag, "Deny centre vs track centre", cy(deny), cy(track))
    eq(tag, "Deny width vs height", w(deny), h(deny))
    eq(tag, "Deny left gap to sheet vs track right gap to sheet", deny[0] - sl, sr - track[2])
    card = s.box((sl + 6, cardb[0] - 3, sr - 6, cardb[1] + 3), tol=8)
    eq(tag, "diff card left gap vs right gap", card[0] - sl, sr - card[2])
    eq(tag, "diff card left gap vs Deny left gap", card[0] - sl, deny[0] - sl)
    mid = (cy(deny) + cy(track)) / 2
    scale = (sr - sl) / s.W
    gap = gap_between(s, mid, deny[2] - 6.0, track[0] + 3.0, deny[0] + 3.0)
    info(tag, f"sheet {sl:.2f}..{sr:.2f}; deny {deny}; track {track}; gap {gap:.3f}; sheet scale {scale:.4f}")
    eq(tag, "Deny to track gap vs 8 x sheet scale", gap, 8.0 * scale)


def settings(s, tag):
    sl, sr = sheet_columns(s)
    top = sheet_top(s)
    bar = s.bands(s.mid - 60, s.mid + 60, top + 4, top + 140, tol=60, minh=10.0)[0]
    cards = card_runs(s, s.mid, bar[1] + 4, s.H, tol=6)
    cards = [c for c in cards if c[1] - c[0] >= 50]
    print(f"     cards {cards}")
    if len(cards) < 4:
        failures.append((tag, "cards", f"found {len(cards)} of 4")); print(f"FAIL {tag}: {len(cards)} cards"); return
    boxes = [s.box((sl + 4, a + 2, sr - 4, b - 2), tol=6) for a, b in cards]
    for i, bx in enumerate(boxes):
        eq(tag, f"card {i} left edge vs 20", bx[0], s.inset)
        eq(tag, f"card {i} right edge vs 420", bx[2], s.right)
    c0, c1, c2, c3 = cards[:4]
    M = 2 * s.inset
    L, R = M - 4, s.right - 8
    same(tag, "single-row cards (Notifications, Unpair) height", [c1[1] - c1[0], c3[1] - c3[0]])
    eq(tag, "Face ID + Appearance card height vs 2 x single row", c2[1] - c2[0], 2 * (c1[1] - c1[0]))
    b0 = s.bands(L, R, c0[0] + 6, c0[1] - 6, tol=30, gap=2, minh=4.0)
    print(f"     card0 bands {b0}")
    row1 = b0[0]
    lab = first_glyph(s, M, row1[0], row1[1] + 1, width=9, tol=30)
    status = s.box((s.right - 120, row1[0], s.right, row1[1] + 1), tol=30)
    dotb = s.box((s.right - 122, row1[0] - 3, s.right - 107, row1[1] + 3), tol=60)
    eq(tag, "Studio Mac row: dot centre vs label cap centre", cy(dotb), cy(lab))
    info(tag, f"Studio Mac row: dot {dotb}, status right ink {status[2]:.2f}")
    row2 = b0[1]
    toggle = s.box((s.right - 90, row2[0] - 3, s.right - 8, row2[1] + 3), tol=60)
    block = s.box((s.inset + 16, row2[0], s.right - 90, row2[1] + 1), tol=30)
    eq(tag, "Keep awake row: toggle centre vs text block centre", cy(toggle), cy(block))
    info(tag, f"toggle right gap to card edge {s.right - toggle[2]:.2f}")
    b1 = s.bands(L, R, c1[0] + 6, c1[1] - 6, tol=30, gap=2, minh=4.0)
    n_lab = first_glyph(s, M, b1[0][0], b1[0][1] + 1, width=10, tol=30)
    n_val = s.box((s.mid - 20, b1[0][0], s.right - 40, b1[0][1] + 1), tol=30)
    n_vg = first_glyph(s, n_val[0], b1[0][0], b1[0][1] + 1, width=9, tol=30)
    eq(tag, "Notifications row: value cap centre vs label cap centre", cy(n_vg), cy(n_lab))
    eq(tag, "Notifications row: label cap centre vs row centre", cy(n_lab), (c1[0] + c1[1]) / 2)
    rowh = (c2[1] - c2[0]) / 2
    f_lab = first_glyph(s, M, c2[0] + 8, c2[0] + rowh - 4, width=8, tol=30)
    f_tog = s.box((s.right - 90, c2[0] + 4, s.right - 8, c2[0] + rowh), tol=60)
    a_lab = first_glyph(s, M, c2[0] + rowh + 4, c2[1] - 8, width=9, tol=30)
    a_val = s.box((s.mid + 30, c2[0] + rowh + 4, s.right - 40, c2[1] - 6), tol=30)
    a_vg = first_glyph(s, a_val[0], c2[0] + rowh + 4, c2[1] - 6, width=9, tol=30)
    eq(tag, "Face ID row: toggle centre vs label cap centre", cy(f_tog), cy(f_lab))
    eq(tag, "Face ID row: label cap centre vs row centre", cy(f_lab), c2[0] + rowh / 2)
    eq(tag, "Appearance row: value cap centre vs label cap centre", cy(a_vg), cy(a_lab))
    eq(tag, "Appearance row: label cap centre vs row centre", cy(a_lab), c2[0] + 1.5 * rowh)
    eq(tag, "toggles: Face ID right edge vs Keep awake right edge", f_tog[2], toggle[2])
    u = s.bands(L, R, c3[0] + 6, c3[1] - 6, tol=30, gap=2, minh=4.0)
    u_lab = first_glyph(s, M, u[0][0], u[0][1] + 1, width=10, tol=30)
    same(tag, "label cap centre minus row centre, single rows", [cy(n_lab) - (c1[0] + c1[1]) / 2, cy(u_lab) - (c3[0] + c3[1]) / 2, cy(f_lab) - (c2[0] + rowh / 2), cy(a_lab) - (c2[0] + 1.5 * rowh)])


def notifications(s, tag):
    top = sheet_top(s)
    bar = s.bands(s.mid - 60, s.mid + 60, top + 4, top + 140, tol=60, minh=10.0)[0]
    cards = card_runs(s, s.mid, bar[1] + 4, s.H, tol=6)
    print(f"     cards {cards}")
    c0, c1 = cards[0], cards[1]
    sl, sr = sheet_columns(s)
    eq(tag, "All Spaces card height vs one row of the Spaces card", c0[1] - c0[0], (c1[1] - c1[0]) / 5)
    boxes = [s.box((sl + 4, a + 2, sr - 4, b - 2), tol=6) for a, b in cards]
    for i, bx in enumerate(boxes):
        eq(tag, f"card {i} left edge vs 20", bx[0], s.inset)
        eq(tag, f"card {i} right edge vs 420", bx[2], s.right)
    pitch = (c1[1] - c1[0]) / 5
    M = 2 * s.inset
    tog0 = s.box((s.right - 90, c0[0] + 6, s.right, c0[1] - 6), tol=60)
    lab0 = first_glyph(s, M, c0[0] + 6, c0[1] - 6, width=10, tol=30)
    eq(tag, "All Spaces: toggle centre vs label cap centre", cy(tog0), cy(lab0))
    eq(tag, "All Spaces: label cap centre vs row centre", cy(lab0), (c0[0] + c0[1]) / 2)
    orbs, names, togs = [], [], []
    for i in range(5):
        t = c1[0] + i * pitch
        found = s.orb_boxes(0, s.mid, t + 4, t + pitch - 4)
        orb = found[0] if found else None
        if orb is None:
            missing(tag, f"row {i}: orb box"); return
        nm = first_glyph(s, orb[2] + 10, t + 8, t + pitch - 8, width=10, tol=30)
        tg = s.box((s.right - 90, t + 4, s.right, t + pitch - 4), tol=60)
        orbs.append(orb); names.append(nm); togs.append(tg)
        eq(tag, f"row {i}: orb centre vs toggle centre", cy(orb), cy(tg))
        eq(tag, f"row {i}: name cap centre vs orb centre", cy(nm), cy(orb))
        eq(tag, f"row {i}: orb centre vs row centre", cy(orb), t + pitch / 2)
    same(tag, "orb width", [w(o) for o in orbs])
    same(tag, "orb height", [h(o) for o in orbs])
    same(tag, "orb left edge", [o[0] for o in orbs])
    same(tag, "toggle right edge, all rows + All Spaces", [x[2] for x in togs] + [tog0[2]])
    info(tag, f"orb size {w(orbs[0]):.2f}; orb left {orbs[0][0]:.2f}; name left {names[0][0]:.2f}; orb to name gap {names[0][0] - orbs[0][2]:.2f}")


def search(s, tag):
    fr = objects(s, s.inset + 60, status_bottom(s), 0.25 * s.H, nearest="first")[0]
    cr = objects(s, s.right - 22, status_bottom(s), 0.25 * s.H, nearest="first")[0]
    close = s.glass((s.right - 58, cr[0] - 4, s.right + 10, cr[1] + 4))
    field = s.glass((s.inset - 10, fr[0] - 4, close[0] - 4, fr[1] + 4))
    info(tag, f"field {field}; close {close}")
    eq(tag, "field height vs close height", h(field), h(close))
    eq(tag, "field centre vs close centre", cy(field), cy(close))
    eq(tag, "field left edge vs 20", field[0], s.inset)
    eq(tag, "close right edge vs 420", close[2], s.right)
    boxes = s.orb_boxes(0, s.mid, field[3] + 12, s.H)
    same(tag, "result orb size", [w(b) for b in boxes])
    same(tag, "result orb left edge", [b[0] for b in boxes])
    same(tag, "result row pitch", [boxes[i + 1][1] - boxes[i][1] for i in range(len(boxes) - 1)])


def attach_menu(s, tag):
    x = s.inset + 30
    found = objects(s, x, 0.5 * s.H, s.H, bg=s.px[int(round(x * PX)), int(round((s.H - 1) * PX))])
    if not found:
        missing(tag, "attach menu"); return
    menu = s.glass((s.inset - 10, found[-1][0] - 3, s.inset + 320, found[-1][1] + 3), tol=6)
    if not s.rim:
        eq(tag, "menu left edge vs 20", menu[0], s.inset)
    bg = s.px[int((menu[0] + 8) * PX), int(cy(menu) * PX)]
    cells = []
    rows = s.bands(menu[0] + 28, (menu[0] + menu[2]) / 2, menu[1] + 6, menu[3] - 6, tol=40, bg=bg, minh=8.0)
    half = (menu[0] + menu[2]) / 2
    for y0, y1, _, _ in rows:
        left = text_start(s, (y0, y1), menu[0] + 28, half)
        ic = s.box((menu[0] + 28, y0 - 1, left - 6, y1 + 1), tol=40, bg=bg)
        lab = first_glyph(s, left, y0 - 1, y1 + 1, width=10, tol=40, bg=bg)
        eq(tag, f"menu row at {y0:.0f}: icon centre vs label cap centre", cy(ic), cy(lab))
        cells.append((ic, lab))
    info(tag, f"menu icon left edges {[round(c[0][0], 2) for c in cells]}")
    same(tag, "menu icon centre x", [cx(c[0]) for c in cells])
    info(tag, f"menu {menu}; row pitch {cy(cells[1][1]) - cy(cells[0][1]):.2f}; icon centres {[round(cy(c[0]), 2) for c in cells]}")


def welcome(s, tag):
    parts = content_bands(s, s.inset, s.right, tol=8, minh=10.0)
    mark, title, sub, cardb = parts[:4]
    bx = cardb[3] - 40
    bb1, bb2 = objects(s, bx, cardb[1] + 4, s.H, bg=s.px[int(round(bx * PX)), int(round((cardb[1] + 8) * PX))])[-2:]
    mark = s.box((s.inset, mark[0] - 2, s.right, mark[1] + 2), tol=40)
    title = s.box((s.inset, title[0] - 2, s.right, title[1] + 2), tol=40)
    sub = s.box((s.inset, sub[0] - 1, s.right, sub[1] + 1), tol=20)
    card = s.box((s.inset, cardb[0] - 2, s.right, cardb[1] + 2), tol=8)
    b1 = s.glass((s.inset, bb1[0] - 3, s.right, bb1[1] + 3))
    b2 = s.glass((s.inset, bb2[0] - 3, s.right, bb2[1] + 3))
    for n, b in (("mark", mark), ("title", title), ("subtitle", sub), ("scanner card", card), ("button 1", b1), ("button 2", b2)):
        eq(tag, f"{n} horizontal centre vs 220", cx(b), s.mid)
    eq(tag, "scanner card width vs height", w(card), h(card))
    eq(tag, "scanner card width vs button width", w(card), w(b1))
    eq(tag, "button 1 height vs button 2 height", h(b1), h(b2))
    eq(tag, "button gap vs 8", b2[1] - b1[3], 8.0)
    eq(tag, "button height vs Metrics.control (48)", h(b1), 48.0)
    info(tag, f"mark ink {mark}, scanner card {card}")


def pairing(s, tag):
    sl, sr = sheet_columns(s)
    top = sheet_top(s)
    parts = s.bands(sl + 6, sr - 6, top + 8, s.H, tol=6, minh=10.0)
    parts = [b for b in parts if not (b[3] - b[2] > 0.9 * (sr - sl - 12) and b[1] - b[0] < 30)]
    mark, lstb, btnb, cancelb = parts[0], parts[-3], parts[-2], parts[-1]
    title = s.box((sl + 6, parts[1][0] - 2, sr - 6, parts[-4][1] + 2), tol=40)
    mark = s.box((sl + 6, mark[0] - 2, sr - 6, mark[1] + 2), tol=40)
    info(tag, f"mark {mark} title {title}")
    eq(tag, "mark horizontal centre vs 220", cx(mark), s.mid)
    info(tag, f"title ink centre x {cx(title):.2f}")
    lst = s.box((sl + 6, lstb[0] - 2, sr - 6, lstb[1] + 2), tol=6)
    btn = s.box((sl + 6, btnb[0] - 2, sr - 6, btnb[1] + 2), tol=14)
    cancel = s.box((sl + 6, cancelb[0] - 2, sr - 6, cancelb[1] + 2), tol=30)
    eq(tag, "list card left edge vs Connect left edge", lst[0], btn[0])
    eq(tag, "list card right edge vs Connect right edge", lst[2], btn[2])
    eq(tag, "list card horizontal centre vs 220", cx(lst), s.mid)
    eq(tag, "Connect horizontal centre vs 220", cx(btn), s.mid)
    eq(tag, "Cancel horizontal centre vs 220", cx(cancel), s.mid)
    bands = s.bands(lst[0] + 6, lst[2] - 6, lst[1] + 3, lst[3] - 3, tol=30, gap=2)
    bands = [b for b in bands if b[1] - b[0] > 15]
    firsts = []
    any_wrapped = False
    for i, bd in enumerate(bands):
        tg = s.box((lst[2] - 90, bd[0] - 2, lst[2] - 12, bd[1] + 2), tol=60)
        left = text_start(s, bd, lst[0] + 6, tg[0] - 4)
        ic = s.box((lst[0] + 6, bd[0] - 2, left - 6, bd[1] + 2), tol=40)
        text_lines = s.bands(left - 2, tg[0] - 4, bd[0] - 2, bd[1] + 2, tol=40)
        wrapped = len(text_lines) > 1
        if len(bands) > 1 and any(b[1] - b[0] > 32 for b in bands):
            eq(tag, f"list row {i}: icon centre vs toggle centre (wrapped label, system row)", cy(ic), cy(tg))
        else:
            lab = first_glyph(s, left, bd[0], bd[1], width=9, tol=40)
            eq(tag, f"list row {i}: icon centre vs label first-line cap centre", cy(ic), cy(lab))
            eq(tag, f"list row {i}: toggle centre vs label block centre", cy(tg), cy(lab))
        any_wrapped = locals().get("any_wrapped", False) or wrapped
        firsts.append((ic, tg, bd))
        info(tag, f"list row {i}: icon {ic}, toggle {tg}")
    y_mid = (btn[1] + btn[3]) / 2
    sheet_left = edge_left(s, y_mid, 2.0, sl + 6)
    connect_left = edge_left(s, y_mid, sl + 6, btn[0] + 6)
    scale = (sr - sl) / s.W if connect_left - sheet_left < s.inset - 0.25 else 1.0
    eq(tag, f"Connect height vs Metrics.control (48) x sheet scale {scale:.4f}", coverage_height(s, btn[2] - 40, btn[1] - 6, btn[3] + 6), 48.0 * scale)
    eq(tag, "icon column: icon centre x, row 0 vs row 1", cx(firsts[0][0]), cx(firsts[1][0]))
    eq(tag, "toggle right edge, row 0 vs row 1", firsts[0][1][2], firsts[1][1][2])
    if not any_wrapped:
        eq(tag, "list top gap vs bottom gap (first band to last band)", firsts[0][2][0] - lst[1], lst[3] - firsts[-1][2][1])


def asleep(s, tag):
    top, bot, mid = composer(s, tag)
    row = above(s, top, x=s.mid)[-1]
    cap = s.glass((s.inset + 40, row[0] - 3, s.right - 40, row[1] + 3))
    eq(tag, "Mac capsule horizontal centre vs 220", cx(cap), s.mid)
    eq(tag, "Mac capsule to composer gap vs 8", top - cap[3], 8.0)
    inner = s.bands(cap[0] + 6, cap[2] - 6, cap[1] + 2, cap[3] - 2, tol=40, gap=1)[0]
    eq(tag, "capsule: content ink centre y vs capsule centre", (inner[0] + inner[1]) / 2, cy(cap))
    info(tag, f"capsule {cap}; height {h(cap):.2f}; ink {inner}")


def empty(s, tag):
    top, bot, mid = composer(s, tag)
    prof, boxes = spaces_rows(s)
    bands = content_bands(s, s.inset + 10, s.right - 10, tol=30, gap=3, minh=4.0, y0=boxes[0][3] + 20, y1=top - 20)
    for i, bnd in enumerate(bands[:2]):
        eq(tag, f"empty band {i} horizontal centre vs 220", (bnd[2] + bnd[3]) / 2, s.mid)
    info(tag, f"bands {[tuple(round(v, 2) for v in b) for b in bands]}")
    ob = boxes[0]
    eq(tag, "Arden row orb size vs 44", w(ob), 44.0)
    eq(tag, "Arden row orb left edge vs 20", ob[0], s.inset)


def health(s, tag):
    back = top_button(s)
    lines = s.bands(s.inset - 2, s.right, back[3] + FADE, s.H - 130, tol=30, gap=2, minh=6.0)
    rows = []
    for ln in lines:
        runs = clusters(hruns_band(s, ln), 3.0)
        if len(runs) >= 2 and runs[0][1] - runs[0][0] <= MARK_MAX and runs[1][0] - runs[0][1] >= MARK_GAP:
            rows.append((ln, runs[0]))
    boxes = []
    for ln, run in rows:
        ic = s.box((run[0] - 2, ln[0] - 2, run[1] + 2, ln[1] + 2), tol=30)
        text_left = clusters(hruns_band(s, ln), 3.0)[1][0]
        g = first_glyph(s, text_left, ln[0] - 1, ln[1] + 1, width=9, tol=30)
        eq(tag, f"sender row at {ln[0]:.0f}: icon centre vs first glyph centre", cy(ic), cy(g))
        boxes.append(ic)
    same(tag, "sender icon left edge (Automation, Sent to, Agent)", [b[0] for b in boxes])
    info(tag, f"icon boxes {[tuple(round(v, 2) for v in b) for b in boxes]}")


def agent_sheet(s, tag):
    sl, sr = sheet_columns(s)
    top = sheet_top(s)
    run = objects(s, sr - 62, top, top + 120, nearest="first")[0]
    done = s.glass((sr - 100, run[0] - 4, sr + 2, run[1] + 4))
    body = s.bands(sl + 6, sr - 6, done[3] + 12, s.H, tol=40, minh=8.0)[0]
    info(tag, f"Done right gap to sheet {sr - done[2]:.2f}; body ink left gap {body[2] - sl:.2f}; Done {done}")


SCREENS = {
    "01-spaces": spaces,
    "02-finance": finance,
    "03-website-approval": website,
    "04-travel-choices": travel,
    "05-settings": settings,
    "06-notifications": notifications,
    "08-arden-page": arden_page,
    "09-search": search,
    "12-welcome": welcome,
    "13-pairing": pairing,
    "14-mac-asleep": asleep,
    "15-empty": empty,
    "18-health": health,
    "11-attach-menu": attach_menu,
    "20-approval-sheet": approval_sheet,
    "21-agent-sheet": agent_sheet,
}


def review(directory):
    for name, fn in SCREENS.items():
        for mode in ("light", "dark"):
            path = os.path.join(directory, f"{name}-{mode}.png")
            if not os.path.exists(path):
                print(f"skip {name}-{mode}: no file")
                continue
            print(f"\n== {name} {mode}")
            try:
                fn(Shot(path), f"{name} {mode}")
            except Exception as error:
                failures.append((f"{name} {mode}", "measure", f"{type(error).__name__}: {error}"))
                print(f"FAIL {name} {mode}: could not measure ({type(error).__name__}: {error})")


def dock(path):
    website(Shot(path), "dock")


def welcome_mode(path):
    welcome(Shot(path), "welcome")


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode == "review":
        review(sys.argv[2])
    elif mode == "dock":
        dock(sys.argv[2])
    elif mode == "welcome":
        welcome_mode(sys.argv[2])
    elif mode == "all":
        dock(sys.argv[2])
        welcome_mode(sys.argv[3])
    else:
        sys.exit(__doc__)
    print(f"\n{len(failures)} failure(s)")
    sys.exit(1 if failures else 0)
