import { useState, type ReactNode } from "react";
import { File01, Globe02 } from "@/components/icons";
import { StatusMark } from "@/components/ui/StatusMark";
import { ICON } from "@/lib/theme/icons";
import { URL_PROTOCOL } from "@/lib/dom/urlProtocol";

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
  const [failedFavicon, setFailedFavicon] = useState<string | null>(null);
  let host = "";
  let local = false;
  try {
    const parsed = new URL(url);
    host = parsed.hostname.replace(/^www\./, "");
    local = parsed.protocol === URL_PROTOCOL.file;
  } catch {
    host = "";
  }
  if (favicon && failedFavicon !== favicon) {
    return (
      <span className="browser-mark browser-mark--icon">
        <img src={favicon} alt="" draggable={false} onError={() => setFailedFavicon(favicon)} />
      </span>
    );
  }
  if (local) {
    return (
      <span className="browser-mark browser-mark--file" aria-hidden>
        <File01 size={ICON.XS} />
      </span>
    );
  }
  if (host === "") {
    return (
      <span className="browser-mark browser-mark--file" aria-hidden>
        <Globe02 size={ICON.XS} />
      </span>
    );
  }
  return (
    <span className="browser-mark browser-mark--letter" aria-hidden>
      {host[0]?.toUpperCase()}
    </span>
  );
}

export function SiteMarkStack({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <span className="inline-grid grid-flow-col [grid-auto-columns:calc(0.8125rem-4px)] pe-1 [&>:not(:last-child)]:[mask:radial-gradient(circle_calc(0.8125rem/2+1.5px)_at_calc(0.8125rem*1.5-4px)_50%,transparent_98%,black_100%)]">
      {children}
    </span>
  );
}
