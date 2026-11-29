const DIAGRAM = { nodeGap: 32, routeGap: 16, layerGap: 56, padX: 16, padY: 12, lineHeight: 18 };

function diagram(target, spec) {
  const host = typeof target === "string" ? document.getElementById(target) : target;
  if (!(host instanceof HTMLElement) || spec == null) return;
  const graph = diagramGraph(spec);
  if (graph.nodes.size === 0) return emptyStatus(host, "No nodes.");
  const across = spec.direction === "right" ? "height" : "width";
  const along = across === "width" ? "height" : "width";
  const layers = diagramLayers(graph);
  diagramOrder(graph, layers);
  diagramPlace(graph, layers, across, along);
  host.replaceChildren(diagramSvg(graph, spec, across));
  notifySize();
}

function diagramGraph(spec) {
  const text = (v) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
  const toneOf = (v) => (Number.isInteger(v) && v >= 1 && v <= 6 ? v : null);
  const nodes = new Map();
  const add = (raw) => {
    const id = text(typeof raw === "object" && raw !== null ? raw.id : raw);
    if (!id || nodes.has(id)) return;
    const n = typeof raw === "object" && raw !== null ? raw : {};
    nodes.set(id, {
      id,
      label: text(n.label) || id,
      note: text(n.note),
      tone: toneOf(n.tone),
      muted: n.muted === true,
      group: text(n.group) || null,
      up: [],
      down: []
    });
  };
  for (const n of Array.isArray(spec.nodes) ? spec.nodes : []) add(n);
  const edges = [];
  for (const raw of Array.isArray(spec.edges) ? spec.edges : []) {
    const from = text(raw?.from);
    const to = text(raw?.to);
    if (!from || !to || from === to) continue;
    add(from);
    add(to);
    edges.push({
      from,
      to,
      label: text(raw.label),
      style: ["dashed", "strong"].includes(raw.style) ? raw.style : null,
      both: raw.both === true,
      reversed: false,
      points: []
    });
  }
  const groups = (Array.isArray(spec.groups) ? spec.groups : []).flatMap((raw) => {
    const id = text(raw?.id);
    return id ? [{ id, label: text(raw.label) || id, tone: toneOf(raw.tone) }] : [];
  });
  return { nodes, edges, groups };
}

function diagramLayers(graph) {
  const state = new Map();
  const visit = (id) => {
    state.set(id, "open");
    for (const e of graph.edges) {
      if (e.from !== id || e.reversed) continue;
      if (state.get(e.to) === "open") e.reversed = true;
      else if (!state.has(e.to)) visit(e.to);
    }
    state.set(id, "done");
  };
  for (const id of graph.nodes.keys()) if (!state.has(id)) visit(id);
  const forward = graph.edges.map((edge) =>
    edge.reversed ? { edge, from: edge.to, to: edge.from } : { edge, from: edge.from, to: edge.to }
  );
  const layer = new Map([...graph.nodes.keys()].map((id) => [id, 0]));
  for (let pass = 0; pass < graph.nodes.size; pass++) {
    let moved = false;
    for (const { from, to } of forward) {
      if (layer.get(to) < layer.get(from) + 1) {
        layer.set(to, layer.get(from) + 1);
        moved = true;
      }
    }
    if (!moved) break;
  }
  const layers = Array.from({ length: Math.max(...layer.values()) + 1 }, () => []);
  for (const [id, idx] of layer) layers[idx].push(graph.nodes.get(id));
  for (const { edge, from, to } of forward) {
    let prev = graph.nodes.get(from);
    for (let idx = layer.get(from) + 1; idx < layer.get(to); idx++) {
      const route = { id: `${from}>${to}#${idx}`, route: true, group: null, up: [], down: [] };
      layers[idx].push(route);
      edge.points.push(route);
      prev.down.push(route);
      route.up.push(prev);
      prev = route;
    }
    const target = graph.nodes.get(to);
    prev.down.push(target);
    target.up.push(prev);
    edge.first = graph.nodes.get(from);
    edge.last = target;
  }
  return layers;
}

