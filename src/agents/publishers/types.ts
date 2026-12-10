import { z } from 'zod';
import type { AgentTraceMetadata } from '@/db/schema';

// Maximum character limit allowed by Telegram Bot API for a standard text message
export const TELEGRAM_MAX_TEXT_LENGTH = 4096;

// Supported publishing destinations matching `postsTable.target` in src/db/schema.ts
export const PUBLISH_TARGETS = ['sandbox', 'telegram'] as const;

// Lifecycle states matching `postsTable.status` in src/db/schema.ts
export const POST_STATUSES = ['DRAFT', 'SCHEDULED', 'PUBLISHED', 'FAILED'] as const;

/**
 * Deterministically strips Markdown fenced code blocks, inline backticks,
 * and HTML/XML tags from outgoing text before saving to DB or sending to Telegram.
 * Enforces the OWASP 2026 "Zero Code/HTML Output" guardrail in TypeScript code.
 */
export function sanitizePostText(rawText: string): string {
  return rawText
    // 1. Remove multi-line fenced code blocks (e.g., ```ts ... ```) completely
    .replace(/```[\s\S]*?```/g, '')
    // 2. Unwrap inline backtick formatting while preserving the inner text
    .replace(/`([^`]+)`/g, '$1')
    // 3. Strip all HTML/XML tags (e.g., <script>, <b>, <div>)
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    // 4. Collapse 3+ consecutive newlines into a clean double-newline paragraph break
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Runtime validation schema for multi-agent telemetry stored in `posts.agent_trace` (jsonb).
 * Field names strictly match the `AgentTraceMetadata` interface in src/db/schema.ts.
 */
export const AgentTraceSchema: z.ZodType<AgentTraceMetadata> = z.object({
  analystTopic: z.string().optional(),
  writerModel: z.string().min(1),
  editorChanges: z.string().optional(),
  tokensUsed: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  aiDisclosureAdded: z.boolean().optional(),
});

/**
 * Runtime validation & sanitization contract for any post entering a Publisher Adapter.
 * Automatically sanitizes `text`, validates Telegram length limits, and enforces
 * `scheduledFor` when status is `SCHEDULED`.
 */
export const PostPayloadSchema = z
  .object({
    userId: z.number().int().positive().nullable().optional(),
    sourceMessageId: z.number().int().positive().nullable().optional(),
    target: z.enum(PUBLISH_TARGETS).default('sandbox'),
    channelTitle: z.string().min(1).max(128).default('My Telegram Channel'),
    channelChatId: z.string().min(1).max(128).nullable().optional(),
    text: z
      .string()
      .transform((val) => sanitizePostText(val))
      .refine((val) => val.length > 0, {
        message: 'Post text cannot be empty after sanitization.',
      })
      .refine((val) => val.length <= TELEGRAM_MAX_TEXT_LENGTH, {
        message: `Post text exceeds Telegram limit of ${TELEGRAM_MAX_TEXT_LENGTH} characters.`,
      }),
    imageUrl: z.string().url().nullable().optional(),
    // Fail-safe default: posts stay as DRAFT unless explicitly marked PUBLISHED or SCHEDULED
    status: z.enum(POST_STATUSES).default('DRAFT'),
    scheduledFor: z.coerce.date().nullable().optional(),
    agentTrace: AgentTraceSchema.nullable().optional(),
  })
  .refine(
    (data) => !(data.status === 'SCHEDULED' && !data.scheduledFor),
    {
      message: 'scheduledFor timestamp is required when status is SCHEDULED.',
      path: ['scheduledFor'],
    },
  );

  // Raw input type accepted by `PostPayloadSchema.parse()` (before defaults and transforms)
export type PostPayloadInput = z.input<typeof PostPayloadSchema>;

// Clean, validated output type produced by `PostPayloadSchema.parse()`
export type PostPayload = z.output<typeof PostPayloadSchema>;

// Derived union types for targets and statuses
export type PublishTarget = (typeof PUBLISH_TARGETS)[number];
export type PostStatus = (typeof POST_STATUSES)[number];

/**
 * Standardized result returned by any Publisher Adapter (`post_sandbox.ts` or `post_telegram.ts`).
 */
export type PublishResult =
  | {
      success: true;
      postId: number;
      target: PublishTarget;
      status: PostStatus;
      telegramMessageId?: string | null;
      publishedAt: Date;
    }
  | {
      success: false;
      error: string;
    };

/**
 * Unified Adapter Interface implemented by both the local Sandbox simulator
 * and the future production Telegram Bot API publisher.
 */
export interface IPublisher {
  publish(input: PostPayloadInput): Promise<PublishResult>;
}
