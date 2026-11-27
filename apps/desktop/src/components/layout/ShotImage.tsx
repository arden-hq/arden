import "./shot-image.css";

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
  return <img className="shot-image" data-size={size} src={src} alt={alt} />;
}
