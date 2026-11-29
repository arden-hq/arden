import type { MenuAction } from "@/lib/menu/model";
import { appDestinationHref, type AppDestinationRef } from "@/lib/navigation/appDestination";
import { copyText } from "@/lib/desktop/clipboard";

export function copyEntry(id: string, label: string, text: string): MenuAction {
  return { id, label, run: () => void copyText(text) };
}

export function copyLinkEntry(destination: AppDestinationRef): MenuAction {
  return copyEntry("copy-link", "Copy link", appDestinationHref(destination));
}
