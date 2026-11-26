import { PERMISSION_TOOL_OWNER } from "@arden-hq/protocol/permissions";
import { homeRelative } from "@/lib/format/homePath";
import {
  PATH_ACTION,
  RULE_ACTION,
  type PermissionRuleDecision,
  type PermissionRuleSubject
} from "@arden-hq/protocol/permissions";
import { toolDisplayName } from "@/domain/activity/toolTitle";
import { PERMISSION_RULE_SUBJECT_KIND } from "@/lib/protocolValues/permissions";

export interface RuleSentence {
  readonly before: string;
  readonly code: string | null;
  readonly after: string;
}

const plain = (text: string): RuleSentence => ({ before: text, code: null, after: "" });

export function ruleSentence(subject: PermissionRuleSubject): RuleSentence {
  switch (subject.kind) {
    case PERMISSION_RULE_SUBJECT_KIND.tool: {
      const serverTitle =
        subject.owner.kind === PERMISSION_TOOL_OWNER.connector ? subject.owner.title : null;
      const title = toolDisplayName(subject.title, serverTitle);
      const server = serverTitle;
      const named = server === null || title.toLowerCase().includes(server.toLowerCase());
      return plain(named ? title : `${title} on ${server}`);
    }
    case PERMISSION_RULE_SUBJECT_KIND.site:
      return plain(`${toolDisplayName(subject.title)} on ${siteHost(subject.origin)}`);
    case PERMISSION_RULE_SUBJECT_KIND.connector:
      return plain(`${RULE_ACTION.use} ${subject.title}`);
    case PERMISSION_RULE_SUBJECT_KIND.command:
      return {
        before: `${RULE_ACTION.run} `,
        code: subject.words,
        after: subject.words.includes(" ") ? "" : " commands"
      };
    case PERMISSION_RULE_SUBJECT_KIND.hostCommands:
      return plain(RULE_ACTION.hostCommands);
    case PERMISSION_RULE_SUBJECT_KIND.words:
      return plain(subject.text);
    case PERMISSION_RULE_SUBJECT_KIND.path:
      return plain(`${PATH_ACTION[subject.access]} ${homeRelative(subject.path)}`);
    case PERMISSION_RULE_SUBJECT_KIND.vaultKey:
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
  if (subject.kind === PERMISSION_RULE_SUBJECT_KIND.hostCommands) return ["ask"];
  return subject.kind === PERMISSION_RULE_SUBJECT_KIND.path
    ? ["allow", "never"]
    : ["allow", "ask", "never"];
}
