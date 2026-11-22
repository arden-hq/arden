import { expect, test } from "bun:test";
import { Daemon } from "../demo/builder/daemon";

test("the demo keeps Main's kind when a Space edit answers with its record", async () => {
  const daemon = new Daemon(new Date("2026-10-04T13:05:00.000Z"), () => undefined);
  const request = daemon.desktop().api?.request;
  if (request === undefined) throw new Error("demo daemon has no request bridge");
  const reply = await request({ method: "PATCH", path: "/spaces/main", body: { mark: null } });
  const listed = await request({ method: "GET", path: "/spaces" });
  expect(JSON.stringify(reply)).toContain('"kind":"main"');
  expect(JSON.stringify(listed)).toContain('"kind":"main"');
});
