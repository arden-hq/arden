import { readFileSync } from "node:fs"

const MAGIC = 0x44565246
const HEADER_BYTES = 32
const SAMPLE_RATE = 16_000
const FRAME_LENGTH = 400
const FRAME_SHIFT = 160
const FFT_SIZE = 512
const NUM_BINS = FFT_SIZE / 2 + 1
const NUM_MELS = 80
const LOW_FREQ = 20
const HIGH_FREQ = SAMPLE_RATE / 2
const PREEMPH = 0.97
const LOG_FLOOR = 1.1920929e-7

const LAYERS = 8
const HIDDEN = 256
const PROJ = 128
const LOOKBACK = 20
const CACHE_LEN = LOOKBACK - 1

const f32At = (arr: Float32Array, index: number): number => arr[index] ?? 0
const u16At = (arr: Uint16Array, index: number): number => arr[index] ?? 0
const i16At = (arr: Int16Array, index: number): number => arr[index] ?? 0
const i32At = (arr: Int32Array, index: number): number => arr[index] ?? 0

export interface FireRedVadWeights {
  readonly cmvnMean: Float32Array
  readonly cmvnInvStd: Float32Array
  readonly fc1Weight: Float32Array
  readonly fc1Bias: Float32Array
  readonly fc2Weight: Float32Array
  readonly fc2Bias: Float32Array
  readonly fsmn1Filter: Float32Array
  readonly blocks: readonly {
    readonly fc1Weight: Float32Array
    readonly fc1Bias: Float32Array
    readonly fc2Weight: Float32Array
    readonly filter: Float32Array
  }[]
  readonly dnnWeight: Float32Array
  readonly dnnBias: Float32Array
  readonly outWeight: Float32Array
  readonly outBias: number
}

const DEFAULT_WEIGHTS_PATH = new URL("./firered-stream-vad.bin", import.meta.url)

let cachedDefaultWeights: FireRedVadWeights | undefined

export function loadFireRedVadWeights(
  filePath: URL | string = DEFAULT_WEIGHTS_PATH
): FireRedVadWeights {
  if (filePath === DEFAULT_WEIGHTS_PATH && cachedDefaultWeights !== undefined) {
    return cachedDefaultWeights
  }
  const buf = readFileSync(filePath)
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (buf.byteLength < HEADER_BYTES || view.getUint32(0, true) !== MAGIC) {
    throw new Error("Invalid FireRedVAD weights header")
  }
  const version = view.getUint32(4, true)
  const idim = view.getUint32(8, true)
  const layers = view.getUint32(12, true)
  const hidden = view.getUint32(16, true)
  const proj = view.getUint32(20, true)
  const lookback = view.getUint32(24, true)
  const odim = view.getUint32(28, true)
  if (
    version !== 1 ||
    idim !== NUM_MELS ||
    layers !== LAYERS ||
    hidden !== HIDDEN ||
    proj !== PROJ ||
    lookback !== LOOKBACK ||
    odim !== 1
  ) {
    throw new Error(
      `Unsupported FireRedVAD config: v=${version} dims=${idim},${layers},${hidden},${proj},${lookback},${odim}`
    )
  }

  let offset = HEADER_BYTES
  const take = (count: number): Float32Array => {
    const bytes = count * 4
    if (offset + bytes > buf.byteLength) {
      throw new Error("Truncated FireRedVAD weights file")
    }
    const slice = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      slice[i] = view.getFloat32(offset + i * 4, true)
    }
    offset += bytes
    return slice
  }

  const cmvnMean = take(NUM_MELS)
  const cmvnInvStd = take(NUM_MELS)
  const fc1Weight = take(HIDDEN * NUM_MELS)
  const fc1Bias = take(HIDDEN)
  const fc2Weight = take(PROJ * HIDDEN)
  const fc2Bias = take(PROJ)
  const fsmn1Filter = take(PROJ * LOOKBACK)

  const blocks = Array.from({ length: LAYERS - 1 }, () => ({
    fc1Weight: take(HIDDEN * PROJ),
    fc1Bias: take(HIDDEN),
    fc2Weight: take(PROJ * HIDDEN),
    filter: take(PROJ * LOOKBACK)
  }))

  const dnnWeight = take(HIDDEN * PROJ)
  const dnnBias = take(HIDDEN)
  const outWeight = take(HIDDEN)
  const outBiasArr = take(1)
  const weights: FireRedVadWeights = {
    cmvnMean,
    cmvnInvStd,
    fc1Weight,
    fc1Bias,
    fc2Weight,
    fc2Bias,
    fsmn1Filter,
    blocks,
    dnnWeight,
    dnnBias,
    outWeight,
    outBias: f32At(outBiasArr, 0)
  }
  if (filePath === DEFAULT_WEIGHTS_PATH) {
    cachedDefaultWeights = weights
  }
  return weights
}

