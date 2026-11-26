import { Button } from "@/components/ui/Button";
import { linksBridge } from "@/lib/desktop/bridge";

export function LicenseLink({ name, url }: { name: string; url: string }): React.JSX.Element {
  return (
    <Button variant="bare" textRole="link" onClick={() => void linksBridge().openExternal(url)}>
      {name}
    </Button>
  );
}
