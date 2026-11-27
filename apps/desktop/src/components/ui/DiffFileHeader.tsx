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
    <div
      className="diff-file-header @container/diff flex items-center gap-2 min-w-0 [font:var(--type-meta)]"
      data-reveal-scope
    >
      {from !== undefined && (
        <span className="flex-[0_1_auto] min-w-0 truncate text-muted" aria-hidden>
          {from} →
        </span>
      )}
      <span className="sr-only">{from === undefined ? path : `${from} → ${path}`}</span>
      <span aria-hidden className="flex-1 min-w-0 truncate [direction:rtl] text-left" title={path}>
        {dir && (
          <span className="[direction:ltr] [unicode-bidi:isolate] text-muted @max-[14rem]/diff:hidden">
            {dir}
          </span>
        )}
        <span className="[direction:ltr] [unicode-bidi:isolate] text-ink">{name}</span>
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