const POVEY_WINDOW = (() => {
  const w = new Float32Array(FRAME_LENGTH)
  const scale = (2 * Math.PI) / (FRAME_LENGTH - 1)
  for (let i = 0; i < FRAME_LENGTH; i++) {
    w[i] = (0.5 - 0.5 * Math.cos(scale * i)) ** 0.85
  }
  return w
})()

const BIT_REV = (() => {
  const rev = new Uint16Array(FFT_SIZE)
  const bits = 9
  for (let i = 0; i < FFT_SIZE; i++) {
    let x = i
    let r = 0
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1)
      x >>= 1
    }
    rev[i] = r
  }
  return rev
})()

const FFT_COS = (() => {
  const table = new Float32Array(FFT_SIZE / 2)
  for (let i = 0; i < FFT_SIZE / 2; i++) {
    table[i] = Math.cos((-2 * Math.PI * i) / FFT_SIZE)
  }
  return table
})()

const FFT_SIN = (() => {
  const table = new Float32Array(FFT_SIZE / 2)
  for (let i = 0; i < FFT_SIZE / 2; i++) {
    table[i] = Math.sin((-2 * Math.PI * i) / FFT_SIZE)
  }
  return table
})()

interface MelFilter {
  readonly startBin: number
  readonly weights: Float32Array
}

const melScale = (freq: number): number => 1127 * Math.log(1 + freq / 700)

const MEL_FILTERS: readonly MelFilter[] = (() => {
  const melLow = melScale(LOW_FREQ)
  const melHigh = melScale(HIGH_FREQ)
  const melDelta = (melHigh - melLow) / (NUM_MELS + 1)
  const fftBinWidth = SAMPLE_RATE / FFT_SIZE
  const filters: MelFilter[] = []

  for (let m = 0; m < NUM_MELS; m++) {
    const leftMel = melLow + m * melDelta
    const centerMel = melLow + (m + 1) * melDelta
    const rightMel = melLow + (m + 2) * melDelta
    let firstBin = -1
    let lastBin = -1
    const raw = new Float32Array(NUM_BINS)
    for (let k = 0; k < NUM_BINS - 1; k++) {
      const freq = fftBinWidth * k
      const mel = melScale(freq)
      if (mel > leftMel && mel < rightMel) {
        const w =
          mel <= centerMel
            ? (mel - leftMel) / (centerMel - leftMel)
            : (rightMel - mel) / (rightMel - centerMel)
        raw[k] = w
        if (firstBin === -1) firstBin = k
        lastBin = k
      }
    }
    if (firstBin === -1) {
      filters.push({ startBin: 0, weights: new Float32Array(0) })
    } else {
      filters.push({
        startBin: firstBin,
        weights: raw.slice(firstBin, lastBin + 1)
      })
    }
  }
  return filters
})()

