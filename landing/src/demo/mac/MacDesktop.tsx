import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MacApp } from "../bridge";
import type { SceneName } from "../data";
import { MacController } from "./controller";
import { Dock } from "./Dock";
import { Menubar } from "./Menubar";
import "./mac.css";

export interface Take {
  readonly scene: SceneName;
  readonly take: number;
}

interface MacDesktopProps {
  readonly play: Take;
  readonly onPlaying: (scene: SceneName, ms: number) => void;
  readonly onDone: (scene: SceneName) => void;
  readonly paused: boolean;
  readonly lazy?: boolean;
}

export function MacDesktop({ play, onPlaying, onDone, paused, lazy = false }: MacDesktopProps) {
  const [app, setApp] = useState<MacApp>("Arden");
  const [running, setRunning] = useState(true);
  const [ready, setReady] = useState(false);
  const screen = useRef<HTMLDivElement>(null);
  const win = useRef<HTMLDivElement>(null);
  const overlays = useRef<HTMLDivElement>(null);
  const ardenTile = useRef<HTMLSpanElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const controller = useRef<MacController>(undefined);
  const done = useRef(onDone);
  done.current = onDone;
  const playing = useRef(onPlaying);
  playing.current = onPlaying;

  useLayoutEffect(() => {
    if (!screen.current || !win.current || !overlays.current || !ardenTile.current) return;
    const mac = new MacController(
      { screen: screen.current, window: win.current, overlays: overlays.current, ardenTile: ardenTile.current },
      { front: setApp, dockDot: setRunning, playing: (scene, ms) => playing.current(scene, ms), done: (scene) => done.current(scene) },
    );
    mac.app(true);
    controller.current = mac;
  }, []);

  const connect = () => {
    const target = frame.current?.contentWindow;
    if (!target || !controller.current) return;
    target.mac = controller.current;
    setReady(true);
  };

  useEffect(() => {
    const target = frame.current?.contentWindow;
    if (!ready || !target) return;
    if (paused) target.stopScene?.(play.scene);
    else target.playScene?.(play.scene);
  }, [ready, play, paused]);

  return (
    <div className="mac" ref={screen}>
      <Menubar app={app} />
      <div className="mac-window" ref={win}>
        <iframe ref={frame} src="/demo/window.html" title="Arden" scrolling="no" tabIndex={-1} loading={lazy ? "lazy" : "eager"} onLoad={connect} />
      </div>
      <div ref={overlays} />
      <Dock ardenRef={ardenTile} running={running} />
    </div>
  );
}
