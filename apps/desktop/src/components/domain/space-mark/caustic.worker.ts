import { after } from "@/lib/dom/schedule";
import { CAUSTIC_FRAGMENT } from "./causticShader";
import type { MarkFrame, MarkWorkerRequest } from "./causticFrames";
import { findFrame, frameKey, keepFrame, loadFrames } from "./causticCache";
import {
  MARK_BLEED,
  MARK_LENS_REACH,
  MARK_WORKER_REQUEST_KIND
} from "@/components/domain/space-mark/causticFrames";

interface Gl {
  readonly gl: WebGLRenderingContext;
  readonly canvas: OffscreenCanvas;
  readonly uniforms: Uniforms;
}

type Uniforms = Record<
  | "u_res"
  | "u_time"
  | "u_phase"
  | "u_ss"
  | "u_theme"
  | "u_px"
  | "uK"
  | "uGain"
  | "uFringe"
  | "uHue"
  | "uInkC"
  | "uZoom"
  | "uSplit"
  | "uSharp"
  | "uMedium"
  | "uGather"
  | "uBlur"
  | "uSheen"
  | "uSheenPos"
  | "uGlint"
  | "uLight"
  | "uAim"
  | "uShiftV"
  | "uTurn"
  | "uSpecCol",
  WebGLUniformLocation | null
>;

const locateUniforms = (gl: WebGLRenderingContext, program: WebGLProgram): Uniforms => {
  const at = (name: string) => gl.getUniformLocation(program, name);
  return {
    u_res: at("u_res"),
    u_time: at("u_time"),
    u_phase: at("u_phase"),
    u_ss: at("u_ss"),
    u_theme: at("u_theme"),
    u_px: at("u_px"),
    uK: at("uK"),
    uGain: at("uGain"),
    uFringe: at("uFringe"),
    uHue: at("uHue"),
    uInkC: at("uInkC"),
    uZoom: at("uZoom"),
    uSplit: at("uSplit"),
    uSharp: at("uSharp"),
    uMedium: at("uMedium"),
    uGather: at("uGather"),
    uBlur: at("uBlur"),
    uSheen: at("uSheen"),
    uSheenPos: at("uSheenPos"),
    uGlint: at("uGlint"),
    uLight: at("uLight"),
    uAim: at("uAim"),
    uShiftV: at("uShiftV"),
    uTurn: at("uTurn"),
    uSpecCol: at("uSpecCol")
  };
};

let context: Gl | undefined;

const targets = new Map<
  number,
  { canvas: OffscreenCanvas; context: ImageBitmapRenderingContext }
>();
self.addEventListener("message", (event: MessageEvent<MarkWorkerRequest>) => {
  const request = event.data;
  switch (request.kind) {
    case MARK_WORKER_REQUEST_KIND.mount: {
      const context = request.canvas.getContext("bitmaprenderer");
      if (context) targets.set(request.id, { canvas: request.canvas, context });
      return;
    }
    case MARK_WORKER_REQUEST_KIND.remove:
      targets.delete(request.id);
      return;
    case MARK_WORKER_REQUEST_KIND.warm: {
      void loadFrames();
      context ??= createGl();
      context?.gl.drawArrays(context.gl.TRIANGLES, 0, 3);
      return;
    }
    case MARK_WORKER_REQUEST_KIND.draw:
      drawing = drawing.then(() => drawBatch(request.frames)).catch(rethrowLater);
      return;
  }
});

let drawing: Promise<void> = Promise.resolve();

function keepLater(key: string, canvas: OffscreenCanvas): void {
  after(150, () => void keepFrame(key, canvas));
}

function rethrowLater(error: unknown): void {
  after(0, () => {
    throw error;
  });
}

const hueVec = new Float32Array(3);
const specVec = new Float32Array(3);
const inkVec = new Float32Array(3);
const WHITE = new Float32Array([1, 1, 1]);
let ascending = true;

