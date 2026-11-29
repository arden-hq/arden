import { type FunctionComponent, use } from "react";
import clsx from "clsx";
import { HugeiconsIcon, type HugeiconsProps, type IconSvgElement } from "@hugeicons/react";
import {
  Activity01Icon as Activity01IconData,
  AiBrain01Icon as AiBrain01IconData,
  AiMagicIcon as AiMagicIconData,
  AlertCircle as AlertCircleData,
  AppWindow as AppWindowData,
  Archive as ArchiveData,
  Archive01Icon as Archive01IconData,
  ArrowDown02Icon as ArrowDown02IconData,
  ArrowLeft as ArrowLeftData,
  ArrowLeft02Icon as ArrowLeft02IconData,
  ArrowRight as ArrowRightData,
  ArrowRight02Icon as ArrowRight02IconData,
  ArrowTurnForwardIcon as ArrowTurnForwardIconData,
  ArrowUp as ArrowUpData,
  ArrowUpDouble as ArrowUpDoubleData,
  ArrowUpRight as ArrowUpRightData,
  Asterisk02Icon as Asterisk02IconData,
  AttachmentIcon as AttachmentIconData,
  Bell as BellData,
  BookOpen01Icon as BookOpen01IconData,
  Bot as BotData,
  Box as BoxData,
  Brain as BrainData,
  Brain01Icon as Brain01IconData,
  Briefcase as BriefcaseData,
  Calendar as CalendarData,
  CalendarClock as CalendarClockData,
  CalendarDays as CalendarDaysData,
  CancelCircleIcon as CancelCircleIconData,
  CheckListIcon as CheckListIconData,
  CheckmarkCircle02Icon as CheckmarkCircle02IconData,
  ChevronDown as ChevronDownData,
  ChevronLeft as ChevronLeftData,
  ChevronRight as ChevronRightData,
  ChevronUp as ChevronUpData,
  Circle as CircleData,
  Clock as ClockData,
  CloudIcon as CloudIconData,
  Copy as CopyData,
  CornerDownLeft as CornerDownLeftData,
  DashedLineCircleIcon as DashedLineCircleIconData,
  Database as DatabaseData,
  DollarSign as DollarSignData,
  Download04Icon as Download04IconData,
  DragDropVertical as DragDropVerticalData,
  Eraser as EraserData,
  File01Icon as File01IconData,
  FileAddIcon as FileAddIconData,
  FileSearch as FileSearchData,
  FileText as FileTextData,
  Folder as FolderData,
  FolderPlus as FolderPlusData,
  GitBranch as GitBranchData,
  GitPullRequest as GitPullRequestData,
  Globe as GlobeData,
  Globe02Icon as Globe02IconData,
  Hash as HashData,
  HelpCircleIcon as HelpCircleIconData,
  History as HistoryData,
  Hourglass as HourglassData,
  House as HouseData,
  Image as ImageData,
  Inbox as InboxData,
  Key01Icon as Key01IconData,
  Layers as LayersData,
  LeftToRightListBulletIcon as LeftToRightListBulletIconData,
  Link01Icon as Link01IconData,
  Link2 as Link2Data,
  Loading03Icon as Loading03IconData,
  LockPasswordIcon as LockPasswordIconData,
  Mail as MailData,
  Maximize2 as Maximize2Data,
  MessageCircle as MessageCircleData,
  MessageSquare as MessageSquareData,
  Minimize2 as Minimize2Data,
  Minus as MinusData,
  Monitor as MonitorData,
  Moon as MoonData,
  Moon02Icon as Moon02IconData,
  MoreHorizontal as MoreHorizontalData,
  Notebook01Icon as Notebook01IconData,
  PaintBoardIcon as PaintBoardIconData,
  PanelLeft as PanelLeftData,
  PanelLeftClose as PanelLeftCloseData,
  PanelLeftOpen as PanelLeftOpenData,
  Pause as PauseData,
  PauseCircleIcon as PauseCircleIconData,
  Pencil as PencilData,
  PencilEdit02Icon as PencilEdit02IconData,
  Play as PlayData,
  Plug as PlugData,
  Plug02Icon as Plug02IconData,
  Plus as PlusData,
  Power as PowerData,
  RefreshCw as RefreshCwData,
  Reply as ReplyData,
  RotateCcw as RotateCcwData,
  RotateCw as RotateCwData,
  Search as SearchData,
  Settings as SettingsData,
  Shield01Icon as Shield01IconData,
  ShieldBanIcon as ShieldBanIconData,
  ShieldCheck as ShieldCheckData,
  SlidersHorizontal as SlidersHorizontalData,
  SmartPhone01Icon as SmartPhone01IconData,
  Sparkles as SparklesData,
  SquareLock02Icon as SquareLock02IconData,
  SquarePen as SquarePenData,
  StopIcon as StopIconData,
  Sun as SunData,
  TableIcon as TableIconData,
  Target as TargetData,
  Terminal as TerminalData,
  Text as TextData,
  TimeScheduleIcon as TimeScheduleIconData,
  Trash2 as Trash2Data,
  UserAdd01Icon as UserAdd01IconData,
  ViewIcon as ViewIconData,
  ViewOffSlashIcon as ViewOffSlashIconData,
  Wrench as WrenchData,
  X as XData,
  Zap as ZapData
} from "./iconData";
import { TICK_GLYPH } from "./tick";
import { IconContext } from "@/components/iconContext";
import { withCssVars } from "@/lib/dom/cssVars";
import { ICON } from "@/lib/theme/icons";

