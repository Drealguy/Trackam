# Support

Thanks for using Trackam. This guide explains where to ask for help and what to include so a problem can be reproduced without sharing private financial information.

## Before opening an issue

- Read the setup guidance in [README.md](README.md).
- Compare your configuration with [.env.example](.env.example), without copying real values into an issue.
- Search the existing issues to see whether the problem has already been reported.
- Try the same command again after checking that the bot, database and any Gmail or OPay import connection are available.

## Opening an issue

Use the issue templates in this repository for bugs and feature requests. For a bug, include:

- the Telegram command or action that triggered the problem;
- what you expected to happen and what happened instead;
- whether the expense or report used naira, dollars or another currency;
- your time zone and the date range involved, if the problem affects a report;
- whether you run Trackam locally or in a hosted deployment;
- the Node.js version and the Trackam commit or release, if known;
- relevant log output with secrets and personal details removed.

## Keep private information private

Do not post Telegram bot tokens, Gmail credentials, Supabase keys, bank details, full transaction histories or screenshots that show private financial information. Replace account identifiers and amounts with sample values when they are not needed to explain the bug.

## Security problems

Do not open a public issue for a vulnerability or an exposed credential. Contact the maintainer through a private channel listed on their GitHub profile, and rotate any credential that may have been exposed.
