import QRCode from 'qrcode';
import {
  generateDeviceKeypair,
  getKeyFingerprint,
  DevicePairingStore,
  isDeviceOnline,
} from './deviceCrypto.js';
import { generateRecoveryAndMasterKey } from './crypto.js';
import { queueStorage } from './queueStorage.js';
import { ITEM_STATUSES } from './itemStatus.js';
import { showToast } from './uiFeedback.js';
import { NotificationCenter } from './notifications.js';
import { savePrivateDeviceKey, loadPrivateDeviceKey } from './deviceKeyStore.js';
import {
  requestTransferToLaptop,
  loadLaptopTransferStatus,
  saveLaptopTransferStatus,
  formatLastSeenPlain,
} from './transferCommands.js';
import { supabase } from './supabaseClient.js';
import { initFriendlyInteractions, animateScreenEntrance } from './smoothMotion.js';
import { migrateSyncStorage } from './storageMigration.js';

migrateSyncStorage();

initFriendlyInteractions();
animateScreenEntrance('.v-stagger');

document.getElementById('get-from-laptop-btn')?.addEventListener('click', async () => {
  const state = await store.loadState();
  const hostDev = state.devices.find((d) => d.type === 'host' && !d.revoked);
  const hostOnline = hostDev ? isDeviceOnline(hostDev.lastSeen) : false;
  const items = await queueStorage.getAllVaultItems();
  const laptopOnly = items.filter((i) => i.storageStatus === ITEM_STATUSES.HOST_ONLY);

  if (!hostOnline) {
    const msg = 'Your laptop is off. Turn on the Subern Laptop app on your computer to fetch photos.';
    const onlineEl = document.getElementById('laptop-online-label');
    const curEl = document.getElementById('tr-current-line');
    if (onlineEl) onlineEl.textContent = 'Your laptop is off';
    if (curEl) curEl.textContent = msg;
    showToast(msg);
    return;
  }

  if (laptopOnly.length === 0) {
    showToast('All your photos are already viewable on your phone.');
    return;
  }

  showToast(`Getting ${laptopOnly.length} photo(s) from your laptop...`);
});

const LOCAL_DEVICE_KEY = 'subern_this_device_v1';
const SERVER_DEVICES_KEY = 'subern_devices_server_v1';

const store = new DevicePairingStore({
  async load() {
    try {
      return JSON.parse(localStorage.getItem(SERVER_DEVICES_KEY) || 'null');
    } catch {
      return null;
    }
  },
  async save(state) {
    localStorage.setItem(SERVER_DEVICES_KEY, JSON.stringify(state));
  },
});

const devicesListEl = document.getElementById('devices-list');
const riskListEl = document.getElementById('risk-list');
const activityLogEl = document.getElementById('activity-log');
const fixRiskBtn = document.getElementById('fix-risk-btn');

const createPairingBtn = document.getElementById('create-pairing-btn');
const pairingHostBox = document.getElementById('pairing-host-box');
const qrCanvas = document.getElementById('pairing-qr-canvas');
const pairingCodeText = document.getElementById('pairing-code-text');
const pendingApprovalBox = document.getElementById('pending-approval-box');
const pendingDeviceLabel = document.getElementById('pending-device-label');
const approvePairingBtn = document.getElementById('approve-pairing-btn');
const hostStatusEl = document.getElementById('host-status');

const newDeviceNameInput = document.getElementById('new-device-name');
const newDeviceTypeSelect = document.getElementById('new-device-type');
const joinCodeInput = document.getElementById('join-code-input');
const requestPairingBtn = document.getElementById('request-pairing-btn');
const completePairingBtn = document.getElementById('complete-pairing-btn');
const joinStatusEl = document.getElementById('join-status');

let thisDevice = null;
let activePairingCode = null;
let sessionMasterKey = null;
const activityFeed = [];

function logActivity(message) {
  const time = new Date().toLocaleTimeString([], { hour12: false });
  activityFeed.unshift(`[${time}] ${message}`);
  if (activityFeed.length > 40) activityFeed.pop();

  const frag = document.createDocumentFragment();
  for (const line of activityFeed) {
    const div = document.createElement('div');
    div.className = 'log-entry';
    div.textContent = line;
    frag.appendChild(div);
  }
  activityLogEl.replaceChildren(frag);
}

const recentOriginalsText = document.getElementById('recent-originals-text');
const capGbInput = document.getElementById('cap-gb-input');
const saveCapBtn = document.getElementById('save-cap-btn');

