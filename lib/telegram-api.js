'use strict';

const { cleanText } = require('./utils');

class TelegramApiError extends Error {
  constructor(message, { errorCode = 0, description = '', parameters = {}, method = '' } = {}) {
    super(message);
    this.name = 'TelegramApiError';
    this.errorCode = Number(errorCode || 0);
    this.description = description || message;
    this.parameters = parameters || {};
    this.method = method;
  }

  get retryAfterSeconds() {
    return Number(this.parameters?.retry_after || 0);
  }

  get isRateLimit() {
    return this.errorCode === 429 || this.retryAfterSeconds > 0;
  }

  get isBlocked() {
    return this.errorCode === 403 && /blocked by the user|bot was blocked/i.test(this.description);
  }

  get isInvalidChat() {
    return (
      this.errorCode === 400 &&
      /chat not found|user is deactivated|peer_id_invalid|chat_id is empty/i.test(this.description)
    );
  }

  get isTransient() {
    return this.errorCode >= 500 || this.errorCode === 0 || /timeout|network|fetch failed/i.test(this.description);
  }
}

class TelegramApi {
  constructor(getToken, logger = () => {}) {
    this.getToken = getToken;
    this.logger = logger;
  }

  async call(method, payload = {}, { timeoutMs = 40_000, signal = null } = {}) {
    const token = this.getToken();
    if (!token) throw new TelegramApiError('No Telegram bot token has been configured.', { method });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const requestSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    let response;
    let body;
    try {
      response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: requestSignal,
      });
      body = await response.json();
    } catch (error) {
      const message = signal?.aborted
        ? `Telegram ${method} request was cancelled.`
        : error?.name === 'AbortError'
          ? `Telegram ${method} request timed out.`
          : `Telegram ${method} network error: ${error.message || error}`;
      throw new TelegramApiError(message, { method, description: message });
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok || !body?.ok) {
      const description = cleanText(body?.description || `HTTP ${response.status}`, 1000);
      throw new TelegramApiError(
        `Telegram ${method} failed: ${description}`,
        {
          method,
          errorCode: body?.error_code || response.status,
          description,
          parameters: body?.parameters || {},
        }
      );
    }

    return body.result;
  }

  getMe() {
    return this.call('getMe');
  }

  deleteWebhook(dropPendingUpdates = false) {
    return this.call('deleteWebhook', { drop_pending_updates: Boolean(dropPendingUpdates) });
  }

  getUpdates(offset, timeoutSeconds = 25, { signal = null } = {}) {
    return this.call(
      'getUpdates',
      {
        offset,
        timeout: timeoutSeconds,
        limit: 100,
        allowed_updates: ['message', 'callback_query'],
      },
      { timeoutMs: (timeoutSeconds + 10) * 1000, signal }
    );
  }

  sendMessage(chatId, text, options = {}) {
    const payload = {
      chat_id: String(chatId),
      text: cleanText(text, 4096),
      ...options,
    };
    return this.call('sendMessage', payload);
  }

  answerCallbackQuery(callbackQueryId, text = '') {
    return this.call('answerCallbackQuery', {
      callback_query_id: String(callbackQueryId),
      text: cleanText(text, 200),
      show_alert: false,
      cache_time: 0,
    });
  }

  editMessageText(chatId, messageId, text, options = {}) {
    return this.call('editMessageText', {
      chat_id: String(chatId),
      message_id: Number(messageId),
      text: cleanText(text, 4096),
      ...options,
    });
  }
}

module.exports = { TelegramApi, TelegramApiError };
