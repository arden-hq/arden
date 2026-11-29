export const CHATGPT_ISSUER: string;
export const CHATGPT_CALLBACK_PORT: number;
export const CHATGPT_LOGIN_FILE: string;

export interface ChatGptTokens {
  readonly access: string;
  readonly refresh: string;
  readonly expires: number;
  readonly accountId: string | undefined;
}

export interface ChatGptCredential {
  readonly accessToken: string;
  readonly accountId: string | undefined;
}

export interface ChatGptLoginStore {
  readonly read: () => Promise<ChatGptTokens | undefined>;
  readonly write: (tokens: ChatGptTokens) => Promise<void>;
  readonly remove: () => Promise<void>;
}

export type ChatGptLoginFailure =
  | "callback_port"
  | "denied"
  | "token_exchange"
  | "refresh_rejected"
  | "timeout"
  | "cancelled"
  | "unreadable_store";

export declare class ChatGptLoginError extends Error {
  override readonly name: "ChatGptLoginError";
  readonly reason: ChatGptLoginFailure;
  constructor(reason: ChatGptLoginFailure);
}

export interface ChatGptEndpoint {
  readonly issuer?: string;
  readonly fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  readonly now?: () => number;
}

export interface PendingChatGptLogin {
  readonly url: string;
  readonly tokens: Promise<ChatGptTokens>;
  readonly cancel: () => void;
}

export declare function startChatGptLogin(
  options?: ChatGptEndpoint & {
    readonly port?: number;
    readonly timeoutMs?: number;
  }
): Promise<PendingChatGptLogin>;

export declare function chatGptCredentials(
  options: ChatGptEndpoint & { readonly store: ChatGptLoginStore }
): {
  readonly get: (request?: {
    readonly forceRefresh?: boolean;
  }) => Promise<ChatGptCredential | undefined>;
};