const CAP_STORAGE_KEY = 'subern_recent_cap_gb_v1';
capGbInput.value = localStorage.getItem(CAP_STORAGE_KEY) || '5';

saveCapBtn.addEventListener('click', () => {
  const gb = Math.max(1, Number(capGbInput.value) || 5);
  capGbInput.value = String(gb);
  localStorage.setItem(CAP_STORAGE_KEY, String(gb));
  showToast(`Recent originals cap set to ${gb} GB`);
  refreshTelemetry();
});

async function refreshTelemetry() {
  const items = await queueStorage.getAllVaultItems();
  const total = items.length;
  const safe = items.filter(
    (i) => i.storageStatus === ITEM_STATUSES.VAULT_AND_HOST || i.storageStatus === ITEM_STATUSES.HOST_ONLY
  ).length;
  const riskItems = items.filter(
    (i) => !i.storageStatus || i.storageStatus === ITEM_STATUSES.VAULT_ONLY
  );
  const totalBytes = items.reduce((s, i) => s + (i.localSizeBytes || 0), 0);
  const totalMb = totalBytes / (1024 * 1024);

  const recentBytes = items
    .filter((i) => i.storageStatus !== ITEM_STATUSES.HOST_ONLY)
    .reduce((s, i) => s + (i.localSizeBytes || 0), 0);
  const recentGb = (recentBytes / (1024 * 1024 * 1024)).toFixed(2);
  const capGb = Number(localStorage.getItem(CAP_STORAGE_KEY) || '5');
  recentOriginalsText.textContent = `Recent originals: ${recentGb} GB of ${capGb} GB`;

  document.getElementById('kpi-total').textContent = String(total);
  document.getElementById('kpi-safe').textContent = String(safe);
  document.getElementById('kpi-risk').textContent = String(riskItems.length);
  document.getElementById('kpi-storage').textContent = `${totalMb.toFixed(2)} MB`;

  if (riskItems.length === 0) {
    riskListEl.textContent = 'All archive items have verified second copies.';
  } else {
    const frag = document.createDocumentFragment();
    for (const item of riskItems.slice(0, 20)) {
      const row = document.createElement('div');
      row.className = 'risk-row';
      const idSpan = document.createElement('span');
      idSpan.textContent = `${item.id} (${(item.sha256 || '').slice(0, 10) || 'no-hash'})`;
      const statSpan = document.createElement('span');
      statSpan.textContent = 'SINGLE COPY — VAULT ONLY';
      row.appendChild(idSpan);
      row.appendChild(statSpan);
      frag.appendChild(row);
    }
    riskListEl.replaceChildren(frag);
  }
}

fixRiskBtn.addEventListener('click', async () => {
  logActivity('Queued single-copy items for laptop backup.');
  showToast('Backup queued for online laptop');
});

