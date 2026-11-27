import { use } from "react";
import { useIsStreaming, type ComponentRenderer } from "@openuidev/react-lang";
import type { PartProps } from "@arden-hq/answer-ui";
import { RemoteImageCard } from "@/components/domain/RemoteImage";
import {
  remoteImageHost,
  useWaitingRemoteImages,
  type RemoteImageSource
} from "@/components/domain/remoteImages";
import { BareButton, Button } from "@/components/ui/Button";
import { ImageGroup } from "@/components/ui/ImageGroup";
import { useImageGroupMember } from "@/components/ui/imageGroupMember";
import { createTabs } from "@/components/ui/Tabs";
import { useCopy } from "@/hooks/useCopy";
import { putInComposer } from "@/actions/composer";
import { AnswerBlockHostContext, useControlsOff } from "@/features/chat/answer-ui/blockHost";
import { buttonMessage } from "@/features/chat/answer-ui/buttonMessage";
import { BlockStack, Choice, Glyph } from "@/features/chat/answer-ui/partKit";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/ChoiceCard";
import { Badge } from "@/components/ui/Badge";

function useImageGate(addresses: readonly (string | undefined)[]) {
  const images = addresses.flatMap((src): RemoteImageSource[] => {
    const host = src === undefined ? undefined : remoteImageHost(src);
    return host === undefined || src === undefined ? [] : [{ src, host }];
  });
  const waiting = useWaitingRemoteImages(images);
  const streaming = useIsStreaming();
  return {
    card: waiting.length === 0 ? null : <RemoteImageCard images={waiting} trustable={!streaming} />,
    allWaiting: waiting.length > 0 && waiting.length === images.length,
    shows: (src: string | undefined) =>
      src !== undefined &&
      images.some((image) => image.src === src) &&
      !waiting.some((image) => image.src === src)
  };
}

export const VisualCardsPart: ComponentRenderer<PartProps<"VisualCards">> = ({ props }) => {
  const cards = props.cards.map((c) => c.props);
  const gate = useImageGate(cards.map((c) => c.image));
  return (
    <div className="flex flex-col gap-2 [&>.remote-image]:min-h-0">
      {gate.card}
      <Choice
        name={props.name}
        value={props.value}
        render={(current, pick, off) => (
          <ChoiceCardGroup presentation="visual" label={props.name}>
            {cards.map((c) => (
              <ChoiceCard
                key={c.value}
                presentation="visual"
                checked={current === c.value}
                disabled={off}
                title={c.title}
                detail={c.body}
                badge={c.tag ? <Badge icon={<Glyph name={c.icon} />}>{c.tag}</Badge> : null}
                onClick={() => pick(c.value)}
                media={
                  gate.shows(c.image) ? (
                    <img src={c.image} alt="" referrerPolicy="no-referrer" decoding="async" />
                  ) : null
                }
              />
            ))}
          </ChoiceCardGroup>
        )}
      />
    </div>
  );
};

export const OptionCardsPart: ComponentRenderer<PartProps<"OptionCards">> = ({ props }) => (
  <Choice
    name={props.name}
    value={props.value}
    render={(current, pick, off) => (
      <ChoiceCardGroup presentation="option" label={props.name}>
        {props.options
          .map((o) => o.props)
          .map((c) => (
            <ChoiceCard
              key={c.value}
              presentation="option"
              checked={current === c.value}
              disabled={off}
              title={c.title}
              detail={c.body}
              icon={<Glyph name={c.icon} />}
              badge={c.tag ? <Badge>{c.tag}</Badge> : null}
              onClick={() => pick(c.value)}
            />
          ))}
      </ChoiceCardGroup>
    )}
  />
);

const { Tabs: UnderTabs, Tab: UnderTab } = createTabs<string>();

