import { useEffect, useState } from "react";
import { attempt } from "@arden-hq/std/attempt";
import { serviceBridge } from "@/lib/desktop/bridge";

interface ServiceAbout {
  readonly version: string;
  readonly system: string;
}

const UNKNOWN: ServiceAbout = { version: "unknown", system: "unknown" };
let known: Promise<ServiceAbout> | undefined;

export function useServiceAbout(): ServiceAbout {
  const [about, setAbout] = useState(UNKNOWN);
  useEffect(() => {
    let live = true;
    if (known === undefined) {
      known = attempt(() => serviceBridge().about()).catch(() => {
        known = undefined;
        return UNKNOWN;
      });
    }
    void known.then((value) => {
      if (live) setAbout(value);
    });
    return () => {
      live = false;
    };
  }, []);
  return about;
}
