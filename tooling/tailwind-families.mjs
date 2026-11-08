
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
  if (/^(transform|translate|scale|rotate)$/.test(property)) return [property]; // individual transform properties compose, they do not override
  if (/^(width|height|min-width|max-width|min-height|max-height)$/.test(property)) return [property];
  return [property];
}

const TEXT_SIZES = /^(?:xs|sm|base|lg|xl|[2-9]xl|2xs|\[\d.*\]|\[length:.*\]|body|label|metadata|lede|title|section|subsection|display-title)$/;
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
    case "p": case "px": case "py": case "pt": case "pr": case "pb": case "pl": case "ps": case "pe": return sideFamilies("padding", head.slice(1));
    case "m": case "mx": case "my": case "mt": case "mr": case "mb": case "ml": case "ms": case "me": return sideFamilies("margin", head.slice(1));
    case "gap": return ["gap"];
    case "w": return ["width"];
    case "h": return ["height"];
    case "size": return ["width", "height"];
    case "min": return [rest.startsWith("w") ? "min-width" : "min-height"];
    case "max": return [rest.startsWith("w") ? "max-width" : "max-height"];
    case "inset": return sideFamilies("inset", /^(x|y)(-|$)/.test(rest) ? rest[0] : "");
    case "top": case "right": case "bottom": case "left": return sideFamilies("inset", head[0]);
    case "start": return sideFamilies("inset", "s");
    case "end": return sideFamilies("inset", "e");
    case "z": return ["z-index"];
    case "opacity": return ["opacity"];
    case "overflow":
      if (/^x-/.test(rest)) return ["overflow-x"];
      if (/^y-/.test(rest)) return ["overflow-y"];
      return ["overflow-x", "overflow-y"];
    case "rounded": return ["radius"];
    case "shadow": case "ring": return ["shadow"];
    case "outline": return ["outline"];
    case "items": return ["align-items"];
    case "justify":
      if (/^self-/.test(rest)) return ["justify-self"];
      if (/^items-/.test(rest)) return ["justify-items"];
      return ["justify-content"];
    case "self": return ["align-self"];
    case "leading": return ["line-height"];
    case "tracking": return ["letter-spacing"];
    case "whitespace": return ["white-space"];
    case "cursor": return ["cursor"];
    case "pointer": return token.startsWith("pointer-events") ? ["pointer-events"] : null;
    case "select": return ["user-select"];
    case "bg": return ["background"];
    case "border": return /^(?:collapse|separate|spacing)/.test(rest) ? null : ["border"];
    case "transition": case "duration": case "ease": case "delay": return ["transition"];
    case "translate": case "scale": case "rotate": case "transform": return [head];
    case "order": return ["order"];
    case "aspect": return ["aspect-ratio"];
    case "font": return /^(?:sans|serif|mono)$/.test(rest) ? ["font-family"] : ["font-weight"];
    case "text":
      if (/^(?:left|center|right|justify|start|end)$/.test(rest)) return ["text-align"];
      if (/^(?:ellipsis|clip)$/.test(rest)) return ["text-overflow"];
      if (/^(?:wrap|nowrap|balance|pretty)$/.test(rest)) return ["text-wrap"];
      return TEXT_SIZES.test(rest) ? ["font-size"] : ["color"];
    default: return null;
  }
}

