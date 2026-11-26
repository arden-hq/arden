/// <reference types="vite/client" />

declare module "*.css";
declare module "@fontsource-variable/geist-mono";

interface Window {
  ardenPerformance?: {
    markdown?: () => import("@/lib/markdown/markdownPerformance").MarkdownPerformanceSummary;
    resetMarkdown?: () => void;
    mainThread?: () => import("@/lib/dom/mainThreadPerformance").MainThreadSummary;
    longFrames?: () => readonly unknown[];
    resetMainThread?: () => void;
    chatOpens?: () => readonly import("@/lib/dom/chatOpenPerformance").ChatOpenTrace[];
    resetChatOpens?: () => void;
  };
  /** The preload bridge, built from electron/ipc-contract.cjs; the payload
   *  types are the renderer's, in `ArdenDesktopSignatures`. A .d.ts is not
   *  checked (skipLibCheck), so lib/desktop/bridge.ts checks the pair. */
  ardenDesktop: import("../electron/ipc-contract-types.cjs").ArdenDesktopBridge<ArdenDesktopSignatures>;
  __ardenStore?: typeof import("@/stores/index").useStore;
}

interface ArdenDesktopSignatures {
  feedback: import("@/features/feedback/model").FeedbackBridge;
  developer: {
    state: () => Promise<import("@/features/inspect/lib/developer").DeveloperState>;
    command: (
      command: import("@/features/inspect/lib/developer").DeveloperCommand
    ) => Promise<import("@/features/inspect/lib/developer").DeveloperState>;
    onState: (
      callback: (state: import("@/features/inspect/lib/developer").DeveloperState) => void
    ) => () => void;
    onTogglePanel: (callback: () => void) => () => void;
  };
  app: {
    reload: () => Promise<void>;
    quit: () => Promise<void>;
    openAtLogin: () => Promise<boolean>;
    setOpenAtLogin: (open: boolean) => Promise<boolean>;
  };
  permissions: import("@/lib/desktop/systemPermissions").SystemPermissionsBridge;
  service: {
    state: () => Promise<import("@/lib/desktop/serviceLifecycle").ServiceLifecycleState>;
    onState: (
      listener: (state: import("@/lib/desktop/serviceLifecycle").ServiceLifecycleState) => void
    ) => () => void;
    onProviderChange: (listener: () => void) => () => void;
    restart: () => Promise<boolean>;
    ready: () => Promise<boolean>;
    access: () => Promise<import("@/api/daemonAccess").DaemonAccess>;
    about: () => Promise<{ version: string; system: string }>;
    download: () => Promise<void>;
    onReportProblem: (listener: () => void) => () => void;
  };
  mcp: {
    clientState: (
      preset: "slack" | "github"
    ) => Promise<{ source: "missing" | "arden" | "custom" }>;
    importClient: (
      preset: "slack" | "github"
    ) => Promise<import("@/features/settings/lib/mcpSetup").McpClientImportReceipt>;
  };
  google: {
    importClient: () => Promise<
      import("@/features/settings/lib/googleSetup").GoogleClientImportReceipt
    >;
  };
  update: {
    status: () => Promise<UpdateStatus>;
    act: (from: "row" | "notice") => Promise<void>;
    setAutomatic: (automatic: boolean) => Promise<void>;
    releaseHistory: () => Promise<readonly import("@/lib/desktop/whatsNew").ReleaseNotes[]>;
    onStatus: (callback: (status: UpdateStatus) => void) => () => void;
    onNotice: (callback: (notice: UpdateNotice) => void) => () => void;
  };
  codex: {
    status: () => Promise<CodexAuthStatus>;
    signIn: () => Promise<CodexAuthStatus>;
    signOut: () => Promise<CodexAuthStatus>;
    onStatus: (callback: (status: CodexAuthStatus) => void) => () => void;
  };
  window: {
    isPresented: () => Promise<boolean>;
    onPresentationChange: (callback: (presented: boolean) => void) => () => void;
    isFullScreen: () => Promise<boolean>;
    onFullScreenChange: (callback: (isFullScreen: boolean) => void) => () => void;
    onTrackpadScrollBegin: (callback: () => void) => () => void;
    onTrackpadScrollEnd: (callback: () => void) => () => void;
    syncZoom: () => Promise<number>;
    setZoomLevel: (level: number) => Promise<number>;
  };
  dialog: {
    pickDirectory: () => Promise<string | null>;
  };
  terminal: import("@/lib/desktop/userTerminal").UserTerminalBridge;
  shell: {
    openPath: (path: string) => Promise<string>;
    showItemInFolder: (path: string) => Promise<boolean>;
  };
  files: {
    readText: (path: string) => Promise<
      | { kind: "text"; content: string }
      | { kind: "directory" }
      | {
          kind: "error";
          reason: "binary" | "too_large" | "missing" | "invalid" | "permission";
          message: string;
        }
    >;
    attach: (
      source: string | { text: string }
    ) => Promise<
      | { kind: "attached"; path: string; name: string; entry: "file" | "directory" }
      | { kind: "error"; name: string; reason: "missing" | "permission" | "unsupported" | "failed" }
    >;
  };
  links: {
    setOpenBehavior: (behavior: "system" | "arden") => Promise<"system" | "arden">;
    openLocalPage: (path: string) => Promise<"arden" | "system">;
    openExternal: (url: string) => Promise<boolean>;
  };
  clipboard: {
    writeText: (text: string) => Promise<boolean>;
  };
  browser: {
    state: () => Promise<BrowserState>;
    setPlacements: (placements: readonly BrowserPlacement[]) => void;
    setPreviewTab: (tabRef: string | null) => void;
    onPreviewFrame: (
      callback: (frame: { tab_ref: string; data: string; width: number; height: number }) => void
    ) => () => void;
    setCursorTheme: (theme: BrowserCursorTheme) => void;
    setContext: (
      context: {
        sessionId: string | null;
        snapshot: import("@arden-hq/protocol/browser-scope").BrowserScopeSnapshot;
      } | null
    ) => Promise<boolean>;
    open: (value: {
      url?: string;
      profile_ref?: string;
      from_tab_ref?: string;
    }) => Promise<BrowserTab>;
    select: (tabRef: string) => Promise<BrowserTab>;
    close: (tabRef: string) => Promise<boolean>;
    command: (tabRef: string, command: "back" | "forward" | "reload") => Promise<BrowserTab>;
    navigate: (tabRef: string, url: string) => Promise<BrowserTab>;
    setOwnership: (tabRef: string, ownership: "agent" | "user") => Promise<BrowserTab>;
    answerPermission: (
      tabRef: string,
      answer: {
        request_ref: string;
        origin: string;
        permissions: BrowserSitePermission[];
        answer: "once" | "always" | "deny";
      }
    ) => Promise<unknown>;
    clearProfile: (profileRef: string) => Promise<boolean>;
    /** Saves a password; without `value` the saved one stays and only the user name changes.
     *  With `onlyNew`, a site that already has one keeps it and the answer is "exists". */
    saveSiteSecret: (request: {
      origin: string;
      name: string;
      value?: string;
      userName?: string;
      onlyNew?: boolean;
    }) => Promise<"saved" | "exists">;
    listSiteSecrets: () => Promise<SavedSiteSecret[]>;
    deleteSiteSecret: (request: { origin: string; name: string }) => Promise<boolean>;
    captureStill: (tabRef: string) => Promise<BrowserStill | null>;
    onChord: (callback: (chord: BrowserChord) => void) => () => void;
    onState: (callback: (state: BrowserState) => void) => () => void;
    onPointer: (callback: (updates: BrowserPointerUpdate[]) => void) => () => void;
  };
  vault: {
    /** The saved keys without their values. */
    listKeys: () => Promise<SavedVaultKey[]>;
    /** Adds a key, or changes a saved one (without `value` the saved key stays). With `onlyNew`,
     *  a name whose variable another key has answers "exists" and nothing is written. */
    saveKey: (request: {
      name: string;
      value?: string;
      addresses: string[];
      onlyNew?: boolean;
      /** From the chat's add-a-key card: at most 3 addresses of at most 80 characters. */
      fromCard?: boolean;
    }) => Promise<"saved" | "exists">;
    deleteKey: (name: string) => Promise<boolean>;
    /** The owner looks at a key or a password they saved. Touch ID is asked every time. */
    showSaved: (
      request: { kind: "key"; name: string } | { kind: "password"; origin: string; name: string }
    ) => Promise<
      { kind: "shown"; value: string } | { kind: "missing" | "no-touch-id" | "cancelled" }
    >;
    /** The saved contact details, every field. They are not secret. */
    listContacts: () => Promise<SavedVaultContact[]>;
    /** Adds an item (no `id`) or replaces every field of the saved one with that `id`. */
    saveContact: (request: { id?: string; contact: VaultContactFields }) => Promise<"saved">;
    deleteContact: (id: string) => Promise<boolean>;
    /** The saved cards' safe fields: never the number or the security code. */
    listCards: () => Promise<SavedVaultCard[]>;
    /** Adds a card. A number already saved answers "exists" and nothing is written. */
    addCard: (request: {
      number: string;
      expiry: string;
      securityCode: string;
      nameOnCard: string;
      billingContactId: string;
    }) => Promise<"saved" | "exists">;
    /** Changes a saved card's expiry, name on card and billing address ("" for none). */
    changeCard: (request: {
      id: string;
      change: { expiry: string; nameOnCard: string; billingContactId: string };
    }) => Promise<"saved">;
    deleteCard: (id: string) => Promise<boolean>;
    /** Whether this Mac can ask for Touch ID; without it a saved card cannot be used. */
    canPayWithCard: () => Promise<boolean>;
    /** "Pay with Touch ID": prompts Touch ID for this shop and amount, then lets Arden type this
     *  card on that tab for 10 minutes or until the tab leaves the shop. Any other answer says
     *  why nothing was opened. */
    payWithCard: (request: {
      sessionId: string;
      tabRef: string;
      cardId: string;
      shop: string;
      amount: string;
      currency: string;
    }) => Promise<"approved" | CardPaymentRefusal>;
    /** "Allow once" on "Give your card to …?": that frame address may get the card during the
     *  open payment on that tab. */
    allowCardFrame: (request: {
      sessionId: string;
      tabRef: string;
      cardId: string;
      frame: string;
    }) => Promise<"allowed" | CardPaymentRefusal>;
  };
  favicons: {
    get: (host: string) => Promise<string | null>;
  };
  contextMenu: {
    describe: (items: readonly import("@/lib/menu/nativeContextMenu").NativeMenuWireItem[]) => void;
    onCommand: (callback: (id: string) => void) => () => void;
  };
  quickCapture: {
    close: () => Promise<void>;
    setShortcut: (accelerator: string) => Promise<boolean>;
    onSummon: (callback: () => void) => () => void;
    /** Fires in the QUICK window when main catches Esc (AppKit consumes
     *  the key at the NSPanel layer, so main claims it as a global
     *  shortcut while the panel is visible) — the signal to run the
     *  cancel exit. Returns an unsubscribe function. */
    onDismiss: (callback: () => void) => () => void;
  };
  handCapture: {
    setShortcut: (shortcut: string) => Promise<boolean>;
  };
  speech: import("@/lib/desktop/speech").SpeechBridge;
  handNote: {
    settle: () => Promise<void>;
    close: () => Promise<void>;
    openChat: (sessionId: string) => Promise<void>;
    openScreenRecording: () => Promise<void>;
    onPresent: (callback: (value: unknown) => void) => () => void;
    onCancel: (callback: () => void) => () => void;
  };
  haptic: {
    tick: () => void;
  };
  notch: {
    setHit: (overShape: boolean) => void;
    setTyping: (typing: boolean) => Promise<void>;
    inFront: () => Promise<boolean>;
    setShown: (shown: boolean) => Promise<void>;
    openChat: (sessionId: string) => Promise<void>;
    decide: (decision: {
      readonly phase: "start" | "answered" | "failed";
      readonly attempt: string;
      readonly runId: string;
      readonly toolId: string;
      readonly sessionId: string;
      readonly askedAt: string;
    }) => Promise<void>;
    listening: () => void;
    onDecision: (callback: (value: unknown) => void) => () => void;
    onGeometry: (callback: (value: unknown) => void) => () => void;
    onCancel: (callback: () => void) => () => void;
  };
  notifications: {
    show: (notification: {
      id: string;
      title: string;
      body: string;
      approval: { session_id: string; run_id: string; tool_call_id: string } | null;
    }) => Promise<boolean>;
    onOpen: (callback: (opened: unknown) => void) => () => void;
  };
  dock: {
    setChats: (chats: {
      readonly needsYou: readonly { readonly id: string; readonly name: string }[];
      readonly working: readonly { readonly id: string; readonly name: string }[];
    }) => void;
    onNewChat: (callback: () => void) => () => void;
    onOpenChat: (callback: (sessionId: unknown) => void) => () => void;
  };
  go: {
    setSpaces: (spaces: readonly { readonly key: string; readonly title: string }[]) => void;
    onNavigate: (
      callback: (action: import("../electron/ipc-payloads.cjs").GoAction) => void
    ) => () => void;
  };
  boot: {
    mark: (mark: { readonly phase: "first_paint" | "app_mounted"; readonly at: number }) => void;
  };
}

