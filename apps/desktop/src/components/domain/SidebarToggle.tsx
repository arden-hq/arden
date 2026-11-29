import { PanelLeftClose, PanelLeftOpen } from "@/components/icons";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { useStore } from "@/stores";
import { Button } from "@/components/ui/Button";
import { IconSwap } from "@/components/ui/IconSwap";
import { ICON } from "@/lib/theme/icons";

export function SidebarToggle({
  hidden,
  visible,
  onToggle
}: {
  hidden?: boolean;
  visible?: boolean;
  onToggle?: (() => void) | undefined;
} = {}): React.JSX.Element {
  const storedHidden = useStore((s) => s.prefs.sidebarHidden);
  const toggleSidebar = useStore((s) => s.toggleSidebar);
  const panelHidden = hidden ?? storedHidden;
  const actionLabel = panelHidden ? "Expand sidebar" : "Collapse sidebar";
  return (
    <Button
      iconOnly
      size="2xs"
      shape="circle"
      className="sidebar-toggle shell-control data-[visible]:[transition:opacity_var(--motion-snap)_var(--smooth-out),visibility_0s_var(--smooth-out)] data-[visible=false]:[transition:opacity_var(--motion-snap)_var(--smooth-out),visibility_0s_var(--smooth-out)_var(--motion-snap)] motion-reduce:data-[visible=false]:[transition-delay:0s]"
      onClick={onToggle ?? toggleSidebar}
      title={actionLabel}
      shortcut={shortcutCaps("toggleSidebar")}
      aria-label={actionLabel}
      aria-expanded={!panelHidden}
      data-open={panelHidden ? "false" : "true"}
      data-visible={visible === undefined ? undefined : String(visible)}
    >
      <IconSwap
        state={panelHidden ? "b" : "a"}
        iconA={<PanelLeftClose size={ICON.MD} />}
        iconB={<PanelLeftOpen size={ICON.MD} />}
      />
    </Button>
  );
}
