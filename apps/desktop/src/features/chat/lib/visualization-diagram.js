const DIAGRAM_DIRECTION = Object.freeze({ right: "right" });
const DIAGRAM_EXTENT = Object.freeze({ width: "width", height: "height" });
const DIAGRAM_VISIT = Object.freeze({ open: "open", done: "done" });
const DIAGRAM = { nodeGap: 32, routeGap: 16, layerGap: 56, padX: 16, padY: 12, lineHeight: 18 };

function diagram(target, specification) {
  const host = typeof target === "string" ? document.getElementById(target) : target;
  if (!(host instanceof HTMLElement) || specification == null) return;
  const graph = diagramGraph(specification);
  if (graph.nodes.size === 0) {
    const empty = Object.assign(document.createElement("p"), { textContent: "No nodes." });
    empty.setAttribute("role", "status");
    host.replaceChildren(empty);
    notifySize();
    return;
  }
  const across =
    specification.direction === DIAGRAM_DIRECTION.right
      ? DIAGRAM_EXTENT.height
      : DIAGRAM_EXTENT.width;
  const along = across === DIAGRAM_EXTENT.width ? DIAGRAM_EXTENT.height : DIAGRAM_EXTENT.width;
  const layers = diagramLayers(graph);
  diagramOrder(graph, layers);
  diagramPlace(graph, layers, across, along);
  host.replaceChildren(diagramSvg(graph, specification, across));
  notifySize();
}

