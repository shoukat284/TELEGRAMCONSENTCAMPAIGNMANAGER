'use strict';

const { cleanText, dateToIsoOrNull } = require('./utils');

function normalizeHeader(value) {
  return cleanText(value, 200)
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function detectDelimiter(text) {
  const firstLine = String(text || '').split(/\r?\n/, 1)[0] || '';
  const candidates = [',', ';', '\t'];
  let winner = ',';
  let highest = -1;
  for (const delimiter of candidates) {
    const count = firstLine.split(delimiter).length - 1;
    if (count > highest) {
      highest = count;
      winner = delimiter;
    }
  }
  return winner;
}

function parseCsvText(text) {
  const source = String(text || '').replace(/^\uFEFF/, '');
  if (!source.trim()) return [];
  const delimiter = detectDelimiter(source);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"') {
      if (inQuotes && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (character === delimiter && !inQuotes) {
      row.push(field);
      field = '';
      continue;
    }

    if ((character === '\n' || character === '\r') && !inQuotes) {
      if (character === '\r' && source[index + 1] === '\n') index += 1;
      row.push(field);
      field = '';
      if (row.some(value => cleanText(value, 10_000) !== '')) rows.push(row);
      row = [];
      continue;
    }

    field += character;
  }

  row.push(field);
  if (row.some(value => cleanText(value, 10_000) !== '')) rows.push(row);
  if (!rows.length) return [];

  const headers = rows.shift().map(normalizeHeader);
  return rows.map(values => {
    const record = {};
    for (let index = 0; index < headers.length; index += 1) {
      if (headers[index]) record[headers[index]] = cleanText(values[index], 10_000);
    }
    return record;
  });
}

function firstValue(row, names, maxLength = 500) {
  for (const name of names) {
    const value = row[normalizeHeader(name)];
    if (value !== null && value !== undefined && String(value).trim() !== '') {
      return cleanText(value, maxLength);
    }
  }
  return '';
}

function normalizeVerifiedSubscriberRows(rows) {
  return rows.map((row, index) => ({
    rowNumber: index + 2,
    chatId: firstValue(row, ['chat_id', 'chatid', 'chat id'], 100),
    telegramUserId: firstValue(row, ['telegram_user_id', 'telegramuserid', 'user_id', 'userid', 'user id'], 100),
    username: firstValue(row, ['username'], 100).replace(/^@/, ''),
    firstName: firstValue(row, ['first_name', 'firstname', 'first name'], 200),
    lastName: firstValue(row, ['last_name', 'lastname', 'last name'], 200),
    languageCode: firstValue(row, ['language_code', 'languagecode', 'language code'], 20),
    status: firstValue(row, ['status'], 40).toLowerCase(),
    consentSource: firstValue(row, ['consent_source', 'consentsource', 'consent source'], 100),
    startParameter: firstValue(row, ['start_parameter', 'startparameter', 'start parameter'], 64),
    consentTextVersion: firstValue(row, ['consent_text_version', 'consenttextversion', 'consent text version'], 32),
    consentRequestedAt: dateToIsoOrNull(firstValue(row, ['consent_requested_at', 'consentrequestedat', 'consent requested at'], 100)),
    consentAt: dateToIsoOrNull(firstValue(row, ['consent_at', 'consentat', 'consent at'], 100)),
    lastSeenAt: dateToIsoOrNull(firstValue(row, ['last_seen_at', 'lastseenat', 'last seen at'], 100)),
    createdAt: dateToIsoOrNull(firstValue(row, ['created_at', 'createdat', 'created at'], 100)),
    note: firstValue(row, ['note'], 500),
  }));
}

function normalizeProspectRows(rows) {
  return rows.map((row, index) => ({
    rowNumber: index + 2,
    telegramUserId: firstValue(row, ['telegram_user_id', 'user_id', 'userid', 'user id', 'UserID'], 100),
    username: firstValue(row, ['username', 'Username'], 100).replace(/^@/, ''),
    firstName: firstValue(row, ['first_name', 'firstname', 'first name', 'FirstName'], 200),
    lastName: firstValue(row, ['last_name', 'lastname', 'last name', 'LastName'], 200),
    phoneIfVisible: firstValue(row, ['phone_if_visible', 'phoneifvisible', 'phone visible', 'PhoneIfVisible'], 40),
    targetTitle: firstValue(row, ['target_title', 'targettitle', 'target title', 'TargetTitle'], 300),
    targetId: firstValue(row, ['target_id', 'targetid', 'target id', 'TargetID'], 100),
  }));
}

module.exports = {
  parseCsvText,
  normalizeVerifiedSubscriberRows,
  normalizeProspectRows,
};
