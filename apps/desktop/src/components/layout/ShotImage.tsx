type ShotImageSize = "frame" | "thumb";

export function ShotImage({
  src,
  alt,
  size
}: {
  src: string;
  alt: string;
  size: ShotImageSize;
}): React.JSX.Element {
  return (
    <img
      className={
        size === "frame"
          ? "shot-image w-full rounded-menu shadow-pop block"
          : "shot-image w-13 h-9 object-cover object-top rounded-tag shadow-[0_0_0_1px_var(--line)]"
      }
      data-size={size}
      src={src}
      alt={alt}
    />
  );
}
