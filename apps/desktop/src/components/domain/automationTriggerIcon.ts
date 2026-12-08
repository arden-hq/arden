import type { AutomationEventType, AutomationTrigger } from "@arden-hq/protocol/automations";
import {
  AlertCircle,
  Bell,
  Bot,
  Brain,
  Calendar,
  CalendarDays,
  CheckList,
  Cloud,
  DollarSign,
  GitBranch,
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
  "gitlab.received": GitBranch,
  "linear.received": Bell,
  "sentry.received": AlertCircle,
  "vercel.received": Cloud,
  "stripe.received": DollarSign,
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
