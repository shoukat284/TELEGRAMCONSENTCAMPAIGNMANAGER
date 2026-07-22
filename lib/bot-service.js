'use strict';

const { EventEmitter } = require('node:events');
const {
  cleanText,
  sleep,
  isExactOptOutText,
  sanitizeStartParameter,
} = require('./utils');
const { TelegramApiError } = require('./telegram-api');

class BotService extends EventEmitter {
  constructor({ database, api }) {
    super();
    this.database = database;
    this.api = api;
    this.running = false;
    this.loopPromise = null;
    this.botInfo = null;
    this.lastError = '';
    this.startedAt = null;
    this.pollGeneration = 0;
    this.pollAbortController = null;
  }

  status() {
    return {
      running: this.running,
      botInfo: this.botInfo,
      lastError: this.lastError,
      startedAt: this.startedAt,
      pollOffset: Number(this.database.getRuntime('poll_offset', '0')),
    };
  }

  async testConnection() {
    const me = await this.api.getMe();
    this.botInfo = me;
    this.lastError = '';
    this.database.setRuntime('bot_username', me.username || '');
    this.database.log('info', 'bot', `Bot token verified: @${me.username || me.id}`, {
      botId: String(me.id),
      username: me.username || '',
    });
    this.emit('status', this.status());
    return me;
  }

  async start() {
    if (this.running) return this.status();
    if (this.loopPromise) await this.stop();

    const me = await this.testConnection();

    // Long polling and webhooks are mutually exclusive. Removing a webhook here
    // prevents a silent getUpdates feed with no incoming events.
    await this.api.deleteWebhook(false);
    await this.api.call('setMyCommands', {
      commands: [
        { command: 'start', description: 'Open subscription confirmation' },
        { command: 'status', description: 'Check subscription status' },
        { command: 'stop', description: 'Unsubscribe from campaigns' },
        { command: 'help', description: 'Show available commands' },
      ],
    });

    const generation = this.pollGeneration + 1;
    this.pollGeneration = generation;
    this.pollAbortController = new AbortController();
    this.running = true;
    this.botInfo = me;
    this.lastError = '';
    this.startedAt = new Date().toISOString();
    this.database.log('info', 'bot', 'Telegram bot listener started.');
    this.emit('status', this.status());

    const loop = this.pollLoop(generation, this.pollAbortController.signal);
    this.loopPromise = loop.finally(() => {
      if (this.loopPromise === loop || generation === this.pollGeneration) {
        this.loopPromise = null;
      }
    });
    return this.status();
  }

  async stop() {
    const hadLoop = Boolean(this.loopPromise);
    this.running = false;
    this.pollGeneration += 1;
    this.pollAbortController?.abort();
    this.pollAbortController = null;

    const loop = this.loopPromise;
    if (loop) {
      try {
        await Promise.race([loop, sleep(5000)]);
      } catch {
        // The loop logs non-cancellation errors itself.
      }
      if (this.loopPromise === loop) this.loopPromise = null;
    }

    if (hadLoop || this.startedAt) {
      this.database.log('info', 'bot', 'Telegram bot listener stopped.');
    }
    this.startedAt = null;
    this.emit('status', this.status());
    return this.status();
  }

  async pollLoop(generation, signal) {
    while (this.running && generation === this.pollGeneration && !signal.aborted) {
      const offset = Number(this.database.getRuntime('poll_offset', '0')) || 0;
      try {
        const updates = await this.api.getUpdates(offset, 25, { signal });
        for (const update of updates) {
          if (!this.running || generation !== this.pollGeneration || signal.aborted) break;
          try {
            await this.handleUpdate(update);
          } catch (error) {
            this.database.log('error', 'bot-update', error.message || String(error), {
              updateId: update.update_id,
            });
          } finally {
            this.database.setRuntime('poll_offset', String(Number(update.update_id) + 1));
          }
        }
        this.lastError = '';
      } catch (error) {
        if (!this.running || generation !== this.pollGeneration || signal.aborted) break;
        this.lastError = error.message || String(error);
        this.database.log('error', 'bot-poll', this.lastError);
        this.emit('status', this.status());

        if (error instanceof TelegramApiError && error.isRateLimit) {
          await sleep(Math.max(1000, error.retryAfterSeconds * 1000));
        } else {
          await sleep(5000);
        }
      }
    }
  }

  async handleUpdate(update) {
    if (update.message) {
      await this.handleMessage(update.message);
      return;
    }
    if (update.callback_query) {
      await this.handleCallback(update.callback_query);
    }
  }

