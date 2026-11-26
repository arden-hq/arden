import type { ReactNode } from "react";
import { Stack } from "@/components/layout/Layout";
import { CHOICE_CARD_PRESENTATION, type CardPresentation } from "@/components/ui/ChoiceCardValues";
import "@/components/layout/choice-card.css";

type Checklist = typeof CHOICE_CARD_PRESENTATION.checklist;

type ChoiceCardGroupProps = { children: ReactNode } & (
  | { presentation: Exclude<CardPresentation, Checklist>; label: string }
  | { presentation: Checklist; title: string; checkedCount: number; totalCount: number }
);

export function ChoiceCardGroup(props: ChoiceCardGroupProps): React.JSX.Element {
  if (props.presentation === CHOICE_CARD_PRESENTATION.checklist) {
    return (
      <div
        className="choice-card-group surface-panel"
        data-surface-level="2"
        data-choice-presentation={props.presentation}
      >
        <div className="choice-card-group__summary">
          <Stack row nowrap spread baseline gap="hair">
            <span className="choice-card-group__title">{props.title}</span>
            <span className="choice-card-group__count">
              {props.checkedCount} of {props.totalCount}
            </span>
          </Stack>
        </div>
        {props.children}
      </div>
    );
  }
  return (
    <div
      className="choice-card-group"
      data-choice-presentation={props.presentation}
      role="radiogroup"
      aria-label={props.label}
    >
      {props.children}
    </div>
  );
}

type ChoiceCardProps = {
  checked: boolean;
  disabled: boolean;
  title: string;
  detail?: string | undefined;
  onClick: () => void;
} & (
  | { presentation: typeof CHOICE_CARD_PRESENTATION.visual; media: ReactNode; badge?: ReactNode }
  | { presentation: typeof CHOICE_CARD_PRESENTATION.option; icon: ReactNode; badge?: ReactNode }
  | { presentation: Checklist; time?: string | undefined }
);

export function ChoiceCard(props: ChoiceCardProps): React.JSX.Element {
  const checklist = props.presentation === CHOICE_CARD_PRESENTATION.checklist;
  const copy = (
    <>
      <span className="choice-card__title">{props.title}</span>
      {props.detail ? <span className="choice-card__detail">{props.detail}</span> : null}
    </>
  );
  const mark = <span className="choice-card__mark" aria-hidden />;
  return (
    <button
      className={checklist ? "choice-card" : "choice-card surface-panel"}
      data-surface-level={checklist ? undefined : "2"}
      data-choice-presentation={props.presentation}
      type="button"
      role={checklist ? "checkbox" : "radio"}
      aria-checked={props.checked}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.presentation === CHOICE_CARD_PRESENTATION.visual && (
        <>
          <span className="choice-card__media">{props.media}</span>
          <span className="choice-card__body">
            {props.badge}
            {copy}
          </span>
        </>
      )}
      {props.presentation === CHOICE_CARD_PRESENTATION.option && (
        <>
          <Stack row nowrap spread fill gap="hair">
            <span className="choice-card__icon">{props.icon}</span>
            {mark}
          </Stack>
          {copy}
          {props.badge}
        </>
      )}
      {checklist && (
        <>
          {mark}
          {props.time ? <span className="choice-card__time">{props.time}</span> : null}
          <span className="choice-card__body">{copy}</span>
        </>
      )}
    </button>
  );
}
