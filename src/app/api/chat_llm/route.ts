import {
  streamText,
  convertToModelMessages,
  toUIMessageStream,
  createUIMessageStreamResponse,
  type UIMessage,
  type ModelMessage,
} from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { z } from 'zod';
import { asc, desc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { chatsTable, messagesTable } from '@/db/schema';

// Configure OpenAI-compatible client pointing to local Ollama instance
const aiProvider = createOpenAI({
  baseURL: process.env.AI_BASE_URL || 'http://localhost:11434/v1',
  apiKey: process.env.AI_API_KEY || 'ollama',
});

// Maximum execution time in seconds for streaming responses
export const maxDuration = 30;

// System instruction tailored for English Telegram channel post drafting
const SYSTEM_PROMPT = [
  'You are an expert Telegram Content Writer for English-speaking solo entrepreneurs and creators.',
  'Always communicate in English and write ready-to-publish Telegram channel posts in English.',
  'Keep posts concise, engaging, and structured with clean line breaks.',
  'Never generate programming code, scripts, HTML, or XML/tool tags.',
].join(' ');

// Runtime validation schema for incoming POST chat payloads
const postBodySchema = z.object({
  messages: z.array(z.custom<UIMessage>()).min(1, 'At least one message is required'),
  chatId: z.union([z.number(), z.string(), z.null()]).optional(),
});
/**
 * Extracts concatenated plain text from a UIMessage's `parts` array.
 */
function extractMessageText(message: UIMessage): string {
  if (!Array.isArray(message.parts)) {
    return '';
  }

  return message.parts
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

/**
 * Filters and normalizes conversation history into clean user/assistant ModelMessages
 * before sending them to the local Ollama model.
 */
function sanitizeModelMessages(rawMessages: ModelMessage[]): ModelMessage[] {
  if (!Array.isArray(rawMessages)) {
    return [];
  }

  return rawMessages
    .filter((msg) => msg && (msg.role === 'user' || msg.role === 'assistant'))
    .map((msg) => {
      const text =
        typeof msg.content === 'string'
          ? msg.content
          : Array.isArray(msg.content)
            ? msg.content
                .map((part) => ('text' in part && typeof part.text === 'string' ? part.text : ''))
                .join('')
            : '';

      return {
        role: msg.role,
        content: text.trim(),
      };
    })
    .filter((msg) => msg.content.length > 0);
}
/**
 * GET /api/chat_llm
 * Returns all saved chat sessions, and if `chatId` is provided,
 * loads the ordered message history with `postedAt` metadata.
 */
export async function GET(req: Request): Promise<Response> {
  try {
    const { searchParams } = new URL(req.url);
    const chatIdParam = searchParams.get('chatId');

    const chats = await db
      .select({
        id: chatsTable.id,
        title: chatsTable.title,
        createdAt: chatsTable.createdAt,
      })
      .from(chatsTable)
      .orderBy(desc(chatsTable.id));

    if (!chatIdParam) {
      return Response.json({ chats, messages: [] });
    }

    const chatId = Number(chatIdParam);
    if (!Number.isInteger(chatId) || chatId <= 0) {
      return Response.json({ error: 'Invalid chatId parameter' }, { status: 400 });
    }

    const rows = await db
      .select()
      .from(messagesTable)
      .where(eq(messagesTable.chatId, chatId))
      .orderBy(asc(messagesTable.id));

    const uiMessages = rows
      .filter((row) => row.content.trim().length > 0)
      .map((row) => ({
        id: String(row.id),
        role: row.role as 'user' | 'assistant',
        parts: [{ type: 'text' as const, text: row.content }],
        metadata: { postedAt: row.postedAt ?? null },
      }));

    return Response.json({ chats, messages: uiMessages });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to load chat history';
    return Response.json({ error: message }, { status: 500 });
  }
}

/**
 * DELETE /api/chat_llm?chatId=<id>
 * Deletes a chat session and cascades deletion to its messages in PostgreSQL.
 */
export async function DELETE(req: Request): Promise<Response> {
  try {
    const { searchParams } = new URL(req.url);
    const chatId = Number(searchParams.get('chatId'));

    if (!Number.isInteger(chatId) || chatId <= 0) {
      return Response.json({ error: 'Invalid chatId parameter' }, { status: 400 });
    }

    await db.delete(chatsTable).where(eq(chatsTable.id, chatId));

    return Response.json({ deleted: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to delete chat session';
    return Response.json({ error: message }, { status: 500 });
  }
}
/**
 * POST /api/chat_llm
 * Persists the user prompt, streams the Ollama response, saves the final
 * assistant message in `onFinish`, and returns `X-Chat-Id` in headers.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    const rawBody: unknown = await req.json();
    const parsed = postBodySchema.safeParse(rawBody);

    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid request payload' },
        { status: 400 },
      );
    }

    const { messages, chatId } = parsed.data;
    const rawModelMessages = await convertToModelMessages(messages);
    const finalMessages = sanitizeModelMessages(rawModelMessages);

    if (finalMessages.length === 0) {
      return Response.json({ error: 'Message content cannot be empty' }, { status: 400 });
    }

    // 1. Resolve existing chat session or create a new one
    let activeChatId = chatId ? Number(chatId) : null;
    if (activeChatId && Number.isInteger(activeChatId) && activeChatId > 0) {
      const existingChat = await db
        .select({ id: chatsTable.id })
        .from(chatsTable)
        .where(eq(chatsTable.id, activeChatId))
        .limit(1);

      if (existingChat.length === 0) {
        activeChatId = null;
      }
    } else {
      activeChatId = null;
    }

    if (!activeChatId) {
      const firstText = extractMessageText(messages[0]).trim();
      const title = firstText ? firstText.slice(0, 50) : 'New Chat Session';

      const [createdChat] = await db
        .insert(chatsTable)
        .values({ title })
        .returning({ id: chatsTable.id });

      activeChatId = createdChat.id;
    }

    // 2. Persist the latest user prompt to `messagesTable`
    const lastMessage = messages[messages.length - 1];
    if (lastMessage?.role === 'user') {
      const userContent = extractMessageText(lastMessage).trim();
      if (userContent) {
        await db.insert(messagesTable).values({
          chatId: activeChatId,
          role: 'user',
          content: userContent,
        });
      }
    }

    // 3. Stream completion from local Ollama and save assistant reply on finish
    const chatIdForCallback = activeChatId;
    const result = streamText({
      model: aiProvider.chat(process.env.AI_MODEL || 'qwen2.5-coder:1.5b'),
      system: SYSTEM_PROMPT,
      messages: finalMessages,
      async onFinish({ text }) {
        const cleanReply = text.trim();
        if (cleanReply) {
          await db.insert(messagesTable).values({
            chatId: chatIdForCallback,
            role: 'assistant',
            content: cleanReply,
          });
        }
      },
    });

    // 4. Return UIMessage stream with `X-Chat-Id` header for client synchronization
    return createUIMessageStreamResponse({
      stream: toUIMessageStream({ stream: result.stream }),
      headers: {
        'X-Chat-Id': String(activeChatId),
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to process chat stream';
    return Response.json({ error: message }, { status: 500 });
  }
}
