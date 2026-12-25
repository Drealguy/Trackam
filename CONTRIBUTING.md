# Contributing to Trackam

Thanks for considering a contribution. Trackam is a self-hostable Telegram expense tracker. Contributions that improve correctness, privacy, reliability, accessibility, and setup documentation are welcome.

## Before you start

1. Read the [README](README.md) and the relevant setup instructions.
2. Check existing issues and pull requests before starting substantial work.
3. For a large change, open an issue first so we can agree on the approach.
4. Never include real financial records, Telegram IDs, bot tokens, Gmail content, database credentials, or other personal data in issues, tests, screenshots, or commits.

## Development setup

Trackam currently targets Node.js 24.

```bash
npm ci
```

Copy `.env.example` to `.env` and use test credentials and accounts you control. Follow the README for the Supabase schema and Telegram setup. Do not commit `.env` or paste secrets into logs.

## Checks before opening a pull request

Run the checks relevant to your change:

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

If a check cannot be run, say why in your pull request. Add or update tests for behaviour changes, especially around money calculations, currency handling, imports, scheduled reports, and database interactions.

## Pull request guidelines

- Keep changes focused; one concern per pull request is easier to review.
- Explain the problem and the proposed solution.
- Include steps to reproduce a bug and explain how you tested the fix.
- Update documentation when commands, configuration, database migrations, or user-facing behaviour changes.
- Call out any new environment variables or SQL migrations.
- Do not commit generated output, secrets, or real user data.
- Be respectful and constructive in reviews and discussions.

## Financial-data and security expectations

Trackam handles sensitive financial information. Avoid collecting or transmitting more data than a feature needs. Validate untrusted input, keep credentials server-side, and do not weaken user allow-listing or import-key protections without an explicit security review. For a suspected vulnerability, do not publish exploit details in a public issue; contact the maintainer privately through the contact method on the GitHub profile.

## What makes a useful contribution?

Good starting points include documentation improvements, reproducible bug fixes, tests for uncovered edge cases, clearer error handling, and small reliability improvements. If you are unsure whether an idea fits, open an issue and ask.

By contributing, you agree that your contributions will be distributed under the repository's MIT licence.
