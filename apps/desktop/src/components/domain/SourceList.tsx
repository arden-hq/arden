import { use, useEffect, useMemo, useState, type JSX } from "react";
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
import { SiteFavicon } from "@/components/ui/SiteFavicon";
import { LoadingMark } from "@/components/domain/LoadingMark";
import { InlineError } from "@/components/ui/InlineError";
import { Tooltip } from "@/components/ui/Tooltip";
import { Button } from "@/components/ui/Button";
import { Link2 } from "@/components/icons";
import { faviconHost } from "@/lib/desktop/favicons";
import { ICON } from "@/lib/theme/icons";
import { browserOpenableSourceUrl, type ReadPlace } from "@/stores/sourceRefs";
import { markdownUrlTransform } from "@/lib/navigation/appDestination";
import { formatMessageTime } from "@/lib/format/format";
import { navigateToRun, navigateToAutomations } from "@/actions/navigation";
import { readKind } from "@/domain/activity/sourceKinds";

export function SourceList({
  sources,
  label
}: {
  sources: readonly (ReadPlace | SourceMetadataInput | string)[];
  label?: string | undefined;
}): JSX.Element {
  const inValue = use(FactValueContext);
  const input = useMemo(() => sources.map(metadataInput), [sources]);
  const key = JSON.stringify(input);
  const [retry, setRetry] = useState(0);
  const [view, setView] = useState<
    | { kind: "ready"; key: string; retry: number; sources: readonly SourceMetadata[] }
    | { kind: "error"; key: string; retry: number }
  >();
  useEffect(() => {
    if (view?.key === key && view.retry === retry) return;
    let active = true;
    void readSourceReferences(input)
      .then((items) => {
        if (active) setView({ kind: "ready", key, retry, sources: items });
      })
      .catch(() => {
        if (active) setView({ kind: "error", key, retry });
      });
    return () => {
      active = false;
    };
  }, [input, key, retry, view]);
  if (view?.key !== key || view.retry !== retry)
    return <LoadingMark shown label="Reading sources…" block={!inValue} />;
  if (view.kind === "error")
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

function metadataInput(source: ReadPlace | SourceMetadataInput | string): SourceMetadataInput {
  if (typeof source === "string") return { ref: source };
  if (!("key" in source)) return source;
  return {
    ref: source.ref ?? source.href ?? source.url ?? source.key,
    provider: source.provider,
    kind: source.kind,
    title: source.title,
    ...(source.href === undefined && source.url === undefined
      ? {}
      : { href: source.href ?? source.url })
  };
}

function SourceRow({
  source,
  presentation = "row"
}: {
  source: SourceMetadata;
  presentation?: "row" | "value";
}): JSX.Element {
  const { Icon, label } = readKind({
    provider: source.provider,
    kind: source.kind,
    key: source.ref,
    title: ""
  });
  const address = source.status === "resolved" ? source.href : browserOpenableSourceUrl(source.ref);
  const host = faviconHost(address ?? undefined);
  const lead =
    host && source.provider === "web" ? (
      <SiteFavicon host={host} />
    ) : (
      <Icon aria-hidden size={ICON.SM} />
    );
  let name = host ?? `${label} unavailable`;
  if (source.status === "resolved") {
    name = source.title;
    if (source.at !== undefined) name += ` · ${formatMessageTime(Date.parse(source.at))}`;
  }
  const detail = source.status === "unavailable" ? unavailableReason(source.reason) : undefined;
  const evidence = (
    <Tooltip label={`${detail === undefined ? "Original reference" : detail}\n${source.ref}`}>
      <Button iconOnly size="2xs" aria-label="Source details">
        <Link2 size={ICON.XS} aria-hidden />
      </Button>
    </Tooltip>
  );
  const href = markdownUrlTransform(
    (source.status === "resolved" ? source.href : browserOpenableSourceUrl(source.ref)) ?? ""
  );
  let content: JSX.Element | string = name;
  if (href) {
    if (source.provider === "arden" && (source.kind === "run" || source.kind === "automation")) {
      content = (
        <a
          href={href}
          onClick={(event) => {
            event.preventDefault();
            if (source.kind === "run") void navigateToRun(source.ref);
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

function unavailableReason(
  reason: Extract<SourceMetadata, { status: "unavailable" }>["reason"]
): string {
  switch (reason) {
    case "not_connected":
      return "Original account is not connected.";
    case "not_found":
      return "Original item could not be found.";
    case "unsupported":
      return "This reference type is not available.";
    case "unavailable":
      return "The original service could not be read.";
    case "unnamed":
      return "The page title could not be read.";
  }
}
