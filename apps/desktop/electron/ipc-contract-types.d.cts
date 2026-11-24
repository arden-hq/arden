import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent } from "electron";

/** Who may call a method. The module that registers the domain supplies each
 *  policy: `app` is any trusted renderer frame, `main-frame` its top frame,
 *  `main-window` the main window's top frame, `developer` the main window,
 *  `permissions` the helper page or an app window's top frame, and
 *  `permission-helper` the helper page alone. */
export type Trust =
  | "app"
  | "main-frame"
  | "main-window"
  | "developer"
  | "permissions"
  | "permission-helper";

/** The renderer asks and main answers; `A` arguments cross. */
export interface Invoke<A extends number, T extends Trust = "app"> {
  readonly kind: "invoke";
  readonly channel: string;
  readonly arity: A;
  readonly trust: T;
}

/** The renderer tells main and gets no answer; an untrusted send is dropped. */
export interface Send<A extends number, T extends Trust = "app"> {
  readonly kind: "send";
  readonly channel: string;
  readonly arity: A;
  readonly trust: T;
}

/** Main pushes to the renderer on this channel. */
export interface Push {
  readonly kind: "event";
  readonly channel: string;
}

/** A method the renderer calls, as opposed to an event main pushes. */
export type Request = Invoke<number, Trust> | Send<number, Trust>;
type Method = Request | Push;
type Domain = { readonly [method: string]: Method };