function diagramOrder(graph, layers) {
  const pos = new Map();
  layers.forEach((nodes) => nodes.forEach((n, at) => pos.set(n, at)));
  const mean = (nodes) =>
    nodes.length === 0 ? null : nodes.reduce((s, n) => s + pos.get(n), 0) / nodes.length;
  for (let sweep = 0; sweep < 8; sweep++) {
    const down = sweep % 2 === 0;
    for (const nodes of down ? layers.slice(1) : layers.slice(0, -1).reverse()) {
      const key = new Map(nodes.map((n) => [n, mean(down ? n.up : n.down) ?? pos.get(n)]));
      const gKey = new Map();
      for (const n of nodes) {
        if (n.group === null || gKey.has(n.group)) continue;
        const m = nodes.filter((o) => o.group === n.group);
        gKey.set(n.group, m.reduce((s, o) => s + key.get(o), 0) / m.length);
      }
      nodes.sort(
        (a, b) =>
          (a.group === null ? key.get(a) : gKey.get(a.group)) -
            (b.group === null ? key.get(b) : gKey.get(b.group)) || key.get(a) - key.get(b)
      );
      nodes.forEach((n, at) => pos.set(n, at));
    }
  }
  const spread = new Map();
  layers.forEach((nodes) =>
    nodes.forEach((n, at) => {
      if (n.group === null) return;
      const e = spread.get(n.group) ?? { sum: 0, count: 0 };
      e.sum += nodes.length > 1 ? at / (nodes.length - 1) : 0.5;
      e.count += 1;
      spread.set(n.group, e);
    })
  );
  for (const nodes of layers) {
    const rank = (n) => {
      const e = spread.get(n.group);
      if (e !== undefined) return e.sum / e.count;
      return nodes.length > 1 ? pos.get(n) / (nodes.length - 1) : 0.5;
    };
    nodes.sort((a, b) => rank(a) - rank(b) || pos.get(a) - pos.get(b));
    nodes.forEach((n, at) => pos.set(n, at));
  }
}

function diagramPlace(graph, layers, across, along) {
  const ctx = document.createElement("canvas").getContext("2d");
  const family = getComputedStyle(document.body).fontFamily || "sans-serif";
  const measure = (text, weight, size) => {
    if (ctx === null) return text.length * size * 0.56;
    ctx.font = `${weight} ${size}px ${family}`;
    return ctx.measureText(text).width;
  };
  for (const n of graph.nodes.values()) {
    const lines = diagramWrap(n.label, 200, (t) => measure(t, 500, 14));
    const noteW = n.note ? measure(n.note, 400, 12) : 0;
    n.lines = lines;
    n.width = Math.ceil(
      Math.max(
        96,
        Math.min(232, Math.max(...lines.map((l) => measure(l, 500, 14)), noteW) + DIAGRAM.padX * 2)
      )
    );
    n.height = DIAGRAM.padY * 2 + lines.length * DIAGRAM.lineHeight + (n.note ? 16 : 0);
  }
  for (const nodes of layers) for (const n of nodes) if (n.route) n.width = n.height = 0;
  const gap = (a, b) => (a.route || b.route ? DIAGRAM.routeGap : DIAGRAM.nodeGap);
  const separate = (nodes, at) =>
    (nodes[at - 1][across] + nodes[at][across]) / 2 + gap(nodes[at - 1], nodes[at]);
  const packRight = (nodes) => {
    for (let at = 1; at < nodes.length; at++)
      nodes[at].cross = Math.max(nodes[at].cross, nodes[at - 1].cross + separate(nodes, at));
  };
  const labelled = graph.edges.some((e) => e.label !== "");
  const grouped = graph.groups.length > 0 || [...graph.nodes.values()].some((n) => n.group);
  const labelRoom = (nodes) =>
    along === "width"
      ? Math.max(
          0,
          ...graph.edges
            .filter((e) => e.label && nodes.includes(e.first))
            .map((e) => measure(e.label, 400, 12) + 16 + (grouped ? 32 : 0))
        )
      : 0;
  let offset = grouped ? 30 : 0;
  for (const nodes of layers) {
    const size = Math.max(...nodes.map((n) => n[along]));
    for (const n of nodes) n.main = offset + size / 2;
    offset +=
      size +
      Math.max(DIAGRAM.layerGap + (labelled ? 16 : 0) + (grouped ? 24 : 0), labelRoom(nodes));
    let cursor = 0;
    nodes.forEach((n, at) => {
      if (at > 0) cursor += gap(nodes[at - 1], n);
      n.cross = cursor + n[across] / 2;
      cursor += n[across];
    });
  }
  for (let sweep = 0; sweep < 8; sweep++) {
    const down = sweep % 2 === 0;
    for (const nodes of down ? layers.slice(1) : layers.slice(0, -1).reverse()) {
      for (const n of nodes) {
        const nb = down ? n.up : n.down;
        if (nb.length > 0) n.cross = nb.reduce((s, o) => s + o.cross, 0) / nb.length;
      }
      packRight(nodes);
      for (let at = nodes.length - 2; at >= 0; at--)
        nodes[at].cross = Math.min(nodes[at].cross, nodes[at + 1].cross - separate(nodes, at + 1));
    }
  }
  const all = layers.flat();
  const members = (g) => all.filter((n) => n.group === g);
  const reach = (nodes, side) => Math.max(...nodes.map((n) => side * n.cross + n[across] / 2));
  const bands = [...new Set(all.map((n) => n.group).filter(Boolean))].sort(
    (a, b) => reach(members(b), -1) - reach(members(a), -1)
  );
  let fence = -Infinity;
  for (const group of bands) {
    const nodes = members(group);
    const shift = fence + reach(nodes, -1);
    if (shift > 0) {
      for (const n of nodes) n.cross += shift;
      for (const l of layers) packRight(l);
    }
    fence = reach(nodes, 1) + 56;
  }
  for (const l of bands.length > 0 ? layers : []) {
    for (const n of l) {
      const nb = [...n.up, ...n.down];
      if (n.group === null && nb.length > 0)
        n.cross = nb.reduce((s, o) => s + o.cross, 0) / nb.length;
    }
    packRight(l);
  }
  const least = Math.min(...all.map((n) => n.cross - n[across] / 2));
  for (const n of all) n.cross -= least - (grouped ? 16 : 0);
}

