import { File01 } from "@/components/icons";
import { StatusMark } from "@/components/ui/StatusMark";
import { ICON } from "@/lib/theme/icons";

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
    local = parsed.protocol === "file:";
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
