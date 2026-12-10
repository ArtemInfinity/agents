# ARCHITECTURE.md — Project 1tg (AI Telegram Content Distribution)

> **Role:** Living architectural map & single source of truth for Tech Lead development.
> **Stack:** Next.js 16.4.5 (App Router) • React 19.3 • TypeScript 5 • Drizzle ORM 0.45 • PostgreSQL • Zod 4.6 • Vercel AI SDK v7 (`@ai-sdk/openai`, `@ai-sdk/react`) • Vitest 4.1 • Tailwind CSS v4.
> **Hardware Constraint:** Local dev / VPS host with **8 GB RAM** (`pg.Pool max: 5`, stop Postgres/Ollama when idle).

---

## 1. Strict Dependency Direction (Layered Architecture)

Dependencies must flow strictly **top-down**. Lower layers must **never** import from upper layers:

```text
[1. Browser UI]       src/app/(frontend)/*   (React Client/Server Components)
       │
       ▼  HTTP / fetch (JSON & UIMessage Streams)
[2. HTTP Controllers] src/app/api/*          (Thin Next.js Route Handlers: auth, HTTP status codes)
       │
       ▼  Pure TypeScript function calls
[3. Business Logic]   src/agents/*           (Publishers, Multi-Agent Graph, Zod Sanitization — NO Next.js imports)
       │
       ▼  Typed SQL queries & transactions
[4. Data Layer]       src/db/*               (Drizzle ORM schema & pg.Pool connection)
```

---

## 2. Module Map & Implementation Progress

### Step 1: Core Chat + Sandbox Publisher MVP (Current Phase)
- [x] `src/db/index.ts` — PostgreSQL connection pool (`max: 5`) with global hot-reload guard.
- [x] `src/db/schema.ts` — Relational schema (`users`, `chats`, `messages`, `posts`) + `AgentTraceMetadata`.
- [x] `src/agents/publishers/types.ts` — Shared Zod schemas (`PostPayloadSchema`, `AgentTraceSchema`), OWASP text sanitizer (`sanitizePostText`), and `IPublisher` interface.
- [x] `src/agents/publishers/post_sandbox.ts` — `SandboxPublisher` adapter (atomic Drizzle transaction: inserts into `posts` + updates `messages.posted_at`).
- [x] `src/agents/publishers/post_sandbox.test.ts` — 7 unit tests in Vitest (mocked `@/db`, runs without live Postgres).
- [x] `src/app/api/agents/publish/route.ts` — Unified HTTP `POST` endpoint delegating to `sandboxPublisher`.
- [ ] `src/app/api/chat_llm/route.ts` — `GET` (chats/history), `POST` (Ollama streaming + `X-Chat-Id` header + `onFinish` DB save), `DELETE` (cascade delete).
- [ ] `src/app/(frontend)/chat/page.tsx` & `_components/` — Main chat UI (`useChat` + `DefaultChatTransport`) with "Post to Sandbox" button.
- [ ] `src/app/api/agents/posts/route.ts` & `src/app/(frontend)/sandbox/page.tsx` — Telegram Channel Simulator feed & `agentTrace` inspector.
- [x] `src/app/api/dev/postgre/route.ts` & `src/app/(frontend)/dev/postgre/page.tsx` — Allowlist-based internal DB inspector (`NODE_ENV === 'development'`) with pagination, `PATCH` inline editing, `readOnlyColumns` protection, and `jsonb` rendering for `posts.agentTrace`.


### Step 2: Multi-Agent Content Pipeline (`analyst -> writer -> editor`)
- [ ] `src/agents/core/llm_client.ts` — Model wrapper, token metering, `AbortSignal.timeout(25000)`, `stopWhen: stepCountIs(3)`.
- [ ] `src/agents/graph/analyst.ts`, `writer.ts`, `editor.ts`, `pipeline.ts` — Structured multi-agent generation with `AgentTraceMetadata`.
- [ ] `src/app/api/agents/generate/route.ts` — HTTP endpoint triggering the agent pipeline.

### Step 3: Authentication & Multi-Tenancy
- [ ] `src/lib/auth.ts` & `src/app/api/auth/[...all]/route.ts` — Better Auth integration (Web + Telegram `initData` HMAC-SHA256 verification) & Guest Mode isolation.

