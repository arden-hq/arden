import { describe, expect, test } from "bun:test";
import { primaryRunActivity } from "../src/domain/run/liveStatus";

describe("primaryRunActivity", () => {
  test("keeps steady purpose across brief thinking phases while showing Thinking before purpose arrives", () => {
    const beforePurpose = primaryRunActivity({
      control: { kind: "none" },
      work: "model",
      reading: false,
      call: null,
      thinking: true,
      answering: false,
      purpose: null,
      remainingWork: false
    });
    expect(beforePurpose.readout.text).toBe("Thinking");

    const duringThinking = primaryRunActivity({
      control: { kind: "none" },
      work: "model",
      reading: false,
      call: null,
      thinking: true,
      answering: false,
      purpose: "Inspecting checkout retry logic",
      remainingWork: false
    });
    expect(duringThinking.readout.text).toBe("Inspecting checkout retry logic");

    const whileReading = primaryRunActivity({
      control: { kind: "none" },
      work: "model",
      reading: true,
      call: null,
      thinking: false,
      answering: false,
      purpose: "Inspecting checkout retry logic",
      remainingWork: false
    });
    expect(whileReading.readout.text).toBe("Reading your message");
  });
});
