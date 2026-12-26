# Trackam

A lightweight Telegram bot for tracking personal expenses.

Trackam records money in and out, in naira and dollars. Use `/add` for expenses, `/income` for money you receive and `/stats` to compare them. Use `/opening` each month to set your opening balance, and `/stats` will show how much should be left. Every day, it sends your expected starting balance at about 7 AM and your stats at about 11 PM, Nigerian time. `/insights` shows your spending patterns over the last 30 days (`/insights week` for 7 days): every category, the time of day and day of the week you spend most, how it compares with the period before, and every spend of ₦15,000 or more. The same insights for the week arrive every Sunday at about 9 PM. It works in private chats, only for approved Telegram users. Send `/help` to see its commands.

## Commands

| Command | What it does | Example |
| --- | --- | --- |
| `/start` | Start the bot and see a short introduction. | `/start` |
| `/help` | Show the list of commands. | `/help` |
| `/add` | Record an expense. Send the amount, then answer the follow up questions. | `/add` |
| `/income` | Record money you receive. Send the amount, then answer the follow up questions. | `/income` |
| `/opening [amount]` | Set your opening balance for the month. | `/opening 50000` |
| `/stats [today or month]` | Show your stats. Use `today` or `month`, or leave it blank for the default view. | `/stats month` |
| `/today` | Show today's stats. | `/today` |
| `/month` | Show this month's stats. | `/month` |
| `/insights [week]` | Show spending insights for the last 30 days, or for the week with `week`. | `/insights week` |
| `/recent` | Show your 10 most recent entries. | `/recent` |
| `/undo` | Undo your last entry. | `/undo` |
| `/pending` | Answer questions about imported bank transfers that still need details. | `/pending` |

## Stack

Node.js (LTS), TypeScript, Telegraf, Supabase PostgreSQL, Zod and dotenv.
Expense calculations use plain code or SQL, not an AI API.

## Setup

Requires Node.js 24.

1. Install dependencies: `npm install`
2. Copy `.env.example` to `.env`:
   - PowerShell: `Copy-Item .env.example .env`
   - macOS, Linux or Git Bash: `cp .env.example .env`
3. Fill in the values in `.env`. Never commit this file. Leave `ALLOWED_TELEGRAM_USER_IDS` blank for now.
4. Review `supabase/schema.sql`, then run it in Supabase's SQL Editor. Then do the same with `supabase/002_bank_emails.sql`, `supabase/004_income.sql`, `supabase/005_opening_balance.sql`, `supabase/006_daily_reports.sql` and `supabase/007_weekly_insights.sql`, in that order. `003_vercel.sql` is only needed for Vercel.
5. Run `npm run dev` and message the bot to get your Telegram ID.
6. Add the ID to `ALLOWED_TELEGRAM_USER_IDS` in `.env`. Stop the bot with Ctrl+C, then run `npm run dev` again.

Run only one copy of the bot at a time. It only replies while it is running.

