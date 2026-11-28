import { snippetSegments } from "@/lib/chatFind";

export function SearchMarked({
  text,
  ranges
}: {
  readonly text: string;
  readonly ranges: ReadonlyArray<readonly [start: number, end: number]>;
}): React.ReactNode {
  return snippetSegments(text, ranges).map((segment, at) =>
    segment.match ? (
      <mark key={at} className="search-match">
        {segment.text}
      </mark>
    ) : (
      segment.text
    )
  );
}