async function drawBatch(frames: readonly MarkFrame[]): Promise<void> {
  context ??= createGl();
  if (!context) throw new Error("Space mark WebGL context unavailable");
  const up = ascending;
  ascending = !ascending;
  const ordered = frames.toSorted((left, right) => (up ? left.px - right.px : right.px - left.px));
  for (const frame of ordered) {
    const target = targets.get(frame.id);
    if (!target) continue;
    const key = frame.first ? frameKey(frame) : undefined;
    const kept = key === undefined ? undefined : findFrame(key);
    if (kept) {
      const bitmap = await createImageBitmap(kept, { premultiplyAlpha: "premultiply" });
      if (target.canvas.width !== frame.px || target.canvas.height !== frame.px) {
        target.canvas.width = frame.px;
        target.canvas.height = frame.px;
      }
      target.context.transferFromImageBitmap(bitmap);
      continue;
    }
    const { gl: g, canvas, uniforms: u } = context;
    const { px, width, density, dark, time, phase, tint, ink, lens, cues } = frame;
    if (canvas.width !== px || canvas.height !== px) {
      canvas.width = px;
      canvas.height = px;
    }
    g.viewport(0, 0, px, px);
    g.clearColor(0, 0, 0, 0);
    g.clear(g.COLOR_BUFFER_BIT);
    g.uniform2f(u.u_res, px, px);
    g.uniform1f(u.u_time, time);
    g.uniform1f(u.u_phase, phase);
    g.uniform1f(u.u_ss, density >= 2 ? 1 : 2);
    g.uniform1f(u.u_theme, dark ? 0 : 1);
    g.uniform1f(u.u_px, width / MARK_BLEED);
    g.uniform1f(u.uK, MARK_LENS_REACH);
    g.uniform1f(u.uGain, cues.gain);
    g.uniform1f(u.uFringe, cues.fringe);
    const top = Math.max(tint[0], tint[1], tint[2]);
    for (let index = 0; index < 3; index++) {
      const hue = (tint[index] ?? 0) / top;
      hueVec[index] = hue ** 1.8;
      specVec[index] = 1 + (hue - 1) * 0.3;
      inkVec[index] = ink[index] ?? 0;
    }
    g.uniform3fv(u.uHue, hueVec);
    g.uniform3fv(u.uSpecCol, dark ? specVec : WHITE);
    g.uniform3fv(u.uInkC, inkVec);
    g.uniform1f(u.uZoom, lens.zoom);
    g.uniform1f(u.uSplit, lens.split);
    g.uniform1f(u.uSharp, lens.sharp);
    g.uniform1f(u.uMedium, frame.medium);
    g.uniform1f(u.uGather, cues.gather);
    g.uniform1f(u.uBlur, cues.blur);
    g.uniform1f(u.uSheen, cues.sheen);
    g.uniform1f(u.uSheenPos, cues.sheenPos);
    g.uniform1f(u.uGlint, cues.glint);
    g.uniform1f(u.uLight, cues.light);
    g.uniform2fv(u.uAim, cues.aim);
    g.uniform2fv(u.uShiftV, cues.shift);
    g.uniform2fv(u.uTurn, cues.turn);
    g.drawArrays(g.TRIANGLES, 0, 3);
    if (target.canvas.width !== px || target.canvas.height !== px) {
      target.canvas.width = px;
      target.canvas.height = px;
    }
    target.context.transferFromImageBitmap(canvas.transferToImageBitmap());
    if (key !== undefined) keepLater(key, target.canvas);
  }
  self.postMessage("drawn");
}

function createGl(): Gl | undefined {
  if (typeof OffscreenCanvas === "undefined") return undefined;
  const canvas = new OffscreenCanvas(1, 1);
  const gl = canvas.getContext("webgl", { premultipliedAlpha: true });
  if (!gl) return undefined;
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    context = undefined;
  });
  const shader = (type: number, source: string) => {
    const made = gl.createShader(type);
    if (!made) return undefined;
    gl.shaderSource(made, source);
    gl.compileShader(made);
    return gl.getShaderParameter(made, gl.COMPILE_STATUS) ? made : undefined;
  };
  const vertex = shader(
    gl.VERTEX_SHADER,
    "attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }"
  );
  const fragment = shader(gl.FRAGMENT_SHADER, CAUSTIC_FRAGMENT);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return undefined;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.bindAttribLocation(program, 0, "p");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return undefined;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  return { gl, canvas, uniforms: locateUniforms(gl, program) };
}
