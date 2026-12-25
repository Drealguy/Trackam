# Trackam architecture

This document describes the current high-level structure. It is intended to help contributors find the right place to work; the source code remains the authority when details change.

## Overview

Trackam is a TypeScript application built around a Telegram bot. It uses Telegraf for Telegram interactions and Supabase PostgreSQL for persistence. It can run as a long-lived Node.js process or through Vercel webhook functions. A separate Google Apps Script can read supported OPay transfer notification emails and submit limited transaction details to Trackam.

## Main components

| Location | Responsibility |
| --- | --- |
| `src/index.ts` | Application entry point and bot startup |
| `src/bot/` | Bot setup and shared Telegram middleware |
| `src/commands/` | Telegram command handlers |
| `src/services/` | Expense, income, reporting, and insight workflows |
| `src/database/` | Supabase access and persistence helpers |
| `src/utils/` | Shared validation and utility functions |
| `src/vercel.ts` and `api/` | Vercel request handling |
| `src/webhook.ts` | Telegram webhook management |
| `google-apps-script/` | Gmail-based OPay notification import |
| `supabase/` | Database schema and ordered SQL migrations |
| `tests/` | Automated tests |

## Request and data flow

1. A user sends a command or message to the Telegram bot.
2. Telegram updates are handled by the Telegraf application, either through the running process or the Vercel webhook route.
3. Command handlers validate and interpret the input, then call service/database code.
4. Supabase stores and retrieves the user's expense, income, and reporting data.
5. Scheduled or triggered workflows send summaries and insights back through Telegram.

The Gmail import is a separate flow. Google Apps Script checks supported OPay notification emails, validates the expected message format/signature, and sends the limited fields described in the README to the configured Trackam endpoint. Imported transactions are initially uncategorized so the user can classify them.

## Important design constraints

- Trackam is currently configured for approved Telegram user IDs. Do not assume it is a public multi-user service.
- Each self-hosted installation uses its own Telegram bot and Supabase project.
- Never expose Telegram bot tokens, Supabase secret keys, import keys, or Gmail authorization data.
- Financial calculations should be deterministic and covered by tests; do not introduce an AI dependency for arithmetic.
- Database SQL files are applied in the order documented in the README. Changes to schema or migration order must be explained clearly.
- The Gmail integration should request only the permissions it needs and transmit only the fields required for importing a transaction.

## Local development

See the root [README](../README.md) for the full environment setup, database migration order, Telegram configuration, Gmail import setup, and deployment instructions.

Useful checks:

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

When changing a flow, trace it across the command/route, service, and database layers rather than putting business logic directly into a Telegram handler.
