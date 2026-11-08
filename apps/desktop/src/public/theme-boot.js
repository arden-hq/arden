/* The theme channel, set before the first paint.
 *
 * design/base.css styles off [data-theme] and nothing else, so the attribute
 * has to stand before any stylesheet applies — a module script runs after the
 * document paints, which is a light flash for anyone on dark. Classic script,
 * in <head>, blocking on purpose: it is three statements.
 *
 * Reads the same localStorage record stores/prefs.ts persists, and resolves
 * "system" the same way hooks/useThemeEffect.ts does. hooks/useThemeEffect.ts rewrites the attribute
 * on mount and on every OS flip, so this only has to be right for the first
 * frame. */
(function () {
  var pref = "system";
  var reduce = "system";
  try {
    var raw = localStorage.getItem("arden.desktop.prefs");
    if (raw) {
      var stored = JSON.parse(raw);
      pref = stored.theme || "system";
      reduce = stored.reduceMotion || "system";
    }
  } catch (_) {}
  var dark =
    pref === "dark" || (pref !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.reduceMotion = String(
    reduce === "reduce" || matchMedia("(prefers-reduced-motion: reduce)").matches
  );
})();
