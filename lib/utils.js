'use strict';

const crypto = require('node:crypto');

function nowIso() {
  return new Date().toISOString();
}

function randomId(prefix = '') {
  return `${prefix}${crypto.randomUUID()}`;
}

function cleanText(value, maxLength = 10_000) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function clampInteger(value, min, max, fallback) {
  const number = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function csvEscape(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function rowsToCsv(rows, columns) {
  const lines = [columns.map(csvEscape).join(',')];
  for (const row of rows) {
    lines.push(columns.map(column => csvEscape(row[column])).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

function safeJsonParse(value, fallback = null) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function dateToIsoOrNull(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function isExactOptOutText(text) {
  return /^(?:\/stop|\/unsubscribe|stop|unsubscribe|cancel)$/i.test(cleanText(text, 100));
}

function sanitizeStartParameter(value) {
  const text = cleanText(value, 64);
  return /^[A-Za-z0-9_-]{1,64}$/.test(text) ? text : '';
}

function nextLocalMidnightIso(from = new Date()) {
  const date = new Date(from);
  date.setHours(24, 0, 0, 0);
  return date.toISOString();
}

function isAllowedTelegramUrl(value) {
  try {
    const url = new URL(cleanText(value, 500));
    return url.protocol === 'https:' && ['t.me', 'telegram.me'].includes(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

module.exports = {
  nowIso,
  randomId,
  cleanText,
  clampInteger,
  clampNumber,
  sleep,
  rowsToCsv,
  safeJsonParse,
  dateToIsoOrNull,
  isExactOptOutText,
  sanitizeStartParameter,
  nextLocalMidnightIso,
  isAllowedTelegramUrl,
};
