
const TAILWIND_HEAD = Object.freeze({
  p: "p",
  px: "px",
  py: "py",
  pt: "pt",
  pr: "pr",
  pb: "pb",
  pl: "pl",
  ps: "ps",
  pe: "pe",
  m: "m",
  mx: "mx",
  my: "my",
  mt: "mt",
  mr: "mr",
  mb: "mb",
  ml: "ml",
  ms: "ms",
  me: "me",
  gap: "gap",
  w: "w",
  h: "h",
  size: "size",
  min: "min",
  max: "max",
  inset: "inset",
  top: "top",
  right: "right",
  bottom: "bottom",
  left: "left",
  start: "start",
  end: "end",
  z: "z",
  opacity: "opacity",
  overflow: "overflow",
  rounded: "rounded",
  shadow: "shadow",
  ring: "ring",
  outline: "outline",
  items: "items",
  justify: "justify",
  self: "self",
  leading: "leading",
  tracking: "tracking",
  whitespace: "whitespace",
  cursor: "cursor",
  pointer: "pointer",
  select: "select",
  bg: "bg",
  border: "border",
  transition: "transition",
  duration: "duration",
  ease: "ease",
  delay: "delay",
  translate: "translate",
  scale: "scale",
  rotate: "rotate",
  transform: "transform",
  order: "order",
  aspect: "aspect",
  font: "font",
  type: "type",
  text: "text"
})


const SIDE_OF = { x: ["l", "r"], y: ["t", "b"], t: ["t"], r: ["r"], b: ["b"], l: ["l"], s: ["l"], e: ["r"], "": ["t", "r", "b", "l"] };
const sideFamilies = (name, spec) => SIDE_OF[spec].map((side) => `${name}-${side}`);
const propertySides = (rest) => {
  if (rest === "") return "";
  if (/^-(top)$/.test(rest)) return "t";
  if (/^-right$/.test(rest)) return "r";
  if (/^-bottom$/.test(rest)) return "b";
  if (/^-left$/.test(rest)) return "l";
  if (/^-inline-start$/.test(rest)) return "s";
  if (/^-inline-end$/.test(rest)) return "e";
  if (/^-inline$/.test(rest)) return "x";
  if (/^-block/.test(rest)) return "y";
  return "";
};

export const familyOfProperty = (property) => {
  const box = property.match(/^(padding|margin)(.*)$/);
  if (box) return sideFamilies(box[1], propertySides(box[2]));
  if (/^(top|right|bottom|left)$/.test(property)) return sideFamilies("inset", property[0]);
  if (/^inset/.test(property)) return sideFamilies("inset", propertySides(property.slice("inset".length)));
  if (property === "overflow") return ["overflow-x", "overflow-y"];
  if (/^border(-[a-z]+)*-radius$/.test(property)) return ["radius"];
  if (/^border/.test(property)) return ["border"];
  if (/^(gap|row-gap|column-gap)$/.test(property)) return ["gap"];
  if (property === "font") return ["font-size", "font-weight", "line-height", "font-family"];
  if (/^background/.test(property)) return ["background"];
  if (property === "box-shadow") return ["shadow"];
  if (/^(flex-grow|flex-shrink|flex-basis|flex)$/.test(property)) return ["flex"];
  if (/^transition/.test(property)) return ["transition"];
  if (/^(width|height|min-width|max-width|min-height|max-height)$/.test(property)) return [property];
  const logical = property.match(/^(min-|max-)?(inline|block)-size$/);
  if (logical) return [`${logical[1] ?? ""}${logical[2] === "inline" ? "width" : "height"}`];
  return [property];
}

