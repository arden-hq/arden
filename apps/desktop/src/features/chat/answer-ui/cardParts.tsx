import { use } from "react";
import { useIsStreaming, type ComponentRenderer } from "@openuidev/react-lang";
import type { PartProps } from "@arden-hq/answer-ui";
import { RemoteImageCard } from "@/components/domain/RemoteImage";
import {
  remoteImageHost,
  useWaitingRemoteImages,
  type RemoteImageSource
} from "@/components/domain/remoteImages";
import { Button } from "@/components/ui/Button";
import { ImageGroup } from "@/components/ui/ImageGroup";
import { useImageGroupMember } from "@/components/ui/imageGroupMember";
import { createTabs } from "@/components/ui/Tabs";
import { useCopy } from "@/hooks/useCopy";
import { putInComposer } from "@/actions/composer";
import { AnswerBlockHostContext, useControlsOff } from "@/features/chat/answer-ui/blockHost";
import { buttonMessage } from "@/features/chat/answer-ui/buttonMessage";
import { BlockStack, Choice, Glyph } from "@/features/chat/answer-ui/partKit";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/ChoiceCard";
import { CHOICE_KIND } from "@/components/ui/ChoiceCardValues";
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
    <div className="au-images">
      {gate.card}
      <Choice
        name={props.name}
        value={props.value}
        render={(current, pick, off) => (
          <ChoiceCardGroup className="au-choice-grid" data-choice-grid="visual" label={props.name}>
            {cards.map((c) => (
              <ChoiceCard
                key={c.value}
                kind={CHOICE_KIND.radio}
                checked={current === c.value}
                disabled={off}
                className="au-vcard"
                onClick={() => pick(c.value)}
              >
                <span className="au-vcard__media">
                  {gate.shows(c.image) ? (
                    <img src={c.image} alt="" referrerPolicy="no-referrer" decoding="async" />
                  ) : null}
                </span>
                <span className="au-vcard__body">
                  {c.tag ? <Badge icon={<Glyph name={c.icon} />}>{c.tag}</Badge> : null}
                  <span className="au-vcard__title">{c.title}</span>
                  {c.body ? <span className="au-vcard__text">{c.body}</span> : null}
                </span>
              </ChoiceCard>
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
      <ChoiceCardGroup className="au-choice-grid" data-choice-grid="option" label={props.name}>
        {props.options
          .map((o) => o.props)
          .map((c) => (
            <ChoiceCard
              key={c.value}
              kind={CHOICE_KIND.radio}
              checked={current === c.value}
              disabled={off}
              className="au-option"
              onClick={() => pick(c.value)}
            >
              <span className="au-option__head">
                <span className="au-option__icon">
                  <Glyph name={c.icon} />
                </span>
                <span className="au-option__mark" aria-hidden />
              </span>
              <span className="au-option__title">{c.title}</span>
              {c.body ? <span className="au-option__text">{c.body}</span> : null}
              {c.tag ? <Badge>{c.tag}</Badge> : null}
            </ChoiceCard>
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
          <div className="au-tabs">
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

export const GalleryPart: ComponentRenderer<PartProps<"Gallery">> = ({ props }) => {
  const photos = props.photos.map((p) => p.props);
  const gate = useImageGate(photos.map((p) => p.src));
  return (
    <ImageGroup>
      <div className="au-images">
        {gate.allWaiting ? null : gate.card}
        <div className="au-gallery" data-count={photos.length}>
          {photos.map((p, i) =>
            gate.shows(p.src) ? (
              <GalleryPhoto key={p.src + i} src={p.src} caption={p.caption} />
            ) : (
              <div key={p.src + i} className="au-gallery__item" data-waiting="" />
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
    <Button
      variant="bare"
      ref={ref}
      className="au-gallery__item"
      data-reveal-scope
      onClick={open}
      aria-label={caption ? `Enlarge ${caption}` : "Enlarge photo"}
    >
      <img src={src} alt={caption ?? ""} referrerPolicy="no-referrer" decoding="async" />
      {caption ? (
        <span className="au-gallery__caption" data-reveal>
          {caption}
        </span>
      ) : null}
    </Button>
  );
}

export const CopyPart: ComponentRenderer<PartProps<"Copy">> = ({ props }) => {
  const [copied, copy] = useCopy();
  const streaming = useIsStreaming();
  return (
    <div className="au-actions">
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
    <div className="au-actions">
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
