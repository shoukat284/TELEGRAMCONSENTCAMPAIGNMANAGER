# A-to-Z Deployment Guide

## 1. What this application does

The desktop app manages a Telegram bot whose subscribers follow this process:

1. The person opens your bot link.
2. The person presses Telegram's **Start** button.
3. The bot displays your consent wording.
4. The person presses **Subscribe** or **No thanks**.
5. Only a person who presses **Subscribe** becomes an active campaign recipient.
6. Every campaign can include an **Unsubscribe** button.
7. `/stop`, `/unsubscribe`, `STOP`, `UNSUBSCRIBE` and `CANCEL` also opt the user out.

The app uses long polling. It must be open and the bot listener must be running to receive new events immediately.

---

## 2. Required items

Prepare:

- A Windows 10 or Windows 11 64-bit computer.
- Internet access.
- A Telegram account that can communicate with `@BotFather`.
- Node.js 24 LTS, including npm.
- This extracted project folder.

No Telegram `apiId` or `apiHash` is required. Those credentials belong to MTProto user-account applications. This app uses a Telegram **bot token** instead.

---

## 3. Install Node.js

1. Open the official Node.js website: `https://nodejs.org`.
2. Download the Windows installer for **Node.js 24 LTS**.
3. Run the installer.
4. Keep the standard options enabled, especially npm and “Add to PATH”.
5. Finish the installation.
6. Restart any Command Prompt or VS Code terminal that was already open.

Verify:

```bat
node --version
npm --version
```

Node should show version 24.x or a newer compatible LTS release.

---

## 4. Extract the project

Use a short, writable path without cloud synchronization, for example:

```text
C:\TelegramConsentCampaignManager
```

Avoid running the project directly from inside a ZIP file.

The folder must contain at least:

```text
package.json
main.js
preload.js
lib\
renderer\
INSTALL_AND_RUN.bat
BUILD_WINDOWS_APP.bat
```

---

## 5. Install and start the source application

Double-click:

```text
INSTALL_AND_RUN.bat
```

The batch file performs four steps:

1. `npm install`
2. JavaScript syntax validation
3. Internal consent-flow tests
4. `npm start`

The first installation downloads Electron and Electron Packager, so it requires internet access and can use several hundred megabytes.

After the first successful installation, use:

```text
RUN_APP.bat
```

for later launches.

### Manual VS Code method

1. Open VS Code.
2. Select **File → Open Folder**.
3. Choose the project folder.
4. Select **Terminal → New Terminal**.
5. Run:

```bash
npm install
npm run check
npm test
npm start
```

---

## 6. Create the Telegram bot

1. Open Telegram.
2. Search for the verified account `@BotFather`.
3. Open the chat and press **Start**.
4. Send:

```text
/newbot
```

5. Enter the bot's display name, for example:

```text
Top 1 Percent Trading Updates
```

6. Enter a unique username ending in `bot`, for example:

```text
TopOnePercentUpdatesBot
```

7. BotFather returns a token similar to:

```text
1234567890:AAExampleSecretTokenCharacters
```

Copy the complete token. Do not share it with anyone.

### Recommended BotFather configuration

Use `/setdescription` to explain what users receive.

Example:

```text
Opt in to receive trading-service updates and promotional announcements. You can unsubscribe at any time.
```

Use `/setabouttext` for a shorter description.

Use `/setuserpic` to add your logo.

The desktop app automatically configures `/start`, `/status`, `/stop` and `/help` when the listener starts.

---

## 7. Connect the token to the desktop app

1. Open **Bot Setup**.
2. Paste the BotFather token into **Bot token**.
3. Select **Save and verify**.
4. The app calls Telegram `getMe` and displays the bot username.
5. Select **Start listener**.

The status should change to **Listening**.

The token is stored through Electron's secure operating-system storage when available. The app never displays the saved token back in the interface.

### If verification fails

Check:

- The token was copied completely.
- No spaces were added before or after it.
- BotFather did not revoke the token.
- Windows can access `api.telegram.org`.
- A firewall, proxy or antivirus product is not blocking Electron.

---

## 8. Understand the bot link

The app displays a link similar to:

```text
https://t.me/TopOnePercentUpdatesBot?start=campaign
```

Telegram delivers the final parameter to the bot as part of `/start`. You may use separate source links:

