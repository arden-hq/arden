import { compactSpan, formatClock, relativeLabel, spanWords } from "@arden-hq/std/time";

const RELATIVE_PAST_NOW = "now";

export function formatRelativePast(value: string): string {
  const at = new Date(value).getTime();
  if (Number.isNaN(at)) return "";
  const delta = Date.now() - at;
  return delta < 60_000 ? RELATIVE_PAST_NOW : compactSpan(delta);
}

export function formatRelativeUntil(value: string): string {
  const at = new Date(value).getTime();
  if (Number.isNaN(at)) return "";
  return compactSpan(at - Date.now());
}

export function formatRelativeFromNow(value: string): string {
  return relativeLabel(value, Date.now());
}

export function formatRelativePastAgo(value: string): string {
  const past = formatRelativePast(value);
  return past === RELATIVE_PAST_NOW ? "just now" : `${past} ago`;
}

export function formatPastInWords(value: string): string {
  const at = new Date(value).getTime();
  if (Number.isNaN(at)) return "";
  const delta = Date.now() - at;
  if (delta < 60_000) return "just now";
  return `${spanWords(delta)} ago`;
}

const MESSAGE_MONTH = new Intl.DateTimeFormat(undefined, { month: "short" });

export function formatMessageTime(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const time = formatClock(d);
  if (sameDay) return time;
  const year = d.getFullYear() === now.getFullYear() ? "" : ` ${d.getFullYear()}`;
  return `${MESSAGE_MONTH.format(d)} ${d.getDate()}${year}, ${time}`;
}

export function settledClock(at: string | number): string {
  const time = formatMessageTime(typeof at === "number" ? at : Date.parse(at));
  return /^\d/.test(time) ? time.replace(/\s?[AP]M$/i, "") : time;
}
