# Telegram Consent Campaign Manager v1.1

A Windows-friendly Electron desktop application for this verified flow:

**User opens bot → presses Start → confirms subscription → receives campaigns.**

The app uses Telegram's HTTP Bot API, long polling, inline consent buttons and a local SQLite database. It deliberately queues campaigns only for subscribers whose current status is `active` after explicit confirmation.

## Main features

- Secure bot-token storage through Electron `safeStorage`; new tokens are not stored when OS encryption is unavailable.
- Automatic removal of an existing webhook before long polling starts.
- `/start` acquisition with source parameters such as `?start=website`.
- Explicit **Subscribe** and **No thanks** buttons.
- `/stop`, `/unsubscribe`, `STOP`, `UNSUBSCRIBE` and inline Unsubscribe processing.
- Permanent statuses: pending, active, opted out, blocked and invalid.
- Campaign drafts, scheduling, pause, resume and cancel.
- Controlled per-recipient delay with a minimum of one second.
- Global daily cap, optional campaign daily cap and campaign recipient cap.
- Telegram `retry_after` support for HTTP 429 responses.
- Automatic next-day resume after global or campaign daily limits.
- Retries for temporary network/server failures.
- Automatic pause when the recent failure rate reaches the configured threshold.
- Unique campaign-recipient delivery records to prevent ordinary duplicate queuing.
- Crash-safe `uncertain` status: an interrupted in-flight message is never automatically resent.
- Strict verified-subscriber migration and non-messaging prospect import.
- Prospect matching funnel: unmatched → started bot → subscribed.
- Subscriber, prospect, delivery and log CSV export.
- SQLite database backup from the desktop interface.
- No native npm database dependency: it uses Electron 43's built-in Node `node:sqlite` module.

## Quick installation

1. Install **Node.js 24 LTS**.
2. Extract the project to a writable folder such as `C:\TelegramConsentCampaignManager`.
3. Double-click `INSTALL_AND_RUN.bat`.
4. Create a bot through Telegram's `@BotFather` using `/newbot`.
5. Paste the bot token under **Bot Setup → Save and verify**.
6. Select **Start listener**.
7. Share the displayed `https://t.me/<bot>?start=campaign` link.
8. Confirm that users who press **Subscribe** appear as **Active**.
9. Create and start a campaign.

See [docs/A_TO_Z_DEPLOYMENT_GUIDE.md](docs/A_TO_Z_DEPLOYMENT_GUIDE.md) for the complete beginner guide.

## Development commands

```bash
npm install
npm run check
npm test
npm start
```

Build a Windows x64 application folder:

```bash
npm run package:win
```

The executable will be located under:

```text
dist\Telegram Consent Campaign Manager-win32-x64\Telegram Consent Campaign Manager.exe
```

## Local data

The application stores operational data under Electron's user-data directory. On a standard Windows installation this is normally similar to:

```text
%APPDATA%\Telegram Consent Campaign Manager
```

The exact path is displayed in the Dashboard and can be opened from the app.

Important files:

- `campaign-manager.sqlite` — subscribers, campaigns, deliveries, settings and logs.
- `campaign-manager.sqlite-wal` / `campaign-manager.sqlite-shm` — SQLite working files while the app is open.
- `bot-token.json` — encrypted through the operating system when Electron secure storage is available.

Do not copy only the `-wal` or `-shm` files. Use the app's **Back up database** action for a consistent backup.

## Consent and import behavior

The Subscribers page provides two separate import paths:

1. **Import verified subscribers** — intended only for migration from another installation. Each accepted row must contain `chat_id`, `telegram_user_id`, `status=active`, `consent_at` and `consent_text_version`. Existing opted-out, blocked or invalid records are never reactivated.
2. **Import exporter prospects** — accepts identity fields such as `UserID`, `Username`, `FirstName`, `LastName`, `PhoneIfVisible`, `TargetTitle` and `TargetID`. These records remain outside the campaign subscriber table and are never messaged automatically. They are matched only when the same person later opens the bot. The prospect becomes `subscribed` only after pressing **Subscribe**.

An exported Telegram member ID is therefore never converted directly into an active campaign recipient. Opting out immediately cancels that subscriber's unsent queue entries.

## Important operating rules

- Keep the app running when you need to receive opt-ins and opt-outs.
- A bot token is equivalent to a password. Never send it by email or chat.
- Do not run two long-polling applications with the same bot token at the same time.
- If the bot was previously configured with a webhook, this app removes the webhook when the listener starts because Telegram does not deliver `getUpdates` while a webhook remains active.
- Use one app installation and one database as the source of truth for each bot.
- Back up before replacing computers or changing application folders.

## Official technical references

- Telegram Bot API: https://core.telegram.org/bots/api
- Telegram bot features and deep links: https://core.telegram.org/bots/features
- Telegram bots introduction and BotFather: https://core.telegram.org/bots
- Electron documentation: https://www.electronjs.org/docs/latest
- Electron Packager: https://electron.github.io/packager/main/
- Node built-in SQLite: https://nodejs.org/api/sqlite.html
