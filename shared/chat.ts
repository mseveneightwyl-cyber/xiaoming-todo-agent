import { z } from "zod";

const taskSelectionSchema = z
  .object({
    refs: z.array(z.string().regex(/^[a-f0-9]{24}$/u)).min(1),
    action: z.enum(["complete", "delete", "reopen"]).optional(),
    titles: z.array(z.string()).optional(),
    source: z.enum(["created", "cancelled"]).optional(),
    condition: z.enum(["pending", "done"]).optional(),
    confirmAll: z.literal(true).optional(),
  })
  .refine(({ refs, titles }) => !titles || refs.length === titles.length);

const content = z.string().trim().min(1);
const messageSchema = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), content, selection: z.never().optional() }),
  z.object({ role: z.literal("assistant"), content, selection: taskSelectionSchema.optional() }),
]);

export type TaskSelection = z.infer<typeof taskSelectionSchema>;
export type ChatMessage = z.infer<typeof messageSchema>;

export interface ChatReply {
  reply: string;
  selection?: TaskSelection;
}

export const chatRequestSchema = z.object({
  messages: z
    .array(messageSchema)
    .min(1)
    .refine((messages) => messages.at(-1)?.role === "user"),
});