```text
https://t.me/TopOnePercentUpdatesBot?start=website
https://t.me/TopOnePercentUpdatesBot?start=whatsapp
https://t.me/TopOnePercentUpdatesBot?start=email
https://t.me/TopOnePercentUpdatesBot?start=qr_july
```

Allowed start-parameter characters are letters, numbers, `_` and `-`, with a maximum of 64 characters.

The source is recorded in the subscriber database.

---

## 9. Test the complete subscription flow

Use a Telegram account other than the bot itself.

1. Open the bot link.
2. Press **Start**.
3. The bot displays the consent message.
4. Press **Subscribe**.
5. Open the desktop app's **Subscribers** page.
6. Confirm the user has status **Active**.
7. Confirm the consent time, version and source are recorded.
8. Send `/status` to the bot. It should confirm the subscription.
9. Send `/stop`. The app should change the user to **Opted out**.
10. Send `/start` again and press **Subscribe** to reactivate through fresh consent.

Do not proceed to real campaigns until this test passes.

---

## 10. Customize consent and safety settings

Open **Settings**.

### Consent prompt

Explain:

- What kind of messages will be sent.
- That promotional messages may be included.
- How the person can unsubscribe.

Example:

```text
Would you like to receive our Telegram trading-service updates and occasional promotional messages? You can unsubscribe at any time by pressing Unsubscribe or sending /stop.
```

### Consent version

Start with:

```text
v1
```

Change it to `v2`, `v3` and so on when the wording changes materially. The selected version is stored with each confirmation.

### Global daily limit

This caps successful campaign deliveries across the entire application during the computer's local calendar day.

### Default send delay

The app enforces a minimum of 1,000 milliseconds. The default 1,500 milliseconds is intentionally conservative.

### Failure safety pause

Example settings:

```text
Failure window: 20
Pause threshold: 35%
```

If at least 7 of the latest 20 completed attempts fail, the campaign pauses automatically.

### Retry limit

Temporary network and Telegram server failures are retried with increasing delays. Blocked or invalid chats are not repeatedly retried.

---

## 11. Create a campaign

1. Open **Campaigns**.
2. Enter a descriptive campaign name.
3. Write the message.
4. Keep the final message under 4,096 characters, including the optional global footer.
5. Select the delay between sends.
6. Optionally set a recipient cap.
7. Optionally set a campaign-specific daily cap.
8. Keep **Include an Unsubscribe button** enabled.
9. For immediate use, leave Schedule empty.
10. For future delivery, select a local date and time.
11. Select **Create campaign**.

A future-dated campaign is saved as **Scheduled**. An immediate campaign is saved as **Draft** until you select **Start now**.

---

## 12. Start and supervise a campaign

When **Start now** is selected, the app creates one unique delivery row for every currently active subscriber, subject to the campaign cap.

The recipient snapshot does not automatically add people who subscribe after the campaign starts. Create a new campaign for them later.

Statuses:

- `queued` — waiting to be sent.
- `sending` — Telegram request is currently in progress.
- `retry` — temporary problem; a retry time is recorded.
- `sent` — Telegram accepted the message.
- `failed` — permanent or exhausted-retry failure.
- `skipped` — subscriber opted out, campaign was cancelled or delivery became ineligible.
- `uncertain` — the application closed while the send request was in progress.

### Pause

Pausing preserves the remaining queue.

### Resume

Resuming continues from the stored queue. Previously sent recipients are not queued again.

### Cancel

Cancelling marks remaining unsent entries as skipped. It does not recall messages already accepted by Telegram.

---

## 13. How duplicate protection works

The database has a unique campaign-plus-chat rule. The same subscriber cannot receive two ordinary queue entries for the same campaign.

Before a Telegram request, a delivery changes from `queued` to `sending`. If the application closes before the final result is recorded, that delivery becomes `uncertain` on the next launch and is not resent automatically.

For an uncertain delivery, the operator may:

- Mark it sent.
- Mark it failed.
- Requeue it while accepting the possibility of a duplicate.

This design prefers avoiding duplicates over automatic retry after an ambiguous crash.

---

## 14. Telegram rate limits and errors

When Telegram returns HTTP 429 with `retry_after`, the app:

1. Records the wait time.
2. Returns the delivery to retry status.
3. Pauses sending until the required time.
4. Continues automatically afterward.

When Telegram reports that the user blocked the bot, the app marks the subscriber **Blocked** and skips remaining queue entries for that subscriber.

When Telegram reports an invalid/deactivated chat, the app marks it **Invalid**.

Temporary network and Telegram 5xx failures are retried up to the configured maximum.

