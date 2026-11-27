import { useSyncExternalStore } from "react";
import { useMirror } from "@/lib/react/useMirror";
import clsx from "clsx";
import {
  dropFavicon,
  faviconFromCache,
  requestFavicon,
  subscribeToFavicons
} from "@/lib/desktop/favicons";

export function SiteFavicon({
  host,
  size = 14,
  className
}: {
  host: string;
  size?: number;
  className?: string;
}): React.JSX.Element {
  const icon = useSyncExternalStore(
    subscribeToFavicons,
    () => faviconFromCache(host),
    () => undefined
  );

  useMirror(host, requestFavicon);

  const box = { width: size, height: size } as const;

  if (icon) {
    return (
      <img
        src={icon}
        alt=""
        aria-hidden
        draggable={false}
        onError={() => dropFavicon(host)}
        style={box}
        className={clsx("site-favicon flex-none block", className)}
      />
    );
  }

  return (
    <span
      aria-hidden
      style={{ ...box, fontSize: Math.round(size * 0.58) }}
      className={clsx(
        "flex-none rounded-tag grid place-items-center bg-state-selected-bg text-muted font-semibold leading-none uppercase",
        className
      )}
    >
      {(host[0] ?? "?").toUpperCase()}
    </span>
  );
}
