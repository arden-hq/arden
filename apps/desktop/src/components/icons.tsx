import { type FunctionComponent, use } from "react";
import clsx from "clsx";
import { HugeiconsIcon, type HugeiconsProps, type IconSvgElement } from "@hugeicons/react";
import * as Hugeicons from "./iconData";
import { TICK_GLYPH } from "./tick";
import { IconContext } from "@/components/iconContext";
import { withCssVars } from "@/lib/dom/cssVars";

const GLYPH_BEARING: Readonly<Record<string, 4 | 6>> = {
  X: 4,
  Check: 4,
  ChevronDown: 4,
  ChevronRight: 4,
  ChevronLeft: 6
};

export type ArdenIconProps = HugeiconsProps & {
  mirrored?: boolean;
  /** The glyph turns: "ring" is a working mark's slow turn, "loader" a
   *  spinner's. The turn is drawn on an HTML box the glyph's size, never on
   *  the <svg>: Chromium cannot run an <svg>'s transform animation on the
   *  compositor, so a turning <svg> re-layerized the whole page every frame —
   *  one working Space's ring took more than half the main thread (2026-09-28).
   *  The class name goes on that box. */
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
}: ArdenIconProps & { icon: IconSvgElement; bearing?: number | undefined }) {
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
  const glyph = (
    <HugeiconsIcon
      icon={icon}
      {...(resolvedColor === undefined ? {} : { color: resolvedColor })}
      {...(resolvedSize === undefined ? {} : { size: resolvedSize })}
      {...(resolvedStroke === undefined ? {} : { strokeWidth: resolvedStroke })}
      {...(spin === undefined && className !== undefined ? { className } : {})}
      {...props}
      data-arden-icon=""
      data-bearing={bearing}
      style={withCssVars({
        ...resolvedStyle,
        ...(glyphSize === undefined ? {} : { "--glyph-size": glyphSize }),
        ...(bearing === undefined ? {} : { "--bearing": `${bearing}px` })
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

export const AlertCircle = defineIcon(Hugeicons.AlertCircle, "AlertCircle");
export const AppWindow = defineIcon(Hugeicons.AppWindow, "AppWindow");
export const Activity01 = defineIcon(Hugeicons.Activity01Icon, "Activity01");
export const AiBrain01 = defineIcon(Hugeicons.AiBrain01Icon, "AiBrain01");
export const AiMagic = defineIcon(Hugeicons.AiMagicIcon, "AiMagic");
export const Archive = defineIcon(Hugeicons.Archive, "Archive");
export const Archive01 = defineIcon(Hugeicons.Archive01Icon, "Archive01");
export const ArchiveRestore = defineIcon(Hugeicons.ArchiveRestore, "ArchiveRestore");
export const ArrowDown02 = defineIcon(Hugeicons.ArrowDown02Icon, "ArrowDown02");
export const ArrowLeft = defineIcon(Hugeicons.ArrowLeft, "ArrowLeft");
export const ArrowLeft02 = defineIcon(Hugeicons.ArrowLeft02Icon, "ArrowLeft02");
export const ArrowRight = defineIcon(Hugeicons.ArrowRight, "ArrowRight");
export const ArrowRight02 = defineIcon(Hugeicons.ArrowRight02Icon, "ArrowRight02");
export const ArrowTurnForward = defineIcon(Hugeicons.ArrowTurnForwardIcon, "ArrowTurnForward");
export const ArrowUp = defineIcon(Hugeicons.ArrowUp, "ArrowUp");
export const ArrowUpDouble = defineIcon(Hugeicons.ArrowUpDouble, "ArrowUpDouble");
export const ArrowUpRight = defineIcon(Hugeicons.ArrowUpRight, "ArrowUpRight");
export const Asterisk02 = defineIcon(Hugeicons.Asterisk02Icon, "Asterisk02");
export const Bell = defineIcon(Hugeicons.Bell, "Bell");
export const Bot = defineIcon(Hugeicons.Bot, "Bot");
export const Box = defineIcon(Hugeicons.Box, "Box");
export const Brain = defineIcon(Hugeicons.Brain, "Brain");
export const Brain01 = defineIcon(Hugeicons.Brain01Icon, "Brain01");
export const BookOpen01 = defineIcon(Hugeicons.BookOpen01Icon, "BookOpen01");
export const Briefcase = defineIcon(Hugeicons.Briefcase, "Briefcase");
export const Calendar = defineIcon(Hugeicons.Calendar, "Calendar");
export const CalendarClock = defineIcon(Hugeicons.CalendarClock, "CalendarClock");
export const CalendarDays = defineIcon(Hugeicons.CalendarDays, "CalendarDays");
export const CancelCircle = defineIcon(Hugeicons.CancelCircleIcon, "CancelCircle");
export const Check = defineIcon(TICK_GLYPH, "Check");
export const CheckList = defineIcon(Hugeicons.CheckListIcon, "CheckList");
export const CheckCircle2 = defineIcon(Hugeicons.CheckmarkCircle02Icon, "CheckCircle2");
export const ChevronDown = defineIcon(Hugeicons.ChevronDown, "ChevronDown");
export const ChevronLeft = defineIcon(Hugeicons.ChevronLeft, "ChevronLeft");
export const ChevronRight = defineIcon(Hugeicons.ChevronRight, "ChevronRight");
export const ChevronUp = defineIcon(Hugeicons.ChevronUp, "ChevronUp");
export const Circle = defineIcon(Hugeicons.Circle, "Circle");
export const Clock = defineIcon(Hugeicons.Clock, "Clock");
export const Cloud = defineIcon(Hugeicons.CloudIcon, "Cloud");
export const Copy = defineIcon(Hugeicons.Copy, "Copy");
export const CornerDownLeft = defineIcon(Hugeicons.CornerDownLeft, "CornerDownLeft");
export const DashedCircle = defineIcon(Hugeicons.DashedLineCircleIcon, "DashedCircle");
export const Reply = defineIcon(Hugeicons.Reply, "Reply");
export const Database = defineIcon(Hugeicons.Database, "Database");
export const DollarSign = defineIcon(Hugeicons.DollarSign, "DollarSign");
export const Download = defineIcon(Hugeicons.Download04Icon, "Download");
export const Edit3 = defineIcon(Hugeicons.PencilEdit02Icon, "Edit3");
export const Eraser = defineIcon(Hugeicons.Eraser, "Eraser");
export const FilePlus2 = defineIcon(Hugeicons.FileAddIcon, "FilePlus2");
export const File01 = defineIcon(Hugeicons.File01Icon, "File01");
export const FileSearch = defineIcon(Hugeicons.FileSearch, "FileSearch");
export const FileText = defineIcon(Hugeicons.FileText, "FileText");
export const Flag = defineIcon(Hugeicons.Flag01Icon, "Flag");
export const Folder = defineIcon(Hugeicons.Folder, "Folder");
export const FolderPlus = defineIcon(Hugeicons.FolderPlus, "FolderPlus");
export const GitBranch = defineIcon(Hugeicons.GitBranch, "GitBranch");
export const GitPullRequest = defineIcon(Hugeicons.GitPullRequest, "GitPullRequest");
export const FingerPrint = defineIcon(Hugeicons.FingerPrintIcon, "FingerPrint");
export const Globe = defineIcon(Hugeicons.Globe, "Globe");
export const Globe02 = defineIcon(Hugeicons.Globe02Icon, "Globe02");
export const Hash = defineIcon(Hugeicons.Hash, "Hash");
export const HelpCircle = defineIcon(Hugeicons.HelpCircleIcon, "HelpCircle");
export const History = defineIcon(Hugeicons.History, "History");
export const Hourglass = defineIcon(Hugeicons.Hourglass, "Hourglass");
export const House = defineIcon(Hugeicons.House, "House");
export const Image = defineIcon(Hugeicons.Image, "Image");
export const Inbox = defineIcon(Hugeicons.Inbox, "Inbox");
export const Key01 = defineIcon(Hugeicons.Key01Icon, "Key01");
export const Layers = defineIcon(Hugeicons.Layers, "Layers");
export const Link2 = defineIcon(Hugeicons.Link2, "Link2");
export const Link01 = defineIcon(Hugeicons.Link01Icon, "Link01");
export const LeftToRightListBullet = defineIcon(
  Hugeicons.LeftToRightListBulletIcon,
  "LeftToRightListBullet"
);
export const Loader2 = defineIcon(Hugeicons.Loading03Icon, "Loader2");
export const Mail = defineIcon(Hugeicons.Mail, "Mail");
export const Maximize2 = defineIcon(Hugeicons.Maximize2, "Maximize2");
export const MessageCircle = defineIcon(Hugeicons.MessageCircle, "MessageCircle");
export const MessageSquare = defineIcon(Hugeicons.MessageSquare, "MessageSquare");
export const Minimize2 = defineIcon(Hugeicons.Minimize2, "Minimize2");
export const Minus = defineIcon(Hugeicons.Minus, "Minus");
export const Monitor = defineIcon(Hugeicons.Monitor, "Monitor");
export const Moon = defineIcon(Hugeicons.Moon, "Moon");
export const Moon02 = defineIcon(Hugeicons.Moon02Icon, "Moon02");
export const Lock = defineIcon(Hugeicons.SquareLock02Icon, "Lock");
export const LockPassword = defineIcon(Hugeicons.LockPasswordIcon, "LockPassword");
export const MoreHorizontal = defineIcon(Hugeicons.MoreHorizontal, "MoreHorizontal");
export const DragDropVertical = defineIcon(Hugeicons.DragDropVertical, "DragDropVertical");
export const Notebook01 = defineIcon(Hugeicons.Notebook01Icon, "Notebook01");
export const PauseCircle = defineIcon(Hugeicons.PauseCircleIcon, "PauseCircle");
export const Paperclip = defineIcon(Hugeicons.AttachmentIcon, "Paperclip");
export const PaintBoard = defineIcon(Hugeicons.PaintBoardIcon, "PaintBoard");
export const PanelLeft = defineIcon(Hugeicons.PanelLeft, "PanelLeft");
export const PanelLeftClose = defineIcon(Hugeicons.PanelLeftClose, "PanelLeftClose");
export const PanelLeftOpen = defineIcon(Hugeicons.PanelLeftOpen, "PanelLeftOpen");
export const Pause = defineIcon(Hugeicons.Pause, "Pause");
export const Pencil = defineIcon(Hugeicons.Pencil, "Pencil");
export const PencilEdit02 = defineIcon(Hugeicons.PencilEdit02Icon, "PencilEdit02");
export const Play = defineIcon(Hugeicons.Play, "Play");
export const Plug = defineIcon(Hugeicons.Plug, "Plug");
export const Plug02 = defineIcon(Hugeicons.Plug02Icon, "Plug02");
export const Plus = defineIcon(Hugeicons.Plus, "Plus");
export const UserAdd01 = defineIcon(Hugeicons.UserAdd01Icon, "UserAdd01");
export const Power = defineIcon(Hugeicons.Power, "Power");
export const RefreshCw = defineIcon(Hugeicons.RefreshCw, "RefreshCw");
export const RotateCcw = defineIcon(Hugeicons.RotateCcw, "RotateCcw");
export const RotateCw = defineIcon(Hugeicons.RotateCw, "RotateCw");
export const Search = defineIcon(Hugeicons.Search, "Search");
export const Shield = defineIcon(Hugeicons.Shield01Icon, "Shield");
export const ShieldCheck = defineIcon(Hugeicons.ShieldCheck, "ShieldCheck");
export const ShieldOff = defineIcon(Hugeicons.ShieldBanIcon, "ShieldOff");
export const Settings = defineIcon(Hugeicons.Settings, "Settings");
export const SlidersHorizontal = defineIcon(Hugeicons.SlidersHorizontal, "SlidersHorizontal");
export const Smartphone = defineIcon(Hugeicons.SmartPhone01Icon, "Smartphone");
export const Sparkles = defineIcon(Hugeicons.Sparkles, "Sparkles");
export const Stop = defineIcon(Hugeicons.StopIcon, "Stop");
export const Sun = defineIcon(Hugeicons.Sun, "Sun");
export const TimeSchedule = defineIcon(Hugeicons.TimeScheduleIcon, "TimeSchedule");
export const Table = defineIcon(Hugeicons.TableIcon, "Table");
export const Target = defineIcon(Hugeicons.Target, "Target");
export const Terminal = defineIcon(Hugeicons.Terminal, "Terminal");
export const Text = defineIcon(Hugeicons.Text, "Text");
export const Trash2 = defineIcon(Hugeicons.Trash2, "Trash2");
export const View = defineIcon(Hugeicons.ViewIcon, "View");
export const ViewOff = defineIcon(Hugeicons.ViewOffSlashIcon, "ViewOff");
export const Wrench = defineIcon(Hugeicons.Wrench, "Wrench");
export const X = defineIcon(Hugeicons.X, "X");
export const Zap = defineIcon(Hugeicons.Zap, "Zap");

export const SquarePen = defineIcon(Hugeicons.SquarePen, "SquarePen");
