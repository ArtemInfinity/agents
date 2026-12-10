import { pgTable, serial, text, timestamp, integer, jsonb } from 'drizzle-orm/pg-core';

/**
 * Typed telemetry metadata recorded during multi-agent execution
 * (analyst -> writer -> editor) and displayed in the /sandbox inspector.
 */
export interface AgentTraceMetadata {
  analystTopic?: string;
  writerModel: string;
  editorChanges?: string;
  tokensUsed: number;
  durationMs: number;
  aiDisclosureAdded?: boolean;
}

/**
 * 1. Users table
 * Stores web-authenticated users and optional linked Telegram account IDs.
 */
export const usersTable = pgTable('users', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  telegramId: text('telegram_id').unique(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

/**
 * 2. Chat sessions table
 * Groups conversation messages per user session.
 */
export const chatsTable = pgTable('chats', {
  id: serial('id').primaryKey(),
  title: text('title').default('New Chat Session').notNull(),
  userId: integer('user_id').references(() => usersTable.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

/**
 * 3. Messages table
 * Stores user prompts and assistant post drafts within a chat session.
 */
export const messagesTable = pgTable('messages', {
  id: serial('id').primaryKey(),
  chatId: integer('chat_id')
    .references(() => chatsTable.id, { onDelete: 'cascade' })
    .notNull(),
  role: text('role').$type<'system' | 'user' | 'assistant' | 'data'>().notNull(),
  content: text('content').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  postedAt: text('posted_at'),
});

/**
 * 4. Unified Posts table (Local Sandbox Simulator + Live Telegram Channel)
 * Supports both local preview simulation (`target = 'sandbox'`)
 * and real Telegram Bot API publishing (`target = 'telegram'`).
 */
export const postsTable = pgTable('posts', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => usersTable.id, { onDelete: 'cascade' }),
  sourceMessageId: integer('source_message_id').references(() => messagesTable.id, {
    onDelete: 'set null',
  }),
  target: text('target').$type<'sandbox' | 'telegram'>().default('sandbox').notNull(),
  channelTitle: text('channel_title').default('My Telegram Channel').notNull(),
  channelChatId: text('channel_chat_id'),
  text: text('text').notNull(),
  imageUrl: text('image_url'),
  status: text('status')
    .$type<'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'FAILED'>()
    .default('PUBLISHED')
    .notNull(),
  telegramMessageId: text('telegram_message_id'),
  agentTrace: jsonb('agent_trace').$type<AgentTraceMetadata>(),
  scheduledFor: timestamp('scheduled_for'),
  publishedAt: timestamp('published_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});
