import { mcpServersState, type McpEvent, type McpServer } from "@arden-hq/protocol/mcp";
import { MCP_SERVERS_STATE } from "@/lib/protocolValues/mcp";

export interface AppEventChoice {
  readonly server: string;
  readonly event: McpEvent;
  readonly needsArguments: boolean;
}

export function appEventChoices(servers: ReadonlyArray<McpServer> | null): AppEventChoice[] {
  return (servers ?? [])
    .filter((server) => mcpServersState([server]) === MCP_SERVERS_STATE.ready)
    .flatMap((server) =>
      server.events.map((event) => {
        const required = event.inputSchema["required"];
        return {
          server: server.name,
          event,
          needsArguments: Array.isArray(required) && required.length > 0
        };
      })
    );
}

export function appEventLabel(name: string, siblings: readonly string[] = [name]): string {
  const words = readable(name);
  if (words === "") return name;
  const clash = siblings.some((other) => other !== name && readable(other) === words);
  return clash ? name : words.charAt(0).toUpperCase() + words.slice(1);
}

function readable(name: string): string {
  return name
    .replace(
      /([a-z0-9])([A-Z])/g,
      (_, before: string, upper: string) => `${before} ${upper.toLowerCase()}`
    )
    .replace(/[._\-\s]+/g, " ")
    .trim();
}
