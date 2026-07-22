'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, payload) => ipcRenderer.invoke(channel, payload);

contextBridge.exposeInMainWorld('campaignApp', {
  getOverview: () => invoke('app:get-overview'),
  getSettings: () => invoke('app:get-settings'),
  saveSettings: settings => invoke('app:save-settings', settings),
  backup: () => invoke('app:backup'),
  openDataFolder: () => invoke('app:open-data-folder'),
  openExternal: url => invoke('app:open-external', url),
  copyText: text => invoke('app:copy-text', text),

  saveBotToken: token => invoke('bot:save-token', token),
  clearBotToken: () => invoke('bot:clear-token'),
  testBot: () => invoke('bot:test'),
  startBot: () => invoke('bot:start'),
  stopBot: () => invoke('bot:stop'),

  listSubscribers: query => invoke('subscribers:list', query),
  importVerifiedSubscribers: () => invoke('subscribers:import-verified'),
  importProspects: () => invoke('prospects:import'),
  listProspects: query => invoke('prospects:list', query),
  suppressSubscriber: payload => invoke('subscribers:suppress', payload),
  exportSubscribers: () => invoke('export:subscribers'),
  exportProspects: () => invoke('export:prospects'),

  listCampaigns: query => invoke('campaigns:list', query),
  createCampaign: input => invoke('campaigns:create', input),
  startCampaign: id => invoke('campaigns:start', id),
  pauseCampaign: payload => invoke('campaigns:pause', payload),
  resumeCampaign: id => invoke('campaigns:resume', id),
  cancelCampaign: id => invoke('campaigns:cancel', id),

  listDeliveries: query => invoke('deliveries:list', query),
  resolveUncertain: payload => invoke('deliveries:resolve-uncertain', payload),
  exportDeliveries: () => invoke('export:deliveries'),

  listLogs: query => invoke('logs:list', query),
  onDataChanged: callback => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('app:data-changed', listener);
    return () => ipcRenderer.removeListener('app:data-changed', listener);
  },
});
