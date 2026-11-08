(() => {
  "use strict";

  let prompted = false;
  let sizeFrame = 0;
  let currentContext = null;
  document.documentElement.dataset.reduceMotion = String(
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );

  const send = (method, params) => {
    parent.postMessage({ jsonrpc: "2.0", method, params }, "*");
  };

  const applyContext = (context) => {
    if (context == null || typeof context !== "object") return;
    const root = document.documentElement;
    if (context.theme === "light" || context.theme === "dark") {
      root.style.colorScheme = context.theme;
      root.dataset.theme = context.theme;
    }
    if (typeof context.themeVars === "string") {
      for (const declaration of context.themeVars.split(";")) {
        const separator = declaration.indexOf(":");
        if (separator > 0) {
          root.style.setProperty(declaration.slice(0, separator), declaration.slice(separator + 1));
        }
      }
    }
    if (typeof context.reduceMotion === "boolean") {
      root.dataset.reduceMotion = String(context.reduceMotion);
    }
    if (typeof context.maxHeight === "number") {
      root.style.setProperty("--visualization-max-height", `${context.maxHeight}px`);
    }
    currentContext = context;
  };

  const reportSize = () => {
    if (sizeFrame !== 0) return;
    sizeFrame = requestAnimationFrame(() => {
      sizeFrame = 0;
      send("ui/size-changed", {
        width: document.documentElement.clientWidth,
        height: contentHeight()
      });
    });
  };

  /** The content's height, not the document's: the root's scrollHeight is
   *  never less than the frame itself, so a frame measured by it grows but
   *  never shrinks. The body is a scroll container (overflow-x: hidden), so
   *  its children's margins stay inside it and its scrollHeight takes in
   *  content that overflows it. */
  const contentHeight = () => {
    const body = document.body;
    if (body == null) return 0;
    return Math.ceil(Math.max(body.getBoundingClientRect().height, body.scrollHeight));
  };

  const syncRange = (input) => {
    const min = Number(input.min || 0);
    const max = Number(input.max || 100);
    const ratio = max > min ? (Number(input.value) - min) / (max - min) : 0;
    input.style.setProperty("--viz-range-ratio", String(Math.min(1, Math.max(0, ratio))));
  };
  const syncRanges = () => {
    for (const input of document.querySelectorAll("input[type='range']")) syncRange(input);
  };
  document.addEventListener(
    "input",
    (event) => {
      if (event.target instanceof HTMLInputElement && event.target.type === "range")
        syncRange(event.target);
    },
    true
  );

  const proposePrompt = (text) => {
    if (prompted || typeof text !== "string" || text.trim() === "") return;
    prompted = true;
    send("ui/prompt", { text: text.trim().slice(0, 2_000) });
  };

  const openLink = (url) => {
    if (typeof url === "string" && /^https?:\/\//.test(url)) {
      send("ui/open-link", { url });
    }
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
    if (event.source !== parent) return;
    const message = event.data;
    if (message?.jsonrpc === "2.0" && message.method === "ui/host-context-changed") {
      applyContext(message.params);
    }
    if (message?.jsonrpc === "2.0" && message.method === "ui/spec-changed") {
      drawSpec(message.params);
    }
  });

  function drawSpec(params) {
    const host = document.getElementById("arden-spec");
    if (host == null || params == null || typeof params !== "object") return;
    if (params.kind === "chart") chart(host, params.spec);
    else if (params.kind === "diagram") diagram(host, params.spec);
    send("ui/spec-drawn", {});
  }
  window.addEventListener("error", (event) => {
    send("ui/error", { message: String(event.message || "Script error") });
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    send("ui/error", {
      message: String(reason?.message ?? reason ?? "Unhandled rejection")
    });
  });

  document.addEventListener(
    "click",
    (event) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (anchor == null) return;
      const href = anchor.getAttribute("href") ?? "";
      if (href.startsWith("#")) return;
      event.preventDefault();
      openLink(href);
    },
    true
  );

  const HEADER_ARROW = /[↑↓↕⇅⇵▲▼△▽⬆⬇]\uFE0E?/u;
  const HEADER_ARROWS = new RegExp(HEADER_ARROW.source, "gu");

  const initializeDocument = () => {
    new ResizeObserver(reportSize).observe(document.body);
    new MutationObserver((records) => {
      if (records.some((record) => record.type === "childList")) pruneTooltips();
      if (records.some((record) => record.type === "childList" || record.attributeName === "value"))
        syncRanges();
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
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeDocument, { once: true });
  } else {
    initializeDocument();
  }

  function dropHeaderArrows() {
    const sorted = 'th:is([aria-sort="ascending"], [aria-sort="descending"])';
    for (const button of document.querySelectorAll(`${sorted} :is(button, .btn)`)) {
      const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const text = node.data;
        if (!HEADER_ARROW.test(text)) continue;
        const kept = text.replace(HEADER_ARROWS, " ").replace(/\s{2,}/g, " ");
        node.data = kept.trim() === "" ? "" : kept;
      }
    }
  }

  function installDiagramMarkers() {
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
  }

  function installTooltips() {
    const tooltipId = `arden-visualization-tooltip-${
      window.crypto?.randomUUID?.() ?? Date.now().toString(36)
    }`;
    let tooltip = null;
    let active = null;
    let pending = null;
    let timer = 0;
    let touchPinned = false;

    const triggerFor = (target) =>
      target instanceof Element ? target.closest("[data-tooltip]") : null;
    const clearTimer = () => {
      if (timer !== 0) window.clearTimeout(timer);
      timer = 0;
      pending = null;
    };
    const setDescription = (trigger, enabled) => {
      const ids = new Set(
        (trigger.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)
      );
      if (enabled) ids.add(tooltipId);
      else ids.delete(tooltipId);
      if (ids.size === 0) trigger.removeAttribute("aria-describedby");
      else trigger.setAttribute("aria-describedby", [...ids].join(" "));
    };
    const close = () => {
      clearTimer();
      touchPinned = false;
      if (active != null) setDescription(active, false);
      active = null;
      hideTooltip(tooltip);
    };
    const position = (trigger) => {
      if (tooltip == null) return;
      const triggerRect = trigger.getBoundingClientRect();
      const tipRect = tooltip.getBoundingClientRect();
      const gap = 6;
      const requested = trigger.getAttribute("data-tooltip-placement") ?? "top";
      const space = {
        top: triggerRect.top,
        right: innerWidth - triggerRect.right,
        bottom: innerHeight - triggerRect.bottom,
        left: triggerRect.left
      };
      const vertical = requested === "top" || requested === "bottom";
      const required = vertical ? tipRect.height : tipRect.width;
      const opposite = { top: "bottom", right: "left", bottom: "top", left: "right" };
      const placement =
        space[requested] >= required + gap ? requested : (opposite[requested] ?? "top");
      let x = triggerRect.left + (triggerRect.width - tipRect.width) / 2;
      let y = triggerRect.top + (triggerRect.height - tipRect.height) / 2;
      if (placement === "top") y = triggerRect.top - tipRect.height - gap;
      if (placement === "bottom") y = triggerRect.bottom + gap;
      if (placement === "left") x = triggerRect.left - tipRect.width - gap;
      if (placement === "right") x = triggerRect.right + gap;
      placeTooltip(tooltip, { x, y });
    };
    const open = (trigger) => {
      clearTimer();
      const text = trigger.getAttribute("data-tooltip")?.trim() ?? "";
      if (text === "" || !trigger.isConnected) return;
      if (active != null && active !== trigger) setDescription(active, false);
      active = trigger;
      tooltip ??= Object.assign(document.createElement("div"), {
        id: tooltipId,
        className: "tooltip"
      });
      tooltip.setAttribute("role", "tooltip");
      const tip = parseChartTip(trigger.getAttribute("data-tip"));
      chartTooltipShell(tooltip, tip !== null);
      tooltip.style.visibility = "hidden";
      showTooltipContent(tooltip, tip === null ? text : chartTipContent(tip.title, tip.rows, {}), {
        anchor: trigger,
        onDisconnect: close
      });
      setDescription(trigger, true);
      position(trigger);
    };
    const requestOpen = (trigger, immediate) => {
      if (trigger === active || trigger === pending) return;
      clearTimer();
      pending = trigger;
      if (immediate) {
        open(trigger);
        return;
      }
      timer = window.setTimeout(() => open(trigger), 500);
    };

    document.addEventListener("pointerover", (event) => {
      if (event.pointerType === "touch") return;
      const trigger = triggerFor(event.target);
      if (trigger != null && !trigger.contains(event.relatedTarget)) {
        requestOpen(trigger, false);
      }
    });
    document.addEventListener("pointerout", (event) => {
      if (touchPinned) return;
      const trigger = triggerFor(event.target);
      if (trigger != null && !trigger.contains(event.relatedTarget)) close();
    });
    document.addEventListener("focusin", (event) => {
      const trigger = triggerFor(event.target);
      if (trigger != null) requestOpen(trigger, true);
    });
    document.addEventListener("focusout", (event) => {
      const trigger = triggerFor(event.target);
      if (trigger != null && !trigger.contains(event.relatedTarget)) close();
    });
    document.addEventListener("click", (event) => {
      if (!(event instanceof PointerEvent) || event.pointerType !== "touch") return;
      const trigger = triggerFor(event.target);
      if (trigger == null || (touchPinned && trigger === active)) {
        close();
        return;
      }
      open(trigger);
      touchPinned = true;
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
    window.addEventListener("resize", () => {
      if (active != null) position(active);
    });
    window.addEventListener(
      "scroll",
      () => {
        if (active != null) position(active);
      },
      true
    );
  }

  function installTabs() {
    const tabsFor = (tab) =>
      [...tab.closest('[role="tablist"]').querySelectorAll('[role="tab"]')].filter(
        (candidate) => !candidate.disabled && candidate.getAttribute("aria-disabled") !== "true"
      );
    const select = (tab) => {
      const list = tab.closest('[role="tablist"]');
      if (list == null) return;
      for (const candidate of list.querySelectorAll('[role="tab"]')) {
        const selected = candidate === tab;
        candidate.classList.toggle("active", selected);
        candidate.setAttribute("aria-selected", String(selected));
        candidate.tabIndex = selected ? 0 : -1;
        const panelId = candidate.getAttribute("aria-controls");
        const panel = panelId == null ? null : document.getElementById(panelId);
        if (panel != null) panel.hidden = !selected;
      }
      reportSize();
    };
    document.addEventListener("click", (event) => {
      const tab = event.target instanceof Element ? event.target.closest('[role="tab"]') : null;
      if (tab != null && !tab.disabled && tab.getAttribute("aria-disabled") !== "true") {
        select(tab);
      }
    });
    document.addEventListener("keydown", (event) => {
      const tab = event.target instanceof Element ? event.target.closest('[role="tab"]') : null;
      if (tab == null || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
        return;
      }
      const tabs = tabsFor(tab);
      const current = tabs.indexOf(tab);
      if (current < 0 || tabs.length === 0) return;
      event.preventDefault();
      const step = event.key === "ArrowRight" ? 1 : -1;
      const nextByKey = { Home: 0, End: tabs.length - 1 };
      const next = nextByKey[event.key] ?? (current + step + tabs.length) % tabs.length;
      tabs[next].focus();
      select(tabs[next]);
    });
    for (const list of document.querySelectorAll('[role="tablist"]')) {
      const selected =
        list.querySelector('[role="tab"][aria-selected="true"]') ??
        list.querySelector('[role="tab"]');
      if (selected != null) select(selected);
    }
  }
})();
