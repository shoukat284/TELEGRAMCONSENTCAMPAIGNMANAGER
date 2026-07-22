# Technical Overview

## Architecture

```text
Electron renderer (HTML/CSS/JS)
        │ context-isolated IPC
Electron main process
        ├── TokenStore (Electron safeStorage)
        ├── TelegramApi (native fetch + Bot API)
        ├── BotService (long polling + consent callbacks)
        ├── CampaignEngine (queue worker + limits + retries)
        ├── CsvImport (strict migration + prospect normalization)
        └── AppDatabase (Node built-in SQLite)
```

## Security boundaries

- Renderer `nodeIntegration` is disabled.
- Renderer context isolation is enabled.
- Renderer sandbox is enabled.
- A Content Security Policy blocks external scripts and renderer network requests.
- Telegram network calls occur only in the main process.
- The bot token is never returned to the renderer.
- IPC exposes specific actions rather than arbitrary filesystem or shell commands.
- External link opening is restricted to Telegram HTTPS domains in both IPC and window-open handling.
- Packaged builds disable Chromium DevTools.
- New tokens are refused when Electron secure storage is unavailable; legacy Base64 tokens remain readable only for migration.

## Database guarantees

- Foreign keys enabled.
- WAL journal mode.
- `synchronous=FULL` for stronger durability.
- Unique `(campaign_id, chat_id)` constraint.
- A send is marked `sending` before the network request.
- Interrupted `sending` rows recover as `uncertain`, not `queued`.
- Opt-out changes queued and retry deliveries to `skipped` in the same transaction.

## Update processing

The bot uses `getUpdates` with a 25-second long-poll timeout. Each listener generation owns an AbortController, so stopping or changing tokens cancels the old request before another polling loop starts. After each update is handled—or logged as failed—the next offset is stored. The listener removes an existing webhook before polling because Telegram supports webhook or `getUpdates`, not both at the same time.

## Campaign worker

The worker runs one delivery at a time. Before each send it checks:

1. Campaign status.
2. Subscriber status.
3. Global daily limit.
4. Campaign daily limit.
5. Automatic next-local-day resume time for daily-limit pauses.
6. Campaign backoff time.
7. Per-delivery retry time.

Telegram 429 responses use the server-provided `retry_after` value. Permanent blocked/invalid errors suppress the subscriber. Transient failures use controlled exponential delays.


## Import boundaries

Verified subscriber migration requires active status plus `chat_id`, `telegram_user_id`, `consent_at` and `consent_text_version`. Suppressed records are never reactivated by import.

Telegram exporter rows are stored in the separate `prospects` table. Prospect records are excluded from campaign queries. They progress from `unmatched` to `started` when the same Telegram user opens the bot, and to `subscribed` only after explicit consent. The application contains no automatic direct-message sender for imported prospects.