const TEXT_SIZES = /^(?:xs|sm|base|lg|xl|[2-9]xl|2xs|\[\d.*\]|\[length:.*\]|body|label|metadata|lede|title|section|subsection|display-title|fixed-metadata|fixed-label|fixed-body|fixed-subsection)$/;
export function utilityFamilies(raw) {
  let token = raw.replace(/^!/, "").replace(/!$/, "");
  const arbitrary = token.match(/^\[([a-z-]+):[^\]]+\]$/);
  if (arbitrary) return familyOfProperty(arbitrary[1]);
  if (/:/.test(token.replace(/\[[^\]]*\]/g, ""))) return null;
  token = token.replace(/^-/, "");
  const exact = {
    block: "display", "inline-block": "display", inline: "display", flex: "display", "inline-flex": "display", grid: "display",
    "inline-grid": "display", hidden: "display", contents: "display", table: "display",
    absolute: "position", relative: "position", fixed: "position", sticky: "position", static: "position",
    grow: "flex", "grow-0": "flex", shrink: "flex", "shrink-0": "flex", "flex-1": "flex", "flex-auto": "flex", "flex-none": "flex",
    "flex-col": "flex-direction", "flex-row": "flex-direction", "flex-col-reverse": "flex-direction", "flex-row-reverse": "flex-direction",
    "flex-wrap": "flex-wrap", "flex-nowrap": "flex-wrap", uppercase: "text-transform", lowercase: "text-transform", capitalize: "text-transform",
    italic: "font-style", "not-italic": "font-style", underline: "text-decoration", "no-underline": "text-decoration",
    "sr-only": null, truncate: "overflow-x", border: "border", rounded: "radius", shadow: "shadow", ring: "shadow", outline: "outline",
    transition: "transition", visible: "visibility", invisible: "visibility", "tabular-nums": "font-variant-numeric"
  };
  if (token in exact) return exact[token] === null ? null : [exact[token]];
  const [head, ...restParts] = token.split("-");
  const rest = restParts.join("-");
  switch (head) {
    case TAILWIND_HEAD.p: case TAILWIND_HEAD.px: case TAILWIND_HEAD.py: case TAILWIND_HEAD.pt: case TAILWIND_HEAD.pr: case TAILWIND_HEAD.pb: case TAILWIND_HEAD.pl: case TAILWIND_HEAD.ps: case TAILWIND_HEAD.pe: return sideFamilies("padding", head.slice(1));
    case TAILWIND_HEAD.m: case TAILWIND_HEAD.mx: case TAILWIND_HEAD.my: case TAILWIND_HEAD.mt: case TAILWIND_HEAD.mr: case TAILWIND_HEAD.mb: case TAILWIND_HEAD.ml: case TAILWIND_HEAD.ms: case TAILWIND_HEAD.me: return sideFamilies("margin", head.slice(1));
    case TAILWIND_HEAD.gap: return ["gap"];
    case TAILWIND_HEAD.w: return ["width"];
    case TAILWIND_HEAD.h: return ["height"];
    case TAILWIND_HEAD.size: return ["width", "height"];
    case TAILWIND_HEAD.min: return [rest.startsWith("w") ? "min-width" : "min-height"];
    case TAILWIND_HEAD.max: return [rest.startsWith("w") ? "max-width" : "max-height"];
    case TAILWIND_HEAD.inset: return sideFamilies("inset", /^(x|y)(-|$)/.test(rest) ? rest[0] : "");
    case TAILWIND_HEAD.top: case TAILWIND_HEAD.right: case TAILWIND_HEAD.bottom: case TAILWIND_HEAD.left: return sideFamilies("inset", head[0]);
    case TAILWIND_HEAD.start: return sideFamilies("inset", "s");
    case TAILWIND_HEAD.end: return sideFamilies("inset", "e");
    case TAILWIND_HEAD.z: return ["z-index"];
    case TAILWIND_HEAD.opacity: return ["opacity"];
    case TAILWIND_HEAD.overflow:
      if (/^x-/.test(rest)) return ["overflow-x"];
      if (/^y-/.test(rest)) return ["overflow-y"];
      return ["overflow-x", "overflow-y"];
    case TAILWIND_HEAD.rounded: return ["radius"];
    case TAILWIND_HEAD.shadow: case TAILWIND_HEAD.ring: return ["shadow"];
    case TAILWIND_HEAD.outline: return ["outline"];
    case TAILWIND_HEAD.items: return ["align-items"];
    case TAILWIND_HEAD.justify:
      if (/^self-/.test(rest)) return ["justify-self"];
      if (/^items-/.test(rest)) return ["justify-items"];
      return ["justify-content"];
    case TAILWIND_HEAD.self: return ["align-self"];
    case TAILWIND_HEAD.leading: return ["line-height"];
    case TAILWIND_HEAD.tracking: return ["letter-spacing"];
    case TAILWIND_HEAD.whitespace: return ["white-space"];
    case TAILWIND_HEAD.cursor: return ["cursor"];
    case TAILWIND_HEAD.pointer: return token.startsWith("pointer-events") ? ["pointer-events"] : null;
    case TAILWIND_HEAD.select: return ["user-select"];
    case TAILWIND_HEAD.bg: return ["background"];
    case TAILWIND_HEAD.border: return /^(?:collapse|separate|spacing)/.test(rest) ? null : ["border"];
    case TAILWIND_HEAD.transition: case TAILWIND_HEAD.duration: case TAILWIND_HEAD.ease: case TAILWIND_HEAD.delay: return ["transition"];
    case TAILWIND_HEAD.translate: case TAILWIND_HEAD.scale: case TAILWIND_HEAD.rotate: case TAILWIND_HEAD.transform: return [head];
    case TAILWIND_HEAD.order: return ["order"];
    case TAILWIND_HEAD.aspect: return ["aspect-ratio"];
    case TAILWIND_HEAD.font: return /^(?:sans|serif|mono)$/.test(rest) ? ["font-family"] : ["font-weight"];
    case TAILWIND_HEAD.type: return familyOfProperty("font");
    case TAILWIND_HEAD.text:
      if (/^(?:left|center|right|justify|start|end)$/.test(rest)) return ["text-align"];
      if (/^(?:ellipsis|clip)$/.test(rest)) return ["text-overflow"];
      if (/^(?:wrap|nowrap|balance|pretty)$/.test(rest)) return ["text-wrap"];
      return TEXT_SIZES.test(rest) ? ["font-size"] : ["color"];
    default: return null;
  }
}

