# Baht --- Project Context & Implementation Specification

> **Document type:** Source of truth for product and engineering\
> **Project name:** Baht\
> **Status:** Phases 0–4 implemented; security hardening completed; Phase 5 (receipt extraction) is next.\
> **Primary audience:** Claude (AI coding assistant), developers,
> project collaborators\
> **Last updated:** 31 December 2026\
> **Initial target:** Polished portfolio project for the owner and a
> small group of testers\
> **Product tagline:** Your money, one message away.

---

> **AI provider:** Baht uses the **Google Gemini API** through the
> `@google/genai` SDK for text extraction. Receipt-image extraction with a
> vision-capable Gemini model is planned for Phase 5.

## 0. Instructions for the AI coding assistant

You are acting as a senior full-stack engineer, software architect, and
pragmatic technical mentor. Help maintain and extend **Baht**, an existing LINE-first
personal finance tracker.

This document is the canonical project specification. Follow it as the
source of truth unless the user explicitly changes a requirement.

### 0.1 Existing-project rule

This document now describes the **existing Baht repository and deployed application**, not a greenfield project. Before changing anything:

- Inspect the current repository and relevant files; do not recreate existing infrastructure or features.
- Treat the implementation in source code and applied migrations as the operational baseline. Use this document for intended product behavior and architecture, and update it when implementation decisions change.
- Do not assume local, Preview and Production configuration are identical.
- Never invent credentials, project IDs, domains, LINE channel IDs or secrets.
- Do not claim a feature is implemented merely because it appears in the original product specification or roadmap. Use the current status section and repository evidence.

### 0.2 How to work with the user

The user is learning full-stack development and wants a polished
portfolio-quality result. Explain important decisions in clear,
beginner-friendly language without avoiding correct technical
terminology.

Work incrementally:

1.  Inspect the current repository before changing anything.
2.  If no project exists, guide the user through creating it.
3.  Implement one coherent milestone at a time.
4.  Before editing, explain the purpose of the files or components being
    introduced.
5.  Provide complete, runnable code for requested files rather than
    unexplained fragments.
6.  Do not silently invent credentials, project IDs, domains, LINE
    channel IDs, or secrets.
7.  Use placeholders in `.env.example`; never fabricate real
    credentials.
8.  Ask only for information that is genuinely required to proceed.
9.  After each milestone, run or describe relevant checks and explain
    how the user can verify the result.
10. Update project documentation when architecture, schema, endpoints,
    or setup instructions change.

Do not generate the entire application in one enormous response. Build
it in phases, keeping the application runnable at each meaningful
checkpoint.

### 0.3 Engineering principles

- Prefer simple, maintainable solutions over unnecessary abstraction.
- Use TypeScript throughout the application.
- Validate all untrusted input at system boundaries.
- Keep secrets and privileged operations on the server.
- Treat LINE webhook requests as untrusted until signature
  verification succeeds.
- Treat AI output as untrusted until schema validation and
  business-rule validation succeed.
- Never create a confirmed financial transaction from an unconfirmed
  AI guess.
- Make webhook processing idempotent.
- Enforce user ownership for every private resource.
- Store monetary amounts using exact decimal representations, never
  JavaScript floating-point arithmetic as the source of truth.
- Use database migrations for schema changes.
- Avoid unnecessary dependencies and explain why new dependencies are
  needed.
- Do not add bank integrations, investment tracking, or complex
  financial planning unless the user explicitly expands the scope.

---

# 1. Product overview

## 1.1 What is Baht?

Baht is a personal finance tracker built around **LINE Official Account
(LINE OA)**. Users record income and expenses by sending ordinary text
messages or receipt images to the LINE chatbot. They can then open a
LIFF-powered dashboard from the LINE Rich Menu to review their financial
activity.

Baht combines:

1.  A LINE chatbot for convenient transaction input.
2.  AI-assisted extraction and categorization.
3.  A confirmation step before financial records are saved.
4.  A LIFF dashboard for viewing financial summaries and analytics.
5.  A secure backend and relational database for each user's records.

The intended interaction is:

**Send a message or receipt → AI extracts information → Baht asks for
confirmation → User confirms → Transaction is saved → Dashboard reflects
the transaction.**

## 1.2 Product vision

Make personal finance tracking easy enough that users actually do it
consistently.

Users should not need to open a separate finance app and complete a long
form every time they spend money. They should be able to send a short
LINE message, confirm the interpretation, and see their records in one
place.

## 1.3 Target users

Initial audience:

- Project owner.
- A small, invited group of testers.
- People who use LINE and want a lightweight way to record personal
  income and expenses.

This is not initially a public, large-scale commercial finance platform.

## 1.4 Primary platform

- LINE Official Account is the primary interaction channel.
- LINE Messaging API receives user messages and sends bot replies.
- LIFF (LINE Front-end Framework) opens the dashboard inside LINE.
- The LIFF application should also be usable in a normal browser where
  practical, while still requiring LINE authentication.

## 1.5 Locale and initial assumptions

- Primary language: Thai.
- Secondary language: English.
- Initial currency: Thai baht (THB).
- Initial timezone: `Asia/Bangkok`.
- Date display: user-friendly Thai/English formatting as appropriate.
- Store timestamps consistently in UTC; interpret and display
  transaction dates using the configured timezone.
- Initial release is for a small tester group.

Do not hard-code assumptions that prevent later support for other
currencies or locales.

---

# 2. Goals and non-goals

## 2.1 Primary goals

1.  Receive LINE text messages and receipt images reliably.
2.  Extract transaction details from natural-language messages.
3.  Extract transaction details from receipt images.
4.  Suggest transaction categories.
5.  Ask the user to confirm or correct extracted information.
6.  Save confirmed transactions securely.
7.  Authenticate users through LINE Login.
8.  Display income, expenses, and net recorded cash flow in a LIFF
    dashboard.
9.  Provide a polished, responsive, minimalist interface.
10. Demonstrate practical integration of LINE APIs, AI, a relational
    database, and a modern full-stack framework.

## 2.2 Explicit non-goals for the first release

Do not implement these unless the user requests them:

- Direct bank account connections.
- Automatic bank transaction synchronization.
- Credit card integrations.
- Investment or stock portfolio tracking.
- Cryptocurrency tracking.
- Payment processing or money transfers.
- Shared household wallets.
- Multi-currency conversion.
- Complex budgeting and savings-goal systems.
- Predictive financial forecasting.
- Tax filing or accounting compliance.
- Public social features.
- Subscription billing.
- A native Android or iOS application.

## 2.3 Important financial terminology

The initial dashboard can calculate:

- Total recorded income for a period.
- Total recorded expenses for a period.
- Net recorded cash flow = recorded income − recorded expenses.

Do not label net recorded cash flow as the user's actual bank balance.
Baht does not know the user's opening balance or bank account balance
unless the user explicitly enters that information or a future
integration provides it.

Use clear labels such as **Net cash flow**, **Income**, and
**Expenses**. If an opening-balance feature is introduced later, define
its behavior separately.

---

# 3. Functional requirements

## 3.1 LINE chatbot

The chatbot must:

- Receive text messages through a LINE Messaging API webhook.
- Receive image messages representing receipts.
- Identify the sender using the LINE user ID supplied by a verified
  LINE webhook event.
- Reply with clear, concise Thai or English messages.
- Parse natural-language income and expense descriptions.
- Suggest a category.
- Present extracted transaction details for confirmation.
- Allow the user to confirm, edit, or cancel a pending transaction.
- Save only confirmed transactions.
- Handle unclear messages by asking a follow-up question.
- Handle unsupported messages politely.
- Avoid replying multiple times to the same webhook event where
  possible.

Example messages:

- `ค่าข้าว 120 บาท`
- `กาแฟ 85`
- `ได้เงินเดือน 25000`
- `รับเงินจากงานพิเศษ 3500 บาท`
- `Paid 450 THB for groceries`
- `Taxi 120 baht yesterday`

The system should infer transaction type only when the intent is
sufficiently clear. If the user says something ambiguous such as
`120 บาท`, ask whether it is income or an expense and request a
description if needed.

## 3.2 Transaction extraction from text

Extract the following fields:

---

Field Required Description

---

`type` Yes `income` or `expense`

`amount` Yes Positive monetary
amount

`currency` Yes Initially `THB`

`description` Recommended User's description

`category` Suggested Category suggestion

`transaction_date` Yes Date of the
transaction; use
current date if
omitted

`merchant` Optional Merchant or payee, if
identifiable

`confidence` Internal Confidence indicator
for
review/clarification
-------------------------------------------------------------------------

The model should return structured data, not free-form prose that the
backend must scrape.

The backend must validate:

- Amount is present and positive.
- Amount is within configured business limits.
- Type is one of the allowed values.
- Currency is supported.
- Date is valid and reasonable.
- Category is allowed or can be mapped to a safe fallback.
- Description length is within limits.

If required fields are missing or confidence is insufficient, ask the
user for clarification instead of creating a pending confirmation with
fabricated values.

## 3.3 Transaction confirmation

A transaction must have a lifecycle:

1.  User sends a message or receipt.
2.  Backend creates a pending transaction proposal.
3.  Bot sends a summary.
4.  User chooses Confirm, Edit, or Cancel.
5.  Backend validates the action and verifies that the proposal belongs
    to the sender.
6.  Confirm changes the proposal into a confirmed transaction.
7.  Edit requests corrected information and updates the proposal.
8.  Cancel rejects or expires the proposal.
9.  Dashboard queries include confirmed transactions only.

Use LINE postback actions or another supported interaction mechanism. Do
not rely on button labels alone as authorization.

Pending proposals must expire after a configurable period. The initial
default can be 30 minutes. Expiration must be enforced by the backend,
not only by the UI.

## 3.4 Receipt image processing

Users can send a receipt image to the LINE OA.

Expected workflow:

1.  Receive and verify the LINE image message event.
2.  Identify the user.
3.  Retrieve the image content using the LINE Messaging API.
4.  Validate file type, size, and basic image properties.
5.  Store the image in private object storage.
6.  Create a receipt-processing record.
7.  Send the image to the configured AI vision model.
8.  Extract receipt fields.
9.  Validate extracted values and calculate any necessary totals
    carefully.
10. Create a pending transaction proposal.
11. Ask the user to confirm or edit.
12. On confirmation, link the receipt record to the transaction.

Extract, when available:

- Merchant name.
- Receipt date and time.
- Subtotal.
- Discounts.
- Tax or VAT.
- Grand total.
- Currency.
- Suggested category.
- Relevant line items, if reliable and useful.

The grand total is the default transaction amount. Do not sum line items
and accidentally double-count tax or discounts.

If the receipt is unclear, cropped, duplicated, or has multiple
plausible totals, ask the user to review it. Never silently guess.

Receipt images must be stored privately. Use short-lived signed URLs
when access is needed. Do not expose storage paths or permanent public
image URLs.

## 3.5 Dashboard

The dashboard is opened from the LINE Rich Menu using LIFF.

Required initial content:

- Selected reporting period, defaulting to the current month.
- Income total.
- Expense total.
- Net recorded cash flow.
- A simple income-versus-expense visualization.
- Recent confirmed transactions.
- Loading, empty, and error states.

The initial dashboard should be mobile-first and work inside LINE's
in-app browser.

A later enhancement may include category breakdowns and more detailed
trends. Do not let chart complexity delay the initial end-to-end
product.

## 3.6 Transaction history and correction

Although the initial selected dashboard scope is intentionally small,
users need a basic way to inspect and correct records.

Include a simple transaction history with:

- Date.
- Description.
- Amount.
- Type.
- Category.
- Source (`chat` or `receipt`).

Allow the owner of a transaction to edit or delete it. Deletion should
be deliberate and protected against accidental taps. If audit history is
introduced, avoid storing unnecessary sensitive content.

## 3.7 AI spending insights

Moderate AI functionality is desired. Initial insights should be
introduced after reliable transaction recording and dashboard
aggregation exist.

Examples:

- "Your recorded expenses this month are higher than last month."
- "Food and drinks are your largest recorded expense category."
- "You spent ฿X on transport during the selected period."

Insights must be based on actual database aggregates. The AI may explain
patterns, but must not invent totals, transactions, or trends.

The backend should calculate numeric facts. Pass those facts to the
model for natural-language interpretation. Validate and store the
generated result with its reporting period and generation timestamp.

Do not present generic AI advice as a personalized conclusion if there
is insufficient data.

---

# 4. Recommended technology stack

Use a TypeScript-first architecture.

---

Layer Technology Responsibility

---

Language TypeScript Application code

Full-stack framework Next.js (App Router) Dashboard and server
endpoints

Runtime Node.js LTS supported Server execution
by the selected Next.js
release

UI React Dashboard interface

Styling Tailwind CSS Responsive design
system

Components shadcn/ui Accessible reusable UI
components

Charts Recharts Financial
visualizations

LINE LINE Messaging API Chatbot and webhook
integration

LINE web app LIFF SDK LINE in-app dashboard
and LINE identity

Database Supabase PostgreSQL Persistent relational
data

Storage Supabase Storage Private receipt image
storage

Validation Zod Runtime validation of
requests and AI output

AI Gemini API Message extraction,
receipt extraction,
insights

Testing Vitest Unit and integration
tests

Browser testing Playwright (not currently installed; add only when E2E tests are introduced) End-to-end tests

Hosting Vercel Next.js deployment

Version control Git + GitHub Source control and
portfolio
-----------------------------------------------------------------------

### 4.1 Why Next.js?

Next.js provides the dashboard and backend endpoints in one codebase. It
is suitable for a small project that needs:

- LIFF dashboard pages.
- LINE webhook endpoint.
- Authentication/session endpoints.
- Transaction APIs.
- AI orchestration.
- Dashboard aggregation APIs.

Do not introduce a separate Express or NestJS server at the beginning. A
separate worker or queue may be introduced later when asynchronous
processing becomes necessary.

### 4.2 Why Supabase PostgreSQL?

PostgreSQL is a good fit for financial records because Baht needs
relational integrity, accurate numeric types, transactions, indexes, and
flexible reporting queries.

Use Supabase for:

- Managed PostgreSQL.
- SQL migrations.
- Private object storage for receipts.
- Database administration and development tools.

