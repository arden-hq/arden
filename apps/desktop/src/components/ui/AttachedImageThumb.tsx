import { X } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { useNativeMenu } from "@/lib/menu/nativeContextMenu";

export function AttachedImageThumb({
  src,
  alt,
  removeLabel,
  onRemove,
  onSelect,
  selected = false,
  disabled = false
}: {
  src: string;
  alt: string;
  removeLabel: string;
  onRemove: () => void;
  onSelect?: (() => void) | undefined;
  selected?: boolean;
  disabled?: boolean;
}): React.JSX.Element {
  const menuRef = useNativeMenu<HTMLDivElement>(() => [
    { id: "remove-image", label: "Remove image", run: onRemove }
  ]);
  const picture = (
    <img src={src} alt={alt} className="image-edge h-14 w-14 rounded-tag object-cover" />
  );
  return (
    <div ref={menuRef} className="relative">
      {onSelect === undefined ? (
        picture
      ) : (
        <button
          type="button"
          className="block rounded-tag aria-pressed:outline-[1.5px] aria-pressed:outline-offset-2 aria-pressed:outline-accent aria-pressed:outline-solid"
          aria-pressed={selected}
          disabled={disabled}
          onClick={onSelect}
        >
          {picture}
        </button>
      )}
      <button
        type="button"
        onClick={onRemove}
        disabled={disabled}
        aria-label={removeLabel}
        data-hit="24"
        className="absolute -right-1.5 -top-1.5 grid h-4 w-4 place-items-center rounded-control bg-ink text-on-ink shadow-sm transition-[opacity,scale] duration-check ease-out hover:opacity-90 active:scale-[0.97]"
      >
        <X size={ICON.XS} />
      </button>
    </div>
  );
}
