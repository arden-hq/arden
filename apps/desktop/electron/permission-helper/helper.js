const api = window.permissionHelper;
const OWNER_KIND = Object.freeze({ unavailable: "unavailable" });
const HELPER_STATE = Object.freeze({ following: "following" });
const KEY = Object.freeze({ escape: "Escape" });
const element = (id) => document.getElementById(id);
function render(value) {
  const available = value.owner.kind !== OWNER_KIND.unavailable;
  const into = value.helper === HELPER_STATE.following ? "the list above" : value.guide.list;
  element("instructions").textContent = `Drag Arden into ${into}, then turn on its switch.`;
  element("name").textContent = value.owner.name;
  element("bundle").disabled = !available;
  element("reveal").disabled = !available;
}
function secondary(id, text) {
  for (const line of ["secondary", "finder-help", "error"]) element(line).hidden = line !== id;
  if (text) element(id).textContent = text;
}
async function act(action) {
  secondary("secondary");
  try {
    await action();
  } catch {
    secondary("error", "Try again, or open System Settings → Privacy & Security.");
  }
}
element("bundle").addEventListener("dragstart", (event) => {
  event.preventDefault();
  api.drag();
});
const reveal = () =>
  act(async () => {
    await api.reveal();
    secondary("finder-help");
  });
element("bundle").addEventListener("click", reveal);
element("reveal").addEventListener("click", reveal);
element("dismiss").addEventListener("click", () => act(api.dismiss));
document.addEventListener("keydown", (event) => {
  if (event.key === KEY.escape) void act(api.dismiss);
});
const unsubscribe = api.onChanged(render);
const unsubscribeDrag = api.onDragFailed(() => {
  secondary("error", "Use Show in Finder, then add the app with + in Settings.");
});
window.addEventListener("unload", unsubscribe, { once: true });
window.addEventListener("unload", unsubscribeDrag, { once: true });
void act(async () => render(await api.status()));
