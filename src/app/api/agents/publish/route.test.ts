import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

// Mock the publisher adapter so we test ONLY the HTTP controller logic
const { mockPublish } = vi.hoisted(() => ({
  mockPublish: vi.fn(),
}));

vi.mock('@/agents/publishers/post_sandbox', () => ({
  sandboxPublisher: {
    target: 'sandbox',
    publish: mockPublish,
  },
}));

// Helper to build standard Web API Request objects for Next.js Route Handlers
function createPostRequest(body: unknown, rawText?: string): Request {
  return new Request('http://localhost:3000/api/agents/publish', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: rawText !== undefined ? rawText : JSON.stringify(body),
  });
}
describe('POST /api/agents/publish (HTTP Controller)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns 400 Bad Request when request body contains malformed JSON', async () => {
    const req = createPostRequest(null, '{ invalid-json ');
    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(400);
    expect(data).toEqual({
      success: false,
      error: 'Invalid JSON payload in request body.',
    });
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('returns 400 Bad Request when JSON body is not an object', async () => {
    const req = createPostRequest('just-a-string');
    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(400);
    expect(data).toEqual({
      success: false,
      error: 'Request body must be a JSON object.',
    });
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('defaults status to PUBLISHED on explicit API call and returns 200 OK on success', async () => {
    const fakePublishedAt = '2026-12-10T00:30:00.000Z';
    mockPublish.mockResolvedValueOnce({
      success: true,
      postId: 77,
      target: 'sandbox',
      status: 'PUBLISHED',
      telegramMessageId: 'sandbox_999',
      publishedAt: fakePublishedAt,
    });

    const req = createPostRequest({
      text: 'Hello from /chat button!',
      sourceMessageId: 12,
    });

    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.postId).toBe(77);

    // Verify route handler injected default status: 'PUBLISHED' before calling adapter
    expect(mockPublish).toHaveBeenCalledWith({
      text: 'Hello from /chat button!',
      sourceMessageId: 12,
      status: 'PUBLISHED',
    });
  });

  it('returns 400 Bad Request when adapter rejects payload (e.g., validation failure)', async () => {
    mockPublish.mockResolvedValueOnce({
      success: false,
      error: 'Post text exceeds Telegram limit of 4096 characters.',
    });

    const req = createPostRequest({
      text: 'Too long post...',
      status: 'DRAFT',
    });

    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(400);
    expect(data).toEqual({
      success: false,
      error: 'Post text exceeds Telegram limit of 4096 characters.',
    });
    expect(mockPublish).toHaveBeenCalledWith({
      text: 'Too long post...',
      status: 'DRAFT',
    });
  });
});
