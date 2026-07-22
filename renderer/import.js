'use strict';

const api = window.campaignApp;
const byId = id => document.getElementById(id);
let toastTimer = null;

function showToast(message, error = false) {
  const toast = byId('toast');
  toast.textContent = message;
  toast.className = error ? 'show error' : 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.className = ''; }, 5000);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;' }[character]));
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

async function refresh() {
  const [overview, prospects] = await Promise.all([
    api.getOverview(),
    api.listProspects({ status: byId('statusFilter').value, search: byId('searchInput').value, limit: 1000 }),
  ]);
  const counts = overview.dashboard.prospects || {};
  byId('stats').innerHTML = [
    ['Total', counts.total || 0], ['Unmatched', counts.unmatched || 0], ['Started bot', counts.started || 0],
    ['Subscribed', counts.subscribed || 0], ['Suppressed', counts.suppressed || 0],
  ].map(([label,value]) => `<div class="stat"><span>${label}</span><strong>${value}</strong></div>`).join('');

  byId('prospectRows').innerHTML = prospects.length ? prospects.map(row => `
    <tr>
      <td><span class="badge ${escapeHtml(row.status)}">${escapeHtml(row.status)}</span></td>
      <td>${escapeHtml([row.first_name,row.last_name].filter(Boolean).join(' ') || (row.username ? '@'+row.username : '—'))}</td>
      <td>${escapeHtml(row.telegram_user_id || '—')}</td>
      <td>${escapeHtml(row.target_title || row.source || '—')}</td>
      <td>${escapeHtml(row.matched_chat_id || '—')}</td>
      <td>${escapeHtml(formatDate(row.updated_at))}</td>
    </tr>`).join('') : '<tr><td colspan="6">No prospect records found.</td></tr>';
}

async function runImport(method, label) {
  try {
    const result = await method();
    if (result.canceled) return;
    const parts = [`${label}: ${result.imported || 0} imported`, `${result.updated || 0} updated`, `${result.rejected || 0} rejected`];
    if (result.suppressedSkipped) parts.push(`${result.suppressedSkipped} suppressed records preserved`);
    showToast(parts.join(', '));
    await refresh();
  } catch (error) {
    showToast(error.message || String(error), true);
  }
}

byId('importVerifiedButton').addEventListener('click', () => runImport(api.importVerifiedSubscribers, 'Verified subscribers'));
byId('importProspectsButton').addEventListener('click', () => runImport(api.importProspects, 'Prospects'));
byId('exportProspectsButton').addEventListener('click', async () => {
  try { const result = await api.exportProspects(); if (!result.canceled) showToast(`Exported ${result.rows} prospects.`); }
  catch (error) { showToast(error.message || String(error), true); }
});
byId('copyInvitationButton').addEventListener('click', async () => {
  try {
    const overview = await api.getOverview();
    if (!overview.botLink) throw new Error('Configure and verify the bot token first.');
    const text = `Receive our Telegram updates and occasional promotional announcements. Subscription is optional and you can unsubscribe at any time. Open the bot and press Start, then Subscribe:\n${overview.botLink}`;
    await api.copyText(text);
    showToast('Opt-in announcement copied.');
  } catch (error) { showToast(error.message || String(error), true); }
});
byId('refreshButton').addEventListener('click', () => refresh().catch(error => showToast(error.message, true)));
byId('statusFilter').addEventListener('change', () => refresh().catch(error => showToast(error.message, true)));
let searchTimer = null;
byId('searchInput').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => refresh().catch(error => showToast(error.message, true)), 250); });
api.onDataChanged(({ kind }) => { if (['all','subscribers'].includes(kind)) refresh().catch(() => {}); });
refresh().catch(error => showToast(error.message || String(error), true));
