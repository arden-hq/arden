import type { ReactNode } from "react";
import { File01 } from "@/components/icons";
import { StatusMark } from "@/components/ui/StatusMark";
import { ICON } from "@/lib/theme/icons";
import { URL_PROTOCOL } from "@/lib/dom/urlProtocol";
import "@/components/layout/site-mark-stack.css";

export function SiteMark({
  url,
  favicon,
  agent = false
}: {
  url: string;
  favicon: string | null;
  agent?: boolean;
}): React.JSX.Element {
  const mark = <SiteGlyph url={url} favicon={favicon} />;
  if (!agent) return mark;
  return (
    <span className="browser-mark-slot">
      {mark}
      <StatusMark
        kind="dot"
        tone="accent"
        ringed
        corner
        className="browser-mark-slot__agent"
        label="Arden is using this tab"
      />
    </span>
  );
}

function SiteGlyph({ url, favicon }: { url: string; favicon: string | null }) {
  let host = "";
  let local = false;
  try {
    const parsed = new URL(url);
    host = parsed.hostname.replace(/^www\./, "");
    local = parsed.protocol === URL_PROTOCOL.file;
  } catch {
    host = "";
  }
  if (favicon) {
    return <img className="browser-mark" src={favicon} alt="" draggable={false} />;
  }
  if (local) {
    return (
      <span className="browser-mark browser-mark--file" aria-hidden>
        <File01 size={ICON.XS} />
      </span>
    );
  }
  return (
    <span className="browser-mark browser-mark--letter" aria-hidden>
      {(host[0] ?? "?").toUpperCase()}
    </span>
  );
}

export function SiteMarkStack({ children }: { children: ReactNode }): React.JSX.Element {
  return <span className="site-mark-stack">{children}</span>;
}