  async handleMessage(message) {
    const chat = message.chat;
    const user = message.from;
    if (!chat || !user) return;

    if (chat.type !== 'private') {
      if (/^\/start\b/i.test(message.text || '')) {
        const username = this.botInfo?.username || this.database.getRuntime('bot_username', '');
        if (username) {
          await this.api.sendMessage(
            chat.id,
            `Please open a private chat with the bot to subscribe: https://t.me/${username}`
          );
        }
      }
      return;
    }

    this.database.touchSubscriber(user, chat.id);
    const text = cleanText(message.text, 500);

    if (isExactOptOutText(text)) {
      await this.unsubscribe(chat.id, 'text_command');
      return;
    }

    const startMatch = /^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{1,64}))?$/i.exec(text);
    if (startMatch) {
      const startParameter = sanitizeStartParameter(startMatch[1] || '');
      const source = startParameter || 'direct';
      const subscriber = this.database.upsertSubscriberFromStart(
        user,
        chat.id,
        source,
        startParameter
      );
      if (subscriber.status === 'active') {
        await this.sendAlreadyActive(chat.id);
      } else {
        await this.sendConsentPrompt(chat.id);
      }
      return;
    }

    if (/^\/status(?:@\w+)?$/i.test(text)) {
      const subscriber = this.database.getSubscriber(String(chat.id));
      if (subscriber?.status === 'active') {
        await this.api.sendMessage(chat.id, '✅ Your subscription is active.', {
          reply_markup: this.unsubscribeKeyboard(),
        });
      } else {
        await this.api.sendMessage(
          chat.id,
          'You are not currently subscribed. Use /start to review and confirm the subscription.'
        );
      }
      return;
    }

    if (/^\/help(?:@\w+)?$/i.test(text)) {
      await this.api.sendMessage(
        chat.id,
        'Commands:\n/start — subscribe or review consent\n/status — check subscription\n/stop — unsubscribe immediately'
      );
    }
  }

  consentKeyboard(version) {
    return {
      inline_keyboard: [
        [
          { text: '✅ Subscribe', callback_data: `consent_yes:${version}` },
          { text: '❌ No thanks', callback_data: `consent_no:${version}` },
        ],
      ],
    };
  }

  unsubscribeKeyboard() {
    return {
      inline_keyboard: [[{ text: 'Unsubscribe', callback_data: 'unsubscribe' }]],
    };
  }

  async sendConsentPrompt(chatId) {
    const settings = this.database.getSettings();
    await this.api.sendMessage(chatId, settings.consentText, {
      reply_markup: this.consentKeyboard(settings.consentVersion),
      link_preview_options: { is_disabled: true },
    });
    this.database.log('info', 'consent', `Consent prompt sent to ${chatId}.`, {
      chatId: String(chatId),
      version: settings.consentVersion,
    });
  }

  async sendAlreadyActive(chatId) {
    const settings = this.database.getSettings();
    await this.api.sendMessage(chatId, settings.alreadyActiveText, {
      reply_markup: this.unsubscribeKeyboard(),
    });
  }

  async handleCallback(query) {
    const data = cleanText(query.data, 100);
    const message = query.message;
    const chatId = message?.chat?.id;
    if (!chatId) {
      await this.api.answerCallbackQuery(query.id, 'This button is no longer available.');
      return;
    }

    // Answer quickly so Telegram removes the progress spinner.
    await this.api.answerCallbackQuery(query.id, 'Processed');

    if (data.startsWith('consent_yes:')) {
      const version = cleanText(data.split(':')[1], 32) || 'v1';
      const existing = this.database.getSubscriber(String(chatId));
      if (!existing) {
        this.database.upsertSubscriberFromStart(query.from, chatId, 'callback', '');
      }
      this.database.activateSubscriber(chatId, version);
      const settings = this.database.getSettings();
      await this.replaceOrSend(message, settings.confirmationText, this.unsubscribeKeyboard());
      return;
    }

    if (data.startsWith('consent_no:')) {
      this.database.optOutSubscriber(chatId, 'consent_declined');
      const settings = this.database.getSettings();
      await this.replaceOrSend(message, settings.declinedText, null);
      return;
    }

    if (data === 'unsubscribe') {
      await this.unsubscribe(chatId, 'inline_button', message);
    }
  }

  async unsubscribe(chatId, reason, originalMessage = null) {
    this.database.optOutSubscriber(chatId, reason);
    const text = this.database.getSettings().unsubscribeText;
    if (originalMessage) {
      await this.replaceOrSend(originalMessage, text, null);
    } else {
      await this.api.sendMessage(chatId, text);
    }
  }

  async replaceOrSend(originalMessage, text, replyMarkup) {
    try {
      await this.api.editMessageText(
        originalMessage.chat.id,
        originalMessage.message_id,
        text,
        replyMarkup ? { reply_markup: replyMarkup } : { reply_markup: { inline_keyboard: [] } }
      );
    } catch (error) {
      // Editing may fail for old messages or unchanged text. Sending a fresh message
      // preserves the consent/opt-out result.
      this.database.log('warn', 'bot', `Could not edit bot message: ${error.message || error}`);
      await this.api.sendMessage(
        originalMessage.chat.id,
        text,
        replyMarkup ? { reply_markup: replyMarkup } : {}
      );
    }
  }

  async sendCampaignMessage(chatId, message, includeUnsubscribe) {
    const settings = this.database.getSettings();
    const footer = settings.campaignFooter ? `\n\n${settings.campaignFooter}` : '';
    const finalText = `${message}${footer}`;
    if (finalText.length > 4096) {
      throw new Error('Campaign message plus footer exceeds Telegram’s 4,096-character limit.');
    }
    const options = {};
    if (includeUnsubscribe) options.reply_markup = this.unsubscribeKeyboard();
    if (settings.disableLinkPreview) {
      options.link_preview_options = { is_disabled: true };
    }
    return this.api.sendMessage(chatId, finalText, options);
  }
}

module.exports = { BotService };