### Step 4 & 5: Live Telegram Bot API & Telegram Stars (XTR) Billing
- [ ] `src/lib/telegram.ts` & `src/agents/publishers/post_telegram.ts` — Real Telegram `sendMessage` / `sendPhoto` implementing `IPublisher`.
- [ ] `src/app/api/webhooks/telegram/route.ts` — Secret-token verified webhook (`business_message`, `pre_checkout_query`, idempotent `successful_payment` via `star_transactions`).

---

## 3. Core Data Flows (How Modules Connect)

### Flow A: Chatting with Local LLM (`/chat` <-> `/api/chat_llm`)
```text
[chat/page.tsx]
  ├── Mount: GET /api/chat_llm?chatId=X ──► loads chats & messages (reads metadata.postedAt)
  ├── Send:  POST /api/chat_llm (body: { messages, chatId })
  │            ├── Creates chat if null ──► returns new ID in HTTP header `X-Chat-Id`
  │            ├── Saves user prompt to `messagesTable`
  │            ├── Streams Ollama response via `streamText`
  │            └── `onFinish` saves assistant reply to `messagesTable` (assigns real DB PK `id`)
  └── Client `onFinish` ──► calls `loadChatMessages` so temporary SDK ID is replaced by real DB `id`
```

### Flow B: Publishing a Draft to Sandbox (`/chat` -> `/api/agents/publish` -> `post_sandbox.ts`)
```text
[chat/page.tsx: Click "Post to Sandbox" on message id=42]
  └── POST /api/agents/publish { text, sourceMessageId: 42, status: 'PUBLISHED' }
        └── [api/agents/publish/route.ts]
              └── sandboxPublisher.publish(payload)
                    ├── 1. PostPayloadSchema.safeParse() -> runs sanitizePostText() & 4096 char check
                    └── 2. db.transaction():
                          ├── INSERT INTO posts (target='sandbox', status='PUBLISHED', sourceMessageId=42)
                          └── UPDATE messages SET postedAt = now() WHERE id = 42
```

---

## 4. Database Entity Relationships (`src/db/schema.ts`)

```text
users (PK: id)
  ├── 1:N (ON DELETE CASCADE) ──► chats (PK: id, FK: user_id [nullable])
  │                                  └── 1:N (ON DELETE CASCADE) ──► messages (PK: id, FK: chat_id [NOT NULL], posted_at)
  └── 1:N (ON DELETE CASCADE) ──► posts (PK: id, FK: user_id [nullable], FK: source_message_id [ON DELETE SET NULL])
```

---

## 5. Architecture Decision Records (ADR) & Security Guardrails

1. **ADR-001 — Separation of Drafts (`messages`) and Publications (`posts`):**
   Raw LLM responses live in `messages`. Only human-approved posts (OWASP ASI02/ASI09 Human-in-the-Loop) enter `posts`. `posts.source_message_id` uses `ON DELETE SET NULL` so deleting a chat history never deletes published posts.
2. **ADR-002 — Deterministic Sanitization in Code (OWASP LLM10 / ASI05):**
   Never rely on system prompts to prevent HTML/code output. `sanitizePostText()` in `types.ts` strips fenced code blocks (` ``` `), unwraps inline backticks, and removes HTML tags before DB insertion.
3. **ADR-003 — Fail-Safe Default Status (`DRAFT`):**
   `PostPayloadSchema` defaults `status` to `'DRAFT'`. Explicit publication requires passing `status: 'PUBLISHED'`.
4. **ADR-004 — Adapter Pattern for Distribution (`IPublisher`):**
   `SandboxPublisher` and future `TelegramPublisher` implement the exact same `IPublisher` interface so `/api/agents/publish` switches targets without changing UI contracts.
5. **ADR-005 — Normalized User Ownership:**
   `messages` has no `user_id` column; ownership is resolved via `messages.chat_id -> chats.user_id`. `chats.user_id` and `posts.user_id` remain `nullable` until Better Auth is wired up in Step 3.

---

## 6. Tech Lead Pre-Commit Quality Gate

Run these three commands before committing any completed module:

```bash
npx tsc --noEmit     # 1. Verify cross-file TypeScript contracts
npm run test:run     # 2. Run Vitest unit tests (mocked DB, fast on 8 GB RAM)
npm run lint         # 3. Check ESLint & React 19 rules
```
