import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sandboxPublisher } from './post_sandbox';
import { sanitizePostText, TELEGRAM_MAX_TEXT_LENGTH } from './types';

// Hoisted mock functions so we can inspect DB queries and simulate DB errors
const { mockReturning, mockValues, mockInsert, mockWhere, mockSet, mockUpdate, mockTransaction } =
  vi.hoisted(() => {
    const mockReturning = vi.fn();
    const mockValues = vi.fn(() => ({ returning: mockReturning }));
    const mockInsert = vi.fn(() => ({ values: mockValues }));

    const mockWhere = vi.fn().mockResolvedValue(undefined);
    const mockSet = vi.fn(() => ({ where: mockWhere }));
    const mockUpdate = vi.fn(() => ({ set: mockSet }));

    const mockTransaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      return callback({
        insert: mockInsert,
        update: mockUpdate,
      });
    });

    return {
      mockReturning,
      mockValues,
      mockInsert,
      mockWhere,
      mockSet,
      mockUpdate,
      mockTransaction,
    };
  });

// Mock the Drizzle DB client so unit tests run in milliseconds without live PostgreSQL
vi.mock('@/db', () => ({
  db: {
    transaction: mockTransaction,
  },
}));

describe('sanitizePostText (Security Guardrail)', () => {
  it('strips fenced code blocks and HTML tags while preserving plain text and math symbols', () => {
    const dirty = [
      '<b>Breaking News!</b>',
      '```ts',
      'const secret = process.env.API_KEY;',
      'console.log(secret);',
      '```',
      'Price is < 100 USD for `pro` users.',
      '<script>alert("xss")</script>',
    ].join('\n');

    const clean = sanitizePostText(dirty);

    expect(clean).toBe('Breaking News!\n\nPrice is < 100 USD for pro users.\nalert("xss")');
    expect(clean).not.toContain('```');
    expect(clean).not.toContain('<b>');
    expect(clean).not.toContain('<script>');
  });
});

describe('SandboxPublisher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('publishes a standalone post with safe DRAFT default and does not touch messagesTable', async () => {
    const fakeDate = new Date('2026-12-09T20:00:00.000Z');
    mockReturning.mockResolvedValueOnce([
      {
        id: 101,
        target: 'sandbox',
        status: 'DRAFT',
        telegramMessageId: 'sandbox_123456',
        publishedAt: fakeDate,
      },
    ]);

    const result = await sandboxPublisher.publish({
      text: '  Hello <i>Sandbox</i>!  ',
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.postId).toBe(101);
      expect(result.target).toBe('sandbox');
      expect(result.status).toBe('DRAFT');
    }

    // Verify sanitized text and defaults were passed to Drizzle insert
    expect(mockInsert).toHaveBeenCalledTimes(1);
    expect(mockValues).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Hello Sandbox!',
        target: 'sandbox',
        status: 'DRAFT',
        sourceMessageId: null,
      }),
    );

    // Since sourceMessageId was omitted, messagesTable should NOT be updated
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('atomically inserts a PUBLISHED post and updates messagesTable.postedAt when sourceMessageId is provided', async () => {
    const fakeDate = new Date('2026-12-09T20:05:00.000Z');
    mockReturning.mockResolvedValueOnce([
      {
        id: 102,
        target: 'sandbox',
        status: 'PUBLISHED',
        telegramMessageId: 'sandbox_789012',
        publishedAt: fakeDate,
      },
    ]);

    const result = await sandboxPublisher.publish({
      userId: 1,
      sourceMessageId: 42,
      status: 'PUBLISHED',
      text: 'Post drafted by local LLM',
      agentTrace: {
        writerModel: 'qwen2.5-coder:1.5b',
        tokensUsed: 320,
        durationMs: 1450,
      },
    });

    expect(result.success).toBe(true);
    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockInsert).toHaveBeenCalledTimes(1);

    // Verify source chat message is marked as posted
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockSet).toHaveBeenCalledWith({
      postedAt: expect.any(String),
    });
  });

  it('rejects text that becomes empty after HTML/code sanitization without calling DB', async () => {
    const result = await sandboxPublisher.publish({
      text: '```js\nconsole.log("only code");\n```',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('cannot be empty after sanitization');
    }
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it('rejects text exceeding Telegram 4096-character limit', async () => {
    const tooLongText = 'A'.repeat(TELEGRAM_MAX_TEXT_LENGTH + 1);

    const result = await sandboxPublisher.publish({
      text: tooLongText,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain(`${TELEGRAM_MAX_TEXT_LENGTH}`);
    }
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it('rejects SCHEDULED status when scheduledFor timestamp is missing', async () => {
    const result = await sandboxPublisher.publish({
      text: 'Scheduled post without date',
      status: 'SCHEDULED',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('scheduledFor');
    }
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it('gracefully catches database transaction errors and returns success: false', async () => {
    mockTransaction.mockRejectedValueOnce(new Error('Connection refused'));

    const result = await sandboxPublisher.publish({
      text: 'Valid post text',
    });

    expect(result).toEqual({
      success: false,
      error: 'Connection refused',
    });
  });
});
