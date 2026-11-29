import { Kbd } from "@/components/ui/Kbd";
import { SystemSheet } from "@/components/ui/SystemSheet";
import { shortcutGroups } from "@/lib/shell/shortcuts";
import { useViewStore } from "@/stores/view";

export function ShortcutsSheet(): React.JSX.Element {
  const open = useViewStore((s) => s.shortcutsOpen);
  const close = useViewStore((s) => s.closeShortcuts);
  return (
    <SystemSheet
      open={open}
      onClose={close}
      title="Keyboard shortcuts"
      ariaLabel="Keyboard shortcuts"
      closeLabel="Close keyboard shortcuts"
      compact
    >
      <div className="mx-auto flex max-w-[var(--measure-sheet)] flex-col gap-6">
        {shortcutGroups().map(({ group, rows }) => (
          <section key={group} aria-label={group}>
            <h3 className="mb-2 text-fixed-metadata leading-[calc(1/0.75)] text-muted">{group}</h3>
            <ul className="flex flex-col">
              {rows.map((row) => (
                <li
                  key={row.id}
                  className="flex items-center justify-between gap-4 py-1.5 text-fixed-label leading-[calc(1.25/0.875)]"
                >
                  <span className="min-w-0 truncate text-ink">{row.label}</span>
                  <Kbd keys={row.keys} className="shrink-0" />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </SystemSheet>
  );
}
