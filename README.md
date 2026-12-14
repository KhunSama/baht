# Baht

> Your money, one message away.

A LINE-first personal finance tracker. Send an expense, income or receipt to a LINE Official Account, confirm what the AI understood, and review everything in a LIFF dashboard.

The full product and engineering specification lives in [`context.md`](./context.md).

## Status

**Phase 0: project foundation.** Only the Next.js app, theme and tooling exist. LINE, Supabase and AI integrations come in later phases (see the roadmap in `context.md` §17).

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

| Command             | What it does                   |
| ------------------- | ------------------------------ |
| `npm run dev`       | Start the dev server           |
| `npm run build`     | Production build               |
| `npm run start`     | Run the production build       |
| `npm run lint`      | ESLint                         |
| `npm run typecheck` | TypeScript check (no output)   |
| `npm run format`    | Format all files with Prettier |

## Security notes

- Real secrets go only in `.env.local` (git-ignored) or in your hosting provider's environment settings.
- `.env.example` contains placeholders only.
- Variables starting with `NEXT_PUBLIC_` are visible in the browser. Never put secrets in them.
