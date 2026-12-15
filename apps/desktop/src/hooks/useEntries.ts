import {
  MODEL_SETTINGS_CHANGE,
  MODEL_TARGET,
  REASONING_TARGET,
  SERVICE_TIER,
  SERVICE_TIER_TARGET,
  type ElevatedServiceTier
} from "@arden-hq/protocol/models";
import { modelIdOf, SESSION_SERVICE_TIER, serviceTierIdOf } from "@arden-hq/protocol/sessions";
import { attempt } from "@arden-hq/std/attempt";
import { requestTerminalToggle } from "@/stores/terminal-input";
import { viewState } from "@/stores/view";
import { shortcutLabel } from "@/lib/shell/shortcuts";
import { automationsRemote, serverConfigRemote, serverModelsRemote } from "@/stores/server-lists";
import { useMemo } from "react";
import { useChatPermission } from "@/hooks/useChatPermission";
import { APPROVAL_MODES } from "@/domain/approval/approvalModes";
import { appBridge } from "@/lib/desktop/bridge";
import {
  AppWindow,
  Archive,
  Bot,
  Brain,
  Copy,
  DashedCircle,
  Eraser,
  Folder,
  FolderPlus,
  GitBranch,
  Hash,
  HelpCircle,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeft,
  Pencil,
  Power,
  RotateCw,
  Settings as SettingsIcon,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Stop,
  Sun,
  Terminal,
  Zap
} from "@/components/icons";
import { getState, useStore } from "@/stores";
import { refreshSessionSync } from "@/session-sync/client";
import { archiveSession, confirmArchiveChat } from "@/actions/session-archive";
import {
  askToRenameChat,
  branchAtMessage,
  setChatModel,
  setChatServiceTier
} from "@/actions/sessions";
import { confirmWithOwner } from "@/lib/desktop/ask";
import {
  navigateToAutomations,
  navigateToSpace,
  navigateToMemory,
  navigateToSession
} from "@/actions/navigation";
import { openBrowserOnNewTab } from "@/actions/browserPane";
import { startTour, TOUR_REQUEST } from "@/actions/tour";
import { stopRun } from "@/actions/stop-run";
import { runBuiltinCommand } from "@/actions/builtins";
import { compactSessionApi } from "@/api/core";
import { formatRelativePast } from "@/lib/format/format";
import { copyText } from "@/lib/desktop/clipboard";
import { lastAssistantId } from "@/lib/menu/commandEntries/filter";
import {
  buildEffortView,
  buildProviderView,
  buildSpeedView,
  buildThemeView,
  findModelOption,
  modelLabel
} from "@/lib/menu/commandEntries/views";
import { modelName, reasoningEffortLabel, serviceTierLabel } from "@/lib/models/modelNames";
import { updateModelSettingsOptimistic } from "@/actions/server";
import type { CommandEntry } from "@/lib/menu/commandEntries/types";
import type { ThemeChoice } from "@/stores/pref-types";
import { chatName, isListedChat, isSpaceConversation } from "@/domain/chat/sessionPresentation";
import { showToast } from "@/lib/toast/toast";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { sessionById } from "@/stores/session-sets";

const THEME_ICON: Record<ThemeChoice, typeof Monitor> = { dark: Moon, light: Sun, system: Monitor };

