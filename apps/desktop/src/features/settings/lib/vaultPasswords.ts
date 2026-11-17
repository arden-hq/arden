import { quoted } from "@arden-hq/std/count";
import { serverUrlIssue } from "@arden-hq/std/url";

/**
 * The pure parts of Settings → Vault → Passwords: what the Site field accepts, and the save
 * request each dialog sends. A saved password's value never comes back to the renderer, so the
 * edit dialog sends a value only when a new one was typed.
 */

/** The name a password added from the Vault page is saved under; the agent's sign-in tool asks
 *  for "password" by default, so it finds it. */
export const PASSWORD_NAME = "password";

export const SITE_REFUSED = "Use an https address, such as github.com.";

export const SAVE_FAILED = "Arden could not save it. Try again.";

/** The Site field's error when that site already has a saved password: adding never replaces. */
export const alreadySaved = (origin: string): string =>
  `${siteLabel(origin)} already has a saved password. Open it to change it.`;

/**
 * The secret's own name when the row, the dialog and the delete confirm must show it: a site
 * can hold several secrets (the agent may save "otp" next to "password"), and only the usual
 * "password" goes without saying.
 */
export const secretNameShown = (secret: SavedSiteSecret): string | undefined =>
  secret.name === PASSWORD_NAME ? undefined : secret.name;

/** The delete confirm's question, without its "?": the site, or the named secret on it. */
export const deleteLabel = (secret: SavedSiteSecret): string => {
  const name = secretNameShown(secret);
  const site = siteLabel(secret.origin);
  return name === undefined ? `Delete ${quoted(site)}` : `Delete ${quoted(name)} on ${site}`;
};

/**
 * The origin a password is saved for, from what was typed in the Site field: a host
 * ("github.com") or an https address ("https://github.com/login"). Anything else, an http
 * address included, gives undefined.
 */
export function siteOriginOf(typed: string): string | undefined {
  const text = typed.trim();
  if (text.length === 0 || /\s/.test(text)) return undefined;
  // "host:8443" is a host and port; "name:" followed by anything else is a scheme.
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text);
  const address = hasScheme ? text : `https://${text}`;
  // A pasted page address may carry a #fragment; the origin drops it.
  const issue = serverUrlIssue(address, { http: "never" });
  if (issue !== undefined && issue !== "fragment") return undefined;
  const url = new URL(address);
  // "github.com." names the same site as "github.com"; the stored origin has no trailing dot.
  if (url.hostname.endsWith(".")) url.hostname = url.hostname.replace(/\.+$/, "");
  return url.hostname.length === 0 ? undefined : url.origin;
}

/** The site as a row and a dialog title show it: the host. */
export const siteLabel = (origin: string): string =>
  URL.canParse(origin) ? new URL(origin).host : origin;

export interface SaveRequest {
  readonly origin: string;
  readonly name: string;
  readonly userName: string;
  readonly value?: string;
  /** Added by hand: never replaces a saved secret (the main process answers "exists"). */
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

/** Ready once Site and Password are filled and the site is https; User name may stay empty. */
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

/** The edit dialog's save: the user name always, the password only when a new one was typed. */
export function editRequest(
  saved: SavedSiteSecret,
  form: { readonly userName: string; readonly password: string }
): SaveRequest {
  const base = { origin: saved.origin, name: saved.name, userName: form.userName.trim() };
  return form.password.length === 0 ? base : { ...base, value: form.password };
}

/** True when the edit dialog has something to save. */
export function editChanged(
  saved: SavedSiteSecret,
  form: { readonly userName: string; readonly password: string }
): boolean {
  return form.password.length > 0 || form.userName.trim() !== (saved.userName ?? "");
}

export const passwordKey = (secret: SavedSiteSecret): string => `${secret.origin} ${secret.name}`;
