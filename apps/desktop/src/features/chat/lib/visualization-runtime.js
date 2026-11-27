(() => {
  "use strict";

  let prompted = false;
  let currentContext = null;
  document.documentElement.dataset.reduceMotion = String(
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );

  const send = (method, params) => parent.postMessage({ jsonrpc: "2.0", method, params }, "*");

  const applyContext = (ctx) => {
    if (ctx == null || typeof ctx !== "object") return;
    const root = document.documentElement;
    if (ctx.theme === "light" || ctx.theme === "dark") {
      root.style.colorScheme = ctx.theme;
      root.dataset.theme = ctx.theme;
    }
    if (typeof ctx.themeVars === "string") {
      for (const decl of ctx.themeVars.split(";")) {
        const sep = decl.indexOf(":");
        if (sep > 0) root.style.setProperty(decl.slice(0, sep), decl.slice(sep + 1));
      }
    }
    if (typeof ctx.reduceMotion === "boolean") root.dataset.reduceMotion = String(ctx.reduceMotion);
    if (typeof ctx.maxHeight === "number")
      root.style.setProperty("--visualization-max-height", `${ctx.maxHeight}px`);
    currentContext = ctx;
  };

  const sizeReport = oncePerFrame(() => {
    const body = document.body;
    send("ui/size-changed", {
      width: document.documentElement.clientWidth,
      height:
        body == null
          ? 0
          : Math.ceil(Math.max(body.getBoundingClientRect().height, body.scrollHeight))
    });
  });
  const reportSize = () => sizeReport.request();

  const syncRange = (input) => {
    const min = Number(input.min || 0);
    const max = Number(input.max || 100);
    const ratio = max > min ? (Number(input.value) - min) / (max - min) : 0;
    input.style.setProperty("--viz-range-ratio", String(Math.min(1, Math.max(0, ratio))));
  };
  const syncRanges = () => document.querySelectorAll("input[type='range']").forEach(syncRange);
  document.addEventListener(
    "input",
    (e) => {
      if (e.target instanceof HTMLInputElement && e.target.type === "range") syncRange(e.target);
    },
    true
  );

  const proposePrompt = (text) => {
    if (prompted || typeof text !== "string" || text.trim() === "") return;
    prompted = true;
    send("ui/prompt", { text: text.trim().slice(0, 2_000) });
  };
  const openLink = (url) => {
    if (typeof url === "string" && /^https?:\/\//.test(url)) send("ui/open-link", { url });
  };

  window.arden = Object.freeze({
    version: 2,
    get context() {
      return currentContext;
    },
    d3: window.d3 ?? null,
    hasLibrary: (name) => name === "d3" && window.d3 != null,
    prompt: proposePrompt,
    openLink,
    chart,
    diagram
  });

  notifySize = reportSize;
  new ResizeObserver(reportSize).observe(document.documentElement);
  window.addEventListener("load", reportSize);
  window.addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.jsonrpc !== "2.0") return;
    if (event.data.method === "ui/host-context-changed") applyContext(event.data.params);
    if (event.data.method === "ui/spec-changed") {
      const host = document.getElementById("arden-spec");
      const p = event.data.params;
      if (host == null || p == null || typeof p !== "object") return;
      if (p.kind === "chart") chart(host, p.spec);
      else if (p.kind === "diagram") diagram(host, p.spec);
      send("ui/spec-drawn", {});
    }
  });
  window.addEventListener("error", (e) =>
    send("ui/error", { message: String(e.message || "Script error") })
  );
  window.addEventListener("unhandledrejection", (e) =>
    send("ui/error", { message: String(e.reason?.message ?? e.reason ?? "Unhandled rejection") })
  );
  document.addEventListener(
    "click",
    (e) => {
      const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
      const href = a?.getAttribute("href") ?? "";
      if (!a || href.startsWith("#")) return;
      e.preventDefault();
      openLink(href);
    },
    true
  );

  const HEADER_ARROW = /[↑↓↕⇅⇵▲▼△▽⬆⬇]\uFE0E?/u;
  const HEADER_ARROWS = new RegExp(HEADER_ARROW.source, "gu");

  const dropHeaderArrows = () => {
    for (const btn of document.querySelectorAll(
      'th:is([aria-sort="ascending"], [aria-sort="descending"]) :is(button, .btn)'
    )) {
      const walker = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
        if (!HEADER_ARROW.test(n.data)) continue;
        const kept = n.data.replace(HEADER_ARROWS, " ").replace(/\s{2,}/g, " ");
        n.data = kept.trim() === "" ? "" : kept;
      }
    }
  };

  const installDiagramMarkers = () => {
    const defs = svgElement("svg", {
      width: 0,
      height: 0,
      "aria-hidden": "true",
      style: "position:absolute;inline-size:0;block-size:0;overflow:hidden"
    });
    for (const [id, orient] of [
      ["arden-arrow", "auto"],
      ["arden-arrow-start", "auto-start-reverse"]
    ]) {
      const marker = svgElement("marker", {
        id,
        viewBox: "0 0 10 10",
        refX: 8,
        refY: 5,
        markerWidth: 7,
        markerHeight: 7,
        markerUnits: "userSpaceOnUse",
        orient
      });
      marker.append(
        svgElement("path", {
          d: "M1.5 1.5 L8.5 5 L1.5 8.5",
          fill: "none",
          stroke: "context-stroke",
          "stroke-width": 1.5,
          "stroke-linecap": "round",
          "stroke-linejoin": "round"
        })
      );
      defs.append(marker);
    }
    document.body.append(defs);
  };

  const installTooltips = () => {
    const tooltipId = `arden-visualization-tooltip-${window.crypto?.randomUUID?.() ?? Date.now().toString(36)}`;
    let tooltip = null;
    let active = null;
    let pending = null;
    let cancelOpen = null;
    let touchPinned = false;
    const triggerFor = (t) => (t instanceof Element ? t.closest("[data-tooltip]") : null);
    const clearTimer = () => {
      cancelOpen?.();
      cancelOpen = null;
      pending = null;
    };
    const setDesc = (trigger, on) => {
      const ids = new Set(
        (trigger.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)
      );
      if (on) ids.add(tooltipId);
      else ids.delete(tooltipId);
      if (ids.size === 0) trigger.removeAttribute("aria-describedby");
      else trigger.setAttribute("aria-describedby", [...ids].join(" "));
    };
    const close = () => {
      clearTimer();
      touchPinned = false;
      if (active != null) setDesc(active, false);
      active = null;
      hideTooltip(tooltip);
    };
    const opposite = { top: "bottom", right: "left", bottom: "top", left: "right" };
    const position = (trigger) => {
      if (tooltip == null) return;
      const tr = trigger.getBoundingClientRect();
      const tip = tooltip.getBoundingClientRect();
      const gap = 6;
      const req = trigger.getAttribute("data-tooltip-placement") ?? "top";
      const space = {
        top: tr.top,
        right: innerWidth - tr.right,
        bottom: innerHeight - tr.bottom,
        left: tr.left
      };
      const reqSize = req === "top" || req === "bottom" ? tip.height : tip.width;
      const place = space[req] >= reqSize + gap ? req : (opposite[req] ?? "top");
      let x = tr.left + (tr.width - tip.width) / 2;
      let y = tr.top + (tr.height - tip.height) / 2;
      if (place === "top") y = tr.top - tip.height - gap;
      if (place === "bottom") y = tr.bottom + gap;
      if (place === "left") x = tr.left - tip.width - gap;
      if (place === "right") x = tr.right + gap;
      placeTooltip(tooltip, { x, y });
    };
    const open = (trigger) => {
      clearTimer();
      const text = trigger.getAttribute("data-tooltip")?.trim() ?? "";
      if (!text || !trigger.isConnected) return;
      if (active != null && active !== trigger) setDesc(active, false);
      active = trigger;
      tooltip ??= el("div", { id: tooltipId, className: "tooltip" });
      tooltip.setAttribute("role", "tooltip");
      const tip = parseChartTip(trigger.getAttribute("data-tip"));
      chartTooltipShell(tooltip, tip !== null);
      tooltip.style.visibility = "hidden";
      showTooltipContent(tooltip, tip === null ? text : chartTipContent(tip.title, tip.rows, {}), {
        anchor: trigger,
        onDisconnect: close
      });
      setDesc(trigger, true);
      position(trigger);
    };
    const requestOpen = (trigger, immediate) => {
      if (trigger === active || trigger === pending) return;
      clearTimer();
      pending = trigger;
      if (immediate) return open(trigger);
      cancelOpen = after(500, () => open(trigger));
    };
    document.addEventListener("pointerover", (e) => {
      if (e.pointerType === "touch") return;
      const tr = triggerFor(e.target);
      if (tr != null && !tr.contains(e.relatedTarget)) requestOpen(tr, false);
    });
    document.addEventListener("pointerout", (e) => {
      if (touchPinned) return;
      const tr = triggerFor(e.target);
      if (tr != null && !tr.contains(e.relatedTarget)) close();
    });
    document.addEventListener("focusin", (e) => {
      const tr = triggerFor(e.target);
      if (tr != null) requestOpen(tr, true);
    });
    document.addEventListener("focusout", (e) => {
      const tr = triggerFor(e.target);
      if (tr != null && !tr.contains(e.relatedTarget)) close();
    });
    document.addEventListener("click", (e) => {
      if (!(e instanceof PointerEvent) || e.pointerType !== "touch") return;
      const tr = triggerFor(e.target);
      if (tr == null || (touchPinned && tr === active)) return close();
      open(tr);
      touchPinned = true;
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") close();
    });
    const reposition = () => active != null && position(active);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
  };

  const installTabs = () => {
    const enabled = (tab) => !tab.disabled && tab.getAttribute("aria-disabled") !== "true";
    const select = (tab) => {
      const list = tab.closest('[role="tablist"]');
      if (list == null) return;
      for (const c of list.querySelectorAll('[role="tab"]')) {
        const on = c === tab;
        c.classList.toggle("active", on);
        c.setAttribute("aria-selected", String(on));
        c.tabIndex = on ? 0 : -1;
        const panel = c.getAttribute("aria-controls")
          ? document.getElementById(c.getAttribute("aria-controls"))
          : null;
        if (panel != null) panel.hidden = !on;
      }
      reportSize();
    };
    document.addEventListener("click", (e) => {
      const tab = e.target instanceof Element ? e.target.closest('[role="tab"]') : null;
      if (tab != null && enabled(tab)) select(tab);
    });
    document.addEventListener("keydown", (e) => {
      const tab = e.target instanceof Element ? e.target.closest('[role="tab"]') : null;
      if (tab == null || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      const tabs = [...tab.closest('[role="tablist"]').querySelectorAll('[role="tab"]')].filter(
        enabled
      );
      const current = tabs.indexOf(tab);
      if (current < 0 || tabs.length === 0) return;
      e.preventDefault();
      const nextByKey = { Home: 0, End: tabs.length - 1 };
      const next =
        nextByKey[e.key] ??
        (current + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      tabs[next].focus();
      select(tabs[next]);
    });
    for (const list of document.querySelectorAll('[role="tablist"]')) {
      const selected =
        list.querySelector('[role="tab"][aria-selected="true"]') ??
        list.querySelector('[role="tab"]');
      if (selected != null) select(selected);
    }
  };

  const initializeDocument = () => {
    new ResizeObserver(reportSize).observe(document.body);
    new MutationObserver((records) => {
      if (records.some((r) => r.type === "childList")) pruneTooltips();
      if (records.some((r) => r.type === "childList" || r.attributeName === "value")) syncRanges();
      dropHeaderArrows();
      reportSize();
    }).observe(document.body, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true
    });
    installDiagramMarkers();
    installTooltips();
    installTabs();
    syncRanges();
    dropHeaderArrows();
    reportSize();
    send("ui/document-ready", {});
  };
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", initializeDocument, { once: true });
  else initializeDocument();
})();
