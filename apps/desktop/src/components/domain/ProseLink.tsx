import { ExternalLinkFaviconContext, LinkActionContext } from "@/lib/markdown/proseLinkContext";
import { use, useSyncExternalStore, type ReactNode } from "react";
import { useMirror } from "@/lib/react/useMirror";
import clsx from "clsx";
import { FileText, Globe02 } from "@/components/icons";
import { ExternalLink } from "@/components/ui/ExternalLink";
import { MemoryLink } from "@/components/domain/MemoryLink";
import { DestinationLink, DestinationLinkLabel } from "@/components/domain/DestinationLink";
import { useLocalFileOpener } from "@/components/domain/localFileOpener";
import { PermissionRecovery } from "@/components/permissions/PermissionRecovery";
import { Tooltip } from "@/components/ui/Tooltip";
import { useTruncatedWithin } from "@/hooks/useTruncated";
import { fileName } from "@/lib/navigation/fileLocation";
import {
  faviconFromCache,
  linkFaviconDomain,
  requestFavicon,
  subscribeToFavicons
} from "@/lib/desktop/favicons";
import { WikiLinkContext } from "@/lib/markdown/wikilink";
import { isAppDestinationHref, parseAppDestinationHref } from "@/lib/navigation/appDestination";
import { resolveProseLinkTarget } from "@/lib/navigation/proseLinkTarget";

const ACTION_LINK_CLASS =
  "arden-button markdown-link-action [--hang-ink:0] [--hang-start:var(--button-pad-inline-sm)] [--hang-end:var(--button-pad-inline-sm)] inline-flex items-center justify-center gap-1.5 min-h-[var(--control-size-sm)] max-w-full px-[var(--button-pad-inline-sm)] py-1 rounded-control bg-[var(--panel-strong)] shadow-[var(--control-shadow)] text-ink text-[length:var(--text-label)] font-medium leading-snug no-underline whitespace-normal [overflow-wrap:anywhere] transition-[background,color,transform] duration-fast ease-out hover:bg-fill-hover hover:no-underline active:scale-[var(--press-scale)] focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)]";

export function ProseLink({
  href,
  children,
  className,
  ...attributes
}: React.AnchorHTMLAttributes<HTMLAnchorElement>): React.JSX.Element {
  const action = use(LinkActionContext);
  const rest = {
    ...attributes,
    className: clsx(className, action && ACTION_LINK_CLASS)
  };
  const wiki = use(WikiLinkContext);
  const showExternalFavicon = use(ExternalLinkFaviconContext);
  const faviconDomain = showExternalFavicon ? linkFaviconDomain(href) : null;
  const prov = (rest as Record<string, unknown>)["data-prov"] as string | undefined;
  if (prov != null) {
    return <span className="prov">{children}</span>;
  }
  const target = (rest as Record<string, unknown>)["data-wikilink"] as string | undefined;
  if (target == null && href === "") return <span className={rest.className}>{children}</span>;
  if (target != null) {
    const { className, ...anchorRest } = rest;
    const exists = wiki?.exists(target) ?? false;
    const interactive = wiki != null && exists;
    const path = interactive ? wiki.resolve?.(target) : undefined;
    if (interactive && path !== undefined)
      return (
        <MemoryLink
          path={path}
          href={href}
          className={className}
          onOpen={() => wiki.onNavigate(target)}
        >
          {children}
        </MemoryLink>
      );
    return (
      <a
        {...anchorRest}
        href={href}
        className={clsx("wikilink", !interactive && "wikilink--unresolved", className)}
        onClick={(e) => {
          e.preventDefault();
          if (interactive) wiki.onNavigate(target);
        }}
      >
        {children}
      </a>
    );
  }
  if (isAppDestinationHref(href)) {
    const destination = parseAppDestinationHref(href);
    return destination ? (
      <DestinationLink destinationRef={destination} href={href ?? ""} className={rest.className}>
        {children}
      </DestinationLink>
    ) : (
      <span className={clsx("wikilink", "wikilink--unresolved", rest.className)}>{children}</span>
    );
  }
  const fileTarget = resolveProseLinkTarget(href, wiki && (wiki.existsInline ?? wiki.exists));
  if (fileTarget.kind === "file") {
    return (
      <LocalFileLink
        path={fileTarget.path}
        href={href ?? ""}
        className={rest.className}
        title={rest.title}
      >
        {children}
      </LocalFileLink>
    );
  }
  if (fileTarget.kind === "unresolved") {
    return <span className={rest.className}>{children}</span>;
  }
  if (wiki && fileTarget.kind === "memory") {
    const artifact = fileTarget;
    const navigate = () => {
      if (wiki.onNavigateInline) wiki.onNavigateInline(artifact.path, artifact.anchor);
      else wiki.onNavigate(artifact.path);
    };
    return (
      <MemoryLink
        path={artifact.path}
        anchor={artifact.anchor}
        href={href}
        className={rest.className}
        onOpen={navigate}
      >
        {children}
      </MemoryLink>
    );
  }
  return (
    <ExternalLink
      href={href}
      {...rest}
      className={clsx(rest.className, faviconDomain && "external-link--favicon")}
    >
      {faviconDomain && <ExternalLinkIcon domain={faviconDomain} action={action} />}
      {action ? <span className="min-w-0 text-left">{children}</span> : children}
    </ExternalLink>
  );
}

function ExternalLinkIcon({ domain, action }: { domain: string; action: boolean }) {
  const icon = useSyncExternalStore(
    subscribeToFavicons,
    () => faviconFromCache(domain),
    () => undefined
  );
  useMirror(domain, requestFavicon);
  return (
    <span
      className={clsx(
        "group/fav relative size-[1em] inline-flex items-center justify-center text-[color:var(--typeset-muted)]",
        action ? "flex-none" : "me-[0.3em] align-[-0.14em]"
      )}
      aria-hidden="true"
      data-favicon={icon ? "loaded" : undefined}
    >
      <Globe02 className="size-[0.9em] group-data-[favicon=loaded]/fav:hidden" />
      {icon && (
        <img
          data-external-favicon=""
          className="external-link__favicon absolute inset-0 size-[1em] my-0 block"
          src={icon}
          alt=""
          decoding="async"
        />
      )}
    </span>
  );
}

function LocalFileLink({
  path,
  href,
  className,
  title,
  children
}: {
  path: string;
  href: string;
  className?: string | undefined;
  title?: string | undefined;
  children: ReactNode;
}) {
  const label = typeof children === "string" ? children : fileName(path);
  const { failure, recovering, retry, open, dismiss } = useLocalFileOpener(path, label);
  const [labelRef, wholeLabel] = useTruncatedWithin<HTMLAnchorElement>(children);
  return (
    <>
      <Tooltip
        label={failure?.message ?? wholeLabel ?? title ?? ""}
        disabled={!failure && wholeLabel === null && !title}
      >
        <a
          ref={labelRef}
          href={href}
          className={clsx(
            "wikilink",
            "destination-link",
            failure && "wikilink--unresolved",
            className
          )}
          data-local-file-path={path}
          data-local-file-unavailable={failure ? "true" : undefined}
          onClick={(event) => {
            event.preventDefault();
            open();
          }}
        >
          <DestinationLinkLabel icon={<FileText />}>{children}</DestinationLinkLabel>
        </a>
      </Tooltip>
      {recovering && <PermissionRecovery onRetry={retry} onDismiss={dismiss} />}
    </>
  );
}