export function useEntries(): CommandEntry[] {
  const sessions = useStore((s) => s.sessions);
  const currentSessionId = useStore((s) => s.currentSessionId);
  const spacesOverview = useStore((s) => s.spaces.overview);
  const automationsList = automationsRemote.useValue();
  const openPanel = useStore((s) => s.openPanel);
  const toggleSidebar = useStore((s) => s.toggleSidebar);
  const sidebarHidden = useStore((s) => s.prefs.sidebarHidden);
  const setPref = useStore((s) => s.setPref);
  const currentTheme = useStore((s) => s.prefs.theme);
  const running = useStore((s) => s.running);
  const hasAssistantReply = useStore((s) => lastAssistantId(s.order, s.messages) !== null);
  const serverModels = serverModelsRemote.useValue();
  const serverConfig = serverConfigRemote.useValue();
  const chatPermission = useChatPermission(currentSessionId);
  const { mode: approvalMode, lock: permissionLock } = chatPermission;
  const { setMode: setApprovalMode } = chatPermission;
  const defaultChatModel = serverConfig?.models.chat.modelId ?? undefined;
  const reasoningByModel = serverConfig?.models.reasoningByModel;
  const serviceTierByModel = serverConfig?.models.serviceTierByModel;
  const sessionChatModel = useStore((s) => {
    const session = s.currentSessionId ? sessionById(s.sessions, s.currentSessionId) : undefined;
    return session === undefined ? undefined : (modelIdOf(session.chat_model) ?? undefined);
  });
  const sessionServiceTier = useStore((s) => {
    const session = s.currentSessionId ? sessionById(s.sessions, s.currentSessionId) : undefined;
    return session === undefined ? null : serviceTierIdOf(session.service_tier);
  });
  const currentChatModel = sessionChatModel ?? defaultChatModel;

  return useMemo(() => {
    const entries: CommandEntry[] = [];

    if (serverModels && serverModels.providers.length > 0) {
      const providers = serverModels.providers;
      const effortsByModel = reasoningByModel ?? {};
      const speedsByModel = serviceTierByModel ?? {};
      const applyModel = (model: string) =>
        currentSessionId
          ? setChatModel(currentSessionId, model)
          : updateModelSettingsOptimistic([
              {
                kind: MODEL_SETTINGS_CHANGE.chatModel,
                model: { kind: MODEL_TARGET.model, modelId: model }
              }
            ]);
      const applyEffort = (model: string, effort: string) =>
        updateModelSettingsOptimistic([
          {
            kind: MODEL_SETTINGS_CHANGE.modelReasoning,
            modelId: model,
            reasoning: { kind: REASONING_TARGET.effort, effort }
          }
        ]);
      const applySpeed = (model: string, tier: ElevatedServiceTier | null) =>
        currentSessionId
          ? setChatServiceTier(currentSessionId, {
              kind: SESSION_SERVICE_TIER.pinned,
              service_tier: tier ?? SERVICE_TIER.standard
            })
          : updateModelSettingsOptimistic([
              {
                kind: MODEL_SETTINGS_CHANGE.modelServiceTier,
                modelId: model,
                serviceTier:
                  tier === null
                    ? { kind: SERVICE_TIER_TARGET.default }
                    : { kind: SERVICE_TIER_TARGET.tier, tier }
              }
            ]);
      entries.push({
        id: "suggested:model",
        section: "suggested",
        label: "Model",
        hint: currentChatModel ? modelLabel(providers, currentChatModel) : undefined,
        icon: Bot,
        children: () =>
          buildProviderView(providers, currentChatModel, effortsByModel, applyModel, applyEffort),
        search: "model switch chat provider anthropic openai gpt claude gemini"
      });
      const currentOption = currentChatModel
        ? findModelOption(providers, currentChatModel)
        : undefined;
      if (currentOption !== undefined && currentOption.reasoningEfforts.length > 1) {
        const currentEffort = effortsByModel[currentOption.id] ?? null;
        entries.push({
          id: "suggested:effort",
          section: "suggested",
          label: "Reasoning effort",
          hint: currentEffort ? reasoningEffortLabel(currentEffort) : undefined,
          icon: SlidersHorizontal,
          children: () =>
            buildEffortView({
              model: currentOption.id,
              modelTitle: modelName(currentOption),
              efforts: currentOption.reasoningEfforts,
              currentEffort,
              isCurrentModel: true,
              applyModel,
              applyEffort
            }),
          search: "reasoning effort thinking low medium high max xhigh"
        });
      }
      if (currentOption !== undefined && currentOption.serviceTiers.length > 1) {
        let currentSpeed: ElevatedServiceTier | null = null;
        if (sessionServiceTier === null) {
          currentSpeed = speedsByModel[currentOption.id] ?? null;
        } else if (
          sessionServiceTier !== SERVICE_TIER.standard &&
          currentOption.serviceTiers.includes(sessionServiceTier)
        ) {
          currentSpeed = sessionServiceTier;
        }
        entries.push({
          id: "suggested:speed",
          section: "suggested",
          label: "Speed",
          hint: serviceTierLabel(currentSpeed),
          icon: Zap,
          children: () =>
            buildSpeedView({
              model: currentOption.id,
              modelTitle: modelName(currentOption),
              speeds: currentOption.serviceTiers,
              currentSpeed,
              applySpeed
            }),
          search: "speed fast ultrafast standard priority service tier latency"
        });
      }
    }

    entries.push({
      id: "suggested:new-space",
      section: "suggested",
      label: "New Space",
      icon: FolderPlus,
      shortcut: shortcutLabel("newSpace"),
      run: () => viewState().openNewSpace(),
      search: "new space create folder group"
    });
    entries.push({
      id: "suggested:toggle-sidebar",
      section: "suggested",
      label: sidebarHidden ? "Show sidebar" : "Hide sidebar",
      icon: PanelLeft,
      shortcut: shortcutLabel("toggleSidebar"),
      run: toggleSidebar,
      search: "sidebar panel toggle hide show"
    });
    const currentSession = currentSessionId ? sessionById(sessions, currentSessionId) : undefined;
    const isCurrentSpaceConversation =
      currentSession !== undefined && isSpaceConversation(currentSession);
    if (currentSessionId) {
      entries.push({
        id: "suggested:reset-context",
        section: "suggested",
        label: "Reset context",
        icon: DashedCircle,
        run: () => void runBuiltinCommand("reset", ""),
        search: "reset context start fresh clean slate new topic"
      });
      entries.push({
        id: "suggested:compact",
        section: "suggested",
        label: "Compact context",
        icon: Sparkles,
        run: () =>
          attempt(() => compactSessionApi(currentSessionId))
            .then((result) => {
              if (
                result.status === "compacted" &&
                getState().currentSessionId === currentSessionId
              ) {
                refreshSessionSync({ sessionId: currentSessionId });
              }
            })
            .catch((error: unknown) => {
              showToast({
                id: `compact-failed:${currentSessionId}`,
                title: "Couldn’t compact context",
                detail: reportActionFailure("compact context", error, {
                  context: { sessionId: currentSessionId },
                  refused: "Wait for the reply to finish, then compact again."
                }),
                status: "failed",
                target: { kind: "session", sessionId: currentSessionId }
              });
            }),
        search: "compact context summarize"
      });
      if (!isCurrentSpaceConversation) {
        entries.push({
          id: "suggested:archive-current",
          section: "suggested",
          label: "Archive current Chat",
          icon: Archive,
          run: async () => {
            if (!(await confirmArchiveChat(currentSessionId))) return;
            try {
              await archiveSession(currentSessionId);
            } catch (error) {
              showToast({
                id: `archive-fail:${currentSessionId}`,
                title: "Couldn’t archive chat",
                detail: reportActionFailure("archive current chat", error, {
                  context: { sessionId: currentSessionId }
                }),
                status: "failed",
                target: { kind: "session", sessionId: currentSessionId }
              });
            }
          },
          search: "archive current Chat"
        });
      }
      if (permissionLock === undefined) {
        entries.push({
          id: "suggested:approval-mode",
          section: "suggested",
          label: "Approval mode for this chat…",
          hint: APPROVAL_MODES.find((item) => item.key === approvalMode)?.label,
          icon: Shield,
          children: () => ({
            placeholder: "Filter approval modes…",
            entries: APPROVAL_MODES.map((item) => ({
              id: `approval-mode:${item.key}`,
              section: "suggested" as const,
              label: item.label,
              hint: item.key === approvalMode ? "current" : item.detail,
              icon: item.Icon,
              run: () => setApprovalMode(item.key),
              search: `${item.label.toLowerCase()} ${item.detail.toLowerCase()} approval mode`
            }))
          }),
          search: "approval mode permission read only ask auto never ask this chat"
        });
      }
      if (hasAssistantReply) {
        entries.push({
          id: "suggested:branch-last",
          section: "suggested",
          label: "Branch from last assistant message",
          icon: GitBranch,
          run: () => {
            const state = getState();
            const assistantId = lastAssistantId(state.order, state.messages);
            if (assistantId !== null) return branchAtMessage(assistantId);
            return undefined;
          },
          search: "branch fork split"
        });
      }
    }

    entries.push({
      id: "open:memory",
      section: "open",
      label: "Memory",
      icon: Brain,
      run: () => void navigateToMemory(),
      search: "memory knowledge activation review procedures actions artifacts"
    });
    entries.push({
      id: "open:automations",
      section: "open",
      label: "Automations",
      icon: Zap,
      run: () => void navigateToAutomations(),
      search: "automations cron scheduled"
    });
    entries.push({
      id: "open:archive",
      section: "open",
      label: "Archive",
      icon: Archive,
      run: () => openPanel({ panel: "settings", tab: "archive", target: null }),
      search: "archive archived chats spaces"
    });
    entries.push({
      id: "open:settings",
      section: "open",
      label: "Settings",
      icon: SettingsIcon,
      shortcut: shortcutLabel("openSettings"),
      run: () => openPanel({ panel: "settings", tab: null, target: null }),
      search: "settings preferences config mcp models"
    });

    entries.push({
      id: "open:browser",
      section: "open",
      label: "Browser",
      icon: AppWindow,
      run: () => void openBrowserOnNewTab(),
      search: "browser web page tab open"
    });
    entries.push({
      id: "open:terminal",
      section: "open",
      label: "Terminal",
      icon: Terminal,
      shortcut: shortcutLabel("toggleTerminal"),
      run: requestTerminalToggle,
      search: "terminal shell command line console"
    });

    for (const space of spacesOverview?.spaces ?? []) {
      entries.push({
        id: `space:${space.key}`,
        section: "space",
        label: space.title,
        icon: Folder,
        space: space.key,
        run: () => void navigateToSpace(space.key),
        search: `${space.title.toLowerCase()} space`
      });
    }

    for (const automation of automationsList ?? []) {
      entries.push({
        id: `automation:${automation.task_id}`,
        section: "automation",
        label: automation.name,
        icon: Zap,
        run: () => void navigateToAutomations(automation.task_id),
        search: `${automation.name.toLowerCase()} automation`
      });
    }

    if (currentSessionId) {
      const currentName = currentSession ? chatName(currentSession) : "untitled";
      if (!isCurrentSpaceConversation) {
        entries.push({
          id: "suggested:rename-current",
          section: "suggested",
          label: "Rename current Chat",
          hint: currentName,
          icon: Pencil,
          run: async () => {
            await askToRenameChat(currentSessionId, currentName);
          },
          search: "rename chat title"
        });
      }
      entries.push({
        id: "suggested:clear-current",
        section: "suggested",
        label: "Clear chat messages",
        icon: Eraser,
        run: async () => {
          const cleared = await confirmWithOwner({
            title: "Clear all messages in this chat?",
            message: "This cannot be undone.",
            confirmLabel: "Clear messages"
          });
          if (!cleared) return;
          await runBuiltinCommand("clear", "");
        },
        search: "clear wipe messages"
      });
      entries.push({
        id: "suggested:copy-session-id",
        section: "suggested",
        label: "Copy chat ID",
        hint: currentSessionId.slice(0, 8),
        icon: Copy,
        run: async () => {
          await copyText(currentSessionId);
        },
        search: "copy chat id identifier"
      });
    }
    if (running) {
      entries.push({
        id: "suggested:stop-run",
        section: "suggested",
        label: "Stop current run",
        icon: Stop,
        shortcut: "Esc",
        run: () => stopRun(),
        search: "stop cancel halt run"
      });
    }

    entries.push({
      id: "appearance:theme",
      section: "appearance",
      label: "Theme",
      hint: currentTheme,
      icon: THEME_ICON[currentTheme],
      children: () => buildThemeView(currentTheme, setPref),
      search: "theme dark light system mode"
    });
    entries.push({
      id: "system:tour",
      section: "system",
      label: "Show me around",
      icon: HelpCircle,
      run: () => startTour(TOUR_REQUEST.all),
      search: "show me around tour walkthrough guide onboarding help"
    });
    entries.push({
      id: "system:shortcuts",
      section: "system",
      label: "Keyboard shortcuts",
      icon: Hash,
      shortcut: shortcutLabel("shortcutsSheet"),
      run: () => viewState().toggleShortcuts(),
      search: "keyboard shortcuts keys chords hotkeys help"
    });
    entries.push({
      id: "system:reload",
      section: "system",
      label: "Reload window",
      icon: RotateCw,
      shortcut: shortcutLabel("reload"),
      run: () => appBridge().reload(),
      search: "reload refresh restart window"
    });
    entries.push({
      id: "system:quit",
      section: "system",
      label: "Quit Arden",
      icon: Power,
      shortcut: shortcutLabel("quit"),
      run: () => appBridge().quit(),
      search: "quit exit close app"
    });

    for (const s of sessions) {
      if (s.session_id === currentSessionId) continue;
      if (!isListedChat(s)) continue;
      const label = chatName(s);
      entries.push({
        id: `session:${s.session_id}`,
        section: "session",
        label,
        hint: formatRelativePast(s.last_activity),
        icon: MessageSquare,
        run: () => void navigateToSession(s.session_id),
        search: label.toLowerCase()
      });
    }

    return entries;
  }, [
    sessions,
    currentSessionId,
    spacesOverview,
    automationsList,
    openPanel,
    toggleSidebar,
    sidebarHidden,
    setPref,
    currentTheme,
    running,
    hasAssistantReply,
    serverModels,
    reasoningByModel,
    serviceTierByModel,
    sessionServiceTier,
    currentChatModel,
    approvalMode,
    permissionLock,
    setApprovalMode
  ]);
}
