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
    <span className="remote-image" data-remote-image="" title={[WHY, ...srcs].join("\n")}>
      <span className="remote-image__label">
        <span className="remote-image__icon" aria-hidden="true">
          <Globe02 />
        </span>
        <span className="remote-image__text">
          {many ? "Images" : "Image"} from{" "}
          <span className="remote-image__host">{host ?? `${hosts.length} sites`}</span>
        </span>
      </span>
      <span className="remote-image__actions">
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
