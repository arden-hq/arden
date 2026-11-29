import { ImageGroup } from "@/components/ui/ImageGroup";
import { useImageGroupMember } from "@/components/ui/imageGroupMember";

export function ExpandableImage(props: {
  readonly src: string;
  readonly alt: string;
  readonly className?: string | undefined;
}): React.JSX.Element {
  return (
    <ImageGroup>
      <GroupedImage {...props} />
    </ImageGroup>
  );
}

function GroupedImage({
  src,
  alt,
  className
}: {
  readonly src: string;
  readonly alt: string;
  readonly className?: string | undefined;
}) {
  const { ref, open } = useImageGroupMember({ src, alt });
  return (
    <button
      ref={ref}
      type="button"
      className="inline-block cursor-zoom-in appearance-none border-0 bg-transparent p-0 align-top"
      aria-label={alt ? `Expand image: ${alt}` : "Expand image"}
      onClick={open}
    >
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        className={className}
      />
    </button>
  );
}