function fft512(re: Float32Array, im: Float32Array): void {
  for (let i = 0; i < FFT_SIZE; i++) {
    const j = u16At(BIT_REV, i)
    if (j > i) {
      const tr = f32At(re, i)
      re[i] = f32At(re, j)
      re[j] = tr
      const ti = f32At(im, i)
      im[i] = f32At(im, j)
      im[j] = ti
    }
  }
  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1
    const step = FFT_SIZE / size
    for (let i = 0; i < FFT_SIZE; i += size) {
      for (let k = 0; k < half; k++) {
        const idx = k * step
        const wr = f32At(FFT_COS, idx)
        const wi = f32At(FFT_SIN, idx)
        const u = i + k
        const v = u + half
        const rv = f32At(re, v)
        const iv = f32At(im, v)
        const vr = rv * wr - iv * wi
        const vi = rv * wi + iv * wr
        const ru = f32At(re, u)
        const iu = f32At(im, u)
        re[v] = ru - vr
        im[v] = iu - vi
        re[u] = ru + vr
        im[u] = iu + vi
      }
    }
  }
}

export class FireRedStreamVad {
  private readonly weights: FireRedVadWeights
  private readonly caches: readonly Float32Array[]
  private readonly cachePos: Int32Array
  private readonly sampleBuf: Float32Array
  private sampleLen = 0
  private readonly re = new Float32Array(FFT_SIZE)
  private readonly im = new Float32Array(FFT_SIZE)
  private readonly power = new Float32Array(NUM_BINS)
  private readonly feat = new Float32Array(NUM_MELS)
  private readonly hBuf = new Float32Array(HIDDEN)
  private readonly pBuf = new Float32Array(PROJ)
  private readonly mBuf = new Float32Array(PROJ)

  constructor(weights: FireRedVadWeights = loadFireRedVadWeights()) {
    this.weights = weights
    this.caches = Array.from({ length: LAYERS }, () => new Float32Array(PROJ * CACHE_LEN))
    this.cachePos = new Int32Array(LAYERS)
    this.sampleBuf = new Float32Array(FRAME_LENGTH + 16_384)
  }

  reset(): void {
    for (const c of this.caches) c.fill(0)
    this.cachePos.fill(0)
    this.sampleLen = 0
  }

  processInt16(pcm: Int16Array): number[] {
    const probs: number[] = []
    let offset = 0
    while (offset < pcm.length) {
      const space = this.sampleBuf.length - this.sampleLen
      const count = Math.min(space, pcm.length - offset)
      for (let i = 0; i < count; i++) {
        this.sampleBuf[this.sampleLen + i] = i16At(pcm, offset + i)
      }
      this.sampleLen += count
      offset += count

      let readPos = 0
      while (this.sampleLen - readPos >= FRAME_LENGTH) {
        this.extractFbank(readPos)
        probs.push(this.forwardFrame())
        readPos += FRAME_SHIFT
      }
      if (readPos > 0) {
        const remaining = this.sampleLen - readPos
        this.sampleBuf.copyWithin(0, readPos, this.sampleLen)
        this.sampleLen = remaining
      }
    }
    return probs
  }

  extractRawFbankFrame(frame: Int16Array): Float32Array {
    if (frame.length < FRAME_LENGTH) {
      throw new Error(`Expected at least ${FRAME_LENGTH} samples`)
    }
    for (let i = 0; i < FRAME_LENGTH; i++) {
      this.sampleBuf[i] = i16At(frame, i)
    }
    this.computeRawFbank(0)
    return this.feat.slice()
  }

  private computeRawFbank(start: number): void {
    let sum = 0
    for (let i = 0; i < FRAME_LENGTH; i++) {
      sum += f32At(this.sampleBuf, start + i)
    }
    const mean = sum / FRAME_LENGTH

    const re = this.re
    const im = this.im
    let prev = f32At(this.sampleBuf, start) - mean
    re[0] = prev * (1 - PREEMPH) * f32At(POVEY_WINDOW, 0)
    im[0] = 0
    for (let i = 1; i < FRAME_LENGTH; i++) {
      const cur = f32At(this.sampleBuf, start + i) - mean
      re[i] = (cur - PREEMPH * prev) * f32At(POVEY_WINDOW, i)
      im[i] = 0
      prev = cur
    }
    for (let i = FRAME_LENGTH; i < FFT_SIZE; i++) {
      re[i] = 0
      im[i] = 0
    }

    fft512(re, im)

    const power = this.power
    for (let k = 0; k < NUM_BINS; k++) {
      const r = f32At(re, k)
      const j = f32At(im, k)
      power[k] = r * r + j * j
    }

    const feat = this.feat
    for (let m = 0; m < NUM_MELS; m++) {
      const mf = MEL_FILTERS[m]
      if (mf === undefined) continue
      let energy = 0
      const w = mf.weights
      const base = mf.startBin
      for (let j = 0; j < w.length; j++) {
        energy += f32At(power, base + j) * f32At(w, j)
      }
      feat[m] = Math.log(energy > LOG_FLOOR ? energy : LOG_FLOOR)
    }
  }

