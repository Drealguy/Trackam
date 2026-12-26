# OPay Gmail import troubleshooting

Use this checklist when OPay transfers stop appearing in Trackam. Work through it in order, and change one thing at a time so you can tell what fixed it.

## Quick checklist

- Confirm the OPay email arrived in the Google account that runs the Apps Script project.
- Confirm the subject is `Transfer Successful`. Other OPay emails are not imported.
- Wait at least 5 minutes after the email arrives. The script checks Gmail on that interval, not instantly.
- Check whether the transfer was saved as `uncategorized` and is waiting for the bot to ask what it was for. The script keeps saving transfers while the bot is off, and the bot asks about them when it runs again.
- Run `preview` in the Apps Script editor. It checks up to 10 recent emails without saving anything. Continue only if they all say `OK`.

## If preview does not say OK

1. Check that you replaced the contents of `Code.gs` with `google-apps-script/Code.gs` and the contents of `appsscript.json` with `google-apps-script/appsscript.json`, then saved both.
2. In **Project Settings**, check the three **Script properties**:
   - `SUPABASE_URL` is your Supabase project URL.
   - `SUPABASE_PUBLISHABLE_KEY` starts with `sb_publishable_`. Do not use a secret key here.
   - `IMPORT_KEY` is the key shown by `npm run import-key`.
3. If the import key may be wrong or exposed, stop the bot, run `npm run import-key` again, update the `IMPORT_KEY` script property, then start the bot again.
4. Run `preview` again and approve access if Google asks. The script needs read-only access to Gmail.

## If preview says OK but nothing imports

- Run `setup` in the Apps Script editor to turn on automatic imports.
- Remember that `setup` only imports emails that arrive after you first run it. Older emails are not backfilled.
- Send a new OPay transfer, wait for the `Transfer Successful` email, then wait at least 5 minutes.
- If you ran `stop`, automatic imports are off until you run `setup` again.

## If an email layout changes

Only transfers with the subject `Transfer Successful` are supported, and the script checks OPay's signature. If OPay changes the email layout, the script reports an error instead of guessing. In that case, keep the failing email, note what `preview` reports, and open an issue with that error text. Do not paste the full email, your import key, or any Supabase secret key into a public issue.

## Privacy notes

The script searches for OPay transfer emails and sends only the amount, recipient name, date, and transaction number to Supabase. Its import key can only add bank expenses. To remove the script's access to Gmail, remove the project from your Google Account's third-party connections.
