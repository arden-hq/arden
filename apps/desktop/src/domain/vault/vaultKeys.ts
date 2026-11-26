import { listWords, quoted } from "@arden-hq/std/count";
import { fitsCard, keyName, onThisMachine, readAddresses } from "@arden-hq/std/vault-key";
import { ADDRESSES_READ_KIND } from "@/lib/protocolValues/std-vault-key";

const addressRefused = (entry: string): string =>
  `${quoted(entry)} is not an address. Use a host such as api.todoist.com, or localhost:11434.`;

const TOO_MANY_ADDRESSES = "A key can go to at most 16 addresses.";

export const nameTaken = (name: string): string =>
  `A key named ${quoted(name)} is already saved. Open it to change it.`;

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

export const KEY_READ_KIND = {
  ready: "ready",
  ok: "ok",
  tooMany: "too_many",
  addressRefused: "address_refused",
  incomplete: "incomplete",
  unchanged: "unchanged",
  overCard: "over_card"
} as const;

type AddressIssue =
  | { readonly kind: typeof KEY_READ_KIND.addressRefused; readonly entry: string }
  | {
      readonly kind: typeof KEY_READ_KIND.tooMany;
    };

export type AddKeyRead =
  | { readonly kind: typeof KEY_READ_KIND.incomplete }
  | AddressIssue
  | { readonly kind: typeof KEY_READ_KIND.ready; readonly request: NewKeyRequest };

export function readAddKeyForm(form: AddKeyForm): AddKeyRead {
  const name = keyName(form.name);
  const addresses = readAddresses(form.addresses);
  if (addresses.kind === ADDRESSES_READ_KIND.refused)
    return { kind: KEY_READ_KIND.addressRefused, entry: addresses.entry };
  if (addresses.kind === ADDRESSES_READ_KIND.tooMany) return { kind: KEY_READ_KIND.tooMany };
  if (
    name === undefined ||
    form.key.trim().length === 0 ||
    addresses.kind === ADDRESSES_READ_KIND.empty
  )
    return { kind: KEY_READ_KIND.incomplete };
  return {
    kind: KEY_READ_KIND.ready,
    request: { name, value: form.key.trim(), addresses: addresses.addresses, onlyNew: true }
  };
}

export type EditKeyRead =
  | { readonly kind: typeof KEY_READ_KIND.unchanged }
  | { readonly kind: typeof KEY_READ_KIND.incomplete }
  | AddressIssue
  | { readonly kind: typeof KEY_READ_KIND.ready; readonly request: EditKeyRequest };

export function readEditKeyForm(
  saved: SavedVaultKey,
  form: { readonly key: string; readonly addresses: string }
): EditKeyRead {
  const addresses = readAddresses(form.addresses);
  if (addresses.kind === ADDRESSES_READ_KIND.refused)
    return { kind: KEY_READ_KIND.addressRefused, entry: addresses.entry };
  if (addresses.kind === ADDRESSES_READ_KIND.tooMany) return { kind: KEY_READ_KIND.tooMany };
  if (addresses.kind === ADDRESSES_READ_KIND.empty) return { kind: KEY_READ_KIND.incomplete };
  const key = form.key.trim();
  const sameAddresses = addressesShown(addresses.addresses) === addressesShown(saved.addresses);
  if (key.length === 0 && sameAddresses) return { kind: KEY_READ_KIND.unchanged };
  const base = { name: saved.name, addresses: addresses.addresses };
  return { kind: KEY_READ_KIND.ready, request: key.length === 0 ? base : { ...base, value: key } };
}

export function addressError(
  read: AddKeyRead | EditKeyRead | AskAddressesRead
): string | undefined {
  if (read.kind === KEY_READ_KIND.addressRefused) return addressRefused(read.entry);
  if (read.kind === KEY_READ_KIND.tooMany) return TOO_MANY_ADDRESSES;
  if (read.kind === KEY_READ_KIND.overCard) return OVER_CARD;
  return undefined;
}

export const keyExists = (name: string): string => `A key named ${name} already exists.`;

export function localAddressLine(addresses: readonly string[]): string | undefined {
  const local = addresses.filter(onThisMachine);
  return local.length === 0
    ? undefined
    : `Any program on this Mac that listens on ${listWords(local)} can receive it.`;
}

export type AskAddressesRead =
  | { readonly kind: typeof KEY_READ_KIND.ok; readonly addresses: string[] }
  | { readonly kind: typeof KEY_READ_KIND.incomplete }
  | { readonly kind: typeof KEY_READ_KIND.overCard }
  | AddressIssue;

const OVER_CARD = "A key from a chat card goes to at most 3 addresses of up to 80 characters.";

export function readAskAddresses(text: string): AskAddressesRead {
  const read = readAddresses(text);
  switch (read.kind) {
    case ADDRESSES_READ_KIND.ok:
      return fitsCard(read.addresses)
        ? { kind: KEY_READ_KIND.ok, addresses: read.addresses }
        : { kind: KEY_READ_KIND.overCard };
    case ADDRESSES_READ_KIND.empty:
      return { kind: KEY_READ_KIND.incomplete };
    case ADDRESSES_READ_KIND.refused:
      return { kind: KEY_READ_KIND.addressRefused, entry: read.entry };
    case ADDRESSES_READ_KIND.tooMany:
      return { kind: KEY_READ_KIND.tooMany };
  }
}
