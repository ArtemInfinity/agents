import { NextResponse } from 'next/server';
import { z } from 'zod';
import { desc, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { usersTable, chatsTable, messagesTable, postsTable } from '@/db/schema';
import { PgTable } from 'drizzle-orm/pg-core';

/**
 * Security gate: hides this internal tool completely outside local development
 * (returns 404 so the endpoint cannot be discovered in production).
 * Later, replace or augment this with Better Auth admin session verification.
 */
function ensureDevAccess(): NextResponse | null {
  if (process.env.NODE_ENV !== 'development') {
    return NextResponse.json({ error: 'Not Found' }, { status: 404 });
  }
  return null;
}

/**
 * Strict allowlist mapping URL table names to Drizzle schema definitions,
 * read-only columns, and Zod validation schemas for safe row updates.
 */
const TABLE_REGISTRY = {
  posts: {
    table: postsTable,
    readOnlyColumns: [
      'id',
      'userId',
      'sourceMessageId',
      'agentTrace',
      'scheduledFor',
      'publishedAt',
      'createdAt',
    ] as const,
    updateSchema: z
      .object({
        target: z.enum(['sandbox', 'telegram']).optional(),
        channelTitle: z.string().min(1).max(200).optional(),
        channelChatId: z.string().nullable().optional(),
        text: z.string().min(1).max(4096).optional(),
        imageUrl: z.string().nullable().optional(),
        status: z.enum(['DRAFT', 'SCHEDULED', 'PUBLISHED', 'FAILED']).optional(),
        telegramMessageId: z.string().nullable().optional(),
      })
      .strict(),
  },
  messages: {
    table: messagesTable,
    readOnlyColumns: ['id', 'chatId', 'createdAt'] as const,
    updateSchema: z
      .object({
        role: z.enum(['system', 'user', 'assistant', 'data']).optional(),
        content: z.string().min(1).optional(),
        postedAt: z.string().nullable().optional(),
      })
      .strict(),
  },
  chats: {
    table: chatsTable,
    readOnlyColumns: ['id', 'createdAt'] as const,
    updateSchema: z
      .object({
        title: z.string().min(1).max(200).optional(),
        userId: z.number().int().positive().nullable().optional(),
      })
      .strict(),
  },
  users: {
    table: usersTable,
    readOnlyColumns: ['id', 'createdAt'] as const,
    updateSchema: z
      .object({
        name: z.string().min(1).max(120).optional(),
        telegramId: z.string().nullable().optional(),
      })
      .strict(),
  },
} as const;


type AllowedTableName = keyof typeof TABLE_REGISTRY;

function isAllowedTable(name: string | null): name is AllowedTableName {
  return Boolean(name && name in TABLE_REGISTRY);
}

/**
 * GET /api/dev/postgre?table=messages&page=1&limit=50
 * Returns paginated rows, total row count, and read-only metadata for the requested table.
 */
export async function GET(request: Request) {
  const denied = ensureDevAccess();
  if (denied) return denied;

  const { searchParams } = new URL(request.url);
  const tableParam = searchParams.get('table') || 'posts';

  if (!isAllowedTable(tableParam)) {
    return NextResponse.json(
      { error: `Invalid table. Allowed: ${Object.keys(TABLE_REGISTRY).join(', ')}` },
      { status: 400 }
    );
  }

  const page = Math.max(1, Number(searchParams.get('page')) || 1);
  const limit = Math.min(100, Math.max(1, Number(searchParams.get('limit')) || 50));
  const offset = (page - 1) * limit;

  const entry = TABLE_REGISTRY[tableParam];

  const [rows, countResult] = await Promise.all([
    db
      .select()
      .from(entry.table)
      .orderBy(desc(entry.table.id))
      .limit(limit)
      .offset(offset),
    db.select({ count: sql<number>`count(*)::int` }).from(entry.table),
  ]);

  return NextResponse.json({
    table: tableParam,
    tables: Object.keys(TABLE_REGISTRY),
    readOnlyColumns: entry.readOnlyColumns,
    rows,
    pagination: {
      page,
      limit,
      total: countResult[0]?.count ?? 0,
    },
  });
}

/**
 * PATCH /api/dev/postgre
 * Updates a single row by primary key `id` using strict per-table Zod validation.
 */
export async function PATCH(request: Request) {
  const denied = ensureDevAccess();
  if (denied) return denied;

  try {
    const body = await request.json();
    const baseSchema = z.object({
      table: z.string(),
      id: z.number().int().positive(),
      updates: z.record(z.string(), z.unknown()),
    });

    const parsedBase = baseSchema.safeParse(body);
    if (!parsedBase.success || !isAllowedTable(parsedBase.data.table)) {
      return NextResponse.json({ error: 'Invalid table or row ID.' }, { status: 400 });
    }

    const { table: tableName, id, updates } = parsedBase.data;
    const entry = TABLE_REGISTRY[tableName];

    // Validate editable fields against the table's strict Zod schema
    const parsedUpdates = entry.updateSchema.safeParse(updates);
    if (!parsedUpdates.success) {
      return NextResponse.json(
        { error: 'Validation failed', details: parsedUpdates.error.flatten() },
        { status: 400 }
      );
    }

    if (Object.keys(parsedUpdates.data).length === 0) {
      return NextResponse.json({ error: 'No valid fields provided to update.' }, { status: 400 });
    }

    const [updatedRow] = await db
        .update(entry.table as PgTable)
        .set(parsedUpdates.data as Record<string, unknown>)
        .where(eq(entry.table.id, id))
        .returning();

    if (!updatedRow) {
      return NextResponse.json({ error: 'Row not found.' }, { status: 404 });
    }

    return NextResponse.json({ success: true, row: updatedRow });
  } catch (error) {
    console.error('[PATCH /api/dev/postgre] Error:', error);
    return NextResponse.json({ error: 'Failed to update row.' }, { status: 500 });
  }
}