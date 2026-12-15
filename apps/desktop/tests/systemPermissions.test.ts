import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  detectPrivacySettingsStyle,
  guideFor,
  helperBounds,
  resolveFullDiskStatus
} from "../electron/system-permission-targets.cjs";
import { parseSystemPermissions } from "@/lib/desktop/systemPermissions";

function baseSnapshot(extra?: Record<string, unknown>) {
  return {
    owner: {
      kind: "packaged",
      name: "Arden.app",
      bundlePath: "/Applications/Arden.app"
    },
    permissions: [
      { id: "files", status: "unknown" },
      { id: "fullDiskAccess", status: "denied" },
      { id: "screenRecording", status: "notDetermined" },
      { id: "notifications", status: "unknown" },
      { id: "location", status: "unknown" },
      { id: "microphone", status: "notDetermined" }
    ],
    folders: [
      { id: "desktop", path: "/Users/test/Desktop", status: "notDetermined" },
      { id: "documents", path: "/Users/test/Documents", status: "granted" },
      { id: "downloads", path: "/Users/test/Downloads", status: "notDetermined" }
    ],
    reopen: [],
    helper: "closed",
    ...extra
  };
}

describe("macOS 27.3 rebuilt privacy settings detection", () => {
  test("detects rebuilt style when SectionServiceList defines FILE_ACCESS_COMBINED and bypassServicesSection", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arden-sec-pref-"));
    try {
      const rebuiltPath = path.join(dir, "rebuilt.plist");
      fs.writeFileSync(
        rebuiltPath,
        "<plist><dict><key>subtitledServicesSection</key><dict><key>FILE_ACCESS_COMBINED</key></dict><key>bypassServicesSection</key><dict><key>ALL_FILES</key></dict></dict></plist>"
      );
      const classicPath = path.join(dir, "classic.plist");
      fs.writeFileSync(classicPath, "<plist><dict><key>ALL_FILES</key></dict></plist>");

      expect(detectPrivacySettingsStyle(rebuiltPath)).toBe("rebuilt");
      expect(detectPrivacySettingsStyle(classicPath)).toBe("classic");
      expect(detectPrivacySettingsStyle(path.join(dir, "missing.plist"))).toBe("classic");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("guideFor uses Screen & System Audio Recording on rebuilt macOS and Screen Recording on classic", () => {
    expect(guideFor("screenRecording", "rebuilt")).toEqual({
      id: "screenRecording",
      list: "Screen & System Audio Recording",
      style: "rebuilt"
    });
    expect(guideFor("screenRecording", "classic")).toEqual({
      id: "screenRecording",
      list: "Screen Recording",
      style: "classic"
    });
    expect(guideFor("fullDiskAccess", "rebuilt")).toEqual({
      id: "fullDiskAccess",
      list: "Full Disk Access",
      style: "rebuilt"
    });
  });
});

describe("resolveFullDiskStatus", () => {
  test("does not report Full Disk Access granted when scoped folder access leaves another protected target denied", () => {
    expect(resolveFullDiskStatus(["denied", "missing", "granted"])).toBe("denied");
    expect(resolveFullDiskStatus(["granted", "denied", "granted"])).toBe("denied");
  });

  test("reports granted only when all existing protected targets are readable", () => {
    expect(resolveFullDiskStatus(["granted", "missing", "granted"])).toBe("granted");
    expect(resolveFullDiskStatus(["granted", "granted", "granted"])).toBe("granted");
  });

  test("reports unknown when every probe is missing or unknown", () => {
    expect(resolveFullDiskStatus(["missing", "missing", "unknown"])).toBe("unknown");
  });
});

describe("parseSystemPermissions privacyStyle", () => {
  test("defaults omitted privacyStyle to classic and accepts rebuilt", () => {
    expect(parseSystemPermissions(baseSnapshot()).privacyStyle).toBe("classic");
    expect(parseSystemPermissions(baseSnapshot({ privacyStyle: "rebuilt" })).privacyStyle).toBe(
      "rebuilt"
    );
  });

  test("rejects unknown privacyStyle values", () => {
    expect(() => parseSystemPermissions(baseSnapshot({ privacyStyle: "modern" }))).toThrow(
      "Invalid privacy settings style"
    );
  });
});

describe("helperBounds side docking and auto-sizing", () => {
  const area = { x: 0, y: 25, width: 1440, height: 875 };

  test("docks rebuilt guide to the right of System Settings with exact measured height", () => {
    const frame = { x: 200, y: 120, width: 715, height: 640 };
    expect(helperBounds({ frame, area, style: "rebuilt", contentHeight: 268 })).toEqual({
      x: 925,
      y: 164,
      width: 320,
      height: 268
    });
  });

  test("falls back to left of System Settings when right edge has no room", () => {
    const frame = { x: 680, y: 120, width: 715, height: 640 };
    expect(helperBounds({ frame, area, style: "rebuilt", contentHeight: 250 })).toEqual({
      x: 350,
      y: 164,
      width: 320,
      height: 250
    });
  });

  test("falls back below System Settings on narrow screens when neither side fits", () => {
    const narrowArea = { x: 0, y: 25, width: 900, height: 875 };
    const frame = { x: 100, y: 80, width: 715, height: 500 };
    expect(helperBounds({ frame, area: narrowArea, style: "rebuilt", contentHeight: 240 })).toEqual(
      {
        x: 298,
        y: 588,
        width: 320,
        height: 240
      }
    );
  });

  test("classic style stays a bottom bar matching System Settings width", () => {
    const frame = { x: 200, y: 120, width: 715, height: 500 };
    expect(helperBounds({ frame, area, style: "classic", contentHeight: 68 })).toEqual({
      x: 200,
      y: 628,
      width: 715,
      height: 68
    });
  });
});
