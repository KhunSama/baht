# Baht

> Your money, one message away.

Baht is a LINE-first personal finance tracker. Users send income and expense messages to a LINE Official Account, review AI-extracted transaction proposals, and confirm them before they are saved. A LIFF dashboard displays confirmed financial activity. Receipt-image extraction is the next planned milestone.

The canonical product and engineering specification is [`context.md`](./context.md).

## Current status

**Phases 0–4 implemented; security hardening and local verification completed; Phase 5 (receipt extraction) not yet implemented.** The production application is deployed at [baht-eight.vercel.app](https://baht-eight.vercel.app). LINE authentication and dashboard loading have been manually verified in Production.

Latest recorded local verification: **257 tests passing**, TypeScript check passing, production build passing, and `npm audit` / `npm audit --omit=dev` reporting zero vulnerabilities. These are point-in-time results; rerun the checks against the current checkout before release.

## Technology stack

- Next.js App Router, React, TypeScript and Tailwind CSS
- Supabase PostgreSQL and private Supabase Storage
- LINE Messaging API and LIFF
- Google Gemini API via `@google/genai`
- Zod validation, Vitest and PGlite
- Vercel hosting

## Getting started

Requirements: Node.js 20.9+ (Node.js 22 LTS recommended) and npm.

```bash
npm ci
cp .env.example .env.local
# Fill in the required local values in .env.local. Never commit this file.
npm run dev
```

Open <http://localhost:3000>. The app requires configured service credentials for authenticated and database-backed features. See [LINE setup](./docs/line-setup.md), [database documentation](./docs/database.md), and `.env.example`.

## Useful commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start the development server |
| `npm run build` | Create a production build |
| `npm run start` | Run the production build locally |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Generate Next.js types and run TypeScript |
| `npm test` | Run the Vitest suite |
| `npm run db:check` | Check configured Supabase migration state |

## Project documentation

- [`context.md`](./context.md): product requirements, current architecture, engineering rules and roadmap.
- [`docs/database.md`](./docs/database.md): migrations, schema, integrity and security model.
- [`docs/line-setup.md`](./docs/line-setup.md): LINE channel, webhook, allowlist and worker setup.
- [`PHASE3_HANDOFF.md`](./PHASE3_HANDOFF.md): retained historical Phase 3 handoff; not current setup guidance.

## Security notes

- Real secrets belong in `.env.local` (git-ignored) or the hosting provider's environment settings.
- `.env.example` contains placeholders only.
- `NEXT_PUBLIC_` variables are browser-visible; never put secrets in them.
- `SUPABASE_SERVICE_ROLE_KEY` is privileged and server-only. It bypasses RLS; all private queries must enforce ownership in trusted server code.
- Never commit tokens, service-role keys, private receipt files, or production data.

## Current scope and next milestone

Text-based transaction capture, proposal confirmation, LINE authentication and the dashboard are implemented. **Phase 5 is receipt extraction**: safely ingest LINE image messages, retrieve and validate the image, store it privately, process it asynchronously with Gemini vision, and reuse the existing proposal-confirmation flow. Do not assume receipt-image processing is already available.