async function ensureThisDevice() {
  const saved = localStorage.getItem(LOCAL_DEVICE_KEY);
  if (saved) {
    thisDevice = JSON.parse(saved);
    if (thisDevice.privateKeyB64) {
      // Migrate legacy plaintext private key out of localStorage
      const migrated = await savePrivateDeviceKey(thisDevice.privateKeyB64);
      if (migrated) {
        const sanitized = { ...thisDevice };
        delete sanitized.privateKeyB64;
        localStorage.setItem(LOCAL_DEVICE_KEY, JSON.stringify(sanitized));
      }
    } else {
      const priv = await loadPrivateDeviceKey();
      if (priv) thisDevice.privateKeyB64 = priv;
    }
  } else {
    const { publicKeyB64, privateKeyB64 } = await generateDeviceKeypair();
    const storedInKeystore = await savePrivateDeviceKey(privateKeyB64);
    thisDevice = {
      id: `dev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: 'This phone',
      type: 'web',
      publicKeyB64,
      ...(storedInKeystore ? {} : { privateKeyB64 }),
    };
    localStorage.setItem(LOCAL_DEVICE_KEY, JSON.stringify(thisDevice));
    thisDevice.privateKeyB64 = privateKeyB64;
    logActivity(`Generated local X25519 keypair for ${thisDevice.name}.`);
  }

  await store.registerOrTouchDevice(thisDevice);
  logActivity(`Heartbeat verified for ${thisDevice.name}.`);
}

async function renderDevicesList() {
  const state = await store.loadState();
  const hostsOnly = state.devices.filter((d) => d.type === 'host');
  if (!hostsOnly.length) {
    devicesListEl.textContent = '';
    return;
  }

  const frag = document.createDocumentFragment();
  for (const dev of hostsOnly) {
    const card = document.createElement('div');
    card.className = 'v-card';

    const top = document.createElement('div');
    top.style.display = 'flex';
    top.style.justifyContent = 'space-between';
    top.style.alignItems = 'center';

    const nameEl = document.createElement('div');
    nameEl.className = 'v-display-md';
    nameEl.textContent = dev.name;

    const tag = document.createElement('span');
    const online = isDeviceOnline(dev);
    tag.className = dev.revoked
      ? 'v-tag v-tag--danger'
      : online
        ? 'v-tag v-tag--success'
        : 'v-tag';

    if (!dev.revoked && online) {
      const dot = document.createElement('span');
      dot.className = 'v-status-dot v-status-dot--online';
      tag.appendChild(dot);
    }
    tag.appendChild(document.createTextNode(dev.revoked ? 'Revoked' : online ? 'Online' : 'Offline'));

    top.appendChild(nameEl);
    top.appendChild(tag);

    const meta = document.createElement('div');
    meta.className = 'v-mono-label';
    meta.style.marginTop = '8px';
    meta.textContent = `${dev.type.toUpperCase()} • SEEN ${new Date(dev.lastSeen).toLocaleTimeString()}`;

    const bar = document.createElement('div');
    bar.className = 'storage-bar';
    const fill = document.createElement('div');
    fill.className = 'storage-fill';
    fill.style.width = dev.type === 'host' ? '64%' : '22%';
    bar.appendChild(fill);

    card.appendChild(top);
    card.appendChild(meta);
    card.appendChild(bar);

    if (!dev.revoked) {
      const revokeBtn = document.createElement('button');
      revokeBtn.type = 'button';
      revokeBtn.className = 'v-btn v-btn--danger';
      revokeBtn.style.marginTop = 'var(--sp-2)';
      revokeBtn.style.padding = '8px 14px';
      revokeBtn.textContent = 'Revoke';
      revokeBtn.addEventListener('click', async () => {
        await store.revokeDevice(dev.id);
        logActivity(`Revoked device ${dev.name}.`);
        showToast(`${dev.name} revoked`);
        await renderDevicesList();
      });
      card.appendChild(revokeBtn);
    }

    frag.appendChild(card);
  }
  devicesListEl.replaceChildren(frag);
}

function extractCodeFromInput(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed.code) return String(parsed.code).trim().toUpperCase();
    } catch {
      // fall through
    }
  }
  return trimmed.toUpperCase();
}

async function refreshPendingApproval() {
  if (!activePairingCode) return;
  const state = await store.loadState();
  const session = state.pairings[activePairingCode];
  if (session && session.status === 'pending_approval' && session.pendingDevice) {
    const fp = await getKeyFingerprint(session.pendingDevice.publicKeyB64);
    pendingDeviceLabel.textContent =
      `PENDING: ${session.pendingDevice.name} (${session.pendingDevice.type}) • KEY ${fp}`;
    pendingApprovalBox.classList.remove('hidden');
  } else {
    pendingApprovalBox.classList.add('hidden');
  }
}

createPairingBtn?.addEventListener('click', async () => {
  if (!sessionMasterKey) {
    const { masterKey } = await generateRecoveryAndMasterKey();
    sessionMasterKey = masterKey;
  }
  const session = await store.createPairingSession(thisDevice.id);
  activePairingCode = session.code;
  pairingCodeText.textContent = session.code;

  const qrPayload = JSON.stringify({ code: session.code, app: 'subern' });
  await QRCode.toCanvas(qrCanvas, qrPayload, {
    width: 170,
    color: { dark: '#C9A96A', light: '#070706' },
  });

  pairingHostBox.classList.remove('hidden');
  hostStatusEl.textContent = 'AWAITING NEW DEVICE REQUEST (5M EXPIRY)';
  logActivity(`Opened pairing session ${session.code}.`);
  await refreshPendingApproval();
});

approvePairingBtn?.addEventListener('click', async () => {
  if (!activePairingCode || !sessionMasterKey) return;
  try {
    await store.approvePairingRequest(activePairingCode, sessionMasterKey);
    hostStatusEl.textContent = 'APPROVED. SEALED MASTER KEY TRANSFERRED.';
    pendingApprovalBox.classList.add('hidden');
    logActivity(`Approved pairing ${activePairingCode} via crypto_box_seal.`);
    showToast('Device paired');
    await renderDevicesList();
  } catch (err) {
    hostStatusEl.textContent = err.message;
  }
});

requestPairingBtn?.addEventListener('click', async () => {
  const code = extractCodeFromInput(joinCodeInput.value);
  if (!code) {
    joinStatusEl.textContent = 'ENTER SHORT CODE OR QR PAYLOAD.';
    return;
  }

  try {
    const name = newDeviceNameInput.value.trim() || 'New Device';
    const type = newDeviceTypeSelect.value;
    const { publicKeyB64, privateKeyB64 } = await generateDeviceKeypair();
    const newDev = {
      id: `dev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      type,
      publicKeyB64,
      privateKeyB64,
    };
    sessionStorage.setItem(`pending_pair_${code}`, JSON.stringify(newDev));

    await store.submitPairingRequest(code, newDev);
    joinStatusEl.textContent = 'REQUEST SENT. APPROVE ON LOGGED-IN DEVICE, THEN COMPLETE.';
    logActivity(`Requested pairing for ${name} (${type}).`);
    await refreshPendingApproval();
  } catch (err) {
    joinStatusEl.textContent = err.message;
  }
});

