import { useMutationState } from "@/hooks/useMutationState";
import { attempt } from "@arden-hq/std/attempt";
import { InlineError } from "@/components/ui/InlineError";
import { Button } from "@/components/ui/Button";
import { SaveStatus } from "@/features/settings/components/SaveStatus";
import { showNotice } from "@/lib/toast/toast";
import { reportActionFailure } from "@/lib/format/actionFailure";

const pickKeys = <T extends object, K extends keyof T>(
  source: T,
  keys: ReadonlyArray<K>
): Pick<T, K> => Object.fromEntries(keys.map((key) => [key, source[key]])) as Pick<T, K>;

const atDefaults = <T extends object, K extends keyof T>(
  current: T,
  defaults: Pick<T, K>,
  keys: ReadonlyArray<K>
): boolean => keys.every((key) => Object.is(current[key], defaults[key]));

export interface SaveIndicator {
  busy: boolean;
  saved: boolean;
}

export function RestoreDefaultsButton({
  disabled = false,
  status,
  noticeTitle,
  restore
}: {
  disabled?: boolean | undefined;
  status?: SaveIndicator | undefined;
  noticeTitle: string;
  restore: () => (() => void | Promise<void>) | null | Promise<(() => void | Promise<void>) | null>;
}): React.JSX.Element {
  const { busy: pending, error, run, fail } = useMutationState();
  const onClick = async () => {
    if (pending) return;
    await run(
      async () => {
        const undo = await restore();
        if (undo)
          showNotice({
            title: noticeTitle,
            action: {
              label: "Undo",
              onClick: () => {
                void attempt(() => undo()).catch((error: unknown) =>
                  fail(
                    `Couldn’t undo the defaults. ${reportActionFailure("undo restore defaults", error)}`
                  )
                );
              }
            }
          });
      },
      (error) => `Couldn’t restore defaults. ${reportActionFailure("restore defaults", error)}`
    );
  };
  return (
    <div className="flex items-center gap-3">
      {error && <InlineError>{error}</InlineError>}
      {status && <SaveStatus busy={status.busy} saved={status.saved} />}
      {/* md: page-header controls share the 30px row with Refresh and search. */}
      <Button
        size="md"
        variant="quiet"
        disabled={disabled || status?.busy || pending}
        onClick={() => void onClick()}
      >
        Restore defaults
      </Button>
    </div>
  );
}

export function RestoreDefaults<T extends object, K extends keyof T>({
  current,
  defaults,
  keys,
  apply,
  status,
  noun,
  also
}: {
  current: T;
  defaults: Pick<T, K>;
  keys: ReadonlyArray<K>;
  apply: (next: Pick<T, K>) => void | Promise<void>;
  status?: SaveIndicator;
  noun: string;
  also?:
    | {
        atDefaults: boolean;
        restore: () => Promise<() => void | Promise<void>>;
      }
    | undefined;
}): React.JSX.Element {
  return (
    <RestoreDefaultsButton
      disabled={atDefaults(current, defaults, keys) && (also?.atDefaults ?? true)}
      status={status}
      noticeTitle={`${noun} defaults selected`}
      restore={async () => {
        const previous = pickKeys(current, keys);
        await apply(pickKeys(defaults, keys));
        const undoAlso = await also?.restore();
        return async () => {
          await apply(previous);
          await undoAlso?.();
        };
      }}
    />
  );
}