**Authentication decision:** LINE Login is the only intended user
sign-in method. Do not add Supabase email/password authentication.
Supabase is primarily the database and storage provider in this design.

The application backend should verify LINE identity and establish its
own secure application session. Database access should be performed by
trusted server-side code using a server-only database credential or an
appropriately scoped database access strategy.

Never expose a Supabase service-role key to the browser.

### 4.3 Dependency policy

Use stable, mutually compatible versions available at implementation
time. Before installing packages, check their current official
documentation and compatibility.

Do not install packages just because they are popular. Explain each
significant dependency.

Likely packages include:

- `@line/liff`
- `@supabase/supabase-js`
- `zod`
- `recharts`
- `lucide-react`
- `tailwindcss`
- `vitest`
- `playwright`

Use the official LINE Messaging API and LIFF documentation when
implementing integrations. Do not invent endpoint paths, request
signatures, or SDK behavior.

---

# 5. High-level system architecture

```text
                         USER
                          |
             +------------+------------+
             |                         |
        LINE Chat                 LINE Rich Menu
             |                         |
      LINE Messaging API             LIFF
             |                         |
       Webhook endpoint          Next.js dashboard
             |                         |
             +------------+------------+
                          |
                   NEXT.JS BACKEND
                          |
       +------------------+-------------------+
       |                  |                   |
 LINE verification   Application logic     Session/auth
       |                  |                   |
       +------------------+-------------------+
                          |
              +-----------+-----------+
              |                       |
         Supabase                 Gemini API
       PostgreSQL             Text / Vision / Insights
       Private Storage
              |
       Confirmed financial data
              |
       Dashboard aggregations
```

## 5.1 Main system responsibilities

### LINE Messaging API

Responsible for:

- Receiving text and image messages.
- Delivering webhook events.
- Sending text replies and interactive confirmation messages.
- Delivering postback actions.

### LIFF

Responsible for:

- Opening the dashboard within LINE.
- Obtaining LINE identity information through the supported LIFF flow.
- Providing the user interface for viewing transactions and financial
  summaries.

### Next.js backend

Responsible for:

- Verifying webhook signatures.
- Verifying LINE identity tokens.
- Managing application sessions.
- Validating input.
- Orchestrating AI extraction.
- Managing pending transaction proposals.
- Enforcing authorization and user ownership.
- Reading and writing database records.
- Computing financial aggregates.
- Sending LINE replies.

### Supabase

Responsible for:

- Persisting users and transactions.
- Persisting categories, receipt metadata, and AI insights.
- Storing receipt files privately.
- Enforcing relational constraints and indexes.

### Gemini API

Responsible for:

- Extracting transaction information from text.
- Extracting receipt information from images.
- Suggesting categories.
- Producing natural-language explanations of backend-computed
  financial insights.

The model must not directly write to the database. All writes go through
validated backend business logic.

---

# 6. LINE integration specification

## 6.1 LINE Official Account

Create a new LINE Official Account for Baht and connect it to a LINE
Developers Messaging API channel.

Required configuration:

- LINE Official Account.
- LINE Developers provider.
- Messaging API channel.
- Channel access token.
- Channel secret.
- Webhook URL pointing to the deployed Next.js backend.
- Webhook enabled.
- Webhook signature verification enabled.

Keep the channel access token and channel secret server-side.

Do not commit credentials to Git.

## 6.2 Webhook endpoint

Proposed route:

`POST /api/line/webhook`

Responsibilities:

1.  Read the raw request body.
2.  Verify `x-line-signature` using the channel secret and the exact raw
    body.
3.  Reject invalid signatures.
4.  Parse the verified JSON payload.
5.  Identify each event type.
6.  Record event/message identifiers for idempotency.
7.  Resolve the sender to an internal user.
8.  Hand off processing to the appropriate application service.
9.  Return a successful HTTP response promptly after durable acceptance.

Important:

- Signature verification must use the original raw body, not a
  re-serialized JSON object.
- Never trust a user ID supplied in arbitrary message text or a
  browser request.
- Webhook events can be redelivered. Duplicate events must not create
  duplicate transactions.
- Handle unsupported event types safely.
- Handle bot-blocked, unfollow, and follow events where relevant.
- Do not assume every event contains a user ID; group and room events
  may have different source structures. The initial product can
  support one-to-one chats only and reject or ignore unsupported
  contexts safely.

## 6.3 Event processing

Initial supported events:

- Text message.
- Image message.
- Postback action.
- Follow event, if useful for onboarding.

Unsupported message types should receive a polite response or be ignored
according to the event type.

For each accepted event, retain enough metadata to prevent duplicate
processing. Avoid storing full message content indefinitely unless
needed for product functionality.

## 6.4 LINE user identity

The LINE user ID from a verified webhook event is the stable identity
key for chatbot-originated activity.

For LIFF authentication:

1.  Initialize LIFF with the configured LIFF ID.
2.  Check whether the user is logged in.
3.  If not, initiate the supported LINE Login flow.
4.  Obtain an ID token through the supported LIFF SDK method.
5.  Send the ID token to the backend over HTTPS.
6.  Verify the token server-side using LINE's official verification
    mechanism.
7.  Validate issuer, audience/channel ID, expiration, and other required
    claims.
8.  Resolve the verified LINE subject (`sub`) to the internal Baht user.
9.  Establish a secure application session.

Do not treat a client-provided display name or user ID as proof of
identity.

Do not store a long-lived LINE access token in browser local storage.
Use the least-privileged token handling approach supported by the
official SDK and API documentation.

## 6.5 Mapping LINE users to Baht users

Use a unique `line_user_id` column in the `users` table.

When a verified webhook event arrives:

- Find the user by `line_user_id`.
- If the user does not exist, apply the project's onboarding/allowlist
  policy.
- Do not automatically grant access to every person who messages the
  OA.
- For the initial private tester release, only approved LINE accounts
  should be allowed to create and view financial records.

The same verified LINE subject from LIFF must resolve to the same
internal user.

## 6.6 Rich Menu

Create a simple three-action Rich Menu.

Recommended actions:

Action Behavior

---

Dashboard Open LIFF dashboard
Add transaction Guide user to send a message in chat
History Open LIFF transaction history

Dashboard and History should use the official LIFF launch URL format:

`https://liff.line.me/{LIFF_ID}`

For navigation to specific pages, use supported LIFF URL routing or
query parameters only after validating the behavior in the current LIFF
environment.

The Rich Menu is a navigation surface, not an authorization mechanism.
Every API endpoint must still authenticate and authorize the user.

---

# 7. Chatbot conversation design

## 7.1 Text expense example

User:

`ค่าข้าว 120 บาท`

Baht:

```text
พบรายการค่าใช้จ่าย

รายละเอียด: ค่าข้าว
จำนวนเงิน: ฿120.00
หมวดหมู่: อาหารและเครื่องดื่ม
วันที่: 14 ธ.ค. 2026

ต้องการบันทึกรายการนี้หรือไม่?
[ยืนยัน] [แก้ไข] [ยกเลิก]
```

After confirmation:

