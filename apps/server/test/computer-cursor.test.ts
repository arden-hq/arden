import { describe, expect, test } from "vitest"
import {
  NATIVE_ACTION,
  NATIVE_DELIVERY,
  nativeDesktopPoint,
  nativeVisual
} from "../src/computer/contract.js"

describe("nativeDesktopPoint", () => {
  const visual = nativeVisual({
    screenshot_frame_valid: true,
    screenshot_width: 1000,
    screenshot_height: 500,
    frame: { x: 200, y: 100, w: 2000, h: 1000 },
    elements: [
      {
        element_token: "e1",
        frame: { x: 400, y: 300, w: 120, h: 40 },
        screenshot_frame: { x: 100, y: 100, w: 60, h: 20 }
      },
      {
        element_token: "e2",
        screenshot_frame: { x: 250, y: 125, w: 100, h: 50 }
      }
    ]
  })

  test("resolves element desktop frame center directly when available", () => {
    expect(
      nativeDesktopPoint({
        action: {
          action: NATIVE_ACTION.click,
          target: { pid: 10, window_id: 20 },
          observation: "obs-1",
          delivery: NATIVE_DELIVERY.background,
          element: "e1"
        },
        visual
      })
    ).toEqual({ x: 460, y: 320 })
  })

  test("falls back to mapping screenshot_frame and pixel_click into desktop coordinates", () => {
    expect(
      nativeDesktopPoint({
        action: {
          action: NATIVE_ACTION.click,
          target: { pid: 10, window_id: 20 },
          observation: "obs-1",
          delivery: NATIVE_DELIVERY.background,
          element: "e2"
        },
        visual
      })
    ).toEqual({ x: 800, y: 400 })

    expect(
      nativeDesktopPoint({
        action: {
          action: NATIVE_ACTION.pixel_click,
          target: { pid: 10, window_id: 20 },
          observation: "obs-1",
          delivery: NATIVE_DELIVERY.foreground,
          capture: "cap-1",
          x: 500,
          y: 250
        },
        visual
      })
    ).toEqual({ x: 1200, y: 600 })
  })
})
