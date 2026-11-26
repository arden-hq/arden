import { ListRow } from "@/components/ui/ListRow";
import { createTabs } from "@/components/ui/Tabs";
import { Toolbar } from "@/components/ui/Toolbar";
import { useCallback, useRef, useState } from "react";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useMutationState } from "@/hooks/useMutationState";
import { Checkbox } from "@/components/ui/Checkbox";
import { InlineError } from "@/components/ui/InlineError";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { useOverlayFootprint } from "@/lib/dom/overlayFootprint";
import { developerBridge } from "@/lib/desktop/bridge";
import { NonModalDialog } from "@/components/ui/NonModalDialog";
import { Portal } from "@/components/ui/Portal";
import { PORTAL_TARGET } from "@/components/ui/PortalValues";
import { Button } from "@/components/ui/Button";
import { SurfaceBody, SurfaceHead, SurfaceNav, Section, Stack } from "@/components/layout/Layout";
import { CORNER } from "@/components/layout/corners";
import { SurfaceKindScope } from "@/components/layout/SurfaceKind";
import { Inspect } from "@/features/inspect/components/Inspect";
import { TurnUsageSection } from "@/features/inspect/components/TurnUsageSection";
import {
  type DeveloperCommand,
  type DeveloperState,
  type DeveloperView,
  DEVELOPER_VIEW
} from "@/features/inspect/lib/developer";
import { userErrorText } from "@/lib/format/userErrorText";
import "@/features/inspect/components/developer-panel.css";
import { useEventListener } from "@/lib/react/useEventListener";
import { useSubscription } from "@/lib/react/useSubscription";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { KEY } from "@/lib/dom/keys";

const { Tabs, Tab } = createTabs<DeveloperView>();

export function DeveloperPanel(): React.JSX.Element | null {
  const [view, setView] = useState<DeveloperView>("controls");
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const previousFocus = useRef<HTMLElement | undefined>(undefined);
  const closeButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useOverlayFootprint(panel, open);

  const close = useCallback(() => {
    openRef.current = false;
    setOpen(false);
    if (
      document.activeElement?.closest("[data-developer-panel]") &&
      previousFocus.current?.isConnected
    ) {
      previousFocus.current.focus({ preventScroll: true });
    }
  }, []);

  const toggle = useCallback(() => {
    if (openRef.current) {
      close();
      return;
    }
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    openRef.current = true;
    setOpen(true);
  }, [close]);

  useShortcut("developerPanel", (event) => {
    event.preventDefault();
    toggle();
    return true;
  });

  useSubscription(() => developerBridge()?.onTogglePanel(toggle), [toggle]);

  useEventListener(
    window,
    "keydown",
    (event) => {
      if (event.repeat || event.key !== KEY.escape || !openRef.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    },
    { capture: true }
  );

  useFocusWhen(open, () => closeButton.current?.focus({ preventScroll: true }));

  useAfterLayout(() => body.current?.scrollTo({ top: 0 }), [view]);

  return (
    <Portal into={PORTAL_TARGET.app}>
      <NonModalDialog
        ref={panel}
        hidden={!open}
        className="developer-panel surface-peek scroll-frame"
        {...CORNER.shell}
        data-developer-panel
        data-inspect-ui
        aria-label="Developer tools"
      >
        <SurfaceKindScope kind="peek">
          <SurfaceHead
            title="Developer"
            onClose={close}
            closeRef={closeButton}
            closeLabel="Close developer panel"
          />
          <SurfaceNav>
            <Tabs label="Developer views" value={view} onChange={setView}>
              <Tab value="controls">Controls</Tab>
              <Tab value="turns">Turns</Tab>
            </Tabs>
          </SurfaceNav>
          <SurfaceBody ref={body} kind="plain">
            <TurnUsageSection
              active={open}
              view={view}
              controls={
                <Section label="Display" variant="plain">
                  <Stack>
                    <DeveloperControls visible={open && view === DEVELOPER_VIEW.controls} />
                  </Stack>
                </Section>
              }
            />
          </SurfaceBody>
        </SurfaceKindScope>
      </NonModalDialog>
    </Portal>
  );
}

function DeveloperControls({ visible }: { visible: boolean }) {
  const [guides, setGuides] = useState(false);
  const [state, setState] = useState<DeveloperState>();
  const { busy: pending, error, run, fail } = useMutationState();
  const bridge = developerBridge();
  const alive = useRef(true);

  useSubscription(() => {
    alive.current = true;
    if (!bridge)
      return () => {
        alive.current = false;
      };
    let updated = false;
    const unsubscribe = bridge.onState((value) => {
      updated = true;
      setState(value);
    });
    void bridge.state().then(
      (value) => {
        if (alive.current && !updated) setState(value);
      },
      (cause) => {
        if (alive.current) fail(userErrorText(cause));
      }
    );
    return () => {
      alive.current = false;
      unsubscribe();
    };
  }, [bridge, fail]);

  async function command(action: DeveloperCommand) {
    if (!bridge || pending) return;
    await run(async () => {
      await bridge.command(action);
    });
  }

  const disabled = !state || pending;
  return (
    <>
      <ListRow
        as="label"
        hang
        label="FPS overlay"
        end={{
          kind: "switch",
          node: (
            <Checkbox
              aria-label="FPS overlay"
              checked={state?.fps ?? false}
              disabled={disabled || state?.fpsBusy}
              onChange={() => void command("fps")}
            />
          )
        }}
      />
      <ListRow
        as="label"
        hang
        label="Layout guides"
        end={{
          kind: "switch",
          node: <Checkbox aria-label="Layout guides" checked={guides} onChange={setGuides} />
        }}
      />
      {guides && <Inspect controlsVisible={visible} onClose={() => setGuides(false)} />}
      <Stack>
        <Toolbar align="text" label="Developer actions" wrap>
          <Button
            size="sm"
            disabled={disabled || state?.traceBusy}
            onClick={() => void command("record")}
          >
            {recordLabel(state)}
          </Button>

          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || state?.fpsBusy}
            onClick={() => void command("devtools")}
          >
            Toggle DevTools
          </Button>

          {state?.hasTrace && !state.recording && (
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled || state.traceBusy}
              onClick={() => void command("save")}
            >
              Save last trace…
            </Button>
          )}
        </Toolbar>
        <span className="developer-hint" role="status">
          {state?.recording ? "Recording, stops after 60 seconds" : "Up to 60 seconds"}
        </span>
      </Stack>

      {!bridge && (
        <p className="developer-hint">FPS, recording, and DevTools require the desktop app.</p>
      )}
      {error && <InlineError>{error}</InlineError>}
    </>
  );
}

function recordLabel(state: DeveloperState | undefined): string {
  if (state?.traceBusy) return "Finishing…";
  return state?.recording ? "Stop recording & save…" : "Record";
}
