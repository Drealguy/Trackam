# Security Policy

Trackam handles personal expense data, a Telegram bot token, Supabase credentials, and Gmail based OPay import data. Security reports are therefore taken seriously.

## Supported versions

Security fixes are applied to the latest code on the `main` branch. If you are running an older copy, please update to the latest `main` before reporting a problem, unless the problem prevents you from updating.

## Reporting a vulnerability

Please do not open a public issue for a suspected vulnerability, and do not include real bot tokens, Supabase keys, Gmail credentials, or personal expense records in any report.

Instead, report it privately using one of these routes:

1. Use GitHub private vulnerability reporting for this repository, if it is enabled under the Security tab.
2. If that is not available, contact the maintainer privately through the contact details on their GitHub profile and ask for a private channel before sharing details.

A useful report includes:

- A clear description of the issue and its impact.
- The affected file, endpoint, bot command, or import flow.
- Steps to reproduce, using test accounts and made up expense data.
- Any suggested fix, if you have one.

## What to expect

The maintainer will acknowledge the report, investigate, and work on a fix. Please allow a reasonable amount of time for a fix to be prepared before disclosing the issue publicly. Reporters who wish to be credited will be named in the fix commit or release notes.

## Handling secrets

- Keep `.env` files and deployment secrets out of version control. Use `.env.example` to document variable names only.
- If a Telegram bot token or Supabase key is ever exposed, revoke or rotate it immediately and then report the exposure privately as above.
- Treat imported Gmail and OPay data as personal financial data. Redact it from logs, screenshots, issues, and test fixtures.
