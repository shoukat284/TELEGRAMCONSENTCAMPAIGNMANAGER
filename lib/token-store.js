'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { cleanText } = require('./utils');

class TokenStore {
  constructor(filePath, safeStorage) {
    this.filePath = filePath;
    this.safeStorage = safeStorage;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }

  save(token) {
    const normalized = cleanText(token, 512);
    if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(normalized)) {
      throw new Error('The bot token format is invalid. Copy the complete token from @BotFather.');
    }

    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error(
        'Secure operating-system storage is unavailable. The bot token was not saved. ' +
        'Sign in to Windows normally and retry; this application will not store new tokens as plain Base64.'
      );
    }

    const encrypted = this.safeStorage.encryptString(normalized);
    const payload = {
      version: 1,
      mode: 'safeStorage',
      value: encrypted.toString('base64'),
    };

    const tempPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tempPath, this.filePath);
    return this.status();
  }

  get() {
    if (!fs.existsSync(this.filePath)) return '';
    let payload;
    try {
      payload = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    } catch (error) {
      throw new Error(`The stored bot-token file is damaged: ${error.message}`);
    }

    if (payload.mode === 'safeStorage') {
      if (!this.safeStorage.isEncryptionAvailable()) {
        throw new Error('Secure storage is currently unavailable, so the saved bot token cannot be decrypted.');
      }
      return this.safeStorage.decryptString(Buffer.from(payload.value, 'base64'));
    }

    if (payload.mode === 'plain-base64') {
      return Buffer.from(payload.value, 'base64').toString('utf8');
    }

    throw new Error('The stored bot-token format is unsupported.');
  }

  clear() {
    if (fs.existsSync(this.filePath)) fs.unlinkSync(this.filePath);
  }

  status() {
    if (!fs.existsSync(this.filePath)) {
      return {
        hasToken: false,
        encryptionMode: this.safeStorage.isEncryptionAvailable() ? 'safeStorage' : 'unavailable',
        warning: this.safeStorage.isEncryptionAvailable()
          ? ''
          : 'Secure OS storage is unavailable. New bot tokens cannot be saved until it is restored.',
      };
    }

    let mode = 'unknown';
    try {
      mode = JSON.parse(fs.readFileSync(this.filePath, 'utf8')).mode || 'unknown';
    } catch {
      mode = 'damaged';
    }

    return {
      hasToken: true,
      encryptionMode: mode,
      warning:
        mode === 'plain-base64'
          ? 'Secure OS storage was unavailable. The token is only base64-encoded on disk.'
          : mode === 'damaged'
            ? 'The stored token file appears damaged.'
            : '',
    };
  }
}

module.exports = { TokenStore };
