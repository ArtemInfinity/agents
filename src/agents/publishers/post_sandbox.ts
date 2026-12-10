import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { messagesTable, postsTable } from '@/db/schema';
import {
  type IPublisher,
  type PostPayloadInput,
  PostPayloadSchema,
  type PublishResult,
} from './types';

/**
 * Local Telegram Channel Simulator Adapter.
 * Validates outgoing posts via Zod, strips HTML/code blocks, and persists
 * simulated posts into PostgreSQL (`posts` table with `target = 'sandbox'`).
 */
export class SandboxPublisher implements IPublisher {
  public readonly target = 'sandbox' as const;

  public async publish(input: PostPayloadInput): Promise<PublishResult> {
    const parsed = PostPayloadSchema.safeParse({
      ...input,
      target: this.target,
    });

    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return {
        success: false,
        error: firstIssue ? firstIssue.message : 'Invalid post payload.',
      };
    }

    const data = parsed.data;

    try {
      const now = new Date();
      const simulatedTelegramId = `sandbox_${Date.now()}`;

      const createdPost = await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(postsTable)
          .values({
            userId: data.userId ?? null,
            sourceMessageId: data.sourceMessageId ?? null,
            target: this.target,
            channelTitle: data.channelTitle,
            channelChatId: data.channelChatId ?? '@local_sandbox',
            text: data.text,
            imageUrl: data.imageUrl ?? null,
            status: data.status,
            telegramMessageId: simulatedTelegramId,
            agentTrace: data.agentTrace ?? null,
            scheduledFor: data.scheduledFor ?? null,
            publishedAt: now,
          })
          .returning();

        if (data.sourceMessageId) {
          await tx
            .update(messagesTable)
            .set({ postedAt: now.toISOString() })
            .where(eq(messagesTable.id, data.sourceMessageId));
        }

        return inserted;
      });

      return {
        success: true,
        postId: createdPost.id,
        target: this.target,
        status: createdPost.status,
        telegramMessageId: createdPost.telegramMessageId,
        publishedAt: createdPost.publishedAt,
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Database error while publishing to Sandbox.';
      return {
        success: false,
        error: message,
      };
    }
  }
}

export const sandboxPublisher = new SandboxPublisher();
