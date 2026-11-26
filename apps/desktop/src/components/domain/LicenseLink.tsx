import { linksBridge } from "@/lib/desktop/bridge";

export function LicenseLink({ name, url }: { name: string; url: string }): React.JSX.Element {
  return (
    <button
      type="button"
      className="settings-link"
      onClick={() => void linksBridge().openExternal(url)}
    >
      {name}
    </button>
  );
}
