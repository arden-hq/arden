import { useState } from "react";
import { useIsStreaming, type ComponentRenderer } from "@openuidev/react-lang";
import type { PartProps } from "@arden-hq/answer-ui";
import { RemoteImage } from "@/components/domain/RemoteImage";
import { remoteImageHost } from "@/components/domain/remoteImages";
import { InlineRows, InlineRowsPlaceholder } from "@/features/chat/components/InlineRows";
import { parseInlineRows } from "@/lib/navigation/appDestination";

export const RowsPart: ComponentRenderer<PartProps<"Rows">> = ({ props }) => {
  const streaming = useIsStreaming();
  const body = props.refs.join("\n");
  if (streaming) return <InlineRowsPlaceholder body={body} />;
  return parseInlineRows(body) === null ? null : <InlineRows body={body} />;
};

export const ImagePart: ComponentRenderer<PartProps<"Image">> = ({ props }) => {
  const streaming = useIsStreaming();
  const host = remoteImageHost(props.src);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  if (host === undefined) return null;
  if (failed === props.src)
    return (
      <figure className="flex flex-col gap-1.5">
        <div className="grid place-items-center min-h-24 px-[var(--au-inset)] py-[var(--au-inset-block)] rounded-panel bg-[var(--au-slot)] [font:var(--type-meta)] text-muted text-center">
          {props.caption || "The image did not load"}
        </div>
      </figure>
    );
  return (
    <figure
      className="flex flex-col gap-1.5 [&>button]:block [&>button]:w-full [&_img]:block [&_img]:w-full [&_img]:max-h-112 [&_img]:object-contain [&_img]:bg-sunken [&_img]:rounded-panel [&_img]:shadow-[var(--shadow-2)]"
      onErrorCapture={() => setFailed(props.src)}
    >
      <RemoteImage src={props.src} alt={props.caption ?? ""} trustable={!streaming} />
      {props.caption ? (
        <figcaption className="[font:var(--type-meta)] text-muted">{props.caption}</figcaption>
      ) : null}
    </figure>
  );
};
