const authView = document.getElementById('auth-view');
const dashboardView = document.getElementById('dashboard-view');

const emailInput = document.getElementById('email-input');
const passwordInput = document.getElementById('password-input');
const loginBtn = document.getElementById('login-btn');
const pairCodeInput = document.getElementById('pair-code-input');
const pairBtn = document.getElementById('pair-btn');
const authStatus = document.getElementById('auth-status');
const statusCircleEl = document.getElementById('host-status-circle');
const freeLaptopSpaceBtn = document.getElementById('free-laptop-space-btn');

const accountLabel = document.getElementById('account-label');
const folderPathEl = document.getElementById('folder-path');
const itemsListEl = document.getElementById('items-list');
const chooseFolderBtn = document.getElementById('choose-folder-btn');
const openFolderBtn = document.getElementById('open-folder-btn');
const importFolderBtn = document.getElementById('import-folder-btn');
const importStatusEl = document.getElementById('import-status');
const refreshBtn = document.getElementById('refresh-btn');
const logoutBtn = document.getElementById('logout-btn');

const chkStartup = document.getElementById('chk-startup');
const chkKeepAwake = document.getElementById('chk-keep-awake');
const chkPlugged = document.getElementById('chk-plugged');
const chkWifi = document.getElementById('chk-wifi');
const lastCheckedLabel = document.getElementById('last-checked-label');

const syncNowBtn = document.getElementById('sync-now-btn');
const pauseBtn = document.getElementById('pause-btn');
const resumeBtn = document.getElementById('resume-btn');
const cancelBtn = document.getElementById('cancel-btn');

const transferLaptopStateEl = document.getElementById('transfer-laptop-state');
const statWaitingEl = document.getElementById('stat-waiting');
const statActiveEl = document.getElementById('stat-active');
const statDoneEl = document.getElementById('stat-done');
const transferCurrentEl = document.getElementById('transfer-current');
const transferProgressEl = document.getElementById('transfer-progress');
const transferRemainingEl = document.getElementById('transfer-remaining');
const transferFailuresEl = document.getElementById('transfer-failures');
const transferHistoryEl = document.getElementById('transfer-history');

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function renderState(state) {
  if (!state.loggedIn) {
    authView.classList.remove('hidden');
    dashboardView.classList.add('hidden');
    return;
  }

  authView.classList.add('hidden');
  dashboardView.classList.remove('hidden');
  accountLabel.textContent = `Signed in as: ${state.email}`;
  folderPathEl.textContent = state.storageFolder || 'No storage folder selected yet.';
  chkStartup.checked = state.launchAtStartup !== false;
  if (chkKeepAwake) chkKeepAwake.checked = state.keepAwakeWhileMoving !== false;
  chkPlugged.checked = Boolean(state.onlyWhenPluggedIn);
  chkWifi.checked = Boolean(state.wifiOnly);

  if (!state.items || state.items.length === 0) {
    itemsListEl.textContent = state.storageFolder
      ? 'This storage folder is empty.'
      : 'Choose a storage folder above to see your vault items.';
    return;
  }

  const frag = document.createDocumentFragment();
  for (const item of state.items) {
    const row = document.createElement('div');
    row.className = 'item-row';

    const left = document.createElement('span');
    left.textContent = `${item.name} (${formatBytes(item.sizeBytes)})`;

    const right = document.createElement('strong');
    right.textContent = item.status;

    row.appendChild(left);
    row.appendChild(right);
    frag.appendChild(row);
  }
  itemsListEl.replaceChildren(frag);
}

function formatRelativeTime(iso) {
  if (!iso) return 'just now';
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return 'just now';
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.round(mins / 60);
  return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
}

function renderTransferStatus(status) {
  if (!status) return;
  if (statusCircleEl && status.health) {
    statusCircleEl.textContent = status.health.label;
    statusCircleEl.style.borderColor =
      status.health.level === 'green' ? '#7c9a7e'
      : status.health.level === 'yellow' ? '#e8ad48'
      : '#b5483f';
  }
  if (lastCheckedLabel) {
    lastCheckedLabel.textContent = `Last checked ${formatRelativeTime(status.lastCheckedAt)}`;
  }
  const onlineText = navigator.onLine ? 'Online' : 'Offline';
  const powerText = status.powerState?.onBattery
    ? `On battery (${status.powerState.batteryPercent ?? '--'}%)`
    : 'Plugged in';
  transferLaptopStateEl.textContent = status.pauseReason
    ? `${onlineText} • ${powerText} • ${status.pauseReason}`
    : `${onlineText} • ${powerText}`;

  statWaitingEl.textContent = String(status.waitingCount || 0);
  statActiveEl.textContent = String(status.transferringCount || 0);
  statDoneEl.textContent = String(status.doneTodayCount || 0);

  if (statusCircleEl) {
    statusCircleEl.textContent =
      (status.transferringCount > 0 || status.waitingCount > 0)
        ? 'Getting your photos...'
        : 'All photos are on this laptop';
  }
  if (status.currentFile) {
    const pct = status.currentFile.totalBytes
      ? Math.min(100, Math.round((status.currentFile.downloadedBytes / status.currentFile.totalBytes) * 100))
      : 0;
    const speedMb = ((status.speedBps || 0) / (1024 * 1024)).toFixed(2);
    transferProgressEl.value = pct;
    transferCurrentEl.textContent = `${status.currentFile.filename} • ${speedMb} MB/s • ${status.etaSeconds || 0}s remaining`;
  } else {
    transferProgressEl.value = 0;
    transferCurrentEl.textContent = status.paused ? 'Paused.' : 'Idle. No active downloads.';
  }

  transferRemainingEl.textContent = `${formatBytes(status.remainingBytes || 0)} remaining (${formatBytes(status.waitingVaultBytes || 0)} waiting in cloud)`;

  const failFrag = document.createDocumentFragment();
  for (const f of status.failures || []) {
    const row = document.createElement('div');
    row.className = 'item-row';
    const text = document.createElement('span');
    text.textContent = `${f.filename}: ${f.reason}`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary';
    btn.style.margin = '0';
    btn.textContent = 'Retry';
    btn.addEventListener('click', async () => {
      renderTransferStatus(await window.vaultHost.retryTransferItem(f.id));
    });
    row.appendChild(text);
    row.appendChild(btn);
    failFrag.appendChild(row);
  }
  transferFailuresEl.replaceChildren(failFrag);

  const histFrag = document.createDocumentFragment();
  for (const h of status.history || []) {
    const row = document.createElement('div');
    row.className = 'item-row';
    const left = document.createElement('span');
    left.textContent = `${h.filename} (${formatBytes(h.sizeBytes || 0)})`;
    const right = document.createElement('span');
    right.className = 'meta';
    right.textContent = h.status;
    row.appendChild(left);
    row.appendChild(right);
    histFrag.appendChild(row);
  }
  transferHistoryEl.replaceChildren(histFrag);
}

