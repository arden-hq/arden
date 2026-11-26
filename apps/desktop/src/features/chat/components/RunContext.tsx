import type { RunLocalInstructionSource } from "@arden-hq/protocol/runs";
import clsx from "clsx";
import { Disclosure } from "@/components/ui/Disclosure";
import { fileName } from "@/lib/navigation/fileLocation";

export function RunContextDisclosure({
  skills,
  sources,
  className
}: {
  skills: ReadonlyArray<string>;
  sources: ReadonlyArray<RunLocalInstructionSource>;
  className?: string;
}): React.JSX.Element | null {
  if (skills.length === 0 && sources.length === 0) return null;
  const [firstSource] = sources;
  const summary = [
    skills.length > 0 ? `Skills: ${skills.join(", ")}` : null,
    sources.length === 1 && firstSource !== undefined
      ? `Instructions: ${fileName(firstSource.path)}`
      : null,
    sources.length > 1 ? `Instructions: ${sources.length} files` : null
  ]
    .filter((part) => part !== null)
    .join(", ");
  return (
    <Disclosure
      label={summary}
      className={clsx("text-xs text-muted", className)}
      bodyClassName="mt-1"
    >
      <ul className="pl-4 list-disc">
        {skills.map((name) => (
          <li key={`skill:${name}`}>/{name}</li>
        ))}
        {sources.map((source) => (
          <li key={source.path}>
            <span className="break-all">{source.path}</span>
            {source.status !== "loaded" && <span>, {source.status}</span>}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}
