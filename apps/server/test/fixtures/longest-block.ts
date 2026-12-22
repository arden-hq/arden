import { sleep } from "@arden-hq/std/sleep"
import { every } from "@arden-hq/std/timer"

export const MAX_BLOCK_MS = 50

export const longestBlockMs = async (work: () => unknown): Promise<number> => {
  let last = performance.now()
  let longest = 0
  const timer = every(1, () => {
    const now = performance.now()
    longest = Math.max(longest, now - last)
    last = now
  })
  await sleep(5)
  longest = 0
  try {
    await work()
    await sleep(5)
  } finally {
    timer.cancel()
  }
  return longest
}
