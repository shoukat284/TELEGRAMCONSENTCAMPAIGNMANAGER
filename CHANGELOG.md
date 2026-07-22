# Changelog

## 1.1.0 — 2026-07-22

- Fixed bot long-poll stop/restart races with abortable polling sessions.
- Restricted external navigation to Telegram HTTPS domains.
- Disabled DevTools in packaged releases.
- Refused new plain-Base64 bot-token storage when OS encryption is unavailable.
- Added automatic next-day resume for daily-limit pauses.
- Added strict verified-subscriber CSV migration.
- Added Telegram exporter prospect import for matching and conversion tracking only.
- Added prospect states: unmatched, started bot, subscribed and suppressed.
- Added prospect reports and a safe opt-in announcement helper.
- Expanded automated tests and added GitHub Actions CI.

## 1.0.0 — 2026-07-22

- Initial Electron desktop application.
- BotFather token verification and secure local token storage.
- Long-polling bot listener with webhook removal.
- `/start` source tracking and explicit consent buttons.
- Opt-out command and inline-button processing.
- SQLite subscriber, campaign, delivery, settings and log storage.
- Campaign scheduling, queue limits, controlled sending and reporting.
- Flood-wait handling, transient retries and automatic failure-rate pause.
- Crash-safe uncertain-delivery handling and duplicate queue prevention.
- CSV exports, database backup and Windows packaging scripts.
