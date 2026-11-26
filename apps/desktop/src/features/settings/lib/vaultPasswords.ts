import type { ValueTable } from "@/lib/valueTable";
import { quoted } from "@arden-hq/std/count";
import { serverUrlIssue } from "@arden-hq/std/url";
import { SERVER_URL_ISSUE } from "@/lib/protocolValues/std-url";

export const PASSWORD_NAME = "password";

export const SITE_REFUSED = "Use an https address, such as github.com.";

export const alreadySaved = (origin: string): string =>
  `${siteLabel(origin)} already has a saved password. Open it to change it.`;

export const secretNameShown = (secret: SavedSiteSecret): string | undefined =>
  secret.name === PASSWORD_NAME ? undefined : secret.name;

export const deleteLabel = (secret: SavedSiteSecret): string => {
  const name = secretNameShown(secret);
  const site = siteLabel(secret.origin);
  return name === undefined ? `Delete ${quoted(site)}` : `Delete ${quoted(name)} on ${site}`;
};

const SCHEME_NOT_PORT = /^[a-z][a-z0-9+.-]*:(?!\d)/i;
const TRAILING_ROOT_DOTS = /\.+$/;

export function siteOriginOf(typed: string): string | undefined {
  const text = typed.trim();
  if (text.length === 0 || /\s/.test(text)) return undefined;
  const hasScheme = SCHEME_NOT_PORT.test(text);
  const address = hasScheme ? text : `https://${text}`;
  const issue = serverUrlIssue(address, { http: "never" });
  const onlyPageFragment = issue === SERVER_URL_ISSUE.fragment;
  if (issue !== undefined && !onlyPageFragment) return undefined;
  const url = new URL(address);
  if (url.hostname.endsWith(".")) url.hostname = url.hostname.replace(TRAILING_ROOT_DOTS, "");
  return url.hostname.length === 0 ? undefined : url.origin;
}

export const siteLabel = (origin: string): string =>
  URL.canParse(origin) ? new URL(origin).host : origin;

export interface SaveRequest {
  readonly origin: string;
  readonly name: string;
  readonly userName: string;
  readonly value?: string;
  readonly onlyNew?: true;
}

export interface AddForm {
  readonly site: string;
  readonly userName: string;
  readonly password: string;
}

export type AddRead =
  | { readonly kind: "incomplete" }
  | { readonly kind: "site_refused" }
  | { readonly kind: "ready"; readonly request: SaveRequest };

export const ADD_READ_KIND: ValueTable<AddRead["kind"]> = {
  ready: "ready",
  incomplete: "incomplete",
  siteRefused: "site_refused"
};

export function readAddForm(form: AddForm): AddRead {
  if (form.site.trim().length === 0 || form.password.length === 0) {
    return form.site.trim().length > 0 && siteOriginOf(form.site) === undefined
      ? { kind: "site_refused" }
      : { kind: "incomplete" };
  }
  const origin = siteOriginOf(form.site);
  if (origin === undefined) return { kind: "site_refused" };
  return {
    kind: "ready",
    request: {
      origin,
      name: PASSWORD_NAME,
      userName: form.userName.trim(),
      value: form.password,
      onlyNew: true
    }
  };
}

export function editRequest(
  saved: SavedSiteSecret,
  form: { readonly userName: string; readonly password: string }
): SaveRequest {
  const base = { origin: saved.origin, name: saved.name, userName: form.userName.trim() };
  return form.password.length === 0 ? base : { ...base, value: form.password };
}

export function editChanged(
  saved: SavedSiteSecret,
  form: { readonly userName: string; readonly password: string }
): boolean {
  return form.password.length > 0 || form.userName.trim() !== (saved.userName ?? "");
}

export const passwordKey = (secret: SavedSiteSecret): string => `${secret.origin} ${secret.name}`;