  private extractFbank(start: number): void {
    this.computeRawFbank(start)
    const { cmvnMean, cmvnInvStd } = this.weights
    const feat = this.feat
    for (let m = 0; m < NUM_MELS; m++) {
      feat[m] = (f32At(feat, m) - f32At(cmvnMean, m)) * f32At(cmvnInvStd, m)
    }
  }

  private applyFsmn(
    layerIdx: number,
    p: Float32Array,
    filter: Float32Array,
    out: Float32Array
  ): void {
    const cache = this.caches[layerIdx]
    if (cache === undefined) return
    const pos = i32At(this.cachePos, layerIdx)
    for (let c = 0; c < PROJ; c++) {
      const fBase = c * LOOKBACK
      const cBase = c * CACHE_LEN
      const pc = f32At(p, c)
      let acc = pc + f32At(filter, fBase + CACHE_LEN) * pc
      for (let k = 0; k < CACHE_LEN; k++) {
        const ringIdx = (pos + k) % CACHE_LEN
        acc += f32At(filter, fBase + k) * f32At(cache, cBase + ringIdx)
      }
      out[c] = acc
      cache[cBase + pos] = pc
    }
    this.cachePos[layerIdx] = (pos + 1) % CACHE_LEN
  }

  private forwardFrame(): number {
    const w = this.weights
    const feat = this.feat
    const h = this.hBuf
    const p = this.pBuf
    const m = this.mBuf

    const fc1W = w.fc1Weight
    const fc1B = w.fc1Bias
    for (let i = 0; i < HIDDEN; i++) {
      const row = i * NUM_MELS
      let acc = f32At(fc1B, i)
      for (let j = 0; j < NUM_MELS; j += 4) {
        acc +=
          f32At(fc1W, row + j) * f32At(feat, j) +
          f32At(fc1W, row + j + 1) * f32At(feat, j + 1) +
          f32At(fc1W, row + j + 2) * f32At(feat, j + 2) +
          f32At(fc1W, row + j + 3) * f32At(feat, j + 3)
      }
      h[i] = acc > 0 ? acc : 0
    }

    const fc2W = w.fc2Weight
    const fc2B = w.fc2Bias
    for (let i = 0; i < PROJ; i++) {
      const row = i * HIDDEN
      let acc = f32At(fc2B, i)
      for (let j = 0; j < HIDDEN; j += 4) {
        acc +=
          f32At(fc2W, row + j) * f32At(h, j) +
          f32At(fc2W, row + j + 1) * f32At(h, j + 1) +
          f32At(fc2W, row + j + 2) * f32At(h, j + 2) +
          f32At(fc2W, row + j + 3) * f32At(h, j + 3)
      }
      p[i] = acc > 0 ? acc : 0
    }
    this.applyFsmn(0, p, w.fsmn1Filter, m)

    for (let b = 0; b < LAYERS - 1; b++) {
      const blk = w.blocks[b]
      const cache = this.caches[b + 1]
      if (blk === undefined || cache === undefined) continue
      const bFc1W = blk.fc1Weight
      const bFc1B = blk.fc1Bias
      for (let i = 0; i < HIDDEN; i++) {
        const row = i * PROJ
        let acc = f32At(bFc1B, i)
        for (let j = 0; j < PROJ; j += 4) {
          acc +=
            f32At(bFc1W, row + j) * f32At(m, j) +
            f32At(bFc1W, row + j + 1) * f32At(m, j + 1) +
            f32At(bFc1W, row + j + 2) * f32At(m, j + 2) +
            f32At(bFc1W, row + j + 3) * f32At(m, j + 3)
        }
        h[i] = acc > 0 ? acc : 0
      }
      const bFc2W = blk.fc2Weight
      for (let i = 0; i < PROJ; i++) {
        const row = i * HIDDEN
        let acc = 0
        for (let j = 0; j < HIDDEN; j += 4) {
          acc +=
            f32At(bFc2W, row + j) * f32At(h, j) +
            f32At(bFc2W, row + j + 1) * f32At(h, j + 1) +
            f32At(bFc2W, row + j + 2) * f32At(h, j + 2) +
            f32At(bFc2W, row + j + 3) * f32At(h, j + 3)
        }
        p[i] = acc
      }
      const pos = i32At(this.cachePos, b + 1)
      const flt = blk.filter
      for (let c = 0; c < PROJ; c++) {
        const fBase = c * LOOKBACK
        const cBase = c * CACHE_LEN
        const pc = f32At(p, c)
        let acc = pc + f32At(flt, fBase + CACHE_LEN) * pc
        for (let k = 0; k < CACHE_LEN; k++) {
          const ringIdx = (pos + k) % CACHE_LEN
          acc += f32At(flt, fBase + k) * f32At(cache, cBase + ringIdx)
        }
        m[c] = f32At(m, c) + acc
        cache[cBase + pos] = pc
      }
      this.cachePos[b + 1] = (pos + 1) % CACHE_LEN
    }

    let logit = w.outBias
    const dnnW = w.dnnWeight
    const dnnB = w.dnnBias
    const outW = w.outWeight
    for (let i = 0; i < HIDDEN; i++) {
      const row = i * PROJ
      let acc = f32At(dnnB, i)
      for (let j = 0; j < PROJ; j += 4) {
        acc +=
          f32At(dnnW, row + j) * f32At(m, j) +
          f32At(dnnW, row + j + 1) * f32At(m, j + 1) +
          f32At(dnnW, row + j + 2) * f32At(m, j + 2) +
          f32At(dnnW, row + j + 3) * f32At(m, j + 3)
      }
      if (acc > 0) {
        logit += f32At(outW, i) * acc
      }
    }
    return 1 / (1 + Math.exp(-logit))
  }
}

