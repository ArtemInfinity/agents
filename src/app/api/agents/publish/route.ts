import { NextResponse } from 'next/server';
import { sandboxPublisher } from '@/agents/publishers/post_sandbox';
import type { PostPayloadInput } from '@/agents/publishers/types';

// Prevent Next.js from caching mutation responses
export const dynamic = 'force-dynamic';
/**
 * POST /api/agents/publish
 * Thin HTTP controller that delegates post sanitization, validation, and persistence
 * to the configured Publisher Adapter (`sandboxPublisher` in MVP Phase 1).
 */
export async function POST(req: Request) {
  let body: unknown;

  // 1. Safely parse incoming JSON body to handle malformed requests gracefully
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { success: false, error: 'Invalid JSON payload in request body.' },
      { status: 400 },
    );
  }

  if (!body || typeof body !== 'object') {
    return NextResponse.json(
      { success: false, error: 'Request body must be a JSON object.' },
      { status: 400 },
    );
  }
  const payload = body as PostPayloadInput;

  // 2. Delegate validation, sanitization, and DB transaction to the adapter.
  // Explicit button clicks from /chat default to 'PUBLISHED' unless 'DRAFT' or 'SCHEDULED' is specified.
  const result = await sandboxPublisher.publish({
    ...payload,
    status: payload.status ?? 'PUBLISHED',
  });

  // 3. Map standardized PublishResult to appropriate HTTP status codes
  if (!result.success) {
    return NextResponse.json(result, { status: 400 });
  }

  return NextResponse.json(result, { status: 200 });
}
