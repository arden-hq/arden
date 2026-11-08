import {
  BookOpen01,
  CalendarDays,
  FileText,
  Globe,
  Link2,
  Mail,
  MessageSquare,
  type ArdenIcon
} from "@/components/icons";
import type { ReadPlace } from "@/stores/sourceRefs";

export function readKind(place: ReadPlace): { label: string; Icon: ArdenIcon } {
  switch (place.provider.toLowerCase()) {
    case "memory":
      return { label: "Memory", Icon: BookOpen01 };
    case "gmail":
      return { label: "Email", Icon: Mail };
    case "arden":
      if (place.kind === "automation") return { label: "Automation", Icon: CalendarDays };
      if (place.kind === "run") return { label: "Run", Icon: MessageSquare };
      return { label: "Chats", Icon: MessageSquare };
    case "drive":
    case "google_drive":
      return { label: "Docs", Icon: FileText };
    case "file":
    case "filesystem":
      return { label: "Files", Icon: FileText };
    case "web":
      return { label: "Web", Icon: Globe };
    case "calendar":
      return { label: "Calendar", Icon: CalendarDays };
    default:
      return { label: providerLabel(place.provider), Icon: Link2 };
  }
}

function providerLabel(provider: string): string {
  switch (provider.toLowerCase()) {
    case "memory":
      return "Memory";
    case "arden":
      return "Chats";
    case "drive":
    case "google_drive":
      return "Docs";
    case "gmail":
      return "Gmail";
    case "calendar":
      return "Calendar";
    case "filesystem":
    case "file":
      return "Workspace";
    case "web":
      return "Web";
    case "slack":
      return "Slack";
    case "github":
      return "GitHub";
    default:
      return provider === "unknown" ? "Source" : provider;
  }
}
