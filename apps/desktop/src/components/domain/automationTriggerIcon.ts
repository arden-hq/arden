import type { AutomationEventType, AutomationTrigger } from "@arden-hq/protocol/automations";
import {
  Bell,
  Bot,
  Brain,
  Calendar,
  CalendarDays,
  CheckList,
  GitPullRequest,
  Hash,
  HelpCircle,
  Hourglass,
  Image,
  Mail,
  MessageCircle,
  Settings,
  TimeSchedule,
  Zap,
  type ArdenIcon
} from "@/components/icons";

export const AUTOMATION_EVENT_ICONS: Record<AutomationEventType, ArdenIcon> = {
  event_approaching: Calendar,
  event_ended: CalendarDays,
  "calendar.changed": CalendarDays,
  "wiki.changed": Brain,
  "chat.quiet": MessageCircle,
  "email.received": Mail,
  "github.received": GitPullRequest,
  "linear.received": Bell,
  "imessage.received": MessageCircle,
  "task.changed": CheckList,
  "automation.run_ended": Bot,
  "automation.system_run_ended": Settings,
  "capture.arrived": Image,
  "ask.waiting": HelpCircle,
  "mcp.event": Zap
};

export function automationTriggerIcon(trigger: AutomationTrigger | undefined): ArdenIcon {
  if (trigger === undefined) return Zap;
  if (trigger.type === "time") return TimeSchedule;
  if (trigger.type === "idle") return Hourglass;
  if (trigger.type === "count") return Hash;
  return AUTOMATION_EVENT_ICONS[trigger.event_type];
}
