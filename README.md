# Baht

> Your money, one message away.

A LINE-first personal finance tracker. Send an expense, income or receipt to a LINE Official Account, confirm what the AI understood, and review everything in a LIFF dashboard.

The full product and engineering specification lives in [`context.md`](./context.md).

## Status

**Phase 1: database foundation.** The Next.js app, theme, SQL migrations, a server-only Supabase client and database tests exist. LINE and AI integrations come in later phases (see the roadmap in `context.md` §17).

## Tech stack

Next.js (App Router) · React · TypeScript · Tailwind CSS · Supabase PostgreSQL · LINE Messaging API + LIFF · OpenAI API · Zod · Vitest · Playwright · Vercel

## Getting started

Requirements: Node.js 20.9+ (22 LTS recommended) and npm.

```bash
npm install
cp .env.example .env.local   # no values are needed yet for Phase 0
npm run dev
```

Open <http://localhost:3000>.

## Scripts

| Command             | What it does                                               |
| ------------------- | ---------------------------------------------------------- |
| `npm run dev`       | Start the dev server                                       |
| `npm run build`     | Production build                                           |
| `npm run start`     | Run the production build                                   |
| `npm run lint`      | ESLint                                                     |
| `npm run typecheck` | TypeScript check (no output)                               |
| `npm run format`    | Format all files with Prettier                             |
| `npm test`          | Run database tests (in-memory PostgreSQL, no setup needed) |
| `npm run db:check`  | Verify your Supabase project has the migrations applied    |

## Database

See [`docs/database.md`](./docs/database.md) for the schema, security model and how to apply the migrations to Supabase.

## Security notes

- Real secrets go only in `.env.local` (git-ignored) or in your hosting provider's environment settings.
- `.env.example` contains placeholders only.
- Variables starting with `NEXT_PUBLIC_` are visible in the browser. Never put secrets in them.
- `SUPABASE_SERVICE_ROLE_KEY` bypasses all database protections. It is server-only: never prefix it with `NEXT_PUBLIC_`, share it in chat, or commit it.