function diagramWrap(label, limit, width) {
  const lines = [""];
  for (const word of label.split(/\s+/).filter(Boolean)) {
    const candidate = lines.at(-1) === "" ? word : `${lines.at(-1)} ${word}`;
    if (width(candidate) <= limit || lines.at(-1) === "") lines[lines.length - 1] = candidate;
    else if (lines.length < 2) lines.push(word);
    else {
      lines[1] = `${lines[1]}…`;
      break;
    }
  }
  return lines.map((l) => (width(l) > limit ? truncate(l, Math.floor(limit / 7.5)) : l));
}

function diagramSvg(graph, spec, across) {
  const down = across === "width";
  const pt = (cross, main) => (down ? { x: cross, y: main } : { x: main, y: cross });
  const box = (n) => {
    const c = pt(n.cross, n.main);
    return { x: c.x - n.width / 2, y: c.y - n.height / 2, width: n.width, height: n.height };
  };
  const nodes = [...graph.nodes.values()];
  const groupIds = [
    ...new Set([...graph.groups.map((g) => g.id), ...nodes.map((n) => n.group).filter(Boolean)])
  ];
  const groups = groupIds.flatMap((id) => {
    const m = nodes.filter((n) => n.group === id).map(box);
    if (m.length === 0) return [];
    const meta = graph.groups.find((g) => g.id === id) ?? { label: id, tone: null };
    const x = Math.min(...m.map((i) => i.x)) - 16;
    const y = Math.min(...m.map((i) => i.y)) - 30;
    const r = Math.max(...m.map((i) => i.x + i.width)) + 16;
    const b = Math.max(...m.map((i) => i.y + i.height)) + 16;
    return [{ ...meta, x, y, width: r - x, height: b - y }];
  });
  const boxes = [...nodes.map(box), ...groups];
  const width = Math.ceil(Math.max(...boxes.map((i) => i.x + i.width))) + 24;
  const height = Math.ceil(Math.max(...boxes.map((i) => i.y + i.height))) + 24;
  const svg = svgElement("svg", {
    class: "viz-diagram",
    viewBox: `-12 -12 ${width} ${height}`,
    width,
    role: "img",
    "aria-label": spec.title || "Diagram",
    style: `inline-size:${width}px;max-inline-size:100%;min-inline-size:min(${width}px,560px)`
  });
  svg.append(svgElement("title", {}, spec.title || "Diagram"));
  for (const g of groups) {
    svg.append(
      svgElement("rect", {
        class: "group",
        x: g.x,
        y: g.y,
        width: g.width,
        height: g.height,
        rx: 12,
        ...(g.tone ? { "data-tone": g.tone } : {})
      }),
      svgElement("text", { class: "note", x: g.x + 12, y: g.y + 19 }, g.label)
    );
  }
  for (const e of graph.edges) e.startPort = e.endPort = 0;
  const towards = (e, start) =>
    (start ? (e.points[0] ?? e.last) : (e.points.at(-1) ?? e.first)).cross;
  for (const n of nodes) {
    for (const start of [true, false]) {
      const attached = graph.edges
        .filter((e) => (start ? e.first : e.last) === n)
        .sort((a, b) => towards(a, start) - towards(b, start));
      if (attached.length < 2) continue;
      const spacing = Math.min(18, (n[across] - 24) / attached.length);
      attached.forEach((e, at) => {
        const off = (at - (attached.length - 1) / 2) * spacing;
        if (start) e.startPort = off;
        else e.endPort = off;
      });
    }
  }
  const labels = [];
  for (const edge of graph.edges) {
    const end = (n, side) =>
      n.route
        ? { cross: n.cross, main: n.main }
        : {
            cross: n.cross + (side > 0 ? edge.startPort : edge.endPort),
            main: n.main + side * ((down ? n.height : n.width) / 2)
          };
    const stops = [end(edge.first, 1), ...edge.points.map((r) => end(r, 0)), end(edge.last, -1)];
    let d = "";
    stops.forEach((stop, at) => {
      const { x, y } = pt(stop.cross, stop.main);
      if (at === 0) d = `M${x} ${y}`;
      else if (Math.abs(stops[at - 1].cross - stop.cross) < 1) d += down ? ` V${y}` : ` H${x}`;
      else {
        const mid = (stops[at - 1].main + stop.main) / 2;
        d += down ? ` V${mid} H${x} V${y}` : ` H${mid} V${y} H${x}`;
      }
    });
    const marker = {};
    if (edge.both)
      Object.assign(marker, {
        "marker-start": "url(#arden-arrow-start)",
        "marker-end": "url(#arden-arrow)"
      });
    else if (edge.reversed) marker["marker-start"] = "url(#arden-arrow-start)";
    else marker["marker-end"] = "url(#arden-arrow)";
    if (edge.label) {
      const next = edge.points[0] ?? edge.last;
      const crosses = (a, b) => a.group !== null && a.group !== b.group;
      const tailShift = down ? 30 : 16;
      const spot = pt(
        stops[1].cross,
        (stops[0].main +
          (crosses(edge.first, next) ? 16 : 0) +
          stops[1].main -
          (crosses(next, edge.first) ? tailShift : 0)) /
          2
      );
      labels.push(
        svgElement(
          "text",
          {
            class: "note edge-label",
            x: spot.x + (down ? 8 : 0),
            y: spot.y + (down ? 4 : -8),
            "text-anchor": down ? "start" : "middle"
          },
          edge.label
        )
      );
    }
    svg.append(
      svgElement("path", { class: ["edge", edge.style].filter(Boolean).join(" "), d, ...marker })
    );
  }
  for (const n of nodes) {
    const f = box(n);
    const mid = f.x + f.width / 2;
    svg.append(
      svgElement("rect", {
        class: n.muted ? "node node-muted" : "node",
        x: f.x,
        y: f.y,
        width: f.width,
        height: f.height,
        rx: 8,
        ...(n.tone ? { "data-tone": n.tone } : {})
      }),
      ...n.lines.map((l, at) =>
        svgElement(
          "text",
          { class: "center title", x: mid, y: f.y + DIAGRAM.padY + 9 + at * DIAGRAM.lineHeight },
          l
        )
      )
    );
    if (n.note)
      svg.append(
        svgElement(
          "text",
          {
            class: "center note",
            x: mid,
            y: f.y + DIAGRAM.padY + n.lines.length * DIAGRAM.lineHeight + 7
          },
          truncate(n.note, 34)
        )
      );
  }
  svg.append(...labels);
  const frame = el("div", { className: "viz-diagram-frame" });
  frame.append(svg);
  return frame;
}