loginBtn.addEventListener('click', async () => {
  const email = emailInput.value.trim();
  const password = passwordInput.value;
  if (!email || !password) {
    authStatus.textContent = 'Please enter your email and password.';
    return;
  }
  const state = await window.vaultHost.login(email, password);
  if (state?.error) {
    authStatus.textContent = state.error;
    return;
  }
  passwordInput.value = '';
  renderState(state);
});

pairBtn?.addEventListener('click', async () => {
  const code = pairCodeInput.value.trim();
  if (!code) {
    authStatus.textContent = 'Please enter your 6-character pairing code.';
    return;
  }
  const state = await window.vaultHost.pair(code);
  pairCodeInput.value = '';
  renderState(state);
});

chooseFolderBtn.addEventListener('click', async () => {
  const state = await window.vaultHost.chooseFolder();
  if (state) renderState(state);
});

window.vaultHost.onImportProgress((prog) => {
  importStatusEl.textContent =
    `Scanned ${prog.processed} • Imported ${prog.imported} • Skipped ${prog.skipped} (${prog.currentFile})`;
});

importFolderBtn.addEventListener('click', async () => {
  importFolderBtn.disabled = true;
  importStatusEl.textContent = 'Scanning folder...';
  try {
    const res = await window.vaultHost.importFromFolder();
    if (res) {
      importStatusEl.textContent =
        `Done: ${res.imported} imported, ${res.skipped} duplicates skipped.`;
      const state = await window.vaultHost.getState();
      renderState(state);
    } else {
      importStatusEl.textContent = '';
    }
  } catch (err) {
    importStatusEl.textContent = err.message;
  } finally {
    importFolderBtn.disabled = false;
  }
});

refreshBtn.addEventListener('click', async () => {
  const state = await window.vaultHost.getState();
  renderState(state);
});

logoutBtn.addEventListener('click', async () => {
  const state = await window.vaultHost.logout();
  renderState(state);
});

openFolderBtn.addEventListener('click', async () => {
  await window.vaultHost.openFolder();
});

freeLaptopSpaceBtn?.addEventListener('click', async () => {
  await window.vaultHost.openFolder();
});

chkStartup.addEventListener('change', async () => {
  await window.vaultHost.updateSettings({ launchAtStartup: chkStartup.checked });
});
chkKeepAwake?.addEventListener('change', async () => {
  await window.vaultHost.updateSettings({ keepAwakeWhileMoving: chkKeepAwake.checked });
});
chkPlugged.addEventListener('change', async () => {
  await window.vaultHost.updateSettings({ onlyWhenPluggedIn: chkPlugged.checked });
});
chkWifi.addEventListener('change', async () => {
  await window.vaultHost.updateSettings({ wifiOnly: chkWifi.checked });
});

syncNowBtn.addEventListener('click', async () => {
  syncNowBtn.disabled = true;
  if (statusCircleEl) statusCircleEl.textContent = 'Checking cloud...';
  try {
    const status = await window.vaultHost.triggerSyncNow({});
    renderTransferStatus(status);
    const state = await window.vaultHost.getState();
    renderState(state);
  } finally {
    syncNowBtn.disabled = false;
  }
});
pauseBtn.addEventListener('click', async () => {
  renderTransferStatus(await window.vaultHost.pauseTransfer());
});
resumeBtn.addEventListener('click', async () => {
  renderTransferStatus(await window.vaultHost.resumeTransfer());
});
cancelBtn.addEventListener('click', async () => {
  renderTransferStatus(await window.vaultHost.cancelTransfer());
});

window.vaultHost.onTransferStatus((status) => renderTransferStatus(status));

window.addEventListener('online', () => {
  window.vaultHost.reportNetworkState({ online: true, metered: navigator.connection?.saveData || false });
});
window.addEventListener('offline', () => {
  window.vaultHost.reportNetworkState({ online: false, metered: false });
});

(async () => {
  const state = await window.vaultHost.getState();
  renderState(state);
  renderTransferStatus(await window.vaultHost.getTransferStatus());
})();