---

## 15. Export reports

### Subscriber CSV

Open **Subscribers → Export CSV**.

The export includes:

- Telegram user and chat IDs.
- Username and name.
- Current status.
- Acquisition source and start parameter.
- Consent wording version and timestamp.
- Opt-out, blocked and invalid timestamps.

### Delivery CSV

Open **Deliveries → Export CSV**.

It includes campaign, subscriber, status, attempts, Telegram message ID, timestamps and error information.

---

## 16. Back up the application

Open **Settings → Back up database**.

Choose a safe destination. The app uses SQLite's backup API to produce a consistent database copy.

Recommended schedule:

- Before an important campaign.
- After a major subscriber acquisition campaign.
- Before moving to another computer.
- At least weekly during normal operation.

The bot token is not included in the SQLite backup. Save or regenerate the BotFather token separately and securely.

---

## 17. Build the Windows executable folder

Double-click:

```text
BUILD_WINDOWS_APP.bat
```

The script:

1. Installs packages.
2. Checks JavaScript syntax.
3. Runs internal tests.
4. Packages the app for Windows x64.

Output:

```text
dist\Telegram Consent Campaign Manager-win32-x64
```

Start:

```text
Telegram Consent Campaign Manager.exe
```

Copy the complete generated folder to another Windows 64-bit computer. Do not copy only the `.exe`, because Electron requires the adjacent DLL and resource files.

The generated app is unsigned. Windows SmartScreen may display **Unknown Publisher**. Commercial distribution should use a Windows code-signing certificate.

---

## 18. Move to another computer

1. Stop all campaigns.
2. Stop the bot listener.
3. Create a database backup.
4. Install or copy the packaged application on the new computer.
5. Start the app once and open its data folder from Dashboard.
6. Close the app.
7. Restore the database as `campaign-manager.sqlite` in the displayed data folder.
8. Start the app.
9. Paste and verify the bot token again.
10. Start the listener.
11. Confirm the subscriber and campaign counts.

Do not run long polling for the same bot token on both computers simultaneously.

---

## 19. Run two separate bots on one computer

This is possible using two separate Windows user-data directories, but the supplied packaged app uses one default data directory per Windows user.

The simplest supported arrangement is:

- Run the first bot under one Windows user account.
- Run the second bot under another Windows user account or use a separately renamed application build with a different product name.

Never point two running app instances at the same SQLite database. Never run two polling processes for the same bot token.

---

## 20. Troubleshooting

### Bot is verified but receives no `/start`

- Select **Start listener**.
- Ensure no other application is polling the same bot.
- Restart the listener. The app removes any existing webhook at startup.
- Confirm the user opened the correct bot link.
- Check **Logs** for network or token errors.

### `409 Conflict: terminated by other getUpdates request`

Another program or computer is long-polling the same bot token. Stop the other process.

### `401 Unauthorized`

The token is invalid or was revoked. Generate a new token through BotFather and save it in Bot Setup.

### `403 Forbidden: bot was blocked by the user`

The app automatically marks that subscriber blocked. Do not manually reactivate them. They must unblock and use `/start` again.

### `429 Too Many Requests`

The app reads Telegram's `retry_after` value and waits. Do not run additional sender instances for the same bot.

### Campaign has no recipients

There are no active opted-in subscribers, or everyone is suppressed. Check the Subscribers page.

### Scheduled campaign did not start

- Keep the desktop app open.
- Confirm **Automatically start scheduled campaigns** is enabled.
- Confirm the computer clock and time zone are correct.
- Check whether the global daily limit or a safety pause was reached.

### Windows console reports `npm` not recognized

Reinstall Node.js and ensure **Add to PATH** remains enabled. Restart the terminal or computer.

### `npm install` fails

- Confirm internet connectivity.
- Run Command Prompt as a normal user in a writable folder.
- Avoid `C:\Program Files` for the source project.
- Check proxy, antivirus and npm registry access.
- Delete a partially created `node_modules` folder and run `npm install` again.

---

## 21. Daily operator checklist

1. Open the application.
2. Confirm Bot status is **Listening**.
3. Confirm the active subscriber count.
4. Review recent opt-outs and blocked users.
5. Check the global sent-today count.
6. Review the campaign text and recipient cap.
7. Start the campaign.
8. Watch failure rate and Telegram backoff messages.
9. Confirm campaign completion totals.
10. Export a delivery report when needed.
11. Back up regularly.
