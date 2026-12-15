const api = window.permissionHelper;
const element = (id) => document.getElementById(id);

let lastReportedHeight = 0;

function syncHeight() {
  const card = element("card");
  if (!card || typeof api.resize !== "function") return;
  const height = Math.ceil(card.getBoundingClientRect().height);
  if (height > 0 && height !== lastReportedHeight) {
    lastReportedHeight = height;
    api.resize(height);
  }
}

function appendParts(parent, parts) {
  for (const part of parts) {
    if (typeof part === "string") {
      parent.appendChild(document.createTextNode(part));
    } else {
      const strong = document.createElement("strong");
      strong.textContent = part.bold;
      parent.appendChild(strong);
    }
  }
}

function dragTargetName(owner) {
  if (owner.kind === "development") return owner.name;
  return "Arden";
}

function rebuiltSteps(value) {
  const app = dragTargetName(value.owner);
  if (value.guide.id === "fullDiskAccess") {
    return [
      [
        "Scroll down in ",
        { bold: "Privacy & Security" },
        " and open ",
        { bold: "Full Disk Access" },
        "."
      ],
      ["Drag ", { bold: app }, " into the list, or click ", { bold: "+" }, " and choose it."],
      [
        "Click ",
        { bold: "Bypass System Protections" },
        ", click ",
        { bold: "OK" },
        " for each warning, then ",
        { bold: "Turn On Full Disk Access" },
        " (or ",
        { bold: "Choose Folders" },
        ")."
      ]
    ];
  }
  return [
    [
      "Scroll down in ",
      { bold: "Privacy & Security" },
      " and open ",
      { bold: "Screen & System Audio Recording" },
      "."
    ],
    [
      "Drag ",
      { bold: app },
      " into the list, or click ",
      { bold: "+" },
      " below the list and choose it."
    ],
    ["Enter your password if asked and allow it."]
  ];
}

function render(value) {
  const available = value.owner.kind !== "unavailable";
  const rebuilt = value.privacyStyle === "rebuilt" || value.guide?.style === "rebuilt";
  const into = value.helper === "following" ? "the list above" : value.guide.list;
  const app = dragTargetName(value.owner);
  document.body.dataset.style = rebuilt ? "rebuilt" : "classic";

  const header = element("header");
  const title = element("title");
  const instructions = element("instructions");
  const stepsList = element("steps");

  if (rebuilt) {
    header.hidden = false;
    title.textContent = value.guide.list;
    instructions.hidden = true;
    stepsList.textContent = "";
    const steps = rebuiltSteps(value);
    for (let i = 0; i < steps.length; i += 1) {
      const li = document.createElement("li");
      const badge = document.createElement("span");
      badge.className = "step-num";
      badge.textContent = String(i + 1);
      badge.setAttribute("aria-hidden", "true");
      const body = document.createElement("span");
      body.className = "step-body";
      appendParts(body, steps[i]);
      li.appendChild(badge);
      li.appendChild(body);
      stepsList.appendChild(li);
    }
    stepsList.hidden = false;
  } else {
    header.hidden = true;
    instructions.hidden = false;
    instructions.textContent = `Drag ${app} into ${into}, then turn on its switch.`;
    stepsList.hidden = true;
  }

  element("name").textContent = value.owner.name;
  element("bundle").disabled = !available;
  element("reveal").disabled = !available;
  window.requestAnimationFrame(syncHeight);
}

function secondary(id, text) {
  for (const line of ["secondary", "finder-help", "error"]) element(line).hidden = line !== id;
  if (text) element(id).textContent = text;
  window.requestAnimationFrame(syncHeight);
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
  if (event.key === "Escape") void act(api.dismiss);
});
const unsubscribe = api.onChanged(render);
const unsubscribeDrag = api.onDragFailed(() => {
  secondary("error", "Use Show in Finder, then add the app with + in Settings.");
});
const observer = new ResizeObserver(syncHeight);
observer.observe(element("card"));
window.addEventListener(
  "unload",
  () => {
    observer.disconnect();
    unsubscribe();
    unsubscribeDrag();
  },
  { once: true }
);
void act(async () => render(await api.status()));
