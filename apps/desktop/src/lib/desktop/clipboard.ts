import { stripBubbleBreaks, stripCitationMarkers } from "@arden-hq/protocol/chat";
import { clipboardBridge } from "@/lib/desktop/bridge";

export async function copyText(raw: string): Promise<boolean> {
  const text = stripBubbleBreaks(stripCitationMarkers(raw));
  try {
    if (await clipboardBridge().writeText(text)) return true;
  } catch {}

  if (execCommandCopy(text)) return true;

  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function execCommandCopy(text: string): boolean {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.opacity = "0";
    ta.setAttribute("readonly", "");
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
