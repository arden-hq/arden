import type { MacApp } from "../bridge";
import { useNow } from "./useNow";

const MENUS: Record<MacApp, readonly string[]> = {
  Arden: ["File", "Edit", "View", "Window", "Help"],
  Mail: ["File", "Edit", "View", "Mailbox", "Message", "Window", "Help"],
  Finder: ["File", "Edit", "View", "Go", "Window", "Help"],
};

export function Menubar({ app }: { app: MacApp }) {
  const now = useNow();
  const day = now.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }).replace(",", "");
  const time = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]M/, "");
  return (
    <div className="mac-menubar" aria-hidden="true">
      <svg className="mac-menubar__apple" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12.15 6.9c-.95 0-2.42-1.08-3.96-1.04-2.04.03-3.91 1.18-4.96 3.01-2.12 3.68-.55 9.1 1.52 12.09 1.01 1.45 2.2 3.09 3.79 3.04 1.52-.07 2.09-.99 3.94-.99 1.83 0 2.35.99 3.96.95 1.64-.03 2.68-1.48 3.68-2.95 1.16-1.69 1.64-3.33 1.66-3.42-.04-.01-3.18-1.22-3.22-4.86-.03-3.04 2.48-4.49 2.6-4.56-1.43-2.09-3.62-2.32-4.39-2.38-2-.16-3.68 1.09-4.62 1.09zM15.53 3.83c.84-1.01 1.4-2.43 1.25-3.83-1.21.05-2.66.81-3.53 1.82-.78.9-1.46 2.34-1.27 3.71 1.34.1 2.71-.69 3.55-1.7" />
      </svg>
      <span className="mac-menubar__menus">
        <b>{app}</b>
        {MENUS[app].map((menu) => (
          <span key={menu}>{menu}</span>
        ))}
      </span>
      <span className="mac-menubar__status">
        <svg width="20" height="12" viewBox="0 0 20 12" fill="none" stroke="currentColor" strokeWidth="1.2">
          <rect x=".6" y=".6" width="16" height="10.8" rx="3" />
          <rect x="2.4" y="2.4" width="10.5" height="7.2" rx="1.6" fill="currentColor" stroke="none" />
          <path d="M18.4 4.2v3.6" strokeLinecap="round" />
        </svg>
        <svg width="16" height="12" viewBox="0 0 16 12" fill="currentColor">
          <path d="M8 11.5 5.6 9a3.4 3.4 0 0 1 4.8 0zM3.9 7.3a5.8 5.8 0 0 1 8.2 0l-1 1a4.4 4.4 0 0 0-6.2 0zM1.9 5.2a8.7 8.7 0 0 1 12.2 0l-1 1a7.3 7.3 0 0 0-10.2 0z" />
        </svg>
        <svg width="16" height="14" viewBox="0 0 16 14" fill="none" stroke="currentColor" strokeWidth="1.3">
          <rect x=".7" y=".7" width="14.6" height="5" rx="2.5" />
          <circle cx="12.8" cy="3.2" r="1.3" fill="currentColor" stroke="none" />
          <rect x=".7" y="8.3" width="14.6" height="5" rx="2.5" />
          <circle cx="3.2" cy="10.8" r="1.3" fill="currentColor" stroke="none" />
        </svg>
        <span>
          {day}&nbsp;&nbsp;{time}
        </span>
      </span>
    </div>
  );
}
