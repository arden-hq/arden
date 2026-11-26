import { CopyGlyph } from "@/components/ui/CopyGlyph";
import { Button } from "@/components/ui/Button";
import { useTimeoutFlag } from "@/hooks/useTimeoutFlag";
import { copyText } from "@/lib/desktop/clipboard";
import { MOTION } from "@/lib/motion/tokens";
import { splitFilePath } from "@/lib/navigation/fileLocation";
import { ICON } from "@/lib/theme/icons";

export function DiffFileHeader({
  path,
  from
}: {
  path: string;
  from?: string | undefined;
}): React.JSX.Element {
  const { directory: dir, name } = splitFilePath(path);
  const [copied, flashCopied] = useTimeoutFlag(MOTION.copyFeedback * 1000);
  return (
    <div className="diff-file-header" data-reveal-scope>
      {from !== undefined && (
        <span className="diff-file-header__from" aria-hidden>
          {from} →
        </span>
      )}
      <span className="sr-only">{from === undefined ? path : `${from} → ${path}`}</span>
      <span aria-hidden className="diff-file-header__path" title={path}>
        {dir && <span className="diff-file-header__dir">{dir}</span>}
        <span className="diff-file-header__name">{name}</span>
      </span>
      <Button
        iconOnly
        size="2xs"
        iconTone="faint"
        data-reveal
        title={copied ? "Copied" : "Copy path"}
        onClick={() => {
          void copyText(path).then((landed) => {
            if (landed) flashCopied();
          });
        }}
      >
        <CopyGlyph copied={copied} size={ICON.XS} />
      </Button>
    </div>
  );
}
