import { homeRelative } from "@/lib/format/homePath";
import {
  PATH_ACTION,
  RULE_ACTION,
  type PermissionRuleDecision,
  type PermissionRuleSubject
} from "@arden-hq/protocol/permissions";
import { toolDisplayName } from "@/domain/activity/toolTitle";

export interface RuleSentence {
  readonly before: string;
  readonly code: string | undefined;
  readonly after: string;
}

const plain = (text: string): RuleSentence => ({ before: text, code: undefined, after: "" });

export function ruleSentence(subject: PermissionRuleSubject): RuleSentence {
  switch (subject.kind) {
    case "tool": {
      const title = toolDisplayName(subject.title, {
        connector: subject.server_title ?? undefined
      });
      const server = subject.server_title;
      const named = server === null || title.toLowerCase().includes(server.toLowerCase());
      return plain(named ? title : `${title} on ${server}`);
    }
    case "site":
      return plain(`${toolDisplayName(subject.title)} on ${siteHost(subject.origin)}`);
    case "connector":
      return plain(`${RULE_ACTION.use} ${subject.title}`);
    case "command":
      return {
        before: `${RULE_ACTION.run} `,
        code: subject.words,
        after: subject.words.includes(" ") ? "" : " commands"
      };
    case "host_commands":
      return plain(RULE_ACTION.hostCommands);
    case "words":
      return plain(subject.text);
    case "path":
      return plain(`${PATH_ACTION[subject.access]} ${homeRelative(subject.path)}`);
    case "vault_key":
      return plain(`${RULE_ACTION.use} the ${subject.name} key`);
  }
}

function siteHost(origin: string): string {
  return URL.canParse(origin) ? new URL(origin).host : origin;
}

export function ruleText(sentence: RuleSentence): string {
  return `${sentence.before}${sentence.code ?? ""}${sentence.after}`;
}

export function ruleDecisions(subject: PermissionRuleSubject): readonly PermissionRuleDecision[] {
  if (subject.kind === "host_commands") return ["ask"];
  return subject.kind === "path" ? ["allow", "never"] : ["allow", "ask", "never"];
}