export const TabsPart: ComponentRenderer<PartProps<"Tabs">> = ({ props, renderNode }) => {
  const items = props.items.map((t) => t.props);
  return (
    <Choice
      name={props.name}
      value={props.value}
      render={(current, pick, off) => {
        const shown = items.find((t) => t.value === current) ?? items[0];
        return (
          <div className="flex flex-col items-start gap-3 [&>[data-answer-panel]]:self-stretch">
            <UnderTabs
              value={shown?.value ?? ""}
              onChange={(next) => {
                if (!off) pick(next);
              }}
              label={props.name}
              variant="pill"
            >
              {items.map((t) => (
                <UnderTab key={t.value} value={t.value} disabled={off}>
                  {t.label}
                </UnderTab>
              ))}
            </UnderTabs>
            <BlockStack panel nodes={shown?.children ?? []} renderNode={renderNode} />
          </div>
        );
      }}
    />
  );
};

function galleryColumns(count: number): string {
  if (count === 1) return "grid-cols-1";
  if (count === 2) return "grid-cols-2";
  return "grid-cols-[2fr_1fr_1fr]";
}

export const GalleryPart: ComponentRenderer<PartProps<"Gallery">> = ({ props }) => {
  const photos = props.photos.map((p) => p.props);
  const gate = useImageGate(photos.map((p) => p.src));
  return (
    <ImageGroup>
      <div className="flex flex-col gap-2 [&>.remote-image]:min-h-0">
        {gate.allWaiting ? null : gate.card}
        <div
          className={`relative grid ${galleryColumns(photos.length)} auto-rows-[calc(var(--space-4)*12)] gap-2 [&>.remote-image]:absolute [&>.remote-image]:inset-0 [&>.remote-image]:min-h-0`}
          data-count={photos.length}
        >
          {photos.map((p, i) =>
            gate.shows(p.src) ? (
              <GalleryPhoto key={p.src + i} src={p.src} caption={p.caption} />
            ) : (
              <div
                key={p.src + i}
                className="relative overflow-hidden rounded-panel bg-[var(--au-slot)] cursor-default"
                data-waiting=""
              />
            )
          )}
          {gate.allWaiting ? gate.card : null}
        </div>
      </div>
    </ImageGroup>
  );
};

function GalleryPhoto({
  src,
  caption
}: {
  readonly src: string;
  readonly caption?: string | undefined;
}) {
  const { ref, open } = useImageGroupMember({ src, alt: caption || "Photo" });
  return (
    <BareButton
      ref={ref}
      className="group relative appearance-none border-0 my-0 cursor-zoom-in overflow-hidden rounded-panel bg-[var(--au-slot)] shadow-[var(--shadow-2)]"
      data-reveal-scope
      onClick={open}
      aria-label={caption ? `Enlarge ${caption}` : "Enlarge photo"}
    >
      <img
        src={src}
        alt={caption ?? ""}
        referrerPolicy="no-referrer"
        decoding="async"
        className="block size-full max-w-none rounded-none shadow-none object-cover transition-transform duration-[var(--motion-slow)] ease-[var(--smooth-out)] group-hover:scale-[1.03]"
      />
      {caption ? (
        <span
          className="absolute left-2 bottom-2 max-w-[calc(100%-var(--space-4))] flex"
          data-reveal
        >
          <Badge onMedia truncate>
            {caption}
          </Badge>
        </span>
      ) : null}
    </BareButton>
  );
}

export const CopyPart: ComponentRenderer<PartProps<"Copy">> = ({ props }) => {
  const [copied, copy] = useCopy();
  const streaming = useIsStreaming();
  return (
    <div className="flex">
      <Button variant="secondary" disabled={streaming} onClick={() => void copy(props.text)}>
        <span className="au-copy" key={copied ? "y" : "n"}>
          {copied ? "Copied" : props.label}
        </span>
      </Button>
    </div>
  );
};

export const ButtonPart: ComponentRenderer<PartProps<"Button">> = ({ props }) => {
  const host = use(AnswerBlockHostContext);
  const off = useControlsOff();
  const message = buttonMessage(props.label, props.action);
  return (
    <div className="flex">
      <Button
        variant={props.variant ?? "secondary"}
        disabled={off || props.disabled === true || host === null || message === undefined}
        onClick={() => {
          if (host !== null && message !== undefined)
            putInComposer(host.sessionId, message, { answer: true });
        }}
      >
        {props.label}
      </Button>
    </div>
  );
};
