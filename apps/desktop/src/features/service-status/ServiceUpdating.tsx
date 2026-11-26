import { useState } from "react";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import type { ServiceMigration } from "@/lib/desktop/serviceLifecycle";
import { type ServiceScreen, SERVICE_SCREEN_KIND } from "@/lib/desktop/serviceScreen";
import { Meter, MeterField } from "@/components/ui/Meter";
import { LoadingOrb } from "@/components/domain/space-mark/LoadingOrb";
import { useLoadingSlot } from "@/components/ui/useLoadingSlot";
import { Disclosure } from "@/components/ui/Disclosure";
import { LOADER_EXIT_TRANSITION, MOTION, ROUTE_FADE_TRANSITION } from "@/lib/motion/tokens";
import { migrationDetails } from "./copy";
import { ServiceColumn } from "@/components/layout/StatusLayout";
import { CodeWell } from "@/components/ui/CodeWell";
import { IconTile } from "@/components/layout/IconTile";
import { Text } from "@/components/layout/Text";
import { ViewFill } from "@/components/layout/ViewFill";

export function ServiceUpdating({ screen }: { readonly screen: ServiceScreen }): React.JSX.Element {
  const updating = screen.kind === SERVICE_SCREEN_KIND.updating ? screen.migration : undefined;
  const { shown } = useLoadingSlot(updating !== undefined);
  const [last, setLast] = useState<ServiceMigration | undefined>(updating);
  if (updating !== undefined && updating !== last) setLast(updating);
  const reduced = useReducedMotionConfig() ?? false;
  return (
    <AnimatePresence initial={false}>
      {shown && last !== undefined && (
        <motion.div
          key="updating"
          role="status"
          aria-live="polite"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{
            opacity: 0,
            transition: reduced ? { duration: MOTION.reduced } : LOADER_EXIT_TRANSITION
          }}
          transition={reduced ? { duration: MOTION.reduced } : ROUTE_FADE_TRANSITION}
        >
          <ViewFill place="cover">
            <ServiceColumn>
              <IconTile>
                <LoadingOrb />
              </IconTile>
              <Text as="h1" size="display" tone="ink" wrap="balance">
                Updating Arden’s data…
              </Text>
              <Text size="note" tone="muted" wrap="balance">
                This happens once after an update. Your chats and files are safe. Arden opens when
                it’s done.
              </Text>
              <div className="service-updating__progress">
                <MeterField readout={`Step ${last.step} of ${last.total}`}>
                  <Meter
                    value={last.step - 1}
                    max={last.total}
                    tone="ink"
                    label="Updating Arden’s data"
                  />
                </MeterField>
              </div>
              <div className="service-fail__details">
                <Disclosure label="Technical details" align="center">
                  <CodeWell>{migrationDetails(last)}</CodeWell>
                </Disclosure>
              </div>
            </ServiceColumn>
          </ViewFill>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
