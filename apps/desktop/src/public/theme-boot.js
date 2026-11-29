(function () {
  var THEME_CHOICE = { light: "light", dark: "dark", system: "system" };
  var REDUCE_MOTION = { system: "system", reduce: "reduce" };
  var pref = THEME_CHOICE.system;
  var reduce = REDUCE_MOTION.system;
  try {
    var raw = localStorage.getItem("arden.desktop.prefs");
    if (raw) {
      var stored = JSON.parse(raw);
      pref = stored.theme || THEME_CHOICE.system;
      reduce = stored.reduceMotion || REDUCE_MOTION.system;
    }
  } catch (_) {}
  var dark =
    pref === THEME_CHOICE.dark ||
    (pref !== THEME_CHOICE.light && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? THEME_CHOICE.dark : THEME_CHOICE.light;
  document.documentElement.dataset.reduceMotion = String(
    reduce === REDUCE_MOTION.reduce || matchMedia("(prefers-reduced-motion: reduce)").matches
  );
})();
