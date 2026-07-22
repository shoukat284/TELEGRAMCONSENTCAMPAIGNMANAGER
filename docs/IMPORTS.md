# Subscriber Imports and Prospect Matching

Open **Tools → Subscriber Imports** or press **Ctrl+I**.

## Verified subscriber migration

Use this only to restore subscribers from another installation of this same campaign manager. Every accepted row must include:

- `chat_id`
- `telegram_user_id`
- `status` with the exact value `active`
- `consent_at` containing a valid date and time
- `consent_text_version`

Recommended additional columns are `username`, `first_name`, `last_name`, `language_code`, `consent_source`, `start_parameter`, `consent_requested_at`, `last_seen_at`, `created_at` and `note`.

Existing records with status `opted_out`, `blocked` or `invalid` are not reactivated by import.

## Telegram exporter prospect import

This accepts exported identity columns such as:

- `UserID`
- `Username`
- `FirstName`
- `LastName`
- `PhoneIfVisible`
- `TargetTitle`
- `TargetID`

Imported rows are stored in a separate `prospects` table. They are not subscribers, are not campaign recipients and are not messaged by the application.

The matching funnel is:

1. `unmatched` — imported but has not interacted with the bot.
2. `started` — the same Telegram user opened the bot and sent `/start`.
3. `subscribed` — the user pressed the explicit Subscribe button.
4. `suppressed` — a matched person declined or opted out before subscribing.

Only the normal subscriber record with status `active` can enter a campaign queue.

## Inviting people to opt in

Use **Copy opt-in announcement** to copy a general invitation containing the bot link. Post that invitation only in a channel, group, website, email or customer communication where you have permission to invite people.

The application deliberately does not send automatic private invitations to imported group members.
