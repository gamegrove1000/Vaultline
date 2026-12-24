const authView = document.getElementById('auth-view');
const dashboardView = document.getElementById('dashboard-view');

const emailInput = document.getElementById('email-input');
const passwordInput = document.getElementById('password-input');
const loginBtn = document.getElementById('login-btn');
const signupBtn = document.getElementById('signup-btn');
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

const familyNameInput = document.getElementById('family-member-name');
const familyTtlSelect = document.getElementById('family-code-ttl');
const familyGenBtn = document.getElementById('family-gen-code-btn');
const familyCodePanel = document.getElementById('family-code-panel');
const familyCodeText = document.getElementById('family-code-text');
const familyCodeTimer = document.getElementById('family-code-timer');
const familyCodeQr = document.getElementById('family-code-qr');
const familyCopyBtn = document.getElementById('family-copy-btn');
const familyInvitesList = document.getElementById('family-invites-list');

let activeFamilyCode = '';
let familyTimerHandle = null;

function renderFamilyQrSvg(code) {
  let hash = 0;
  for (let i = 0; i < code.length; i += 1) hash = (hash * 31 + code.charCodeAt(i)) >>> 0;
  const cells = [];
  for (let r = 0; r < 9; r += 1) {
    for (let c = 0; c < 9; c += 1) {
      const corner = (r < 3 && c < 3) || (r < 3 && c > 5) || (r > 5 && c < 3);
      if (corner || (((hash >> ((r * 9 + c) % 24)) + r + c) % 2 === 0)) {
        cells.push(`<rect x="${c * 12}" y="${r * 12}" width="11" height="11" fill="#060919" rx="2"/>`);
      }
    }
  }
  return `<svg viewBox="0 0 108 108" width="116" height="116">${cells.join('')}</svg>`;
}

function renderFamilyInvites(invites = []) {
  if (!familyInvitesList) return;
  familyInvitesList.replaceChildren();
  for (const inv of invites.slice(0, 5)) {
    const row = document.createElement('div');
    row.className = 'item-row';
    const left = document.createElement('span');
    left.textContent = inv.label;
    const right = document.createElement('span');
    right.className = 'meta';
    const expired = Date.now() > new Date(inv.expiresAt).getTime();
    right.textContent = expired ? 'Expired' : 'Active code';
    row.append(left, right);
    familyInvitesList.appendChild(row);
  }
}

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
    const emailIn = document.getElementById('host-email');
    if (emailIn && !emailIn.value && state.email) {
      emailIn.value = state.email;
    }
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
  renderFamilyInvites(state.familyInvites || []);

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

async function submitHostAuth(mode) {
  const email = emailInput.value.trim();
  const password = passwordInput.value;
  if (!email || !password) {
    authStatus.textContent = 'Please enter your email and password.';
    return;
  }
  loginBtn.disabled = true;
  if (signupBtn) signupBtn.disabled = true;
  authStatus.textContent = mode === 'signup' ? 'Creating account...' : 'Signing in...';
  try {
    const state = await window.vaultHost.login(email, password, mode);
    if (state?.error) {
      authStatus.textContent = state.error;
      return;
    }
    passwordInput.value = '';
    authStatus.textContent = '';
    renderState(state);
  } finally {
    loginBtn.disabled = false;
    if (signupBtn) signupBtn.disabled = false;
  }
}

loginBtn.addEventListener('click', () => submitHostAuth('signin'));
signupBtn?.addEventListener('click', () => submitHostAuth('signup'));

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

familyGenBtn?.addEventListener('click', async () => {
  const ttlSeconds = Number(familyTtlSelect?.value || 86400);
  const maxUses = Number(document.getElementById('family-max-phones')?.value || 10);
  const limitRaw = document.getElementById('family-default-limit')?.value || '53687091200';
  const quotaBytes = limitRaw === 'unlimited' ? null : Number(limitRaw);

  const res = await window.vaultHost.generateFamilyCode({ ttlSeconds, maxUses, quotaBytes });
  if (res?.error) {
    alert(res.error);
    return;
  }
  if (!res?.plainCode) return;
  activeFamilyCode = res.plainCode;
  familyCodePanel?.classList.remove('hidden');
  if (familyCodeText) familyCodeText.textContent = res.plainCode;
  if (familyCodeQr) familyCodeQr.innerHTML = renderFamilyQrSvg(res.plainCode);
  renderFamilyInvites(res.familyInvites || []);

  if (familyTimerHandle) clearInterval(familyTimerHandle);
  const tick = () => {
    if (!familyCodeTimer) return;
    const rem = Math.max(0, new Date(res.invite.expiresAt).getTime() - Date.now());
    const hrs = Math.floor(rem / 3600000);
    const mins = Math.floor((rem % 3600000) / 60000);
    familyCodeTimer.textContent = rem > 0 ? `Expires in ${hrs}h ${mins}m — enter on each phone under Devices → Family → Join a family laptop` : 'Code expired';
  };
  tick();
  familyTimerHandle = setInterval(tick, 10000);
  refreshLaptopMembers();
});