function diagramGraph(specification) {
  const text = (value) =>
    typeof value === "string" || typeof value === "number" ? String(value) : "";
  const nodes = new Map();
  const add = (raw) => {
    const id = text(typeof raw === "object" && raw !== null ? raw.id : raw);
    if (id === "" || nodes.has(id)) return;
    const node = typeof raw === "object" && raw !== null ? raw : {};
    nodes.set(id, {
      id,
      label: text(node.label) || id,
      note: text(node.note),
      tone: Number.isInteger(node.tone) && node.tone >= 1 && node.tone <= 6 ? node.tone : null,
      muted: node.muted === true,
      group: text(node.group) || null,
      up: [],
      down: []
    });
  };
  for (const node of Array.isArray(specification.nodes) ? specification.nodes : []) add(node);
  const edges = [];
  for (const raw of Array.isArray(specification.edges) ? specification.edges : []) {
    const from = text(raw?.from);
    const to = text(raw?.to);
    if (from === "" || to === "" || from === to) continue;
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
  const groups = (Array.isArray(specification.groups) ? specification.groups : []).flatMap(
    (raw) => {
      const id = text(raw?.id);
      if (id === "") return [];
      const tone = Number.isInteger(raw.tone) && raw.tone >= 1 && raw.tone <= 6 ? raw.tone : null;
      return [{ id, label: text(raw.label) || id, tone }];
    }
  );
  return { nodes, edges, groups };
}

function diagramLayers(graph) {
  const state = new Map();
  const visit = (id) => {
    state.set(id, DIAGRAM_VISIT.open);
    for (const edge of graph.edges) {
      if (edge.from !== id || edge.reversed) continue;
      if (state.get(edge.to) === DIAGRAM_VISIT.open) edge.reversed = true;
      else if (!state.has(edge.to)) visit(edge.to);
    }
    state.set(id, DIAGRAM_VISIT.done);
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
  for (const [id, index] of layer) layers[index].push(graph.nodes.get(id));
  for (const { edge, from, to } of forward) {
    let previous = graph.nodes.get(from);
    for (let index = layer.get(from) + 1; index < layer.get(to); index++) {
      const route = { id: `${from}>${to}#${index}`, route: true, group: null, up: [], down: [] };
      layers[index].push(route);
      edge.points.push(route);
      previous.down.push(route);
      route.up.push(previous);
      previous = route;
    }
    const target = graph.nodes.get(to);
    previous.down.push(target);
    target.up.push(previous);
    edge.first = graph.nodes.get(from);
    edge.last = target;
  }
  return layers;
}

function diagramOrder(graph, layers) {
  const position = new Map();
  const index = () =>
    layers.forEach((nodes) => nodes.forEach((node, at) => position.set(node, at)));
  index();
  const mean = (nodes) =>
    nodes.length === 0
      ? null
      : nodes.reduce((sum, node) => sum + position.get(node), 0) / nodes.length;
  for (let sweep = 0; sweep < 8; sweep++) {
    const downward = sweep % 2 === 0;
    const order = downward ? layers.slice(1) : layers.slice(0, -1).reverse();
    for (const nodes of order) {
      const key = new Map(
        nodes.map((node) => [node, mean(downward ? node.up : node.down) ?? position.get(node)])
      );
      const groupKey = new Map();
      for (const node of nodes) {
        if (node.group === null) continue;
        const members = nodes.filter((other) => other.group === node.group);
        groupKey.set(
          node.group,
          members.reduce((sum, other) => sum + key.get(other), 0) / members.length
        );
      }
      nodes.sort(
        (a, b) =>
          (a.group === null ? key.get(a) : groupKey.get(a.group)) -
            (b.group === null ? key.get(b) : groupKey.get(b.group)) || key.get(a) - key.get(b)
      );
      nodes.forEach((node, at) => position.set(node, at));
    }
  }
  const spread = new Map();
  layers.forEach((nodes) =>
    nodes.forEach((node, at) => {
      if (node.group === null) return;
      const entry = spread.get(node.group) ?? { sum: 0, count: 0 };
      entry.sum += nodes.length > 1 ? at / (nodes.length - 1) : 0.5;
      entry.count += 1;
      spread.set(node.group, entry);
    })
  );
  for (const nodes of layers) {
    const rank = (node) => {
      const entry = spread.get(node.group);
      if (entry !== undefined) return entry.sum / entry.count;
      return nodes.length > 1 ? position.get(node) / (nodes.length - 1) : 0.5;
    };
    nodes.sort((a, b) => rank(a) - rank(b) || position.get(a) - position.get(b));
    nodes.forEach((node, at) => position.set(node, at));
  }
}

function diagramPlace(graph, layers, across, along) {
  const measure = diagramMeasure();
  for (const node of graph.nodes.values()) {
    const lines = diagramWrap(node.label, 200, (text) => measure(text, 500, 14));
    const noteWidth = node.note === "" ? 0 : measure(node.note, 400, 12);
    node.lines = lines;
    node.width = Math.ceil(
      Math.max(
        96,
        Math.min(
          232,
          Math.max(...lines.map((line) => measure(line, 500, 14)), noteWidth) + DIAGRAM.padX * 2
        )
      )
    );
    node.height =
      DIAGRAM.padY * 2 + lines.length * DIAGRAM.lineHeight + (node.note === "" ? 0 : 16);
  }
  for (const nodes of layers)
    for (const node of nodes) if (node.route) node.width = node.height = 0;
  const gap = (a, b) => (a.route || b.route ? DIAGRAM.routeGap : DIAGRAM.nodeGap);
  const labelled = graph.edges.some((edge) => edge.label !== "");
  const grouped = graph.groups.length > 0 || [...graph.nodes.values()].some((node) => node.group);
  const labelRoom = (nodes) =>
    along === DIAGRAM_EXTENT.width
      ? Math.max(
          0,
          ...graph.edges
            .filter((edge) => edge.label !== "" && nodes.includes(edge.first))
            .map((edge) => measure(edge.label, 400, 12) + 16 + (grouped ? 32 : 0))
        )
      : 0;
  let offset = grouped ? 30 : 0;
  for (const nodes of layers) {
    const size = Math.max(...nodes.map((node) => node[along]));
    for (const node of nodes) node.main = offset + size / 2;
    offset +=
      size +
      Math.max(DIAGRAM.layerGap + (labelled ? 16 : 0) + (grouped ? 24 : 0), labelRoom(nodes));
    let cursor = 0;
    nodes.forEach((node, at) => {
      if (at > 0) cursor += gap(nodes[at - 1], node);
      node.cross = cursor + node[across] / 2;
      cursor += node[across];
    });
  }
  const separate = (nodes, at) =>
    (nodes[at - 1][across] + nodes[at][across]) / 2 + gap(nodes[at - 1], nodes[at]);
  for (let sweep = 0; sweep < 8; sweep++) {
    const downward = sweep % 2 === 0;
    for (const nodes of downward ? layers.slice(1) : layers.slice(0, -1).reverse()) {
      for (const node of nodes) {
        const neighbours = downward ? node.up : node.down;
        if (neighbours.length > 0)
          node.cross = neighbours.reduce((sum, other) => sum + other.cross, 0) / neighbours.length;
      }
      for (let at = 1; at < nodes.length; at++)
        nodes[at].cross = Math.max(nodes[at].cross, nodes[at - 1].cross + separate(nodes, at));
      for (let at = nodes.length - 2; at >= 0; at--)
        nodes[at].cross = Math.min(nodes[at].cross, nodes[at + 1].cross - separate(nodes, at + 1));
    }
  }
  const members = (group) => layers.flat().filter((node) => node.group === group);
  const reach = (nodes, side) =>
    Math.max(...nodes.map((node) => side * node.cross + node[across] / 2));
  const bands = [
    ...new Set(
      layers
        .flat()
        .map((node) => node.group)
        .filter(Boolean)
    )
  ].sort((a, b) => reach(members(b), -1) - reach(members(a), -1));
  let fence = -Infinity;
  for (const group of bands) {
    const nodes = members(group);
    const shift = fence + reach(nodes, -1);
    if (shift > 0) {
      for (const node of nodes) node.cross += shift;
      for (const layer of layers)
        for (let at = 1; at < layer.length; at++)
          layer[at].cross = Math.max(layer[at].cross, layer[at - 1].cross + separate(layer, at));
    }
    fence = reach(nodes, 1) + 56;
  }
  for (const layer of bands.length > 0 ? layers : []) {
    for (const node of layer) {
      const neighbours = [...node.up, ...node.down];
      if (node.group === null && neighbours.length > 0)
        node.cross = neighbours.reduce((sum, other) => sum + other.cross, 0) / neighbours.length;
    }
    for (let at = 1; at < layer.length; at++)
      layer[at].cross = Math.max(layer[at].cross, layer[at - 1].cross + separate(layer, at));
  }
  const all = layers.flat();
  const least = Math.min(...all.map((node) => node.cross - node[across] / 2));
  for (const node of all) node.cross -= least - (grouped ? 16 : 0);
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
  return lines.map((line) =>
    width(line) > limit ? truncate(line, Math.floor(limit / 7.5)) : line
  );
}

function diagramMeasure() {
  const context = document.createElement("canvas").getContext("2d");
  const family = getComputedStyle(document.body).fontFamily || "sans-serif";
  return (text, weight, size) => {
    if (context === null) return text.length * size * 0.56;
    context.font = `${weight} ${size}px ${family}`;
    return context.measureText(text).width;
  };
}

function diagramSvg(graph, specification, across) {
  const down = across === DIAGRAM_EXTENT.width;
  const point = (cross, main) => (down ? { x: cross, y: main } : { x: main, y: cross });
  const box = (node) => {
    const centre = point(node.cross, node.main);
    return {
      x: centre.x - node.width / 2,
      y: centre.y - node.height / 2,
      width: node.width,
      height: node.height
    };
  };
  const nodes = [...graph.nodes.values()];
  const groupIds = [
    ...new Set([
      ...graph.groups.map((group) => group.id),
      ...nodes.map((node) => node.group).filter(Boolean)
    ])
  ];
  const groups = groupIds.flatMap((id) => {
    const members = nodes.filter((node) => node.group === id).map(box);
    if (members.length === 0) return [];
    const meta = graph.groups.find((group) => group.id === id) ?? { label: id, tone: null };
    const x = Math.min(...members.map((member) => member.x)) - 16;
    const y = Math.min(...members.map((member) => member.y)) - 30;
    const right = Math.max(...members.map((member) => member.x + member.width)) + 16;
    const bottom = Math.max(...members.map((member) => member.y + member.height)) + 16;
    return [{ ...meta, x, y, width: right - x, height: bottom - y }];
  });
  const boxes = [...nodes.map(box), ...groups];
  const width = Math.ceil(Math.max(...boxes.map((item) => item.x + item.width))) + 24;
  const height = Math.ceil(Math.max(...boxes.map((item) => item.y + item.height))) + 24;
  const svg = svgElement("svg", {
    class: "viz-diagram",
    viewBox: `-12 -12 ${width} ${height}`,
    width,
    role: "img",
    "aria-label": specification.title || "Diagram",
    style: `inline-size:${width}px;max-inline-size:100%;min-inline-size:min(${width}px,560px)`
  });
  svg.append(svgElement("title", {}, specification.title || "Diagram"));
  for (const group of groups) {
    svg.append(
      svgElement("rect", {
        class: "group",
        x: group.x,
        y: group.y,
        width: group.width,
        height: group.height,
        rx: 12,
        ...(group.tone ? { "data-tone": group.tone } : {})
      }),
      svgElement("text", { class: "note", x: group.x + 12, y: group.y + 19 }, group.label)
    );
  }
  diagramPorts(graph, across);
  const labels = [];
  for (const edge of graph.edges) {
    svg.append(diagramEdge(edge, down, labels));
  }
  for (const node of nodes) {
    const frame = box(node);
    const shape = svgElement("rect", {
      class: node.muted ? "node node-muted" : "node",
      x: frame.x,
      y: frame.y,
      width: frame.width,
      height: frame.height,
      rx: 8,
      ...(node.tone ? { "data-tone": node.tone } : {})
    });
    svg.append(shape);
    const middle = frame.x + frame.width / 2;
    node.lines.forEach((line, at) => {
      svg.append(
        svgElement(
          "text",
          {
            class: "center title",
            x: middle,
            y: frame.y + DIAGRAM.padY + 9 + at * DIAGRAM.lineHeight
          },
          line
        )
      );
    });
    if (node.note !== "") {
      svg.append(
        svgElement(
          "text",
          {
            class: "center note",
            x: middle,
            y: frame.y + DIAGRAM.padY + node.lines.length * DIAGRAM.lineHeight + 7
          },
          truncate(node.note, 34)
        )
      );
    }
  }
  svg.append(...labels);
  const frame = Object.assign(document.createElement("div"), { className: "viz-diagram-frame" });
  frame.append(svg);
  return frame;
}

function diagramEdge(edge, down, labels) {
  const point = (cross, main) => (down ? { x: cross, y: main } : { x: main, y: cross });
  const end = (node, side) => {
    if (node.route) return { cross: node.cross, main: node.main };
    const half = (down ? node.height : node.width) / 2;
    const port = side > 0 ? edge.startPort : edge.endPort;
    return { cross: node.cross + port, main: node.main + side * half };
  };
  const stops = [
    end(edge.first, 1),
    ...edge.points.map((route) => end(route, 0)),
    end(edge.last, -1)
  ];
  let path = "";
  stops.forEach((stop, at) => {
    const { x, y } = point(stop.cross, stop.main);
    if (at === 0) {
      path = `M${x} ${y}`;
      return;
    }
    const previous = stops[at - 1];
    if (Math.abs(previous.cross - stop.cross) < 1) {
      path += down ? ` V${y}` : ` H${x}`;
      return;
    }
    const middle = (previous.main + stop.main) / 2;
    path += down ? ` V${middle} H${x} V${y}` : ` H${middle} V${y} H${x}`;
  });
  const classes = ["edge", edge.style].filter(Boolean).join(" ");
  const marker = {};
  if (edge.both)
    Object.assign(marker, {
      "marker-start": "url(#arden-arrow-start)",
      "marker-end": "url(#arden-arrow)"
    });
  else if (edge.reversed) marker["marker-start"] = "url(#arden-arrow-start)";
  else marker["marker-end"] = "url(#arden-arrow)";
  if (edge.label !== "") {
    const to = stops[1];
    const next = edge.points[0] ?? edge.last;
    const crosses = (node, other) => node.group !== null && node.group !== other.group;
    const leave = crosses(edge.first, next) ? 16 : 0;
    const groupTop = down ? 30 : 16;
    const enter = crosses(next, edge.first) ? groupTop : 0;
    const spot = point(to.cross, (stops[0].main + leave + to.main - enter) / 2);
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
  return svgElement("path", { class: classes, d: path, ...marker });
}

function diagramPorts(graph, across) {
  for (const edge of graph.edges) edge.startPort = edge.endPort = 0;
  const towards = (edge, start) => {
    if (start) return (edge.points[0] ?? edge.last).cross;
    return (edge.points.at(-1) ?? edge.first).cross;
  };
  for (const node of graph.nodes.values()) {
    for (const start of [true, false]) {
      const attached = graph.edges
        .filter((edge) => (start ? edge.first : edge.last) === node)
        .sort((a, b) => towards(a, start) - towards(b, start));
      if (attached.length < 2) continue;
      const spacing = Math.min(18, (node[across] - 24) / attached.length);
      attached.forEach((edge, at) => {
        const offset = (at - (attached.length - 1) / 2) * spacing;
        if (start) edge.startPort = offset;
        else edge.endPort = offset;
      });
    }
  }
}