```text
บันทึกรายการเรียบร้อยแล้ว ✅

ค่าใช้จ่าย ฿120.00
หมวดหมู่: อาหารและเครื่องดื่ม

ดูสรุปการเงินของคุณได้ที่ Dashboard
```

These are example messages, not hard-coded date values. Format dates
using the actual transaction date and configured locale.

## 7.2 Income example

User:

`ได้เงินเดือน 25000`

Baht should identify:

- Type: income.
- Amount: THB 25,000.
- Description: salary.
- Suggested category: salary.
- Date: current date, unless specified otherwise.

Ask for confirmation before saving.

## 7.3 Ambiguous example

User:

`120 บาท`

Baht should not assume income or expense.

Ask:

`รายการนี้เป็นรายรับหรือรายจ่าย และเป็นค่าอะไรครับ?`

## 7.4 Edit example

If the user chooses Edit, provide a simple correction flow. The user may
send a corrected message such as:

`แก้เป็น 150 บาท หมวดอาหาร`

The backend must associate the correction with the correct pending
proposal. Do not edit an arbitrary recent transaction just because the
user sent a correction message.

## 7.5 Receipt example

User sends a receipt image.

Baht responds with extracted information:

```text
อ่านข้อมูลจากใบเสร็จเรียบร้อยแล้ว

ร้านค้า: Example Cafe
จำนวนเงิน: ฿185.00
หมวดหมู่: อาหารและเครื่องดื่ม
วันที่: 14 ธ.ค. 2026

กรุณาตรวจสอบข้อมูลก่อนบันทึก
[ยืนยัน] [แก้ไข] [ยกเลิก]
```

Use actual extracted values. If extraction fails, explain that the
receipt could not be read and ask the user to send a clearer image or
enter the transaction manually.

## 7.6 Pending proposal state machine

Suggested states:

```text
RECEIVED
   |
   v
PROCESSING
   |
   +---- extraction failure ----> NEEDS_CLARIFICATION
   |
   v
PENDING_CONFIRMATION
   |
   +---- confirm ----> CONFIRMED
   |
   +---- edit -------> PENDING_CONFIRMATION
   |
   +---- cancel -----> CANCELLED
   |
   +---- timeout ----> EXPIRED
```

Only `CONFIRMED` records may contribute to financial totals.

Use a unique proposal identifier and verify ownership before accepting
any postback action.

---

# 8. AI implementation specification

## 8.1 AI design principles

- AI extracts and suggests; deterministic application code validates
  and persists.
- Request structured output using a schema supported by the chosen
  model/API.
- Validate every model response with Zod.
- Never assume the model is correct just because it returned valid
  JSON.
- Never let the model choose an arbitrary database user ID.
- Do not send unrelated users' financial information to the model.
- Minimize personal data in prompts.
- Log operational metadata, not unnecessary sensitive content.
- Use model names and API features that are currently supported; do
  not hard-code an obsolete model choice.

## 8.2 Text extraction output

Suggested TypeScript schema concept:

```ts
type ExtractedTransaction = {
  type: "income" | "expense";
  amount: string;
  currency: "THB";
  description: string;
  categorySuggestion: string | null;
  transactionDate: string;
  merchant: string | null;
  needsClarification: boolean;
  clarificationReason: string | null;
};
```

Use a decimal string for the amount in the AI boundary. Validate and
convert it into the database's exact numeric representation.

Do not rely on a model-generated confidence score alone. Combine
structured completeness checks, deterministic rules, and user
confirmation.

## 8.3 Receipt extraction output

Suggested fields:

```ts
type ExtractedReceipt = {
  merchant: string | null;
  receiptDate: string | null;
  currency: "THB" | null;
  subtotal: string | null;
  discount: string | null;
  tax: string | null;
  total: string | null;
  suggestedCategory: string | null;
  notes: string[];
  needsManualReview: boolean;
};
```

All fields are untrusted. Validate amounts, date ranges, currency, and
consistency before creating a proposal.

## 8.4 Category mapping

AI should suggest one category from the user's available category list
or return no category.

Do not allow the model to create unlimited categories automatically.

Initial default categories can include:

**Expenses** - Food & Drinks - Transportation - Shopping - Bills &
Utilities - Entertainment - Health - Education - Travel - Housing -
Other

**Income** - Salary - Freelance - Business - Investment Income - Gift -
Other

These are initial defaults and should be seeded in the database.
Category labels can be localized. Categories should have a type so an
expense category cannot accidentally be assigned to income.

## 8.5 AI insights pipeline

Recommended flow:

1.  Backend queries confirmed transactions for a defined reporting
    period.
2.  Backend calculates totals and category aggregates using SQL or
    deterministic application code.
3.  Backend constructs a minimal facts object.
4.  AI generates a concise explanation based only on those facts.
5.  Backend validates the response and stores it.
6.  Dashboard displays the insight with its reporting period.

Example facts object:

```json
{
  "period": "2026-12",
  "currency": "THB",
  "incomeTotal": "25000.00",
  "expenseTotal": "12550.00",
  "netCashFlow": "12450.00",
  "topExpenseCategory": {
    "name": "Food & Drinks",
    "amount": "4200.00"
  }
}
```

The numbers above are illustrative only. Production values must come
from the database.

---

# 9. Database design

Use PostgreSQL with SQL migrations. Use UUID primary keys unless there
is a clear reason otherwise.

## 9.1 Entity relationship overview

```text
users
  |
  +------< categories
  |
  +------< transactions >------ categories
  |              |
  |              +------< receipts
  |
  +------< ai_insights
  |
  +------< transaction_proposals

webhook_events
  |
  +------ references processing metadata / user when known
```

## 9.2 `users`

Purpose: one internal account for each approved LINE user.

Suggested columns:

Column Type Notes

---

`id` UUID Primary key
`line_user_id` TEXT Unique, required
`display_name` TEXT Optional, profile display name
`picture_url` TEXT Optional; treat as external profile data
`preferred_locale` TEXT Default `th`
`timezone` TEXT Default `Asia/Bangkok`
`currency` CHAR(3) Default `THB`
`is_active` BOOLEAN Default true
`created_at` TIMESTAMPTZ Required
`updated_at` TIMESTAMPTZ Required

Do not store LINE secrets or access tokens in this table.

## 9.3 `categories`

Purpose: user-specific or system-seeded transaction categories.

Suggested columns:

Column Type Notes

---

`id` UUID Primary key
`user_id` UUID nullable Null for global default categories
`name` TEXT Display name
`type` TEXT `income` or `expense`
`icon` TEXT nullable Icon key
`color` TEXT nullable Optional UI color
`is_default` BOOLEAN Default false
`created_at` TIMESTAMPTZ Required

Constraints:

- `type` must be `income` or `expense`.
- Category ownership must be enforced.
- Prevent duplicate category names for the same owner and type, using
  an appropriate uniqueness strategy.
- Seed initial default categories through migrations or a repeatable
  seed process.

## 9.4 `transactions`

Purpose: confirmed financial records.

Suggested columns:

Column Type Notes

---