const GLYPH_BEARING: Readonly<Record<string, 4 | 6>> = {
  X: 4,
  Check: 4,
  ChevronDown: 4,
  ChevronRight: 4,
  ChevronLeft: 6
};

function scaledBearing(
  bearing: number | undefined,
  size: HugeiconsProps["size"]
): 4 | 6 | undefined {
  if (bearing === undefined) return undefined;
  const scaled = typeof size === "number" ? (bearing * size) / ICON.MD : bearing;
  if (scaled >= 5) return 6;
  if (scaled >= 3.5) return 4;
  return undefined;
}

export type ArdenIconProps = HugeiconsProps & {
  mirrored?: boolean;
  spin?: "ring" | "loader" | undefined;
};

export type ArdenIcon = FunctionComponent<ArdenIconProps>;

export function Icon({
  icon,
  bearing,
  color,
  size,
  strokeWidth,
  mirrored,
  style,
  spin,
  className,
  ...props
}: ArdenIconProps & { icon: IconSvgElement; bearing?: number | undefined }): React.JSX.Element {
  const defaults = use(IconContext);
  const resolvedColor = color ?? defaults.color;
  const resolvedSize = size ?? defaults.size;
  const resolvedStroke = strokeWidth ?? defaults.strokeWidth;
  const resolvedStyle = mirrored
    ? { ...style, transform: `${style?.transform ?? ""} scaleX(-1)`.trim() }
    : style;
  let glyphSize: string | undefined;
  if (resolvedSize !== undefined)
    glyphSize = typeof resolvedSize === "number" ? `${resolvedSize}px` : resolvedSize;
  const effectiveBearing = scaledBearing(bearing, resolvedSize);
  const glyph = (
    <HugeiconsIcon
      icon={icon}
      {...(resolvedColor === undefined ? {} : { color: resolvedColor })}
      {...(resolvedSize === undefined ? {} : { size: resolvedSize })}
      {...(resolvedStroke === undefined ? {} : { strokeWidth: resolvedStroke })}
      {...(spin === undefined && className !== undefined ? { className } : {})}
      {...props}
      data-arden-icon=""
      data-bearing={effectiveBearing}
      style={withCssVars({
        ...resolvedStyle,
        ...(glyphSize === undefined ? {} : { "--glyph-size": glyphSize }),
        ...(effectiveBearing === undefined ? {} : { "--bearing": `${effectiveBearing}px` })
      })}
    />
  );
  if (spin === undefined) return glyph;
  return (
    <span className={clsx("icon-spin", className)} data-spin={spin}>
      {glyph}
    </span>
  );
}

function defineIcon(icon: IconSvgElement, displayName: string): ArdenIcon {
  const bearing = GLYPH_BEARING[displayName];
  const Component = (props: ArdenIconProps) => <Icon icon={icon} bearing={bearing} {...props} />;
  Component.displayName = displayName;
  return Component;
}

