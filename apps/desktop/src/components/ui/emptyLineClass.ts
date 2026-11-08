import clsx from "clsx";

export function emptyLineClass(centered = false): string {
  return clsx("empty-line", centered && "empty-line--centered");
}
