import type { ReactNode } from "react";

export function ActivityPreviewChip({
  mark,
  name,
  doing,
  title,
  actions
}: {
  mark: ReactNode;
  name: string;
  doing: string | undefined;
  title?: string | undefined;
  actions: ReadonlyArray<{
    label: string;
    title?: string;
    disabled?: boolean;
    onClick: () => void;
  }>;
}): React.JSX.Element {
  return (
    <div className="browser-preview__chrome">
      <span className="browser-preview__where" title={title}>
        <span className="browser-preview__id">
          {mark}
          <b>{name}</b>
          {doing !== undefined && (
            <span className="browser-preview__doing">
              <span className="browser-preview__doing-text">{doing}</span>
            </span>
          )}
        </span>
      </span>
      {actions.map((action) => (
        <span key={action.label} className="browser-preview__where browser-preview__action">
          <button
            type="button"
            className="browser-preview__open"
            title={action.title}
            disabled={action.disabled}
            onClick={action.onClick}
          >
            {action.label}
          </button>
        </span>
      ))}
    </div>
  );
}