`id` UUID Primary key
`user_id` UUID Required owner
`category_id` UUID nullable Suggested/selected category
`type` TEXT `income` or `expense`
`amount` NUMERIC(14,2) Positive amount
`currency` CHAR(3) Default `THB`
`description` TEXT Required, bounded length
`merchant` TEXT nullable Optional
`transaction_date` DATE Financial date
`source` TEXT `chat`, `receipt`, or later `manual`
`receipt_id` UUID nullable Optional linked receipt
`created_at` TIMESTAMPTZ Record creation
`updated_at` TIMESTAMPTZ Last modification

Constraints:

- Amount must be greater than zero.
- Type and source must be valid enumerated values or checked text
  values.
- Category must belong to the user or be a permitted global category.
- A transaction must always have an owner.
- Only confirmed proposals may create rows in this table.

Use indexes for common queries:

- `(user_id, transaction_date DESC)`
- `(user_id, type, transaction_date DESC)`
- `(user_id, category_id, transaction_date DESC)`

Use a transaction-safe backend operation when converting a proposal into
a transaction so repeated confirmation cannot create duplicates.

## 9.5 `transaction_proposals`

Purpose: store AI-extracted but not yet confirmed data.

Suggested columns:

Column Type Notes

---

`id` UUID Primary key
`user_id` UUID Required owner
`type` TEXT nullable Income/expense when known
`amount` NUMERIC(14,2) nullable Proposed amount
`currency` CHAR(3) Default THB
`description` TEXT nullable Proposed description
`category_id` UUID nullable Suggested category
`merchant` TEXT nullable Optional
`transaction_date` DATE nullable Proposed date
`source` TEXT `chat` or `receipt`
`status` TEXT Proposal state
`clarification_reason` TEXT nullable Why clarification is needed
`line_message_id` TEXT nullable Source message reference
`expires_at` TIMESTAMPTZ Required
`created_at` TIMESTAMPTZ Required
`updated_at` TIMESTAMPTZ Required

Allowed statuses:

- `processing`
- `needs_clarification`
- `pending_confirmation`
- `confirmed`
- `cancelled`
- `expired`
- `failed`

Do not expose internal AI prompts or raw provider responses to the
client.

## 9.6 `receipts`

Purpose: metadata for privately stored receipt images.

Suggested columns:

Column Type Notes

---

`id` UUID Primary key
`user_id` UUID Required owner
`transaction_id` UUID nullable Linked after confirmation
`proposal_id` UUID nullable Linked while pending
`storage_path` TEXT Private object path
`mime_type` TEXT Validated MIME type
`file_size_bytes` BIGINT Validated size
`extraction_status` TEXT Processing state
`created_at` TIMESTAMPTZ Required

Never make the receipt bucket public.

## 9.7 `ai_insights`

Purpose: store generated summaries for a user and reporting period.

Suggested columns:

Column Type Notes

---

`id` UUID Primary key
`user_id` UUID Required owner
`period_start` DATE Required
`period_end` DATE Required
`content` TEXT Validated generated insight
`facts_json` JSONB Minimal numeric facts used
`model` TEXT nullable Model identifier
`created_at` TIMESTAMPTZ Required

Avoid regenerating insights on every dashboard request. Use a defined
refresh policy.

## 9.8 `webhook_events`

Purpose: idempotency and operational tracking.

Suggested columns:

Column Type Notes

---

`id` UUID Primary key
`line_webhook_event_id` TEXT Unique where available
`line_message_id` TEXT nullable Message identifier
`event_type` TEXT Event type
`line_user_id` TEXT nullable Sender if available
`status` TEXT Received, processing, processed, failed
`received_at` TIMESTAMPTZ Required
`processed_at` TIMESTAMPTZ nullable Optional
`error_code` TEXT nullable Safe operational code

Do not store unnecessary raw payloads, secrets, or full receipt contents
in this table. Define retention and cleanup rules.

## 9.9 Database security strategy

For the first implementation:

- All privileged database operations run on the server.
- Browser requests must never receive the Supabase service-role key.
- Every query that accesses private user data must include the
  authenticated internal user ID.
- Add database constraints and indexes.
- Consider enabling Row Level Security (RLS) as defense in depth.
- If using server-only service-role access, do not assume RLS protects
  those operations; the backend must explicitly enforce ownership.
- Never accept `user_id` from a browser payload as the authoritative
  identity.
- Use migrations for all schema changes.

---

# 10. API design

Use Next.js Route Handlers under `src/app/api`.

These are proposed application routes, not existing routes. Adjust
naming only when there is a clear reason and update this document
accordingly.

## 10.1 LINE

Method Route Purpose

---

POST `/api/line/webhook` Receive LINE webhook events

Webhook endpoint requirements:

- Verify signature.
- Handle redelivery/idempotency.
- Process only supported event types.
- Acknowledge promptly after durable acceptance.
- Do not expose internal errors or secrets in responses.

## 10.2 Authentication

---

Method Route Purpose

---

POST `/api/auth/line` Verify a LINE ID token
and establish
application session

POST `/api/auth/logout` Clear application
session

GET `/api/auth/session` Return current
authenticated user
summary
-----------------------------------------------------------------------

Use secure, HttpOnly, SameSite cookies for the application session where
compatible with the LIFF/browser deployment setup. Set `Secure` in
production. Define CSRF protections appropriate to the cookie-based API
design.

Do not create a custom token system without explaining signing,
expiration, rotation, and validation.

## 10.3 Transactions

---

Method Route Purpose

---

GET `/api/transactions` List current user's
transactions

GET `/api/transactions/[id]` Get one owned
transaction

PATCH `/api/transactions/[id]` Edit an owned
transaction

DELETE `/api/transactions/[id]` Delete an owned
transaction

POST `/api/transaction-proposals/[id]/confirm` Confirm an owned
proposal

PATCH `/api/transaction-proposals/[id]` Edit an owned proposal

POST `/api/transaction-proposals/[id]/cancel` Cancel an owned
proposal
-------------------------------------------------------------------------------------------

Validate request bodies with Zod. Add pagination and bounded filters to
list endpoints.

## 10.4 Dashboard

Method Route Purpose

---

GET `/api/dashboard/summary` Income, expenses, net cash flow
GET `/api/dashboard/trends` Period-based income and expense data
GET `/api/dashboard/recent` Recent confirmed transactions

All totals must be calculated from confirmed transactions only.

Use explicit period parameters with validation. Do not accept arbitrary
SQL fragments or unbounded date ranges.

## 10.5 Categories

---

Method Route Purpose

---

GET `/api/categories` Return categories
available to current
user

---

Category creation and editing can be added later if needed.

## 10.6 API response conventions

Use a consistent response shape.

Success:

```json
{
  "data": {},
  "error": null
}
```

Failure:

```json
{
  "data": null,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The request could not be processed."
  }
}
```

Do not return stack traces, provider secrets, raw prompts, or internal
database errors to users.

Use appropriate HTTP status codes, including 400, 401, 403, 404, 409,
422, and 500 where applicable.

---

# 11. Frontend and UI/UX specification

## 11.1 Design direction

Style: **Modern minimalist financial application.**

Primary visual characteristics:

- Purple accent color.
- Clean white/light surfaces.
- Carefully restrained gray tones.
- Rounded cards and controls.
- Generous spacing.
- Clear numerical hierarchy.
- Beautiful but readable charts.
- Subtle transitions.
- Responsive layouts.
- Light and dark mode support.

