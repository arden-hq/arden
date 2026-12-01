import {
  SOURCE_DATE,
  SOURCE_INPUT,
  SOURCE_LINK,
  type SourceLink
} from "@arden-hq/protocol/source-titles";
import { use, useMemo, useState, useSyncExternalStore, type JSX } from "react";
import clsx from "clsx";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useMirror } from "@/lib/react/useMirror";
import type { SourceMetadata, SourceMetadataInput } from "@arden-hq/protocol/source-titles";
import { readSourceReferences } from "@/api/sourceTitles";
import { Stack } from "@/components/layout/Layout";
import {
  ExternalLinkFaviconContext,
  FactValueContext,
  LinkGlyphContext
} from "@/lib/markdown/proseLinkContext";
import { PanelRow, PanelRows } from "@/components/ui/PanelRows";
import { ProseLink } from "@/components/domain/ProseLink";
import { LoadingMark } from "@/components/domain/LoadingMark";
import { InlineError } from "@/components/ui/InlineError";
import { Tooltip } from "@/components/ui/Tooltip";
import { Button } from "@/components/ui/Button";
import { Link2 } from "@/components/icons";
import {
  dropFavicon,
  faviconFromCache,
  faviconHost,
  requestFavicon,
  subscribeToFavicons
} from "@/lib/desktop/favicons";
import { ICON } from "@/lib/theme/icons";
import { browserOpenableSourceUrl } from "@/stores/sourceRefs";
import { isAppDestinationHref, markdownUrlTransform } from "@/lib/navigation/appDestination";
import { formatMessageTime } from "@/lib/format/format";
import { navigateToRun, navigateToAutomations } from "@/actions/navigation";
import { ARDEN_SOURCE_KIND, readKind, SOURCE_PROVIDER } from "@/domain/activity/sourceKinds";
import { LOAD_PHASE } from "@/lib/data/loadView";

type SourceListView =
  | {
      kind: typeof LOAD_PHASE.ready;
      key: string;
      retry: number;
      sources: readonly SourceMetadata[];
    }
  | { kind: typeof LOAD_PHASE.error; key: string; retry: number };

export function SourceList({
  sources,
  label
}: {
  sources: readonly (SourceMetadataInput | string)[];
  label?: string | undefined;
}): JSX.Element {
  const inValue = use(FactValueContext);
  const input = useMemo(() => sources.map(metadataInput), [sources]);
  const key = JSON.stringify(input);
  const [retry, setRetry] = useState(0);
  const [view, setView] = useState<SourceListView>();
  useAsyncWork(
    (signal) => {
      if (view?.key === key && view.retry === retry) return;
      return readSourceReferences(input)
        .then((items) => {
          if (!signal.aborted) setView({ kind: LOAD_PHASE.ready, key, retry, sources: items });
        })
        .catch(() => {
          if (!signal.aborted) setView({ kind: LOAD_PHASE.error, key, retry });
        });
    },
    [input, key, retry, view]
  );
  if (view?.key !== key || view.retry !== retry)
    return <LoadingMark shown label="Reading sources…" block={!inValue} />;
  if (view.kind === LOAD_PHASE.error)
    return (
      <InlineError onRetry={() => setRetry((value) => value + 1)}>
        Couldn’t read source details.
      </InlineError>
    );
  if (inValue)
    return (
      <Stack gap="xs" role={label === undefined ? undefined : "group"} aria-label={label}>
        {view.sources.map((source, index) => (
          <SourceRow key={`${source.ref}:${index}`} source={source} presentation="value" />
        ))}
      </Stack>
    );
  return (
    <PanelRows
      label={label}
      rows={view.sources.map((source, index) => (
        <li key={`${source.ref}:${index}`}>
          <SourceRow source={source} />
        </li>
      ))}
    />
  );
}

const sourceHref = (link: SourceLink): string | undefined =>
  link.kind === SOURCE_LINK.linked ? link.href : undefined;

function metadataInput(source: SourceMetadataInput | string): SourceMetadataInput {
  return typeof source === "string" ? { type: SOURCE_INPUT.ref, ref: source } : source;
}

function SourceRow({
  source,
  presentation = "row"
}: {
  source: SourceMetadata;
  presentation?: SourceRowPresentation;
}): JSX.Element {
  const { Icon, label } = readKind({ provider: source.provider, kind: source.kind });
  const address =
    source.status === "resolved" ? sourceHref(source.link) : browserOpenableSourceUrl(source.ref);
  const host = faviconHost(address ?? undefined);
  const lead =
    host && source.provider === SOURCE_PROVIDER.web ? (
      <SiteFavicon host={host} />
    ) : (
      <Icon aria-hidden size={ICON.SM} />
    );
  let name = host ?? `${label} unavailable`;
  if (source.status === "resolved") {
    name = source.title;
    if (source.date.kind === SOURCE_DATE.dated)
      name += `, ${formatMessageTime(Date.parse(source.date.at))}`;
  }
  const detail = source.status === "unavailable" ? UNAVAILABLE_REASON[source.reason] : undefined;
  const resolvedHref = source.status === "resolved" ? sourceHref(source.link) : undefined;
  const tooltipTarget = source.status === "resolved" ? (resolvedHref ?? source.title) : source.ref;
  const evidence = (
    <Tooltip label={`${detail === undefined ? "Source" : detail}\n${tooltipTarget}`}>
      <Button iconOnly size="2xs" aria-label="Source details">
        <Link2 size={ICON.XS} aria-hidden />
      </Button>
    </Tooltip>
  );
  const href = markdownUrlTransform(
    (source.status === "resolved"
      ? sourceHref(source.link)
      : browserOpenableSourceUrl(source.ref)) ?? ""
  );
  let content: JSX.Element | string = name;
  if (href) {
    if (
      !isAppDestinationHref(source.ref) &&
      source.provider === SOURCE_PROVIDER.arden &&
      (source.kind === ARDEN_SOURCE_KIND.run || source.kind === ARDEN_SOURCE_KIND.automation)
    ) {
      content = (
        <a
          href={href}
          onClick={(event) => {
            event.preventDefault();
            if (source.kind === ARDEN_SOURCE_KIND.run) void navigateToRun(source.ref);
            else void navigateToAutomations(source.ref);
          }}
        >
          {name}
        </a>
      );
    } else content = <ProseLink href={href}>{name}</ProseLink>;
  }
  if (presentation === "value")
    return (
      <LinkGlyphContext value={false}>
        <ExternalLinkFaviconContext value={false}>
          <Stack row nowrap gap="xs">
            {content}
            {evidence}
          </Stack>
        </ExternalLinkFaviconContext>
      </LinkGlyphContext>
    );
  return (
    <PanelRow
      density="compact"
      wrap
      lead={lead}
      label={content}
      end={{ kind: "value", node: evidence }}
    />
  );
}

type SourceRowPresentation = "row" | "value";

const UNAVAILABLE_REASON: Record<
  Extract<SourceMetadata, { status: "unavailable" }>["reason"],
  string
> = {
  not_connected: "Original account is not connected.",
  not_found: "Original item could not be found.",
  unsupported: "This reference type is not available.",
  unavailable: "The original service could not be read.",
  unnamed: "The page title could not be read."
};

function SiteFavicon({
  host,
  size = 14,
  className
}: {
  host: string;
  size?: number;
  className?: string;
}) {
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