interface UpdateStatus {
  readonly state:
    | { readonly kind: "disabled" | "idle" }
    | { readonly kind: "error"; readonly manual: boolean }
    | { readonly kind: "checking"; readonly manual: boolean }
    | {
        readonly kind: "available" | "ready";
        readonly version: string;
        readonly followed: boolean;
        readonly notes?: import("@/lib/desktop/whatsNew").UpdateNotes;
      }
    | { readonly kind: "restarting"; readonly version: string; readonly runs: number }
    | {
        readonly kind: "downloading";
        readonly version: string;
        readonly percent: number;
        readonly followed: boolean;
        readonly notes?: import("@/lib/desktop/whatsNew").UpdateNotes;
      }
    | { readonly kind: "current"; readonly version: string };
  readonly row: {
    readonly label: string;
    readonly icon: "refresh" | "check" | "alert";
    readonly trailing: string | undefined;
    readonly trailingAction: boolean;
    readonly busy: boolean;
    readonly attention: boolean;
    readonly enabled: boolean;
    readonly action: "check" | "follow" | "install" | "none";
    readonly title: string | undefined;
  };
}

interface UpdateNotice {
  readonly title: string;
  readonly detail: string | undefined;
  readonly status: { readonly word: string; readonly tone: "info" | "danger" } | undefined;
  readonly action: { readonly label: string } | undefined;
}