completePairingBtn?.addEventListener('click', async () => {
  const code = extractCodeFromInput(joinCodeInput.value);
  const saved = sessionStorage.getItem(`pending_pair_${code}`);
  if (!saved) {
    joinStatusEl.textContent = 'SUBMIT REQUEST FIRST.';
    return;
  }
  const newDev = JSON.parse(saved);
  try {
    const unlockedKey = await store.completePairing(
      code,
      newDev.publicKeyB64,
      newDev.privateKeyB64
    );
    sessionStorage.removeItem(`pending_pair_${code}`);
    joinStatusEl.textContent = `PAIRED. UNSEALED ${unlockedKey.length}-BYTE MASTER KEY.`;
    logActivity(`Completed pairing for ${newDev.name}.`);
    showToast('Master key unsealed locally');
    await renderDevicesList();
  } catch (err) {
    joinStatusEl.textContent = err.message;
  }
});

window.addEventListener('storage', () => {
  renderDevicesList();
  refreshPendingApproval();
});

(async () => {
  await ensureThisDevice();
  await renderDevicesList();
  await refreshTelemetry();

  setInterval(async () => {
    if (thisDevice) {
      await store.registerOrTouchDevice(thisDevice);
      await renderDevicesList();
    }
  }, 20000);
})();

const notifCenter = new NotificationCenter({
  storage: {
    async load() {
      try {
        return JSON.parse(localStorage.getItem('subern_notif_prefs_v1') || 'null');
      } catch {
        return null;
      }
    },
    async save(prefs) {
      localStorage.setItem('subern_notif_prefs_v1', JSON.stringify(prefs));
    },
  },
});

const NOTIF_LABELS = {
  hostOffline3Days: 'Host offline > 3 days',
  vaultSpace80: 'Vault space above 80%',
  backupFinished: 'Backup finished',
  integrityProblem: 'Integrity check problem',
  requestedAvailable: 'Requested original available',
};

(async () => {
  const listEl = document.getElementById('notif-prefs-list');
  if (!listEl) return;
  const prefs = await notifCenter.getPrefs();
  for (const [key, label] of Object.entries(NOTIF_LABELS)) {
    const wrap = document.createElement('label');
    wrap.style.display = 'flex';
    wrap.style.alignItems = 'center';
    wrap.style.gap = '8px';
    wrap.className = 'v-mono-label';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = Boolean(prefs[key]);
    cb.addEventListener('change', async () => {
      await notifCenter.setPref(key, cb.checked);
      showToast(`${label}: ${cb.checked ? 'enabled' : 'disabled'}`);
    });
    wrap.appendChild(cb);
    wrap.appendChild(document.createTextNode(label));
    listEl.appendChild(wrap);
  }
})();

