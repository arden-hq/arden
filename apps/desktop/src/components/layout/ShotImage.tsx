import "./shot-image.css";

const SHOT_IMAGE_SIZE = { frame: "frame", thumb: "thumb" } as const;
type ShotImageSize = (typeof SHOT_IMAGE_SIZE)[keyof typeof SHOT_IMAGE_SIZE];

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
