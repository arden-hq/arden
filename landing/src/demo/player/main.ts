import { type SceneName, loadDemo, prefersDark } from "../data";
import { Director } from "./director";
import { WindowView } from "./view";
import "./window.css";


const root = document.getElementById("app");
const lights = document.querySelector<HTMLElement>(".mac-lights");
if (!root || !lights) throw new Error("demo/window.html is missing #app or .mac-lights");

const html = document.documentElement;
const theme = () => (html.dataset.theme = prefersDark() ? "dark" : "light");
theme();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", theme);

const view = new WindowView(root, () => {
  if (!window.mac) throw new Error("the Arden window has no Mac around it");
  return window.mac;
});
const director = loadDemo().then((data) => {
  for (const [name, value] of Object.entries(data.attrs)) html.setAttribute(name, value);
  theme();
  return new Director(data, view, root, lights);
});

const LINE_PX = 16;
addEventListener(
  "wheel",
  (event) => {
    if (event.ctrlKey) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_PX : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? parent.innerHeight : 1;
    parent.scrollBy({ left: event.deltaX * unit, top: event.deltaY * unit, behavior: "instant" });
  },
  { passive: false },
);

let asked = 0;
window.playScene = (scene: SceneName) => {
  const ask = ++asked;
  void director.then((d) => {
    if (ask === asked) d.play(scene);
  });
};
window.stopScene = (scene: SceneName) => {
  const ask = ++asked;
  void director.then((d) => {
    if (ask === asked) d.stop(scene);
  });
};