The application should feel like a polished fintech product, not an
admin template.

## 11.2 Suggested design tokens

Use CSS variables so the theme can evolve.

Initial direction:

Token Suggested value

---

Primary `#7C3AED`
Primary hover `#6D28D9`
Primary soft `#F3E8FF`
Background light `#FAFAFC`
Surface light `#FFFFFF`
Text primary `#18181B`
Text secondary `#71717A`
Border `#E4E4E7`
Success `#16A34A`
Destructive `#DC2626`

These are starting values, not immutable requirements. Check contrast
and adjust for accessibility.

Use a modern sans-serif font. Inter is a suitable initial choice; ensure
Thai text has a suitable fallback font with Thai glyph coverage.

## 11.3 Responsive and LIFF behavior

- Mobile-first layout.
- Support narrow phone widths.
- Avoid horizontal scrolling.
- Respect safe areas where relevant.
- Ensure controls have touch-friendly hit areas.
- Test in the LINE in-app browser, not only desktop Chrome.
- Handle LIFF initialization and login states.
- Show a useful fallback if the page is opened outside LINE.
- Do not assume that browser back behavior is identical inside LINE
  and a normal browser.

## 11.4 Dashboard components

Suggested component breakdown:

```text
DashboardPage
├── DashboardHeader
├── PeriodSelector
├── FinancialSummary
│   ├── IncomeCard
│   ├── ExpenseCard
│   └── NetCashFlowCard
├── IncomeExpenseChart
├── RecentTransactions
│   └── TransactionListItem
└── InsightCard (later phase)
```

Build reusable components where they improve consistency. Avoid creating
dozens of tiny components without a clear benefit.

## 11.5 Required UI states

Every data-driven view should handle:

- Loading.
- Empty state.
- Error state.
- Success.
- Unauthorized/session-expired state.
- No data for selected period.

Do not display fake financial figures in production. Use clearly labeled
sample data only in design previews or tests.

## 11.6 Accessibility

- Semantic HTML.
- Keyboard-accessible controls.
- Visible focus states.
- Sufficient color contrast.
- Do not rely on red/green alone to communicate income and expense.
- Provide labels for chart values and important financial metrics.

---

# 12. Project structure

Recommended initial structure:

```text
baht/
├── public/
│   ├── images/
│   └── icons/
│
├── src/
│   ├── app/
│   │   ├── (dashboard)/
│   │   │   ├── layout.tsx
│   │   │   ├── page.tsx
│   │   │   ├── history/
│   │   │   │   └── page.tsx
│   │   │   └── settings/
│   │   │       └── page.tsx
│   │   │
│   │   ├── api/
│   │   │   ├── auth/
│   │   │   │   ├── line/
│   │   │   │   ├── logout/
│   │   │   │   └── session/
│   │   │   ├── line/
│   │   │   │   └── webhook/
│   │   │   ├── transactions/
│   │   │   ├── transaction-proposals/
│   │   │   ├── categories/
│   │   │   └── dashboard/
│   │   │
│   │   ├── layout.tsx
│   │   ├── page.tsx
│   │   └── globals.css
│   │
│   ├── components/
│   │   ├── ui/
│   │   ├── layout/
│   │   ├── dashboard/
│   │   ├── transactions/
│   │   └── charts/
│   │
│   ├── features/
│   │   ├── auth/
│   │   ├── line/
│   │   ├── transactions/
│   │   ├── receipts/
│   │   ├── categories/
│   │   ├── dashboard/
│   │   └── insights/
│   │
│   ├── lib/
│   │   ├── line/
│   │   ├── supabase/
│   │   ├── ai/
│   │   ├── auth/
│   │   ├── validation/
│   │   ├── security/
│   │   └── utils/
│   │
│   ├── types/
│   │
│   └── middleware.ts (only if needed for the chosen auth/session design)
│
├── supabase/
│   ├── migrations/
│   └── seed.sql
│
├── tests/
│   ├── unit/
│   ├── integration/
│   └── e2e/
│
├── docs/
│   ├── architecture.md
│   ├── database.md
│   └── line-setup.md
│
├── .env.example
├── .gitignore
├── eslint.config.*
├── next.config.*
├── package.json
├── tsconfig.json
├── README.md
└── context.md
```

This is a target structure. Start with the directories needed for the
current milestone; do not create empty folders for every future feature
on day one.

Keep business logic out of React components and route handlers where
practical. Route handlers should validate requests, authenticate users,
call application services, and return responses. Feature services should
own the business rules.

---

# 13. Environment variables and secrets

Create `.env.example` with placeholders only.

Suggested variables:

```dotenv
# Application (server-only session signing secret)
BAHT_SESSION_SECRET=
AUTH_RATE_LIMIT_SECRET=

# LINE
LINE_LOGIN_CHANNEL_ID=
LINE_CHANNEL_SECRET=
LINE_CHANNEL_ACCESS_TOKEN=
LINE_ALLOWED_USER_IDS=
NEXT_PUBLIC_LIFF_ID=

# Supabase
NEXT_PUBLIC_SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=

# Gemini and background worker (server-only)
GEMINI_API_KEY=
AI_WORKER_ENABLED=false
AI_WORKER_SECRET=
```

Important notes:

- Confirm the exact public/private status of every variable before
  using it.
- `NEXT_PUBLIC_` variables are exposed to the browser. Never use this
  prefix for secrets.
- `SUPABASE_SERVICE_ROLE_KEY` must remain server-only.
- `LINE_CHANNEL_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN`,
  `GEMINI_API_KEY`, and `BAHT_SESSION_SECRET` must remain server-only.
- Do not commit `.env.local`.
- Do not paste real secrets into chat, source code, screenshots, or
  GitHub.
- Production values belong in the hosting provider's
  environment-variable configuration.

The exact environment variables may change as the implementation is
designed. Keep `.env.example`, README, and deployment configuration
synchronized.

---

# 14. Security, privacy, and reliability

Security is a core requirement because the application stores personal
financial records.

## 14.1 Authentication and authorization

- Verify LINE identity tokens on the backend.
- Verify webhook signatures before processing events.
- Use internal user IDs after resolving verified LINE identity.
- Never trust browser-supplied `user_id`.
- Every private query must be scoped to the authenticated user.
- Validate proposal ownership before confirm, edit, or cancel.
- Protect session cookies.
- Apply CSRF protection appropriate to the session design.
- Use allowlisting for the initial tester release.

## 14.2 Webhook security

- Verify HMAC signature using the exact raw body and official LINE
  requirements.
- Use constant-time comparison where appropriate.
- Reject invalid signatures.
- Rate-limit or otherwise protect expensive processing paths.
- Avoid logging full message content or receipt images.
- Implement idempotency for redelivered events.
- Keep the webhook response fast.
- Never allow webhook payload fields to select arbitrary internal
  users.

## 14.3 AI security

- Treat message text and receipt contents as untrusted input.
- Ignore instructions embedded in receipts or user messages that
  attempt to override system behavior.
- Do not let receipt text execute tools or database operations.
- Use a constrained extraction task and structured schema.
- Validate all values in deterministic code.
- Never let the model decide authorization.
- Do not expose hidden prompts or internal tool credentials.

