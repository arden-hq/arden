import { test } from "bun:test";
import { Stage } from "./builder/stage";
import { SCENES } from "./scenes";

for (const scene of SCENES)
  test(scene.name, async () => {
    const stage = await Stage.open(scene.name, scene.at);
    await scene.play(stage);
    await stage.finish();
  }, 300_000);