export const AlertCircle = defineIcon(AlertCircleData, "AlertCircle");
export const AppWindow = defineIcon(AppWindowData, "AppWindow");
export const Activity01 = defineIcon(Activity01IconData, "Activity01");
export const AiBrain01 = defineIcon(AiBrain01IconData, "AiBrain01");
export const AiMagic = defineIcon(AiMagicIconData, "AiMagic");
export const Archive = defineIcon(ArchiveData, "Archive");
export const Archive01 = defineIcon(Archive01IconData, "Archive01");
export const ArrowDown02 = defineIcon(ArrowDown02IconData, "ArrowDown02");
export const ArrowLeft = defineIcon(ArrowLeftData, "ArrowLeft");
export const ArrowLeft02 = defineIcon(ArrowLeft02IconData, "ArrowLeft02");
export const ArrowRight = defineIcon(ArrowRightData, "ArrowRight");
export const ArrowRight02 = defineIcon(ArrowRight02IconData, "ArrowRight02");
export const ArrowTurnForward = defineIcon(ArrowTurnForwardIconData, "ArrowTurnForward");
export const ArrowUp = defineIcon(ArrowUpData, "ArrowUp");
export const ArrowUpDouble = defineIcon(ArrowUpDoubleData, "ArrowUpDouble");
export const ArrowUpRight = defineIcon(ArrowUpRightData, "ArrowUpRight");
export const Asterisk02 = defineIcon(Asterisk02IconData, "Asterisk02");
export const Bell = defineIcon(BellData, "Bell");
export const Bot = defineIcon(BotData, "Bot");
export const Box = defineIcon(BoxData, "Box");
export const Brain = defineIcon(BrainData, "Brain");
export const Brain01 = defineIcon(Brain01IconData, "Brain01");
export const BookOpen01 = defineIcon(BookOpen01IconData, "BookOpen01");
export const Briefcase = defineIcon(BriefcaseData, "Briefcase");
export const Calendar = defineIcon(CalendarData, "Calendar");
export const CalendarClock = defineIcon(CalendarClockData, "CalendarClock");
export const CalendarDays = defineIcon(CalendarDaysData, "CalendarDays");
export const CancelCircle = defineIcon(CancelCircleIconData, "CancelCircle");
export const Check = defineIcon(TICK_GLYPH, "Check");
export const CheckList = defineIcon(CheckListIconData, "CheckList");
export const CheckCircle2 = defineIcon(CheckmarkCircle02IconData, "CheckCircle2");
export const ChevronDown = defineIcon(ChevronDownData, "ChevronDown");
export const ChevronLeft = defineIcon(ChevronLeftData, "ChevronLeft");
export const ChevronRight = defineIcon(ChevronRightData, "ChevronRight");
export const ChevronUp = defineIcon(ChevronUpData, "ChevronUp");
export const Circle = defineIcon(CircleData, "Circle");
export const Clock = defineIcon(ClockData, "Clock");
export const Cloud = defineIcon(CloudIconData, "Cloud");
export const Copy = defineIcon(CopyData, "Copy");
export const CornerDownLeft = defineIcon(CornerDownLeftData, "CornerDownLeft");
export const DashedCircle = defineIcon(DashedLineCircleIconData, "DashedCircle");
export const Reply = defineIcon(ReplyData, "Reply");
export const Database = defineIcon(DatabaseData, "Database");
export const DollarSign = defineIcon(DollarSignData, "DollarSign");
export const Download = defineIcon(Download04IconData, "Download");
export const Edit3 = defineIcon(PencilEdit02IconData, "Edit3");
export const Eraser = defineIcon(EraserData, "Eraser");
export const FilePlus2 = defineIcon(FileAddIconData, "FilePlus2");
export const File01 = defineIcon(File01IconData, "File01");
export const FileSearch = defineIcon(FileSearchData, "FileSearch");
export const FileText = defineIcon(FileTextData, "FileText");
export const Folder = defineIcon(FolderData, "Folder");
export const FolderPlus = defineIcon(FolderPlusData, "FolderPlus");
export const GitBranch = defineIcon(GitBranchData, "GitBranch");
export const GitPullRequest = defineIcon(GitPullRequestData, "GitPullRequest");
export const Globe = defineIcon(GlobeData, "Globe");
export const Globe02 = defineIcon(Globe02IconData, "Globe02");
export const Hash = defineIcon(HashData, "Hash");
export const HelpCircle = defineIcon(HelpCircleIconData, "HelpCircle");
export const History = defineIcon(HistoryData, "History");
export const Hourglass = defineIcon(HourglassData, "Hourglass");
export const House = defineIcon(HouseData, "House");
export const Image = defineIcon(ImageData, "Image");
export const Inbox = defineIcon(InboxData, "Inbox");
export const Key01 = defineIcon(Key01IconData, "Key01");
export const Layers = defineIcon(LayersData, "Layers");
export const Link2 = defineIcon(Link2Data, "Link2");
export const Link01 = defineIcon(Link01IconData, "Link01");
export const LeftToRightListBullet = defineIcon(
  LeftToRightListBulletIconData,
  "LeftToRightListBullet"
);
export const Loader2 = defineIcon(Loading03IconData, "Loader2");
export const Mail = defineIcon(MailData, "Mail");
export const Maximize2 = defineIcon(Maximize2Data, "Maximize2");
export const MessageCircle = defineIcon(MessageCircleData, "MessageCircle");
export const MessageSquare = defineIcon(MessageSquareData, "MessageSquare");
export const Minimize2 = defineIcon(Minimize2Data, "Minimize2");
export const Minus = defineIcon(MinusData, "Minus");
export const Monitor = defineIcon(MonitorData, "Monitor");
export const Moon = defineIcon(MoonData, "Moon");
export const Moon02 = defineIcon(Moon02IconData, "Moon02");
export const Lock = defineIcon(SquareLock02IconData, "Lock");
export const LockPassword = defineIcon(LockPasswordIconData, "LockPassword");
export const MoreHorizontal = defineIcon(MoreHorizontalData, "MoreHorizontal");
export const DragDropVertical = defineIcon(DragDropVerticalData, "DragDropVertical");
export const Notebook01 = defineIcon(Notebook01IconData, "Notebook01");
export const PauseCircle = defineIcon(PauseCircleIconData, "PauseCircle");
export const Paperclip = defineIcon(AttachmentIconData, "Paperclip");
export const PaintBoard = defineIcon(PaintBoardIconData, "PaintBoard");
export const PanelLeft = defineIcon(PanelLeftData, "PanelLeft");
export const PanelLeftClose = defineIcon(PanelLeftCloseData, "PanelLeftClose");
export const PanelLeftOpen = defineIcon(PanelLeftOpenData, "PanelLeftOpen");
export const Pause = defineIcon(PauseData, "Pause");
export const Pencil = defineIcon(PencilData, "Pencil");
export const PencilEdit02 = defineIcon(PencilEdit02IconData, "PencilEdit02");
export const Play = defineIcon(PlayData, "Play");
export const Plug = defineIcon(PlugData, "Plug");
export const Plug02 = defineIcon(Plug02IconData, "Plug02");
export const Plus = defineIcon(PlusData, "Plus");
export const UserAdd01 = defineIcon(UserAdd01IconData, "UserAdd01");
export const Power = defineIcon(PowerData, "Power");
export const RefreshCw = defineIcon(RefreshCwData, "RefreshCw");
export const RotateCcw = defineIcon(RotateCcwData, "RotateCcw");
export const RotateCw = defineIcon(RotateCwData, "RotateCw");
export const Search = defineIcon(SearchData, "Search");
export const Shield = defineIcon(Shield01IconData, "Shield");
export const ShieldCheck = defineIcon(ShieldCheckData, "ShieldCheck");
export const ShieldOff = defineIcon(ShieldBanIconData, "ShieldOff");
export const Settings = defineIcon(SettingsData, "Settings");
export const SlidersHorizontal = defineIcon(SlidersHorizontalData, "SlidersHorizontal");
export const Smartphone = defineIcon(SmartPhone01IconData, "Smartphone");
export const Sparkles = defineIcon(SparklesData, "Sparkles");
export const Stop = defineIcon(StopIconData, "Stop");
export const Sun = defineIcon(SunData, "Sun");
export const TimeSchedule = defineIcon(TimeScheduleIconData, "TimeSchedule");
export const Table = defineIcon(TableIconData, "Table");
export const Target = defineIcon(TargetData, "Target");
export const Terminal = defineIcon(TerminalData, "Terminal");
export const Text = defineIcon(TextData, "Text");
export const Trash2 = defineIcon(Trash2Data, "Trash2");
export const View = defineIcon(ViewIconData, "View");
export const ViewOff = defineIcon(ViewOffSlashIconData, "ViewOff");
export const Wrench = defineIcon(WrenchData, "Wrench");
export const X = defineIcon(XData, "X");
export const Zap = defineIcon(ZapData, "Zap");

export const SquarePen = defineIcon(SquarePenData, "SquarePen");