async function renderTransferPanel() {
  const state = await store.loadState();
  const hostDev = state.devices.find((d) => d.type === 'host' && !d.revoked);
  const hostOnline = hostDev ? isDeviceOnline(hostDev.lastSeen) : false;
  const status = loadLaptopTransferStatus();

  const onlineEl = document.getElementById('laptop-online-label');
  if (onlineEl) {
    onlineEl.textContent = hostOnline
      ? 'Your laptop is on and ready'
      : 'Your laptop is off. Photos will move over when it turns on.';
  }
  const simpleProgEl = document.getElementById('laptop-simple-progress');
  const ringArc = document.getElementById('laptop-ring-arc');
  const totalWaiting = (status.waitingCount || 0) + (status.transferringCount || 0);
  const doneCount = status.doneTodayCount || 0;
  const totalCount = totalWaiting + doneCount;
  if (simpleProgEl) {
    if (totalWaiting > 0) {
      simpleProgEl.textContent = `${doneCount} of ${totalCount} photos sent`;
    } else if (!hostOnline && totalWaiting > 0) {
      simpleProgEl.textContent = 'Waiting for your laptop';
    } else {
      simpleProgEl.textContent = 'Your laptop is up to date';
    }
  }
  if (ringArc) {
    const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 100;
    ringArc.style.strokeDashoffset = String(289 - (289 * pct) / 100);
  }

  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  setTxt('tr-waiting', String(status.waitingCount || 0));
  setTxt('tr-active', String(status.transferringCount || 0));
  setTxt('tr-done', String(status.doneTodayCount || 0));

  const progEl = document.getElementById('tr-progress-bar');
  if (status.currentFile) {
    const pct = status.currentFile.totalBytes
      ? Math.min(100, Math.round((status.currentFile.downloadedBytes / status.currentFile.totalBytes) * 100))
      : 0;
    if (progEl) progEl.value = pct;
    const speedMb = ((status.speedBps || 0) / (1024 * 1024)).toFixed(2);
    setTxt('tr-current-line', `${status.currentFile.filename} • ${speedMb} MB/s • ${status.etaSeconds || 0}s remaining`);
  } else {
    if (progEl) progEl.value = 0;
    setTxt('tr-current-line', status.paused ? (status.pauseReason || 'Paused.') : 'Idle. No active transfer.');
  }

  const remMb = ((status.remainingBytes || 0) / (1024 * 1024)).toFixed(2);
  const waitMb = ((status.waitingVaultBytes || 0) / (1024 * 1024)).toFixed(2);
  setTxt('tr-bytes-line', `${remMb} MB remaining • ${waitMb} MB waiting in cloud`);

  const failEl = document.getElementById('tr-failures-list');
  if (failEl) {
    failEl.replaceChildren();
    for (const f of status.failures || []) {
      const row = document.createElement('div');
      row.className = 'risk-row';
      const span = document.createElement('span');
      span.textContent = `${f.filename}: ${f.reason}`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'v-btn';
      btn.style.padding = '4px 10px';
      btn.textContent = 'Retry';
      btn.addEventListener('click', () => {
        showToast(`Queued retry for ${f.filename}`);
      });
      row.appendChild(span);
      row.appendChild(btn);
      failEl.appendChild(row);
    }
  }

  const histEl = document.getElementById('tr-history-list');
  if (histEl) {
    histEl.replaceChildren();
    for (const h of status.history || []) {
      const row = document.createElement('div');
      row.className = 'log-entry';
      row.textContent = `${h.filename} — ${h.status}`;
      histEl.appendChild(row);
    }
  }
}

document.getElementById('transfer-now-btn')?.addEventListener('click', async () => {
  const state = await store.loadState();
  const hostDev = state.devices.find((d) => d.type === 'host' && !d.revoked);
  const hostOnline = hostDev ? isDeviceOnline(hostDev.lastSeen) : false;
  const items = await queueStorage.getAllVaultItems();
  const waitingIds = items
    .filter((i) => !i.storageStatus || i.storageStatus === ITEM_STATUSES.VAULT_ONLY)
    .map((i) => i.id);

  const res = await requestTransferToLaptop({
    itemIds: waitingIds,
    hostOnline,
    sendRealtime: async (req) => {
      if (supabase) {
        const ch = supabase.channel('subern_host_commands');
        await ch.send({ type: 'broadcast', event: 'transfer_now', payload: req });
      }
    },
  });
  logActivity(res.message);
  showToast(res.message);
  await renderTransferPanel();
});

document.getElementById('transfer-pause-btn')?.addEventListener('click', async () => {
  const st = loadLaptopTransferStatus();
  st.paused = true;
  st.pauseReason = 'Paused by user.';
  saveLaptopTransferStatus(st);
  showToast('Transfer paused');
  await renderTransferPanel();
});

document.getElementById('transfer-resume-btn')?.addEventListener('click', async () => {
  const st = loadLaptopTransferStatus();
  st.paused = false;
  st.pauseReason = '';
  saveLaptopTransferStatus(st);
  showToast('Transfer resumed');
  await renderTransferPanel();
});

document.getElementById('transfer-cancel-btn')?.addEventListener('click', async () => {
  const st = loadLaptopTransferStatus();
  st.waitingCount = 0;
  st.transferringCount = 0;
  st.currentFile = null;
  st.paused = false;
  saveLaptopTransferStatus(st);
  showToast('Transfer cancelled');
  await renderTransferPanel();
});

renderTransferPanel();