| Variable                    | Where to get it                                        |
| --------------------------- | ------------------------------------------------------ |
| `TELEGRAM_BOT_TOKEN`        | [@BotFather](https://t.me/BotFather), using `/newbot`  |
| `SUPABASE_URL`              | Your Supabase project's API settings                   |
| `SUPABASE_SECRET_KEY`       | Supabase API settings: a secret key, server only       |
| `ALLOWED_TELEGRAM_USER_IDS` | Your ID from step 5; separate multiple IDs with commas |

## Import OPay transfers from Gmail

A script in your Google account checks for new OPay transfer emails every 5 minutes. It saves each transfer as `uncategorized`, and the bot asks what it was for. The script keeps saving transfers when the bot is off. The bot asks about them when it is running again.

The script has read-only access to Gmail. It searches for OPay transfer emails and checks OPay's signature. It sends only the amount, recipient name, date and transaction number to Supabase. Its import key can only add bank expenses.

1. Stop the bot and run `npm run import-key`. Copy the key it shows, keep it private, then start the bot again.
2. Sign in to the Google account that receives your OPay emails. Create a project at [script.google.com](https://script.google.com).
3. In **Project Settings**, turn on **Show "appsscript.json" manifest file in editor**.
4. In the editor, replace the contents of `Code.gs` with `google-apps-script/Code.js`. Replace the contents of `appsscript.json` with `google-apps-script/appsscript.json`. Save both.
5. In **Project Settings**, add these **Script properties**:
   - `SUPABASE_URL`: your Supabase project URL
   - `SUPABASE_PUBLISHABLE_KEY`: the key starting with `sb_publishable_`, never a secret key
   - `IMPORT_KEY`: the key from step 1
6. Run `preview` and approve access. It checks up to 10 recent emails without saving anything. Continue only if they all say `OK`.
7. Run `setup` to turn on automatic imports. It only imports emails that arrive after you first run it.

To turn off imports, run `stop`. To remove the script's access to Gmail, remove the project from your Google Account's third-party connections.

Only transfers with the subject `Transfer Successful` are supported. If an email's layout changes, the script reports an error instead of guessing.

## Start with Windows

The bot can run hidden in the background and start when you sign in to Windows. It doesn't need admin access. If the bot stops, it starts again after about 30 seconds. It only works while the computer is on, awake and online.

Run `npm run build`, then `npm run background -- install`. You can also use:

- `npm run background -- status`: show whether it's running
- `npm run background -- stop`: stop it until you start it or sign in again
- `npm run background -- start`: start it
- `npm run background -- remove`: stop it and don't start it when you sign in

Run `stop` before `npm run dev`, because only one copy of the bot can run at a time. After changing the code or `.env`, run `npm run build`, `stop` and `start`. If you move the project folder, run `remove` before moving it and `install` afterwards. Logs are in the `logs` folder.

If you move the bot to Vercel, run `remove` first.

## Host the bot on Vercel

On Vercel, Telegram sends messages to `/api/telegram`. The Gmail script calls `/api/ask` about every 5 minutes, so the bot can ask about new expenses and send the daily messages. Set up the Gmail script first. `.vercelignore` only allows the files Vercel needs, so `.env` isn't uploaded.

1. Review `supabase/003_vercel.sql`, then run it in Supabase's SQL Editor.
2. Run `npx vercel@latest login`, then `npx vercel@latest link` to create a project.
3. In the project's settings on Vercel, add these as **Production** environment variables, with the same values as in `.env`: `TELEGRAM_BOT_TOKEN`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY` and `ALLOWED_TELEGRAM_USER_IDS`. Mark the token and secret key as sensitive.
4. Run `npx vercel@latest --prod`. Find the project's main production address under **Domains**. Don't use the longer address for a single deployment.
5. Stop the bot on your computer, then run `npm run webhook -- set https://your-project.vercel.app`. This checks the bot before connecting Telegram.
6. In Apps Script, replace `Code.gs` with the latest `google-apps-script/Code.js`. Add the same address as a Script property called `BOT_URL`, then run `setup`.

Run `npx vercel@latest --prod` again after changing the code or environment variables. `npm run webhook -- status` shows the connection and its last error.

To run the bot on your computer again, run `npm run webhook -- remove`, delete `BOT_URL` in Apps Script, then run `npm run dev`. While Vercel is connected, `npm run dev` stops so it can't disconnect the hosted bot.

## Scripts

| Command              | Purpose                                           |
| -------------------- | ------------------------------------------------- |
| `npm run dev`        | Run from source and restart on changes            |
| `npm run build`      | Compile TypeScript to `dist/`                     |
| `npm start`          | Run the compiled app (run the build first)        |
| `npm run import-key` | Create a new key for the Gmail script             |
| `npm run webhook`    | Connect or disconnect the bot on Vercel           |
| `npm run background` | Run the bot in the background on Windows          |
| `npm run typecheck`  | Check types without generating files              |
| `npm run lint`       | Check the code with ESLint                        |
| `npm test`           | Run tests without contacting Telegram or Supabase |

## Project structure

```text
api/            # Vercel functions
public/         # The only page Vercel shows publicly
src/
├── bot/        # Telegraf setup and middleware
├── commands/   # Telegram command handlers
├── services/   # Expense logic and calculations
├── database/   # Supabase client and queries
├── utils/      # Shared helpers, such as environment validation
└── index.ts    # Entry point
google-apps-script/  # Gmail script and its permissions
scripts/        # Starts the bot with Windows
supabase/
├── schema.sql        # Database setup
├── 002_bank_emails.sql  # OPay email database update
├── 003_vercel.sql       # Vercel database update
├── 004_income.sql       # Money in database update
├── 005_opening_balance.sql  # Opening balance database update
├── 006_daily_reports.sql    # Daily message database update
└── 007_weekly_insights.sql  # Weekly insights database update
tests/          # Automated tests
```

## License

Trackam is free and open source under the [MIT License](LICENSE). Each person runs their own copy, with their own Telegram bot and Supabase database, so your data stays in your own accounts.