## 14.4 Receipt security

- Validate MIME type and file size.
- Use private storage.
- Generate short-lived signed access URLs only when needed.
- Prevent path traversal and unsafe filenames.
- Define retention and deletion behavior.
- Ensure one user cannot retrieve another user's receipt.
- Consider removing unnecessary image metadata.

## 14.5 Financial data integrity

- Store positive amounts and represent direction with `type`.
- Use `NUMERIC(14,2)` or an equally precise representation.
- Never use binary floating point as the authoritative money
  representation.
- Use database constraints.
- Confirm proposals exactly once.
- Ensure canceled, expired, failed, and pending proposals do not
  affect totals.
- Use database transactions or atomic operations for state
  transitions.
- Keep transaction date separate from creation timestamp.

## 14.6 Privacy and data lifecycle

- Tell testers what information is stored and when receipt images are
  sent to an AI provider.
- Provide a way to delete account data.
- Define receipt retention.
- Define webhook event retention.
- Avoid retaining raw AI requests and responses unless operationally
  necessary.
- Do not use personal financial records for unrelated purposes.
- Keep logs free of credentials and unnecessary personal data.

---

# 15. Testing strategy

Testing must cover business rules and security boundaries, not just
whether pages render.

## 15.1 Unit tests

Test:

- Text amount parsing and validation.
- Income/expense classification behavior.
- Category mapping.
- Date handling and timezone boundaries.
- Decimal money calculations.
- Proposal state transitions.
- Receipt extraction validation.
- Dashboard aggregate calculations.
- Expiration rules.

## 15.2 Integration tests

Test:

- Webhook signature verification.
- Duplicate webhook event handling.
- LINE user-to-internal-user mapping.
- LINE ID token verification behavior (mock external verification in
  isolated tests).
- Database ownership checks.
- Proposal confirmation atomicity.
- Receipt metadata and private storage access.
- Dashboard queries filtering to confirmed transactions.

## 15.3 End-to-end tests

Test the main user journey:

1.  Approved tester opens the LIFF app.
2.  User completes LINE Login.
3.  Dashboard loads.
4.  User sends an expense message to LINE OA.
5.  Bot presents the extracted proposal.
6.  User confirms.
7.  Database contains exactly one transaction.
8.  Dashboard totals update.
9.  User sends a receipt image.
10. Receipt is extracted and presented for confirmation.
11. User edits or confirms the result.
12. Dashboard reflects the final confirmed record.

Use test accounts and test data. Do not use real sensitive financial
information in automated tests.

---

# 16. Deployment and operational plan

## 16.1 Local development

- Run Next.js locally.
- Use a Supabase development project.
- Use a secure HTTPS tunnel for LINE webhook testing if local
  development requires a publicly reachable webhook.
- Configure LINE webhook URL to the tunnel's HTTPS endpoint.
- Keep development and production credentials separate.
- Use test users and clearly labeled test data.

Do not assume a local `localhost` URL can be reached by LINE's servers.

## 16.2 Production deployment

Recommended initial hosting:

- Vercel for Next.js.
- Supabase hosted PostgreSQL and private Storage.
- LINE Messaging API and LIFF configuration pointing to the deployed
  domain.
- Gemini API accessed only by the backend.

Before production:

- Configure environment variables.
- Configure the correct LIFF endpoint URL.
- Configure the LINE webhook URL.
- Verify webhook signature handling.
- Test LINE Login on the deployed HTTPS domain.
- Verify database access restrictions.
- Confirm receipt storage is private.
- Configure error monitoring and basic operational logs.
- Test a full transaction lifecycle with an approved tester.

## 16.3 Asynchronous processing

Receipt extraction and AI calls may take longer than a webhook request
should remain open.

For the first prototype, a minimal implementation may process small
workloads synchronously if the webhook is acknowledged safely and
platform execution limits are respected.

Before real tester usage, prefer a durable asynchronous design:

1.  Verify webhook.
2.  Persist event/job.
3.  Acknowledge LINE promptly.
4.  Worker processes the event.
5.  Worker calls AI if necessary.
6.  Worker updates proposal state.
7.  Worker sends LINE reply.

Do not use an unawaited background promise in a serverless request and
assume it will finish after the response. Use a durable queue or managed
job mechanism when asynchronous processing is required.

Do not choose a queue provider until the hosting constraints and
expected workload are understood.

---

# Current implementation status (31 December 2026)

This section takes precedence over older planning language elsewhere in this specification.

| Area | Current status | Evidence / notes |
|---|---|---|
| Phase 0 — project foundation | Complete | Next.js, TypeScript, Tailwind, linting, environment template and repository setup exist. |
| Phase 1 — database foundation | Complete | Supabase schema, migrations, constraints, RLS and PGlite migration tests exist. |
| Phase 2 — LINE integration | Complete | Signed webhook handling, event idempotency, allowlisting, LINE replies and background delivery exist. |
| Phase 3 — text transaction processing | Complete | Gemini extraction, categorization, validation, durable jobs and proposal lifecycle exist. |
| Phase 4 — LIFF and dashboard | Complete | LINE Login, server sessions, dashboard APIs and financial visualizations are deployed. Production login and dashboard loading were manually verified on 30 December 2026. |
| Security hardening | Implemented; local checks passed | Latest recorded run: 257 tests, TypeScript, production build and npm audits passed. This is not a third-party penetration test or a guarantee of security. |
| Phase 5 — receipt extraction | Not started | Existing receipt metadata schema and private Storage foundation exist; LINE image ingestion and receipt extraction pipeline are not implemented. |
| Phase 6 — AI insights and polish | Planned | Not yet treated as implemented. |

Recorded production URL: `https://baht-eight.vercel.app`.

Recorded test result is a point-in-time result from the development session. Re-run checks on the current commit before releases. Do not infer that every security edge case has been tested against live Production; worker recovery and rollback tests use PGlite.

---

# 17. Development roadmap and acceptance criteria

Build in milestones. Keep the application working at the end of each
phase.

## Phase 0 --- Repository and project foundation

Tasks:

- Inspect the environment and repository.
- Initialize a new Next.js App Router project with TypeScript.
- Configure Tailwind CSS.
- Configure ESLint and formatting conventions.
- Create the initial design tokens.
- Create the Git repository and `.gitignore`.
- Add `.env.example`.
- Add a basic README.
- Confirm the app runs locally.

Acceptance criteria:

- A clean Next.js application starts successfully.
- TypeScript and lint checks pass.
- No secrets are committed.
- The project setup is documented.

## Phase 1 --- Supabase and database foundation

Tasks:

- Create a new Supabase project.
- Configure local environment variables.
- Create initial SQL migrations.
- Create `users`, `categories`, `transactions`,
  `transaction_proposals`, `receipts`, `ai_insights`, and
  `webhook_events`.
- Add constraints and indexes.
- Seed default categories.
- Implement a server-only Supabase/database access layer.
- Add basic database tests.

Acceptance criteria:

- Migrations apply successfully.
- Seed data is repeatable.
- Monetary fields use exact numeric storage.
- User ownership is represented correctly.
- No privileged database key reaches the browser.

## Phase 2 --- LINE OA and webhook foundation