async function refreshLaptopMembers() {
  if (!window.vaultHost.getFamilyLaptopState) return;
  const st = await window.vaultHost.getFamilyLaptopState();
  const diskEl = document.getElementById('family-free-disk');
  if (diskEl && typeof st?.freeDiskBytes === 'number') {
    diskEl.textContent = `Free disk space on this laptop: ${formatBytes(st.freeDiskBytes)}`;
  }
  const pendingEl = document.getElementById('family-pending-phones');
  const connEl = document.getElementById('family-connected-phones');
  const lap = st?.laptop;
  if (!lap) return;

  if (pendingEl) {
    pendingEl.replaceChildren();
    for (const m of (lap.members || []).filter((x) => x.status === 'pending')) {
      const row = document.createElement('div');
      row.className = 'item-row';
      const lbl = document.createElement('strong');
      lbl.textContent = `${m.display_name} wants to connect. Allow?`;
      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex; gap:6px;';
      const allowBtn = document.createElement('button');
      allowBtn.type = 'button';
      allowBtn.style.margin = '0';
      allowBtn.textContent = 'Allow';
      allowBtn.onclick = async () => {
        await window.vaultHost.allowFamilyPhone({ laptopId: lap.id, memberUserId: m.user_id });
        refreshLaptopMembers();
      };
      const decBtn = document.createElement('button');
      decBtn.type = 'button';
      decBtn.className = 'secondary';
      decBtn.style.margin = '0';
      decBtn.textContent = 'Decline';
      decBtn.onclick = async () => {
        await window.vaultHost.declineFamilyPhone({ laptopId: lap.id, memberUserId: m.user_id });
        refreshLaptopMembers();
      };
      actions.append(allowBtn, decBtn);
      row.append(lbl, actions);
      pendingEl.appendChild(row);
    }
  }

  if (connEl) {
    connEl.replaceChildren();
    for (const m of (lap.members || []).filter((x) => x.status === 'active')) {
      const row = document.createElement('div');
      row.className = 'item-row';
      const daysIdle = m.last_backup_at ? Math.floor((Date.now() - new Date(m.last_backup_at).getTime()) / 86400000) : 999;
      const idleWarn = daysIdle >= 7 ? ' • Has not backed up in 7+ days' : '';
      const quotaStr = m.quota_bytes ? formatBytes(m.quota_bytes) : 'Unlimited';
      const lbl = document.createElement('span');
      lbl.textContent = `${m.display_name}: ${formatBytes(m.used_bytes || 0)} / ${quotaStr}${idleWarn}`;
      const remBtn = document.createElement('button');
      remBtn.type = 'button';
      remBtn.className = 'secondary';
      remBtn.style.margin = '0';
      remBtn.textContent = 'Remove';
      remBtn.onclick = async () => {
        await window.vaultHost.removeFamilyPhone({ laptopId: lap.id, memberUserId: m.user_id });
        refreshLaptopMembers();
      };
      row.append(lbl, remBtn);
      connEl.appendChild(row);
    }
  }
}

setInterval(() => refreshLaptopMembers().catch(() => {}), 10000);

familyCopyBtn?.addEventListener('click', async () => {
  if (!activeFamilyCode) return;
  try {
    await navigator.clipboard.writeText(activeFamilyCode);
    familyCopyBtn.textContent = 'Copied!';
    setTimeout(() => { familyCopyBtn.textContent = 'Copy code'; }, 1500);
  } catch {
    // ignore
  }
});

(async () => {
  const state = await window.vaultHost.getState();
  renderState(state);
  renderTransferStatus(await window.vaultHost.getTransferStatus());
})();