interface CodexAuthStatus {
  state: "connected" | "disconnected" | "signing_in" | "unavailable";
  message?: string;
  canReset?: boolean;
}

interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface BrowserCursorTheme {
  accent: string;
  onAccent: string;
  foreground: string;
  font: string;
  padding: string;
}

interface BrowserPlacement {
  surface: "pane";
  tab_ref: string;
  rect: BrowserBounds;
  radius: number;
  scale: number;
  visible: boolean;
}

interface BrowserStill {
  data_url: string;
  width: number;
  height: number;
}

interface BrowserChord {
  key: string;
  shift: boolean;
}

interface BrowserTab {
  tab_ref: string;
  profile_ref: string;
  title: string;
  url: string;
  loading: boolean;
  sleeping: boolean;
  favicon_url: string | null;
  selected: boolean;
  ownership: "agent" | "user";
  revision: number;
  session_ref: string | null;
  agent_active: boolean;
  agent_action: string | null;
  agent_activity_sequence: number;
  agent_activity_at: number;
  agent_pointer: BrowserAgentPointer | null;
  permission_request: BrowserPermissionRequest | null;
}

type BrowserSitePermission = "camera" | "microphone" | "location";

interface SavedVaultKey {
  /** New each time a key is added, kept while it is edited. */
  id: string;
  name: string;
  /** The environment variable a command reads it from, such as TODOIST_API_KEY. */
  variable: string;
  addresses: string[];
  savedAt: string;
}