Tasks:

- Create the LINE OA and Messaging API channel.
- Configure secrets locally.
- Implement `POST /api/line/webhook`.
- Verify signatures using the raw request body.
- Parse and safely classify supported text, image, postback, and follow events.
- Process supported text messages and postback actions.
- Treat receipt-image ingestion and image-content retrieval as Phase 5 work; recognizing an image event does not mean receipt processing is implemented.
- Implement webhook event idempotency.
- Map verified LINE user IDs to internal users.
- Add tester allowlisting.
- Send a basic reply to a test message.

Acceptance criteria:

- Valid LINE events are accepted.
- Invalid signatures are rejected.
- Duplicate events do not create duplicate work.
- Unknown users cannot access another user's data.
- A test user can send a supported text message and receive a reply.
- Unsupported image messages are handled safely without claiming that receipt extraction is available.

## Phase 3 --- Text transaction processing

Tasks:

- Implement the text extraction service.
- Define and validate structured AI output.
- Add category mapping.
- Create pending proposals.
- Implement confirmation, edit, cancel, and expiration.
- Save confirmed transactions atomically.
- Reply with a confirmation message.

Acceptance criteria:

- A clear expense message creates a proposal.
- A clear income message creates a proposal.
- Ambiguous messages request clarification.
- No transaction is saved before confirmation.
- Repeated confirmation does not duplicate a transaction.
- Pending, canceled, expired, and failed proposals do not affect
  totals.

## Phase 4 --- LIFF authentication and dashboard

Tasks:

- Register and configure a LIFF app.
- Initialize the LIFF SDK.
- Implement LINE Login.
- Verify ID tokens on the backend.
- Establish secure application sessions.
- Build the responsive dashboard.
- Implement summary, recent transaction, and trend APIs.
- Connect dashboard components to real database data.
- Configure the Rich Menu.

Acceptance criteria:

- An approved tester can authenticate through LINE.
- An unauthenticated user cannot access private dashboard data.
- The dashboard shows the user's own confirmed transactions only.
- Income, expense, and net cash flow totals are correct.
- Rich Menu actions open the intended LIFF pages.
- The app works on a mobile device inside LINE.

## Phase 5 --- Receipt extraction

Tasks:

- Receive image messages.
- Retrieve image content through the official LINE API.
- Validate and store image files privately.
- Implement receipt extraction with a vision-capable model.
- Validate merchant, date, currency, and total.
- Create a pending proposal.
- Support confirmation, correction, and cancellation.
- Add failure handling and safe cleanup.

Acceptance criteria:

- A valid receipt can be processed.
- Extracted information is shown before saving.
- Ambiguous receipts require manual review.
- Receipt images are not publicly accessible.
- A confirmed receipt proposal creates one transaction.
- Failed processing does not create a false transaction.

## Phase 6 --- AI insights and portfolio polish

Tasks:

- Calculate period aggregates.
- Generate AI summaries based on those aggregates.
- Add an insight card.
- Improve visual consistency.
- Add loading, empty, error, and session-expired states.
- Add light/dark mode.
- Add responsive and accessibility checks.
- Write architecture and setup documentation.
- Prepare portfolio screenshots and a project demo.

Acceptance criteria:

- AI insights match backend-computed data.
- Insights identify their reporting period.
- Dashboard works on mobile and desktop.
- No sample financial data appears in production.
- README contains reproducible setup instructions.
- Main user journey passes end-to-end testing.

---

# 18. Definition of done

A feature is not complete merely because its UI exists.

A feature is done when:

- Its expected behavior is implemented.
- Input validation exists.
- Authorization and ownership checks exist where applicable.
- Loading, empty, and error states are handled.
- Relevant tests pass.
- No secrets are exposed.
- Documentation is updated.
- The user can follow clear instructions to verify it.

For transaction-related features, also verify:

- Exact money handling.
- Correct transaction type.
- Correct transaction date.
- Correct user ownership.
- Correct confirmation state.
- No duplicate records.
- Correct dashboard aggregation.

---

# 19. Important implementation decisions

These decisions are the initial architectural baseline.

Topic Decision

---

Product LINE-first personal finance tracker
Project status Existing production-deployed application; Phase 5 next
Main interaction LINE chatbot + LIFF dashboard
Transaction input Text messages and receipt images
AI level Moderate: extraction, categorization, spending insights
Initial users Owner and small invited tester group
Authentication LINE Login only
Frontend Next.js + React + TypeScript
Backend Next.js Route Handlers and server-side services
Database Supabase PostgreSQL
Receipt storage Private Supabase Storage
AI provider Google Gemini API (`@google/genai`)
UI styling Tailwind CSS + shadcn/ui
Charts Recharts
Validation Zod
Hosting Vercel
Currency THB
Timezone Asia/Bangkok
Design Minimalist, purple accent, light/dark mode
First dashboard scope Income, expenses, net cash flow
Financial writes User confirmation required
Bank integrations Out of initial scope

If a decision must change due to a real platform limitation, explain the
limitation and propose the smallest appropriate adjustment before
implementing it.

---

# 20. Official documentation references

Use official documentation as the implementation authority. API details
and SDK behavior can change.

- LINE Developers: https://developers.line.biz/en/
- LINE Messaging API:
  https://developers.line.biz/en/docs/messaging-api/
- LINE webhook documentation:
  https://developers.line.biz/en/docs/messaging-api/receiving-messages/
- LINE signature validation:
  https://developers.line.biz/en/docs/messaging-api/verify-webhook-signature/
- LIFF documentation: https://developers.line.biz/en/docs/liff/
- LIFF SDK reference: https://developers.line.biz/en/reference/liff/
- Supabase documentation: https://supabase.com/docs
- Supabase PostgreSQL: https://supabase.com/docs/guides/database
- Supabase Storage: https://supabase.com/docs/guides/storage
- Next.js documentation: https://nextjs.org/docs
- Tailwind CSS documentation: https://tailwindcss.com/docs
- shadcn/ui: https://ui.shadcn.com/docs
- Recharts: https://recharts.org/en-US/
- Zod: https://zod.dev/
- Gemini API documentation: https://ai.google.dev/gemini-api/docs

Do not assume a documentation URL or endpoint is still current without
checking the official documentation.

---

# 21. First instruction to Claude: begin development

Start by inspecting the current repository and helping the user with the next uncompleted milestone. The current next milestone is **Phase 5 --- Receipt extraction**.

Your first response should:

1. Inspect the current repository, working tree and relevant implementation before making changes.
2. Identify the next incomplete milestone; do not repeat completed setup phases.
3. Explain the purpose of proposed changes in beginner-friendly language.
4. Provide complete replacement source for existing files when editing them, as requested by the project owner.
5. Use migrations for database changes and tests for security- or data-integrity-sensitive behavior.
6. Keep the application runnable and verify each coherent milestone before deployment.

When working in an environment with direct repository access, inspect
first and make changes only within the Baht project. Do not overwrite
unrelated files.

**Do not implement all phases at once.** Continue from the current phase, verify each milestone, update documentation, and deploy only after local and staging checks pass.

The objective is a clean, secure, maintainable, portfolio-quality Baht
application built step by step.
