import type { ArdenDesktopBridge } from "../../../electron/ipc-contract-types.cjs";

type Bridge = ArdenDesktopBridge<ArdenDesktopSignatures>;

export const appBridge = (): Bridge["app"] => window.ardenDesktop.app;
export const windowBridge = (): Bridge["window"] => window.ardenDesktop.window;
export const optionalWindowBridge = (): Bridge["window"] | undefined => window.ardenDesktop?.window;
export const serviceBridge = (): Bridge["service"] => window.ardenDesktop.service;
export const browserBridge = (): Bridge["browser"] => window.ardenDesktop.browser;
export const vaultBridge = (): Bridge["vault"] => window.ardenDesktop.vault;
export const linksBridge = (): Bridge["links"] => window.ardenDesktop.links;
export const quickCaptureBridge = (): Bridge["quickCapture"] => window.ardenDesktop.quickCapture;
export const handCaptureBridge = (): Bridge["handCapture"] | undefined =>
  window.ardenDesktop?.handCapture;
export const handNoteBridge = (): Bridge["handNote"] => window.ardenDesktop.handNote;
export const notchBridge = (): Bridge["notch"] => window.ardenDesktop.notch;
export const asideBridge = (): Bridge["aside"] | undefined => window.ardenDesktop?.aside;
export const notchDecideBridge = (): Bridge["notch"]["decide"] | undefined =>
  window.ardenDesktop?.notch?.decide;
export const notchDecisionsBridge = (): Bridge["notch"]["onDecision"] | undefined =>
  window.ardenDesktop?.notch?.onDecision;
export const notchListeningBridge = (): Bridge["notch"]["listening"] | undefined =>
  window.ardenDesktop?.notch?.listening;
export const hapticTickBridge = (): Bridge["haptic"]["tick"] | undefined =>
  window.ardenDesktop?.haptic?.tick;
export const notchShownBridge = (): Bridge["notch"]["setShown"] | undefined =>
  window.ardenDesktop?.notch?.setShown;
export const notificationsBridge = (): Bridge["notifications"] | undefined =>
  window.ardenDesktop?.notifications;
export const dockBridge = (): Bridge["dock"] | undefined => window.ardenDesktop?.dock;
export const goBridge = (): Bridge["go"] | undefined => window.ardenDesktop?.go;
export const bootBridge = (): Bridge["boot"] | undefined => window.ardenDesktop?.boot;
export const dialogBridge = (): Bridge["dialog"] => window.ardenDesktop.dialog;
export const filesBridge = (): Bridge["files"] => window.ardenDesktop.files;
export const localPathOf = (file: File): string | undefined =>
  window.ardenDesktop?.pathForFile?.(file) || undefined;
export const shellBridge = (): Bridge["shell"] => window.ardenDesktop.shell;
export const clipboardBridge = (): Bridge["clipboard"] => window.ardenDesktop.clipboard;
export const mcpBridge = (): Bridge["mcp"] => window.ardenDesktop.mcp;
export const googleBridge = (): Bridge["google"] => window.ardenDesktop.google;
export const codexBridge = (): Bridge["codex"] => window.ardenDesktop.codex;
export const updateBridge = (): Bridge["update"] | undefined =>
  typeof window === "undefined" ? undefined : window.ardenDesktop?.update;
export const contextMenuBridge = (): Bridge["contextMenu"] | undefined =>
  window.ardenDesktop.contextMenu;

export const speechBridge = (): Bridge["speech"] | undefined => window.ardenDesktop?.speech;
export const permissionsBridge = (): Bridge["permissions"] | undefined =>
  window.ardenDesktop?.permissions;
export const developerBridge = (): Bridge["developer"] | undefined =>
  window.ardenDesktop?.developer;
export const feedbackBridge = (): Bridge["feedback"] | undefined => window.ardenDesktop?.feedback;
export const terminalBridge = (): Bridge["terminal"] | undefined => window.ardenDesktop?.terminal;
export const faviconsBridge = (): Bridge["favicons"] | undefined =>
  typeof window === "undefined" ? undefined : window.ardenDesktop?.favicons;

export type VaultSaveAnswer = "saved" | "exists";
