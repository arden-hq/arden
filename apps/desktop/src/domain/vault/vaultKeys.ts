import { listWords, quoted } from "@arden-hq/std/count";
import { fitsCard, keyName, onThisMachine, readAddresses } from "@arden-hq/std/vault-key";

/**
 * The pure parts of the Vault's keys, for the Settings dialogs and the chat cards: what they
 * accept and the save request each sends. The rules themselves (a name, an address) live in `@arden-hq/std/vault-key`, which the
 * main process checks again; a saved key's value never comes back to the renderer.
 */

/** What the "Send only to" field says when an entry is not an address. */
const addressRefused = (entry: string): string =>
  `${quoted(entry)} is not an address. Use a host such as api.todoist.com, or localhost:11434.`;

const TOO_MANY_ADDRESSES = "A key can go to at most 16 addresses.";

/** The Name field's error when another key already has that name. */
export const nameTaken = (name: string): string =>
  `A key named ${quoted(name)} is already saved. Open it to change it.`;

/** A key's addresses as its row and its field show them. */
export const addressesShown = (addresses: readonly string[]): string => addresses.join(", ");

interface NewKeyRequest {
  readonly name: string;
  readonly value: string;
  readonly addresses: string[];
  readonly onlyNew: true;
}

type EditKeyRequest =
  | { readonly name: string; readonly addresses: string[] }
  | { readonly name: string; readonly addresses: string[]; readonly value: string };

export interface AddKeyForm {
  readonly name: string;
  readonly key: string;
  readonly addresses: string;
}

type AddressIssue =
  | { readonly kind: "address_refused"; readonly entry: string }
  | {
      readonly kind: "too_many";
    };

export type AddKeyRead =
  | { readonly kind: "incomplete" }
  | AddressIssue
  | { readonly kind: "ready"; readonly request: NewKeyRequest };

/** Ready once Name, Key and Send only to are filled and every address reads. */
export function readAddKeyForm(form: AddKeyForm): AddKeyRead {
  const name = keyName(form.name);
  const addresses = readAddresses(form.addresses);
  if (addresses.kind === "refused") return { kind: "address_refused", entry: addresses.entry };
  if (addresses.kind === "too_many") return { kind: "too_many" };
  if (name === undefined || form.key.trim().length === 0 || addresses.kind === "empty")
    return { kind: "incomplete" };
  return {
    kind: "ready",
    request: { name, value: form.key.trim(), addresses: addresses.addresses, onlyNew: true }
  };
}

export type EditKeyRead =
  | { readonly kind: "unchanged" }
  | { readonly kind: "incomplete" }
  | AddressIssue
  | { readonly kind: "ready"; readonly request: EditKeyRequest };

/** The edit dialog's save: the addresses always, the key only when a new one was typed. */
export function readEditKeyForm(
  saved: SavedVaultKey,
  form: { readonly key: string; readonly addresses: string }
): EditKeyRead {
  const addresses = readAddresses(form.addresses);
  if (addresses.kind === "refused") return { kind: "address_refused", entry: addresses.entry };
  if (addresses.kind === "too_many") return { kind: "too_many" };
  if (addresses.kind === "empty") return { kind: "incomplete" };
  const key = form.key.trim();
  const sameAddresses = addressesShown(addresses.addresses) === addressesShown(saved.addresses);
  if (key.length === 0 && sameAddresses) return { kind: "unchanged" };
  const base = { name: saved.name, addresses: addresses.addresses };
  return { kind: "ready", request: key.length === 0 ? base : { ...base, value: key } };
}

/** The "Send only to" field's error for a read, or none. */
export function addressError(
  read: AddKeyRead | EditKeyRead | AskAddressesRead
): string | undefined {
  if (read.kind === "address_refused") return addressRefused(read.entry);
  if (read.kind === "too_many") return TOO_MANY_ADDRESSES;
  if (read.kind === "over_card") return OVER_CARD;
  return undefined;
}

/** The ask card's error when the name it saves under is taken (another key has its variable). */
export const keyExists = (name: string): string => `A key named ${name} already exists.`;

/**
 * The line a card adds when an address is on this Mac, or undefined: a key sent there reaches
 * whichever program listens on it.
 */
export function localAddressLine(addresses: readonly string[]): string | undefined {
  const local = addresses.filter(onThisMachine);
  return local.length === 0
    ? undefined
    : `Any program on this Mac that listens on ${listWords(local)} can receive it.`;
}

export type AskAddressesRead =
  | { readonly kind: "ok"; readonly addresses: string[] }
  | { readonly kind: "incomplete" }
  | { readonly kind: "over_card" }
  | AddressIssue;

const OVER_CARD = "A key from a chat card goes to at most 3 addresses of up to 80 characters.";

/** The ask card's "Send only to" field: what the owner left in it is all that is saved. */
export function readAskAddresses(text: string): AskAddressesRead {
  const read = readAddresses(text);
  switch (read.kind) {
    case "ok":
      return fitsCard(read.addresses)
        ? { kind: "ok", addresses: read.addresses }
        : { kind: "over_card" };
    case "empty":
      return { kind: "incomplete" };
    case "refused":
      return { kind: "address_refused", entry: read.entry };
    case "too_many":
      return { kind: "too_many" };
  }
}
