import { Globe02 } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ExpandableImage } from "@/components/ui/ExpandableImage";
import {
  remoteImageHost,
  showRemoteImages,
  useWaitingRemoteImages,
  type RemoteImageSource
} from "@/components/domain/remoteImages";
import { useStore } from "@/stores";

export function RemoteImage({
  src,
  alt,
  trustable = true
}: {
  readonly src: string;
  readonly alt: string;
  readonly trustable?: boolean;
}): React.JSX.Element | null {
  const host = remoteImageHost(src);
  const waiting = useWaitingRemoteImages(host === undefined ? [] : [{ src, host }]);
  if (host === undefined) return null;
  if (waiting.length === 0) return <ExpandableImage src={src} alt={alt} />;
  return <RemoteImageCard images={waiting} trustable={trustable} />;
}

const WHY =
  "Arden loads an image from another site only when you show it, so an address in a reply can't send your data to that site.";

export function RemoteImageCard({
  images,
  trustable = true
}: {
  readonly images: readonly RemoteImageSource[];
  readonly trustable?: boolean;
}): React.JSX.Element {
  const hosts = [...new Set(images.map((image) => image.host))];
  const host = hosts.length === 1 ? hosts[0] : undefined;
  const srcs = images.map((image) => image.src);
  const many = srcs.length > 1;
  return (
    <span
      className="remote-image flex flex-col items-center justify-center gap-2.5 w-full min-h-40 box-border mt-[var(--typeset-flow)] mb-0 [p_&]:mt-0 p-4 [.au-block_&]:my-0 [.au-block_&]:p-0 rounded-panel bg-[var(--image-slot)] text-[color:var(--typeset-muted)] text-[length:var(--text-sm)]"
      data-remote-image=""
      title={[WHY, ...srcs].join("\n")}
    >
      <span className="flex items-center gap-1.5 max-w-full min-w-0">
        <span className="inline-flex flex-none size-[1em] [&_svg]:size-full" aria-hidden="true">
          <Globe02 />
        </span>
        <span className="min-w-0 truncate">
          {many ? "Images" : "Image"} from{" "}
          <span className="text-ink-soft">{host ?? `${hosts.length} sites`}</span>
        </span>
      </span>
      <span className="flex flex-wrap justify-center gap-2">
        <Button size="sm" onClick={() => showRemoteImages(srcs)}>
          {many ? "Show images" : "Show image"}
        </Button>
        {host === undefined || !trustable ? null : (
          <Button
            variant="quiet"
            size="sm"
            title={`Always show images from ${host}`}
            onClick={() => {
              const { prefs, setPref } = useStore.getState();
              if (!prefs.imageSites.some((site) => site.host === host))
                setPref("imageSites", [
                  ...prefs.imageSites,
                  { host, addedAt: new Date().toISOString() }
                ]);
              showRemoteImages(srcs);
            }}
          >
            Always show
          </Button>
        )}
      </span>
    </span>
  );
}