/** One contact item's fields, as `@arden-hq/std/vault-contact` reads them. Only `name` is required. */
type VaultContactFields = import("@arden-hq/std/vault-contact").ContactDetails;

interface SavedVaultContact extends VaultContactFields {
  /** New when the item is added, kept while it is edited. */
  readonly id: string;
  readonly savedAt: string;
}

/** Why a payment step opened nothing: no Touch ID on this Mac, the card is gone, the tab is gone
 *  or not on the shop, the amount is unreadable, Touch ID did not confirm, no payment is open,
 *  or the focused card field is not in a frame from the address the card names. */
type CardPaymentRefusal =
  | "no_touch_id"
  | "no_card"
  | "tab"
  | "shop"
  | "amount"
  | "cancelled"
  | "no_approval"
  | "frame";

/** A saved card as the renderer sees it: `@arden-hq/std/vault-card`'s safe fields. */
type SavedVaultCard = import("@arden-hq/std/vault-card").CardSafeFields & {
  /** New when the card is added, kept while it is edited. */
  readonly id: string;
  readonly savedAt: string;
};

interface SavedSiteSecret {
  origin: string;
  name: string;
  userName?: string;
  savedAt?: string;
}

interface BrowserPermissionRequest {
  request_ref: string;
  origin: string;
  permissions: BrowserSitePermission[];
  waiting: boolean;
}

interface BrowserAgentPointer {
  x: number;
  y: number;
  type: "move" | "press" | "release" | "scroll";
  sequence: number;
}

interface BrowserPointerUpdate {
  tab_ref: string;
  pointer: BrowserAgentPointer;
}

interface BrowserState {
  available: boolean;
  visible: boolean;
  bounds: BrowserBounds;
  active_session_ref: string | null;
  tabs: BrowserTab[];
  all_tabs: BrowserTab[];
}

declare const __APP_VERSION__: string;
