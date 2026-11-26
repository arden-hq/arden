import type { RunLocalInstructionSource } from "@arden-hq/protocol/runs";
import { Disclosure } from "@/components/ui/Disclosure";
import { fileName } from "@/lib/navigation/fileLocation";
import { RUN_LOCAL_INSTRUCTION_SOURCE_STATUS } from "@/lib/protocolValues/runs";

export function RunContextDisclosure({
  skills,
  sources
}: {
  skills: ReadonlyArray<string>;
  sources: ReadonlyArray<RunLocalInstructionSource>;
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
    <Disclosure label={summary} note>
      <ul className="pl-4 list-disc">
        {skills.map((name) => (
          <li key={`skill:${name}`}>/{name}</li>
        ))}
        {sources.map((source) => (
          <li key={source.path}>
            <span className="break-all">{source.path}</span>
            {source.status !== RUN_LOCAL_INSTRUCTION_SOURCE_STATUS.loaded && (
              <span>, {source.status}</span>
            )}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}