export interface DesktopContract {
  readonly developer: {
    readonly state: Invoke<0, "developer">;
    readonly command: Invoke<1, "developer">;
    readonly onState: Push;
    readonly onTogglePanel: Push;
  };
  readonly feedback: {
    readonly list: Invoke<0, "main-frame">;
    readonly submit: Invoke<1, "main-frame">;
    readonly retry: Invoke<1, "main-frame">;
    readonly remove: Invoke<1, "main-frame">;
    readonly capture: Invoke<1, "main-frame">;
    readonly problemLog: Invoke<0, "main-frame">;
  };
  readonly vault: {
    readonly listKeys: Invoke<0, "main-window">;
    readonly saveKey: Invoke<1, "main-window">;
    readonly deleteKey: Invoke<1, "main-window">;
    readonly showSaved: Invoke<1, "main-window">;
    readonly listContacts: Invoke<0, "main-window">;
    readonly saveContact: Invoke<1, "main-window">;
    readonly deleteContact: Invoke<1, "main-window">;
    readonly listCards: Invoke<0, "main-window">;
    readonly addCard: Invoke<1, "main-window">;
    readonly changeCard: Invoke<1, "main-window">;
    readonly deleteCard: Invoke<1, "main-window">;
    readonly canPayWithCard: Invoke<0, "main-window">;
    readonly payWithCard: Invoke<1, "main-window">;
    readonly allowCardFrame: Invoke<1, "main-window">;
  };
  readonly app: {
    readonly reload: Invoke<0>;
    readonly quit: Invoke<0>;
    readonly openAtLogin: Invoke<0>;
    readonly setOpenAtLogin: Invoke<1>;
  };
  readonly permissions: {
    readonly status: Invoke<0, "permissions">;
    readonly guide: Invoke<1, "permissions">;
    readonly recheck: Invoke<0, "permissions">;
    readonly dismiss: Invoke<0, "permissions">;
    readonly ask: Invoke<1, "permissions">;
    readonly reopen: Invoke<0, "permissions">;
    readonly onChanged: Push;
  };
  readonly permissionHelper: {
    readonly reveal: Invoke<0, "permissions">;
    readonly drag: Send<0, "permission-helper">;
    readonly onDragFailed: Push;
  };
  readonly service: {
    readonly state: Invoke<0>;
    readonly onState: Push;
    readonly onProviderChange: Push;
    readonly restart: Invoke<0>;
    readonly ready: Invoke<0>;
    readonly access: Invoke<0>;
    readonly about: Invoke<0>;
    readonly download: Invoke<0>;
    readonly onReportProblem: Push;
  };
  readonly mcp: {
    readonly clientState: Invoke<1>;
    readonly importClient: Invoke<1>;
  };
  readonly google: {
    readonly importClient: Invoke<0>;
  };
  readonly update: {
    readonly status: Invoke<0>;
    readonly act: Invoke<1>;
    readonly setAutomatic: Invoke<1>;
    readonly releaseHistory: Invoke<0>;
    readonly onStatus: Push;
    readonly onNotice: Push;
  };
  readonly codex: {
    readonly status: Invoke<0>;
    readonly signIn: Invoke<0>;
    readonly signOut: Invoke<0>;
    readonly onStatus: Push;
  };
  readonly window: {
    readonly isPresented: Invoke<0>;
    readonly onPresentationChange: Push;
    readonly isFullScreen: Invoke<0>;
    readonly onFullScreenChange: Push;
    readonly onTrackpadScrollBegin: Push;
    readonly onTrackpadScrollEnd: Push;
    readonly syncZoom: Invoke<0>;
    readonly setZoomLevel: Invoke<1>;
  };
  readonly dialog: {
    readonly pickDirectory: Invoke<0>;
  };
  readonly terminal: {
    readonly open: Invoke<1, "main-window">;
    readonly list: Invoke<1, "main-window">;
    readonly write: Invoke<2, "main-window">;
    readonly resize: Invoke<3, "main-window">;
    readonly close: Invoke<1, "main-window">;
    readonly accessibility: Invoke<0, "main-window">;
    readonly onAccessibilityChange: Push;
    readonly onEvent: Push;
  };
  readonly shell: {
    readonly openPath: Invoke<1>;
    readonly showItemInFolder: Invoke<1>;
  };
  readonly files: {
    readonly readText: Invoke<1>;
    readonly attach: Invoke<1>;
  };
  readonly links: {
    readonly setOpenBehavior: Invoke<1>;
    readonly openLocalPage: Invoke<1>;
    readonly openExternal: Invoke<1>;
  };
  readonly clipboard: {
    readonly writeText: Invoke<1>;
  };
  readonly browser: {
    readonly state: Invoke<0>;
    readonly setPlacements: Send<1, "main-window">;
    readonly setCursorTheme: Send<1, "main-window">;
    readonly setContext: Invoke<1>;
    readonly open: Invoke<1>;
    readonly select: Invoke<1>;
    readonly close: Invoke<1>;
    readonly command: Invoke<2>;
    readonly navigate: Invoke<2>;
    readonly setOwnership: Invoke<2>;
    readonly answerPermission: Invoke<2>;
    readonly clearProfile: Invoke<1>;
    readonly saveSiteSecret: Invoke<1, "main-window">;
    readonly listSiteSecrets: Invoke<0, "main-window">;
    readonly deleteSiteSecret: Invoke<1, "main-window">;
    readonly setPreviewTab: Send<1, "main-window">;
    readonly onPreviewFrame: Push;
    readonly captureStill: Invoke<1>;
    readonly onChord: Push;
    readonly onState: Push;
    readonly onPointer: Push;
  };
  readonly contextMenu: {
    readonly describe: Send<1>;
    readonly onCommand: Push;
  };
  readonly favicons: {
    readonly get: Invoke<1>;
  };
  readonly quickCapture: {
    readonly close: Invoke<0>;
    readonly setShortcut: Invoke<1>;
    readonly onSummon: Push;
    readonly onDismiss: Push;
  };
  readonly handCapture: {
    readonly setShortcut: Invoke<1, "main-window">;
  };
  readonly speech: {
    readonly prepare: Invoke<0, "main-window">;
    readonly transcribe: Invoke<1, "main-window">;
  };
  readonly handNote: {
    readonly settle: Invoke<0>;
    readonly close: Invoke<0>;
    readonly openChat: Invoke<1>;
    readonly openScreenRecording: Invoke<0>;
    readonly onPresent: Push;
    readonly onCancel: Push;
  };
  readonly haptic: {
    readonly tick: Send<0>;
  };
  readonly notch: {
    readonly setHit: Send<1>;
    readonly setTyping: Invoke<1>;
    readonly inFront: Invoke<0>;
    readonly setShown: Invoke<1, "main-window">;
    readonly openChat: Invoke<1>;
    readonly decide: Invoke<1>;
    readonly listening: Send<0, "main-window">;
    readonly onDecision: Push;
    readonly onGeometry: Push;
    readonly onCancel: Push;
  };
  readonly notifications: {
    readonly show: Invoke<1, "main-window">;
    readonly onOpen: Push;
  };
  readonly dock: {
    readonly setChats: Send<1, "main-window">;
    readonly onNewChat: Push;
    readonly onOpenChat: Push;
  };
  readonly go: {
    readonly setSpaces: Send<1, "main-window">;
    readonly onNavigate: Push;
  };
  readonly boot: {
    readonly mark: Send<1, "main-window">;
  };
}