export interface SpeechGateOptions {
  readonly sampleRate?: number
  readonly threshold?: number
  readonly minSpeechMs?: number
  readonly preSpeechMs?: number
  readonly hangoverMs?: number
}

export type SpeechGateEvent =
  | { readonly kind: "audio"; readonly pcm: Int16Array }
  | { readonly kind: "speech_end" }

export class SpeechGate {
  private readonly vad: FireRedStreamVad
  private readonly sampleRate: number
  private readonly threshold: number
  private readonly minSpeechFrames: number
  private readonly preFrames: number
  private readonly hangFrames: number
  private readonly frameSamples: number
  private readonly ring: Int16Array[] = []
  private readonly candidate: Int16Array[] = []
  private readonly pending: Int16Array[] = []
  private pendingSamples = 0
  private inSpeech = false
  private silentFrames = 0
  private lastProbability = 0

  constructor(options: SpeechGateOptions = {}, weights?: FireRedVadWeights) {
    this.vad = new FireRedStreamVad(weights)
    this.sampleRate = options.sampleRate ?? 24_000
    if (this.sampleRate !== 16_000 && this.sampleRate !== 24_000) {
      throw new Error(`SpeechGate supports 16000 or 24000 Hz, got ${this.sampleRate}`)
    }
    this.threshold = options.threshold ?? 0.35
    this.minSpeechFrames = Math.max(1, Math.round((options.minSpeechMs ?? 80) / 10))
    this.preFrames = Math.max(0, Math.round((options.preSpeechMs ?? 250) / 10))
    this.hangFrames = Math.max(1, Math.round((options.hangoverMs ?? 450) / 10))
    this.frameSamples = Math.round(this.sampleRate / 100)
  }

  get active(): boolean {
    return this.inSpeech
  }

  get prob(): number {
    return this.lastProbability
  }

