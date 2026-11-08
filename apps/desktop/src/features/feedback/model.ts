import { z } from "zod";

export const MAX_CAPTURES = 3;
export const MAX_NOTES = 50;

const coordinate = z.number().finite().min(0).max(1);
const regionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("point"), x: coordinate, y: coordinate }),
  z.object({
    kind: z.literal("area"),
    x: coordinate,
    y: coordinate,
    width: coordinate.positive(),
    height: coordinate.positive()
  })
]);
export type Region = z.infer<typeof regionSchema>;
const reportSchema = z.object({
  id: z.uuid(),
  comment: z.string().max(4000),
  email: z.string().max(254),
  category: z.enum(["general", "bug", "idea"]),
  annotations: z
    .array(
      z.object({
        screenshot: z
          .number()
          .int()
          .min(0)
          .max(MAX_CAPTURES - 1),
        comment: z.string().max(1000),
        region: regionSchema.optional()
      })
    )
    .max(MAX_NOTES)
    .default([]),
  screenshots: z
    .array(
      z
        .string()
        .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/)
        .max(1400000)
    )
    .max(MAX_CAPTURES),
  withDiagnostics: z.boolean().optional(),
  problem: z
    .object({
      reason: z.string().regex(/^[a-z_]{1,64}$/),
      detail: z.string().max(1000),
      log: z.array(z.string()).max(200).nullable()
    })
    .optional()
});
export type Report = z.infer<typeof reportSchema>;
export interface FeedbackReceipt {
  id: string;
  comment: string;
  createdAt: string;
  status: "pending" | "sent";
}
interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** @internal */
export interface FeedbackBridge {
  list: () => Promise<FeedbackReceipt[]>;
  submit: (report: Report) => Promise<FeedbackReceipt>;
  retry: (id: string) => Promise<FeedbackReceipt>;
  remove: (id: string) => Promise<void>;
  capture: (area: Area) => Promise<string>;
  problemLog: () => Promise<string[]>;
}

const noteSchema = z.object({
  capture: z
    .number()
    .int()
    .min(0)
    .max(MAX_CAPTURES - 1),
  region: regionSchema,
  comment: z.string().max(1000)
});
export type FeedbackNote = z.infer<typeof noteSchema>;
export const feedbackDraftSchema = z.object({
  id: z.uuid(),
  comment: z.string().max(4000),
  email: z.string().max(254),
  category: z.enum(["general", "bug", "idea"]),
  captures: z.array(z.string().max(1400000)).max(MAX_CAPTURES).default([]),
  notes: z.array(noteSchema).max(MAX_NOTES).default([])
});
export type FeedbackDraft = z.infer<typeof feedbackDraftSchema>;
export function emptyFeedbackDraft(): FeedbackDraft {
  return {
    id: crypto.randomUUID(),
    comment: "",
    email: "",
    category: "general",
    captures: [],
    notes: []
  };
}

export function compileFeedback(draft: FeedbackDraft): Report {
  const screenshots: string[] = [];
  for (const capture of draft.captures)
    if (!screenshots.includes(capture)) screenshots.push(capture);
  return {
    id: draft.id,
    category: draft.category,
    email: draft.email.trim(),
    screenshots,
    comment: draft.comment.trim(),
    annotations: draft.notes.flatMap((note) => {
      const image = draft.captures[note.capture];
      if (image === undefined) return [];
      return [
        {
          screenshot: screenshots.indexOf(image),
          comment: note.comment.trim(),
          region: note.region
        }
      ];
    })
  };
}

export function hasSomethingToSend(draft: FeedbackDraft): boolean {
  return Boolean(draft.comment.trim() || draft.notes.some((note) => note.comment.trim()));
}