export type SurfaceName = "ardenDesktop" | "permissionHelper";

export type Surfaces = {
  readonly [S in SurfaceName]: {
    readonly flat: boolean;
    readonly domains: readonly (keyof DesktopContract)[];
  };
};

type Requests<D extends Domain> = {
  readonly [M in keyof D as D[M] extends Push ? never : M]: D[M];
};

type TrustOf<D extends Domain> = Extract<D[keyof D], { readonly trust: Trust }>["trust"];

// Renderer arguments are unchecked input: each handler validates its own.
// oxlint-disable-next-line typescript/no-explicit-any
type Handler<E> = (event: E, ...args: any[]) => unknown;

export type HandlersOf<D extends Domain> = {
  readonly [M in keyof Requests<D>]: Handler<
    D[M] extends Invoke<number, Trust> ? IpcMainInvokeEvent : IpcMainEvent
  >;
};

/** A policy admits the sender or throws. */
export type TrustPolicies<D extends Domain> = {
  readonly [T in TrustOf<D>]: (event: IpcMainInvokeEvent | IpcMainEvent) => void;
};

export type DefineHandlers = <D extends Domain>(
  ipcMain: IpcMain,
  domain: D,
  handlers: HandlersOf<D>,
  trust: TrustPolicies<D>
) => () => void;

type ArityOf<F> = F extends (...args: infer P) => unknown ? P["length"] : never;

/** The renderer signature a method admits: invoke resolves a promise, send
 *  returns nothing, both take exactly the contract's arity; an event is a
 *  subscription that returns its unsubscribe. */
type Conforms<M, F> =
  M extends Invoke<infer A, Trust>
    ? F extends (...args: never[]) => Promise<unknown>
      ? ArityOf<F> extends A
        ? F
        : never
      : never
    : M extends Send<infer A, Trust>
      ? F extends (...args: never[]) => void
        ? ArityOf<F> extends A
          ? F
          : never
        : never
      : F extends (callback: never) => () => void
        ? F
        : never;

/** What `S` must be for the domains `C`: each method's renderer signature,
 *  exactly the contract's methods, each in the right shape. */
type SignaturesFor<C extends { readonly [domain: string]: Domain }, S> = {
  readonly [D in keyof C]: {
    readonly [M in keyof C[D]]: D extends keyof S
      ? M extends keyof S[D]
        ? Conforms<C[D][M], S[D][M]>
        : never
      : never;
  };
};

/** The renderer's view of a set of domains, with `S` giving the payload types. */
type BridgeOf<C extends { readonly [domain: string]: Domain }, S extends SignaturesFor<C, S>> = {
  readonly [D in keyof C]: { readonly [M in keyof C[D]]: S[D & keyof S][M & keyof S[D & keyof S]] };
};

type ArdenDesktopContract = Omit<DesktopContract, "permissionHelper">;

/** `window.ardenDesktop`: every domain but the permission helper's, plus the
 *  Electron version the preload reads itself. */
export type ArdenDesktopBridge<S extends SignaturesFor<ArdenDesktopContract, S>> = BridgeOf<
  ArdenDesktopContract,
  S
> & {
  readonly version: () => string;
  /** The absolute path of a dropped, pasted or picked file; "" when it has none. */
  readonly pathForFile: (file: File) => string;
};
