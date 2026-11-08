import { SpaceMark } from "./SpaceMark";

const ARDEN_KEY = "__arden";

export function LoadingOrb({
  spaceKey,
  size = 28
}: {
  readonly spaceKey?: string | null | undefined;
  readonly size?: number;
}) {
  return <SpaceMark spaceKey={spaceKey || ARDEN_KEY} state="working" size={size} contrast />;
}