  reset(): void {
    this.vad.reset()
    this.ring.length = 0
    this.candidate.length = 0
    this.pending.length = 0
    this.pendingSamples = 0
    this.inSpeech = false
    this.silentFrames = 0
    this.lastProbability = 0
  }

  private pushRing(frame: Int16Array): void {
    if (this.preFrames <= 0) return
    this.ring.push(frame)
    while (this.ring.length > this.preFrames) {
      this.ring.shift()
    }
  }

  push(pcm: Int16Array): SpeechGateEvent[] {
    if (pcm.length === 0) return []
    this.pending.push(pcm)
    this.pendingSamples += pcm.length

    const events: SpeechGateEvent[] = []
    const speechChunks: Int16Array[] = []

    while (this.pendingSamples >= this.frameSamples) {
      const frame = this.takeFrame()
      const vadFrame = this.sampleRate === 16_000 ? frame : downsample24kTo16k(frame)
      const probs = this.vad.processInt16(vadFrame)
      const maxProb = probs.length > 0 ? Math.max(...probs) : 0
      this.lastProbability = maxProb

      if (maxProb >= this.threshold) {
        this.silentFrames = 0
        if (this.inSpeech) {
          speechChunks.push(frame)
        } else {
          this.candidate.push(frame)
          if (this.candidate.length >= this.minSpeechFrames) {
            this.inSpeech = true
            for (const pre of this.ring) speechChunks.push(pre)
            this.ring.length = 0
            for (const c of this.candidate) speechChunks.push(c)
            this.candidate.length = 0
          }
        }
      } else if (this.inSpeech) {
        this.silentFrames += 1
        speechChunks.push(frame)
        if (this.silentFrames >= this.hangFrames) {
          this.inSpeech = false
          this.silentFrames = 0
          if (speechChunks.length > 0) {
            events.push({ kind: "audio", pcm: concatInt16(speechChunks) })
            speechChunks.length = 0
          }
          events.push({ kind: "speech_end" })
        }
      } else {
        if (this.candidate.length > 0) {
          for (const c of this.candidate) this.pushRing(c)
          this.candidate.length = 0
        }
        this.pushRing(frame)
      }
    }

    if (speechChunks.length > 0) {
      events.push({ kind: "audio", pcm: concatInt16(speechChunks) })
    }
    return events
  }

  flush(): SpeechGateEvent[] {
    this.candidate.length = 0
    if (!this.inSpeech) return []
    this.inSpeech = false
    this.silentFrames = 0
    return [{ kind: "speech_end" }]
  }

  private takeFrame(): Int16Array {
    const out = new Int16Array(this.frameSamples)
    let written = 0
    while (written < this.frameSamples) {
      const head = this.pending[0]
      if (head === undefined) break
      const need = this.frameSamples - written
      if (head.length <= need) {
        out.set(head, written)
        written += head.length
        this.pending.shift()
      } else {
        out.set(head.subarray(0, need), written)
        this.pending[0] = head.subarray(need)
        written += need
      }
    }
    this.pendingSamples -= this.frameSamples
    return out
  }
}

export function downsample24kTo16k(pcm24k: Int16Array): Int16Array {
  const n = pcm24k.length
  const outLen = Math.floor((n * 2) / 3)
  const out = new Int16Array(outLen)
  const lp = (idx: number): number => {
    const prev = idx > 0 ? i16At(pcm24k, idx - 1) : i16At(pcm24k, 0)
    const cur = i16At(pcm24k, idx)
    const next = idx + 1 < n ? i16At(pcm24k, idx + 1) : cur
    return 0.25 * prev + 0.5 * cur + 0.25 * next
  }
  for (let i = 0; i < outLen; i++) {
    const pos = i * 1.5
    const idx = Math.floor(pos)
    const frac = pos - idx
    const s0 = lp(idx)
    const s1 = idx + 1 < n ? lp(idx + 1) : s0
    out[i] = Math.round(s0 + (s1 - s0) * frac)
  }
  return out
}

function concatInt16(chunks: readonly Int16Array[]): Int16Array {
  let total = 0
  for (const c of chunks) total += c.length
  const out = new Int16Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.length
  }
  return out
}
