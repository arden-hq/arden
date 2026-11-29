import {
  AlertCircle,
  Bell,
  BookOpen01,
  Brain01,
  CalendarDays,
  Clock,
  AppWindow,
  Asterisk02,
  Monitor,
  File01,
  FilePlus2,
  Folder,
  Globe02,
  History,
  Image,
  LeftToRightListBullet,
  type ArdenIcon,
  Mail,
  MessageSquare,
  PencilEdit02,
  Search,
  Table,
  Terminal,
  Wrench
} from "@/components/icons";
import type { CallSubjectKind, StepIconKey } from "@/domain/activity/callWords";

const ICON_BY_KEY: Record<StepIconKey, ArdenIcon> = {
  search: Search,
  globe: Globe02,
  folder: Folder,
  file: File01,
  edit: PencilEdit02,
  "file-plus": FilePlus2,
  terminal: Terminal,
  brain: Brain01,
  book: BookOpen01,
  list: LeftToRightListBullet,
  mail: Mail,
  slack: MessageSquare,
  calendar: CalendarDays,
  clock: Clock,
  bell: Bell,
  image: Image,
  wrench: Wrench,
  history: History,
  table: Table,
  app: Monitor,
  browser: AppWindow,
  dot: Asterisk02
};

export function StepGlyph({
  iconKey,
  errored,
  size = 14,
  appIcon
}: {
  iconKey: StepIconKey;
  errored: boolean;
  size?: number;
  appIcon?: string | undefined;
}): React.JSX.Element {
  if (appIcon !== undefined && !errored)
    return (
      <img
        className="block flex-none object-contain"
        src={appIcon}
        alt=""
        width={size}
        height={size}
      />
    );
  const Icon = errored ? AlertCircle : ICON_BY_KEY[iconKey];
  return <Icon size={size} className={errored ? "text-bad" : undefined} />;
}

export function CallObject({
  kind,
  value,
  className
}: {
  kind: CallSubjectKind;
  value: string;
  className: string;
}): React.JSX.Element {
  return (
    <span className={className} data-subject={kind}>
      <bdi>{value}</bdi>
    </span>
  );
}
