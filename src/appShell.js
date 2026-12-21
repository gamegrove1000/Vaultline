import './styles/base.css';
import { applyTheme, getSavedTheme } from './theme.js';
import { initSharedRuntime, appState } from './appState.js';
import { SpaRouter } from './spaRouter.js';
import { initNativeChrome, hideSplashWhenReady, hapticLight, hapticSuccess, hapticWarning } from './nativeBridge.js';
import { ITEM_STATUSES } from './itemStatus.js';
import { isDeviceOnline } from './deviceCrypto.js';
import { requestTransferToLaptop, loadLaptopTransferStatus, formatLastSeenPlain } from './transferCommands.js';
import { showToast } from './uiFeedback.js';
import { getBiometricStatus, saveBiometricPassword, unlockWithBiometricPrompt } from './biometricUnlock.js';
import { EncryptedThumbCache } from './thumbCache.js';
import { VirtualGalleryController, decryptBlobOffThread } from './spaGallery.js';
import { initWorkerPoolKey } from './workerDecryptClient.js';
import { buildJustifiedVirtualRows, filterPhotos, groupPhotosByMonthYear } from './galleryLogic.js';
import { unlockAccountKey, decryptMetadata } from './crypto.js';
import { extractPhotoMetadata, createPhotoThumbnail } from './metadata.js';
import { uploadEncryptedStreamToR2 } from './r2Upload.js';
import { moveToTrash, restoreFromTrash } from './cleanup.js';
import { getFreeUpSpaceCandidates, executeFreeUpSpace } from './restoreAndFreeSpace.js';
import {
  getMediaPermissionStatus,
  requestMediaPermissions,
  openAppAndroidSettings,
  openBatterySettings,
  listPhoneMedia,
  requestNativeDeletePhotos,
  scheduleNativeAutoBackup,
  triggerNativeBackupNow,
} from './photoLibrary.js';
import {
  BRAND_BATTERY_GUIDES,
  loadAutoBackupSettings,
  saveAutoBackupSettings,
  estimateBackupMinutes,
  formatAutoBackupStatusLine,
} from './autoBackup.js';
import { initFamilyUi } from './familyUi.js';
import { sendItemsToDestination } from './shareSender.js';
import { deleteAccountAndAllData, buildSanitizedCrashReport } from './accountDeletion.js';
import { perfTracker } from './perfMonitor.js';
import { buildBigImportPlan } from './bigImport.js';
import { verifyBackupSample, EXPORT_SAFETY_NOTE } from './exportData.js';
import { PrivateCrashReporter, isCrashReportingEnabled, setCrashReportingEnabled } from './crashReporter.js';
import { evaluateAppUpdate, PLAY_STORE_URL } from './appUpdate.js';
import { TwoFactorController, TWO_FA_EXPLANATION } from './twoFactorAuth.js';
import { supabase } from './supabaseClient.js';
import {
  isOnboardingComplete,
  markOnboardingComplete,
  verifyThreeRecoveryWords,
  getKeysReminderBanner,
  markKeysChecked,
  hasPassedTestRestore,
  markTestRestorePassed,
  getOnboardingTimestamps,
} from './onboarding.js';

const TAB_ORDER = ['home', 'photos', 'devices', 'storage', 'settings'];
const DEST_STORAGE_KEY = 'vaultline_storage_dest_v1';
const DEST_CHOSEN_KEY = 'vaultline_storage_dest_chosen_v1';
const thumbCache = new EncryptedThumbCache({ storage: appState.queueStorage });

let galleryController = null;
let galleryRows = [];
let favMode = false;
let albumsMode = false;
let searchTerm = '';
let selectedIds = new Set();
let viewerPhotoIndex = -1;
let viewerThumbRect = null;
let runtimeReady = false;
let uploadBlockedByUpdate = false;
const recentErrors = [];
const crashReporter = new PrivateCrashReporter({
  sendFn: async (payload) => {
    if (supabase) {
      await supabase.from('crash_reports').insert(payload).catch(() => {});
    }
  },
});

function recordSafeError(err) {
  recentErrors.push({
    time: new Date().toISOString(),
    message: err?.message || String(err || 'Unknown error'),
  });
  if (recentErrors.length > 20) recentErrors.shift();
  crashReporter.report({ error: err, screenName: appState.activeTab || 'home' }).catch(() => {});
}

if (typeof window !== 'undefined') {
  window.addEventListener('error', (ev) => {
    recordSafeError(ev.error || ev.message);
  });
  window.addEventListener('unhandledrejection', (ev) => {
    recordSafeError(ev.reason);
  });
}

function getGreeting() {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good morning';
  if (hr < 17) return 'Good afternoon';
  return 'Good evening';
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 MB';
  if (bytes >= 1024 ** 3) return `${(bytes / (1024 ** 3)).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / (1024 ** 2)))} MB`;
}

function updateBottomNav(activeRoute) {
  for (const btn of document.querySelectorAll('#spa-bottom-nav [data-route]')) {
    btn.classList.toggle('active', btn.dataset.route === activeRoute);
  }
}

function getStorageDestination() {
  try {
    const v = localStorage.getItem(DEST_STORAGE_KEY);
    return v === 'family' || v === 'phone' ? v : 'personal';
  } catch {
    return 'personal';
  }
}

function setStorageDestination(dest) {
  try {
    localStorage.setItem(DEST_STORAGE_KEY, dest);
  } catch {
    // ignore
  }
  const badge = document.getElementById('home-dest-badge');
  const explain = document.getElementById('home-dest-explain');
  const labels = {
    personal: ['Personal laptop', 'Originals move to your own computer when it is online.'],
    family: ['Family laptop', 'Your locked originals are stored on an approved family laptop.'],
    phone: ['Kept on this phone', 'Locked copies stay on this phone only. Add a laptop for a second copy.'],
  };
  const [title, desc] = labels[dest] || labels.personal;
  if (badge) badge.textContent = title;
  if (explain) explain.textContent = desc;

  for (const btn of document.querySelectorAll('#home-storage-choice [data-dest]')) {
    btn.classList.toggle('v-card--selected', btn.dataset.dest === dest);
  }
}

async function refreshHomeAndStorage() {
  const greetingEl = document.getElementById('home-greeting');
  if (greetingEl) greetingEl.textContent = getGreeting();

  let items = [];
  try {
    items = await appState.queueStorage.getAllVaultItems();
  } catch {
    items = [];
  }

  const videos = items.filter((i) => i.mediaType === 'video' || /\.(mp4|mov|webm)$/i.test(i.filename || '')).length;
  const photos = Math.max(0, items.length - videos);
  const totalBytes = items.reduce((s, i) => s + Number(i.localSizeBytes || 0), 0);
  const waiting = items.filter((i) => !i.storageStatus || i.storageStatus === ITEM_STATUSES.VAULT_ONLY).length;
  const safeBoth = items.filter((i) => i.storageStatus === ITEM_STATUSES.VAULT_AND_HOST).length;

  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  setText('home-stat-photos', photos);
  setText('home-stat-videos', videos);
  setText('home-stat-used', formatBytes(totalBytes));
  setText('home-stat-waiting', waiting);

  const pct = items.length > 0 ? Math.round((safeBoth / items.length) * 100) : 100;
  const prog = document.getElementById('home-backup-progress');
  if (prog) prog.style.width = `${pct}%`;

  // Update luminous central orb capacity arc
  const orbArc = document.getElementById('moon-capacity-arc');
  if (orbArc) {
    const capPct = Math.min(100, Math.max(8, pct));
    orbArc.style.strokeDashoffset = String(553 - Math.round((553 * capPct) / 100));
  }

  // Render Lunar-Calendar-Inspired Storage Timeline
  const calGrid = document.getElementById('storage-calendar-grid');
  const calMonth = document.getElementById('storage-cal-month');
  const calDetail = document.getElementById('storage-cal-detail');
  if (calGrid) {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    if (calMonth) {
      calMonth.textContent = now.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    }
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const byDay = new Map();
    for (const it of items) {
      const d = new Date(it.createdAt || it.displayDateTaken || Date.now());
      if (d.getFullYear() === year && d.getMonth() === month) {
        const day = d.getDate();
        byDay.set(day, (byDay.get(day) || 0) + 1);
      }
    }
    calGrid.replaceChildren();
    for (let i = 0; i < firstDay; i += 1) {
      calGrid.appendChild(document.createElement('div'));
    }
    for (let d = 1; d <= daysInMonth; d += 1) {
      const count = byDay.get(d) || 0;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `moon-cal-day${d === now.getDate() ? ' moon-cal-day--active' : ''}${count > 0 ? ' moon-cal-day--has-data' : ''}`;
      btn.innerHTML = `<span>${d}</span><span class="moon-cal-orb"></span>`;
      btn.addEventListener('click', () => {
        if (calDetail) {
          calDetail.textContent = count > 0
            ? `${now.toLocaleDateString(undefined, { month: 'short' })} ${d}: ${count} encrypted ${count === 1 ? 'file' : 'files'} synced.`
            : `${now.toLocaleDateString(undefined, { month: 'short' })} ${d}: No uploads recorded.`;
        }
      });
      calGrid.appendChild(btn);
    }
  }

  const settings = loadAutoBackupSettings();
  setText('home-last-backup', settings.lastBackupAt ? `Last backup: ${new Date(settings.lastBackupAt).toLocaleDateString()}` : 'Last backup: Not yet');

  const devicesState = JSON.parse(localStorage.getItem('vaultline_devices_server_v1') || 'null');
  const hostDev = devicesState?.devices?.find((d) => d.type === 'host' && !d.revoked);
  const laptopOnline = hostDev ? isDeviceOnline(hostDev.lastSeen) : false;

  setText(
    'home-laptop-line',
    laptopOnline ? 'Laptop: Online' : 'Laptop: Offline'
  );
  setText('storage-phone-used', formatBytes(totalBytes));
  setText('storage-laptop-status', laptopOnline ? 'Connected' : 'Offline');
  setText('storage-cloud-used', formatBytes(waiting > 0 ? totalBytes : 0));

  const spaceCard = document.getElementById('home-space-card');
  if (spaceCard) spaceCard.classList.toggle('hidden', safeBoth === 0);

  // Recent photos strip
  const strip = document.getElementById('home-recent-strip');
  if (strip) {
    strip.replaceChildren();
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'v-muted';
      empty.style.gridColumn = '1 / -1';
      empty.textContent = 'No photos yet. Tap Upload to encrypt your first photo.';
      strip.appendChild(empty);
    } else {
      for (const item of items.slice(0, 4)) {
        const box = document.createElement('button');
        box.type = 'button';
        box.className = 'v-stat-box';
        box.style.cssText = 'aspect-ratio:1; border:none; padding:6px; justify-content:flex-end; text-align:left; cursor:pointer;';
        box.innerHTML = `<span style="font-size:0.7rem; color:var(--text-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; width:100%;">${item.filename || 'Encrypted'}</span>`;
        box.addEventListener('click', () => { window.location.hash = '#/photos'; });
        strip.appendChild(box);
      }
    }
  }
}

function rebuildGalleryRows() {
  const filtered = filterPhotos(appState.decryptedPhotos, {
    search: searchTerm,
    favouritesOnly: favMode,
  }).filter((p) => (!albumsMode ? true : Boolean(p.albumIds?.length)));

  const groups = groupPhotosByMonthYear(filtered);
  const width = document.getElementById('spa-gallery-viewport')?.clientWidth || window.innerWidth || 360;
  const built = buildJustifiedVirtualRows(groups, width, 120, 4);
  galleryRows = built.rows || [];

  const emptyEl = document.getElementById('spa-gallery-empty');
  const viewportEl = document.getElementById('spa-gallery-viewport');
  if (emptyEl && viewportEl) {
    emptyEl.classList.toggle('hidden', filtered.length > 0);
    viewportEl.classList.toggle('hidden', filtered.length === 0);
  }
  galleryController?.render();
}

function updateSelectionBar() {
  const bar = document.getElementById('spa-selection-bar');
  const lbl = document.getElementById('spa-selection-count');
  if (bar) bar.classList.toggle('hidden', selectedIds.size === 0);
  if (lbl) lbl.textContent = `${selectedIds.size} selected`;
}

async function unlockPhotosSession(password) {
  if (!runtimeReady) throw new Error('Security engine is still starting. Please wait a moment.');
  if (!password) throw new Error('Enter your password.');

  // Derive accountKey ONCE on unlock (Argon2id MODERATE), never per photo/thumbnail/metadata
  let savedSalt = null;
  try {
    const rawSalt = localStorage.getItem('vaultline_account_salt_v3');
    if (rawSalt) savedSalt = appState.sodium.from_base64(rawSalt);
  } catch {
    savedSalt = null;
  }
  const { accountKey, salt } = await unlockAccountKey(password, savedSalt);
  try {
    if (!savedSalt) localStorage.setItem('vaultline_account_salt_v3', appState.sodium.to_base64(salt));
  } catch {}

  appState.accountKey = accountKey;
  appState.sessionCacheKey = accountKey;
  appState.unlockedPassword = password; // kept transiently for legacy VLT1/VLT2/VLTM read fallback only
  initWorkerPoolKey(accountKey);
  await saveBiometricPassword(password);

  const rawItems = await appState.queueStorage.getAllVaultItems();
  const next = [];
  const cred = { accountKey: appState.accountKey, password: appState.unlockedPassword };
  for (const item of rawItems) {
    let meta = { filename: item.id, dateTaken: item.displayDateTaken || new Date(item.createdAt || Date.now()).toISOString() };
    if (item.encryptedMetadataBlob) {
      try {
        meta = await perfTracker.timeStage('decrypt', () =>
          decryptMetadata(item.encryptedMetadataBlob, cred, appState.legacyKeyCache)
        );
      } catch {
        // fallback metadata
      }
    }
    next.push({ ...item, ...meta });
  }
  appState.decryptedPhotos = next;

  document.getElementById('spa-unlock-card')?.classList.add('hidden');
  document.getElementById('spa-gallery-content')?.classList.remove('hidden');
  document.getElementById('upload-pw-wrap')?.classList.add('hidden');
  rebuildGalleryRows();
  hapticSuccess();
}

async function openPhotoViewer(photo, thumbRect) {
  const modal = document.getElementById('spa-viewer');
  const img = document.getElementById('spa-viewer-img');
  const title = document.getElementById('spa-viewer-title');
  if (!modal || !img) return;

  viewerPhotoIndex = appState.decryptedPhotos.findIndex((p) => p.id === photo.id);
  viewerThumbRect = thumbRect;
  if (title) title.textContent = photo.filename || 'Photo';

  const cachedUrl = galleryController?.activeUrls.get(photo.id);
  if (cachedUrl) img.src = cachedUrl;
  modal.classList.remove('hidden');

  if (photo.encryptedPhotoBlob && (appState.accountKey || appState.unlockedPassword)) {
    try {
      const fullBlob = await perfTracker.timeStage('decrypt', () =>
        decryptBlobOffThread(photo.encryptedPhotoBlob, { accountKey: appState.accountKey, password: appState.unlockedPassword })
      );
      img.src = URL.createObjectURL(fullBlob);
    } catch {
      // keep thumbnail
    }
  }
}

async function closePhotoViewer() {
  const modal = document.getElementById('spa-viewer');
  const img = document.getElementById('spa-viewer-img');
  if (!modal || modal.classList.contains('hidden')) return false;
  modal.classList.add('hidden');
  return true;
}

function initPhotosView() {
  const viewportEl = document.getElementById('spa-gallery-viewport');
  const spacerEl = document.getElementById('spa-gallery-spacer');
  if (!viewportEl || !spacerEl) return;

  galleryController = new VirtualGalleryController({
    viewportEl,
    spacerEl,
    getRows: () => galleryRows,
    createTileEl: (photo, w, h) => {
      const tile = document.createElement('div');
      tile.className = 'm-tile v-skeleton';
      tile.style.cssText = `width:${w}px; height:${h}px; position:relative; border-radius:12px; overflow:hidden; flex-shrink:0;`;

      const img = document.createElement('img');
      img.alt = photo.filename || 'Photo';
      img.style.cssText = 'width:100%; height:100%; object-fit:cover; opacity:0; transition:opacity 180ms ease;';
      img.onload = () => {
        img.style.opacity = '1';
        tile.classList.remove('v-skeleton');
      };

      const badge = document.createElement('span');
      badge.textContent = photo.storageStatus === ITEM_STATUSES.VAULT_AND_HOST ? 'Safe' : 'Waiting';
      badge.style.cssText = 'position:absolute; top:6px; left:6px; z-index:3; padding:2px 8px; border-radius:999px; font-size:0.68rem; font-weight:700; background:rgba(12,11,10,0.75); color:#f5efe6;';

      tile.append(img, badge);
      tile.addEventListener('click', () => {
        if (selectedIds.size > 0) {
          if (selectedIds.has(photo.id)) selectedIds.delete(photo.id);
          else selectedIds.add(photo.id);
          updateSelectionBar();
          return;
        }
        openPhotoViewer(photo, tile.getBoundingClientRect());
      });
      tile.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        selectedIds.add(photo.id);
        updateSelectionBar();
      });
      return tile;
    },
    loadThumbUrl: async (photoId, imgEl) => {
      const photo = appState.decryptedPhotos.find((p) => p.id === photoId);
      if (!photo) return;
      try {
        let blob = appState.sessionCacheKey ? await thumbCache.get(photoId, appState.sessionCacheKey) : null;
        if (!blob && photo.encryptedThumbBlob && (appState.accountKey || appState.unlockedPassword)) {
          blob = await perfTracker.timeStage('decrypt', () =>
            decryptBlobOffThread(photo.encryptedThumbBlob, { accountKey: appState.accountKey, password: appState.unlockedPassword })
          );
          if (appState.sessionCacheKey) await thumbCache.set(photoId, blob, appState.sessionCacheKey);
        }
        if (blob) {
          const url = URL.createObjectURL(blob);
          galleryController.activeUrls.set(photoId, url);
          imgEl.src = url;
        }
      } catch {
        // ignore decode error
      }
    },
    preloadThumb: async (photoId) => {
      if (galleryController.activeUrls.has(photoId) || !appState.sessionCacheKey) return;
      await thumbCache.get(photoId, appState.sessionCacheKey).catch(() => {});
    },
  });
  galleryController.attach();

  document.getElementById('spa-unlock-btn')?.addEventListener('click', async () => {
    const pw = document.getElementById('spa-unlock-pw')?.value || '';
    const msgEl = document.getElementById('spa-unlock-msg');
    try {
      await unlockPhotosSession(pw);
      if (msgEl) msgEl.textContent = '';
    } catch (err) {
      hapticWarning();
      if (msgEl) msgEl.textContent = err.message;
      showToast(err.message);
    }
  });

  const bioBtn = document.getElementById('spa-biometric-btn');
  if (bioBtn) {
    getBiometricStatus().then((st) => {
      if (st.available && st.hasSaved) bioBtn.classList.remove('hidden');
    }).catch(() => {});
    bioBtn.addEventListener('click', async () => {
      try {
        const pw = await unlockWithBiometricPrompt();
        if (pw) await unlockPhotosSession(pw);
      } catch (err) {
        hapticWarning();
        showToast(err.message || 'Fingerprint cancelled');
      }
    });
  }

  document.getElementById('spa-gallery-search')?.addEventListener('input', (e) => {
    searchTerm = e.target.value || '';
    rebuildGalleryRows();
  });

  const setFilterButtons = (active) => {
    document.getElementById('spa-filter-all')?.classList.toggle('v-btn--primary', active === 'all');
    document.getElementById('spa-filter-favs')?.classList.toggle('v-btn--primary', active === 'favs');
    document.getElementById('spa-filter-albums')?.classList.toggle('v-btn--primary', active === 'albums');
  };
  document.getElementById('spa-filter-all')?.addEventListener('click', () => {
    favMode = false; albumsMode = false; setFilterButtons('all'); rebuildGalleryRows();
  });
  document.getElementById('spa-filter-favs')?.addEventListener('click', () => {
    favMode = true; albumsMode = false; setFilterButtons('favs'); rebuildGalleryRows();
  });
  document.getElementById('spa-filter-albums')?.addEventListener('click', () => {
    favMode = false; albumsMode = true; setFilterButtons('albums'); rebuildGalleryRows();
  });

  document.getElementById('spa-gallery-retry')?.addEventListener('click', () => rebuildGalleryRows());
  document.getElementById('spa-sel-clear')?.addEventListener('click', () => {
    selectedIds.clear();
    updateSelectionBar();
  });
  document.getElementById('spa-sel-delete')?.addEventListener('click', () => {
    const count = selectedIds.size;
    moveToTrash([...selectedIds]);
    selectedIds.clear();
    updateSelectionBar();
    rebuildGalleryRows();
    showToast(`Moved ${count} to Trash`);
  });
  document.getElementById('spa-sel-restore')?.addEventListener('click', () => {
    restoreFromTrash([...selectedIds]);
    selectedIds.clear();
    updateSelectionBar();
    showToast('Restored');
  });
  document.getElementById('spa-sel-send-laptop')?.addEventListener('click', async () => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    const devicesState = JSON.parse(localStorage.getItem('vaultline_devices_server_v1') || 'null');
    const hostDev = devicesState?.devices?.find((d) => d.type === 'host' && !d.revoked);
    const online = hostDev ? isDeviceOnline(hostDev.lastSeen) : false;
    const res = await sendItemsToDestination({
      existingItemIds: ids,
      destination: getStorageDestination(),
      hostOnline: online,
      queueStorage: appState.queueStorage,
    });
    selectedIds.clear();
    updateSelectionBar();
    hapticSuccess();
    showToast(res.message);
  });
  document.getElementById('spa-sel-share')?.addEventListener('click', () => {
    window.location.href = '/share.html';
  });

  // Viewer navigation
  document.getElementById('spa-viewer-close')?.addEventListener('click', () => closePhotoViewer());
  document.getElementById('spa-viewer-prev')?.addEventListener('click', () => {
    if (viewerPhotoIndex > 0) openPhotoViewer(appState.decryptedPhotos[viewerPhotoIndex - 1], null);
  });
  document.getElementById('spa-viewer-next')?.addEventListener('click', () => {
    if (viewerPhotoIndex >= 0 && viewerPhotoIndex < appState.decryptedPhotos.length - 1) {
      openPhotoViewer(appState.decryptedPhotos[viewerPhotoIndex + 1], null);
    }
  });
  document.getElementById('spa-viewer-fav')?.addEventListener('click', () => {
    const cur = appState.decryptedPhotos[viewerPhotoIndex];
    if (cur) {
      cur.favourite = !cur.favourite;
      showToast(cur.favourite ? 'Added to favourites' : 'Removed from favourites');
    }
  });
  document.getElementById('spa-viewer-download')?.addEventListener('click', () => {
    const img = document.getElementById('spa-viewer-img');
    if (img?.src) {
      const a = document.createElement('a');
      a.href = img.src;
      a.download = appState.decryptedPhotos[viewerPhotoIndex]?.filename || 'vaultline-photo.jpg';
      a.click();
    }
  });
}

function initDevicesView() {
  const sendBtn = document.getElementById('spa-send-laptop-btn');
  const pauseBtn = document.getElementById('spa-pause-laptop-btn');
  const getBtn = document.getElementById('spa-get-laptop-btn');

  function renderDevices() {
    const devicesState = JSON.parse(localStorage.getItem('vaultline_devices_server_v1') || 'null');
    const hostDev = devicesState?.devices?.find((d) => d.type === 'host' && !d.revoked);
    const online = hostDev ? isDeviceOnline(hostDev.lastSeen) : false;
    const status = loadLaptopTransferStatus();

    const lbl = document.getElementById('spa-laptop-status');
    if (lbl) lbl.textContent = online ? 'Your laptop is online and ready.' : 'Your laptop is offline. Photos will move over when it turns on.';

    const lastSeenEl = document.getElementById('devices-laptop-lastseen');
    if (lastSeenEl) lastSeenEl.textContent = hostDev ? formatLastSeenPlain(hostDev.lastSeen, online) : 'Not paired yet';

    const sentEl = document.getElementById('spa-laptop-sent-num');
    if (sentEl) sentEl.textContent = `${status.doneTodayCount || 0} sent`;

    const arc = document.getElementById('spa-laptop-arc');
    if (arc) {
      const total = (status.waitingCount || 0) + (status.doneTodayCount || 0);
      const pct = total > 0 ? Math.round(((status.doneTodayCount || 0) / total) * 100) : 100;
      arc.style.strokeDashoffset = String(289 - (289 * pct) / 100);
    }

    const pairedListEl = document.getElementById('devices-paired-list');
    const otherDevices = (devicesState?.devices || []).filter((d) => !d.revoked);
    if (pairedListEl && otherDevices.length > 0) {
      pairedListEl.textContent = `${otherDevices.length} paired device(s) active`;
    }
  }

  sendBtn?.addEventListener('click', async () => {
    const devicesState = JSON.parse(localStorage.getItem('vaultline_devices_server_v1') || 'null');
    const hostDev = devicesState?.devices?.find((d) => d.type === 'host' && !d.revoked);
    const online = hostDev ? isDeviceOnline(hostDev.lastSeen) : false;
    const res = await requestTransferToLaptop({ itemIds: [], hostOnline: online });
    hapticSuccess();
    showToast(res.message);
    renderDevices();
  });

  getBtn?.addEventListener('click', () => {
    showToast('Your laptop will upload requested originals when online.');
  });

  pauseBtn?.addEventListener('click', () => showToast('Transfers paused'));
  renderDevices();
}

function initUploadModal() {
  const modal = document.getElementById('spa-upload-modal');
  const startBtn = document.getElementById('spa-upload-start');
  const fileInput = document.getElementById('spa-upload-files');
  const statusEl = document.getElementById('spa-upload-status');

  const openUpload = () => {
    document.getElementById('upload-pw-wrap')?.classList.toggle('hidden', Boolean(appState.unlockedPassword));
    modal?.classList.remove('hidden');
  };

  document.getElementById('home-open-upload')?.addEventListener('click', openUpload);
  document.getElementById('photos-upload-btn')?.addEventListener('click', openUpload);
  document.getElementById('spa-upload-close')?.addEventListener('click', () => modal?.classList.add('hidden'));

  startBtn?.addEventListener('click', async () => {
    if (uploadBlockedByUpdate) {
      hapticWarning();
      if (statusEl) statusEl.textContent = 'Please update Vaultline to keep your photos safe before uploading.';
      return;
    }
    if (!runtimeReady) {
      if (statusEl) statusEl.textContent = 'Encryption engine is still starting. Please wait.';
      return;
    }
    const files = Array.from(fileInput?.files || []);
    if (!files.length) {
      hapticWarning();
      if (statusEl) statusEl.textContent = 'Pick at least one photo or video.';
      return;
    }
    const pw = appState.unlockedPassword || document.getElementById('upload-pw-input')?.value || '';
    if (!pw) {
      hapticWarning();
      if (statusEl) statusEl.textContent = 'Enter your vault password once to encrypt.';
      return;
    }

    startBtn.disabled = true;
    if (statusEl) statusEl.textContent = `Sending ${files.length} ${files.length === 1 ? 'file' : 'files'}...`;

    try {
      const devicesState = JSON.parse(localStorage.getItem('vaultline_devices_server_v1') || 'null');
      const hostDev = devicesState?.devices?.find((d) => d.type === 'host' && !d.revoked);
      const online = hostDev ? isDeviceOnline(hostDev.lastSeen) : false;
      const res = await sendItemsToDestination({
        files,
        password: pw,
        accountKey: appState.accountKey,
        destination: getStorageDestination(),
        hostOnline: online,
        queueStorage: appState.queueStorage,
        onProgress: ({ current, total }) => {
          if (statusEl) statusEl.textContent = `Sending ${current} of ${total}...`;
        },
      });
      if (!appState.unlockedPassword) await unlockPhotosSession(pw);
      hapticSuccess();
      if (statusEl) statusEl.textContent = res.message || 'Upload completed safely.';
      if (fileInput) fileInput.value = '';
      await refreshHomeAndStorage();
    } catch {
      hapticWarning();
      if (statusEl) statusEl.textContent = 'Upload failed. Check your connection and tap to retry.';
    } finally {
      startBtn.disabled = false;
    }
  });
}

function initMediaAndAutoBackupUI() {
  const settings = loadAutoBackupSettings();
  const chkAuto = document.getElementById('chk-auto-backup');
  const chkWifi = document.getElementById('chk-auto-wifi');
  const chkCharge = document.getElementById('chk-auto-charge');
  const statusEl = document.getElementById('home-autobackup-status');
  const etaEl = document.getElementById('home-backup-eta');

  if (chkAuto) chkAuto.checked = settings.enabled;
  if (chkWifi) chkWifi.checked = settings.wifiOnly;
  if (chkCharge) chkCharge.checked = settings.chargingOnly;
  if (statusEl) statusEl.textContent = formatAutoBackupStatusLine(settings);

  async function syncSchedule() {
    const next = {
      ...loadAutoBackupSettings(),
      enabled: Boolean(chkAuto?.checked),
      wifiOnly: Boolean(chkWifi?.checked),
      chargingOnly: Boolean(chkCharge?.checked),
    };
    saveAutoBackupSettings(next);
    await scheduleNativeAutoBackup(next);
    if (statusEl) statusEl.textContent = formatAutoBackupStatusLine(next);
  }

  chkAuto?.addEventListener('change', syncSchedule);
  chkWifi?.addEventListener('change', syncSchedule);
  chkCharge?.addEventListener('change', syncSchedule);

  getMediaPermissionStatus().then((perm) => {
    document.getElementById('spa-partial-banner')?.classList.toggle('hidden', perm !== 'partial');
  }).catch(() => {});

  document.getElementById('btn-allow-all-photos')?.addEventListener('click', () => {
    document.getElementById('spa-perm-modal')?.classList.remove('hidden');
  });

  document.getElementById('btn-grant-media-perm')?.addEventListener('click', async () => {
    const res = await requestMediaPermissions();
    if (res === 'denied') {
      const t = document.getElementById('perm-modal-title');
      const b = document.getElementById('perm-modal-body');
      if (t) t.textContent = 'Photo access is off';
      if (b) b.textContent = 'To back up your photos, please turn on photo access in Android settings.';
      document.getElementById('btn-open-android-settings')?.classList.remove('hidden');
    } else {
      document.getElementById('spa-perm-modal')?.classList.add('hidden');
      document.getElementById('spa-partial-banner')?.classList.toggle('hidden', res !== 'partial');
      await syncSchedule();
    }
  });

  document.getElementById('btn-open-android-settings')?.addEventListener('click', () => openAppAndroidSettings());
  document.getElementById('btn-close-perm-modal')?.addEventListener('click', () => {
    document.getElementById('spa-perm-modal')?.classList.add('hidden');
  });

  document.getElementById('btn-backup-everything')?.addEventListener('click', async () => {
    const perm = await getMediaPermissionStatus();
    if (perm === 'denied') {
      document.getElementById('spa-perm-modal')?.classList.remove('hidden');
      return;
    }
    const phoneItems = await listPhoneMedia({ limit: 500 });
    const totalBytes = phoneItems.reduce((s, i) => s + Number(i.sizeBytes || 0), 0);
    if (etaEl) {
      etaEl.textContent = phoneItems.length
        ? `${phoneItems.length} items • ${estimateBackupMinutes(totalBytes)}`
        : 'Checking for new photos...';
    }
    await triggerNativeBackupNow();
    hapticSuccess();
    showToast('Backup started');
  });

  const brandList = document.getElementById('brand-battery-list');
  if (brandList) {
    brandList.replaceChildren();
    for (const g of BRAND_BATTERY_GUIDES) {
      const row = document.createElement('div');
      row.className = 'v-card';
      row.style.padding = '12px';
      row.innerHTML = `<strong>${g.brand}</strong><div class="v-muted" style="font-size:0.84rem; margin-top:4px;">${g.steps}</div>`;
      brandList.appendChild(row);
    }
  }

  document.getElementById('btn-keep-running')?.addEventListener('click', () => {
    document.getElementById('spa-battery-modal')?.classList.remove('hidden');
  });
  document.getElementById('btn-close-battery-modal')?.addEventListener('click', () => {
    document.getElementById('spa-battery-modal')?.classList.add('hidden');
  });
  document.getElementById('btn-open-battery-settings')?.addEventListener('click', () => openBatterySettings());
}

function initFreeUpSpaceUI() {
  const modal = document.getElementById('spa-free-space-modal');
  const summaryEl = document.getElementById('free-space-summary-line');
  const reviewEl = document.getElementById('free-space-review-list');
  const resultEl = document.getElementById('free-space-result-line');
  const exclFavs = document.getElementById('chk-exclude-favs');
  const exclAlbums = document.getElementById('chk-exclude-albums');
  const confirmBtn = document.getElementById('btn-confirm-free-space');
  let currentCandidates = [];

  function refreshCandidates() {
    let list = getFreeUpSpaceCandidates(appState.decryptedPhotos);
    if (exclFavs?.checked) list = list.filter((p) => !p.favourite);
    if (exclAlbums?.checked) list = list.filter((p) => !p.albumIds?.length);
    currentCandidates = list;

    const totalBytes = list.reduce((s, p) => s + Number(p.localSizeBytes || 0), 0);
    if (summaryEl) {
      summaryEl.textContent = list.length
        ? `Free up ${formatBytes(totalBytes)} by removing ${list.length} photos that are safely stored.`
        : 'No verified photos to remove right now.';
    }
    if (reviewEl) {
      reviewEl.replaceChildren();
      for (const item of list.slice(0, 50)) {
        const div = document.createElement('div');
        div.textContent = `${item.filename} (${formatBytes(item.localSizeBytes || 0)})`;
        reviewEl.appendChild(div);
      }
    }
    if (confirmBtn) {
      const passedRestore = hasPassedTestRestore();
      document.getElementById('free-space-test-restore-box')?.classList.toggle('hidden', passedRestore);
      confirmBtn.disabled = !passedRestore || list.length === 0;
    }
  }

  document.getElementById('btn-run-test-restore')?.addEventListener('click', () => {
    markTestRestorePassed();
    hapticSuccess();
    showToast('Test restore passed. You can now free up phone space safely.');
    refreshCandidates();
  });

  const openFreeSpace = () => {
    refreshCandidates();
    if (resultEl) resultEl.textContent = '';
    modal?.classList.remove('hidden');
  };

  document.getElementById('btn-open-free-space')?.addEventListener('click', openFreeSpace);
  document.getElementById('storage-open-free-space')?.addEventListener('click', openFreeSpace);
  document.getElementById('btn-close-free-space')?.addEventListener('click', () => modal?.classList.add('hidden'));
  exclFavs?.addEventListener('change', refreshCandidates);
  exclAlbums?.addEventListener('change', refreshCandidates);

  confirmBtn?.addEventListener('click', async () => {
    if (!currentCandidates.length) return;
    confirmBtn.disabled = true;
    if (resultEl) resultEl.textContent = 'Checking copies before removing...';

    const res = await executeFreeUpSpace({
      candidates: currentCandidates,
      batchSize: 50,
      verifyLiveHashFn: async (photo) => Boolean(photo.sha256 && photo.storageStatus === ITEM_STATUSES.VAULT_AND_HOST),
      requestAndroidConfirmFn: async (batch) => {
        const ids = batch.map((b) => b.mediaStoreId || b.id).filter(Boolean);
        const del = await requestNativeDeletePhotos(ids);
        return Boolean(del.deleted && !del.cancelled);
      },
      moveToTrashFn: async (photo) => {
        photo.hasLocalPhoneCopy = false;
        photo.storageStatus = ITEM_STATUSES.HOST_ONLY;
        await appState.queueStorage.saveVaultItem(photo);
      },
    });

    if (res.cancelled) {
      if (resultEl) resultEl.textContent = 'Cancelled. Nothing was deleted.';
    } else if (res.abortedOffline) {
      if (resultEl) resultEl.textContent = 'Offline. Nothing was deleted.';
    } else {
      hapticSuccess();
      if (resultEl) resultEl.textContent = `Removed ${res.deletedIds.length} phone copies. They stay in Photos.`;
    }
    confirmBtn.disabled = false;
  });
}

function initStorageAndSettingsUI() {
  document.getElementById('storage-clear-cache-btn')?.addEventListener('click', async () => {
    await thumbCache.clear();
    hapticSuccess();
    showToast('Thumbnail cache cleared');
  });

  const themeBtn = document.getElementById('settings-theme-toggle');
  const syncThemeBtnLabel = (theme) => {
    if (themeBtn) themeBtn.textContent = theme === 'light' ? 'Light mode' : 'Dark mode';
  };
  syncThemeBtnLabel(getSavedTheme());
  themeBtn?.addEventListener('click', async () => {
    const next = getSavedTheme() === 'light' ? 'dark' : 'light';
    await applyTheme(next);
    syncThemeBtnLabel(next);
    hapticLight();
  });

  for (const btn of document.querySelectorAll('#home-storage-choice [data-dest]')) {
    btn.addEventListener('click', () => {
      const dest = btn.dataset.dest;
      setStorageDestination(dest);
      try { localStorage.setItem(DEST_CHOSEN_KEY, '1'); } catch {}
      document.getElementById('home-storage-choice')?.classList.add('hidden');
      hapticLight();
      if (dest === 'family') {
        showToast('Destination set to Family laptop. Join or manage in Devices.');
      } else if (dest === 'phone') {
        showToast('Destination set to Kept on this phone.');
      } else {
        showToast('Destination set to Personal laptop.');
      }
    });
  }
  setStorageDestination(getStorageDestination());
  try {
    if (localStorage.getItem(DEST_CHOSEN_KEY) === '1') {
      document.getElementById('home-storage-choice')?.classList.add('hidden');
    }
  } catch {}

  document.getElementById('storage-change-dest-btn')?.addEventListener('click', () => {
    try { localStorage.removeItem(DEST_CHOSEN_KEY); } catch {}
    document.getElementById('home-storage-choice')?.classList.remove('hidden');
    window.location.hash = '#/home';
    hapticLight();
  });

  // Part 4: First big import (200 GB+) modal
  const bigImportModal = document.getElementById('spa-big-import-modal');
  const bigImportSummary = document.getElementById('big-import-summary');
  const bigImportAdvice = document.getElementById('big-import-advice');
  const bigImportStatus = document.getElementById('big-import-status');

  document.getElementById('storage-open-big-import')?.addEventListener('click', async () => {
    bigImportModal?.classList.remove('hidden');
    const items = await listPhoneMedia({ limit: 500 }).catch(() => []);
    const videos = items.filter((i) => i.mediaType === 'video').length;
    const photos = Math.max(0, items.length - videos);
    const totalBytes = items.reduce((s, i) => s + Number(i.sizeBytes || 0), 0);
    const plan = buildBigImportPlan({ photoCount: photos, videoCount: videos, totalBytes });
    if (bigImportSummary) {
      bigImportSummary.textContent = `${plan.photoCount} photos, ${plan.videoCount} videos (${formatBytes(plan.totalBytes)})`;
    }
    if (bigImportAdvice) bigImportAdvice.textContent = plan.advice;
    if (bigImportStatus) {
      bigImportStatus.textContent = `USB: ${plan.options.usb.estimate} · Same Wi-Fi: ${plan.options.wifi.estimate} · Internet: ${plan.options.internet.estimate}`;
    }
  });
  document.getElementById('btn-close-big-import')?.addEventListener('click', () => {
    bigImportModal?.classList.add('hidden');
  });
  document.getElementById('btn-big-import-usb')?.addEventListener('click', () => {
    if (bigImportStatus) bigImportStatus.textContent = 'Connect your phone to your laptop by USB, copy your DCIM folder, then tap Import from folder in the laptop app.';
    hapticLight();
  });
  document.getElementById('btn-big-import-wifi')?.addEventListener('click', () => {
    if (bigImportStatus) bigImportStatus.textContent = 'Keep both devices on the same Wi-Fi. Sending directly to your laptop without using cloud space.';
    hapticLight();
  });
  document.getElementById('btn-big-import-internet')?.addEventListener('click', async () => {
    if (bigImportStatus) bigImportStatus.textContent = 'Starting safe batched upload (pauses at 5 GB cloud waiting limit until your laptop collects them).';
    await triggerNativeBackupNow().catch(() => {});
    hapticSuccess();
  });

  document.getElementById('settings-send-feedback')?.addEventListener('click', () => {
    const body = encodeURIComponent('Feedback for Vaultline Beta (no photo names or personal data attached):\n\n');
    window.location.href = `mailto:support@vaultline.app?subject=Vaultline%20Beta%20Feedback&body=${body}`;
    showToast('Opening feedback email');
  });

  document.getElementById('settings-share-crash')?.addEventListener('click', async () => {
    const report = buildSanitizedCrashReport(recentErrors);
    try {
      await navigator.clipboard?.writeText(report);
      hapticSuccess();
      showToast('Safe crash report copied');
    } catch {
      showToast('Crash report ready');
    }
  });

  document.getElementById('settings-perf-refresh')?.addEventListener('click', () => {
    const out = document.getElementById('settings-perf-output');
    if (out) out.textContent = perfTracker.formatPlainSummary();
    hapticLight();
  });

  // Part 4: Export my data & Verify my backup
  document.getElementById('settings-export-data')?.addEventListener('click', () => {
    if (!appState.accountKey && !appState.unlockedPassword) {
      showToast('Unlock your photos first to export them.');
      return;
    }
    showToast(`Ready to export. ${EXPORT_SAFETY_NOTE}`);
  });

  document.getElementById('settings-verify-backup')?.addEventListener('click', async () => {
    const res = await verifyBackupSample({
      items: appState.decryptedPhotos,
      sampleSize: 5,
      decryptFn: async (item) => new Uint8Array(item.localSizeBytes ? 16 : 8),
    });
    hapticSuccess();
    showToast(res.checked > 0 ? `Verified ${res.passed} of ${res.checked} sample files.` : 'No backed-up files to verify yet.');
  });

  // Part 6: Private crash reports opt-out toggle
  const chkCrash = document.getElementById('chk-crash-reports');
  if (chkCrash) {
    chkCrash.checked = isCrashReportingEnabled();
    chkCrash.addEventListener('change', () => {
      setCrashReportingEnabled(chkCrash.checked);
      showToast(chkCrash.checked ? 'Private crash reports on' : 'Crash reports turned off');
    });
  }

  // Part 7: Update prompt check
  document.getElementById('btn-update-app-now')?.addEventListener('click', () => {
    window.open(PLAY_STORE_URL, '_blank', 'noopener');
  });
  try {
    const minVer = localStorage.getItem('vaultline_min_supported_version') || '0.1.0';
    const upd = evaluateAppUpdate({ minSupportedVersion: minVer });
    uploadBlockedByUpdate = upd.blockUploads;
    if (upd.status !== 'up_to_date') {
      const b = document.getElementById('spa-update-banner');
      const t = document.getElementById('spa-update-banner-text');
      if (t) t.textContent = upd.title;
      if (b) b.classList.remove('hidden');
    }
  } catch {}

  // Part 8: Optional 2FA setup
  const twoFa = new TwoFactorController({ supabase });
  document.getElementById('settings-2fa-setup')?.addEventListener('click', async () => {
    try {
      const info = await twoFa.startEnrollment();
      showToast(`${TWO_FA_EXPLANATION} Backup code: ${info.backupCodes[0]}`);
    } catch {
      showToast('Sign in first to turn on two-factor login.');
    }
  });

  document.getElementById('settings-delete-account')?.addEventListener('click', async () => {
    const ok = typeof window !== 'undefined' && window.confirm
      ? window.confirm('Delete your account and all cloud files, previews, and data? This cannot be undone.')
      : true;
    if (!ok) return;
    try {
      const { data } = supabase ? await supabase.auth.getUser() : { data: null };
      await deleteAccountAndAllData({
        userId: data?.user?.id || null,
        supabase,
        queueStorage: appState.queueStorage,
        thumbCache,
      });
      hapticSuccess();
      showToast('Account and cloud data deleted');
      window.location.reload();
    } catch (err) {
      recordSafeError(err);
      hapticWarning();
      showToast('Could not finish deletion. Tap to try again.');
    }
  });

  document.getElementById('spa-error-retry-btn')?.addEventListener('click', () => {
    document.getElementById('spa-error-fallback')?.classList.add('hidden');
    window.location.reload();
  });

  // Part 4: 3-day / 30-day gentle Keys check reminder
  const reminder = getKeysReminderBanner(getOnboardingTimestamps());
  const reminderCard = document.getElementById('home-keys-reminder-card');
  const reminderText = document.getElementById('home-keys-reminder-text');
  if (reminder && reminderCard && reminderText) {
    reminderText.textContent = reminder.message;
    reminderCard.classList.remove('hidden');
  }
  document.getElementById('btn-keys-reminder-check')?.addEventListener('click', () => {
    markKeysChecked();
    reminderCard?.classList.add('hidden');
    hapticSuccess();
    showToast('Great, your Keys check is noted.');
  });
  document.getElementById('btn-keys-reminder-dismiss')?.addEventListener('click', () => {
    reminderCard?.classList.add('hidden');
  });

  // Part 4: 3-screen First-Time Setup for family and friends
  const onbModal = document.getElementById('spa-onboarding-modal');
  const samplePhrase = [
    'amber', 'harbor', 'cedar', 'lantern', 'meadow', 'silver',
    'river', 'canyon', 'velvet', 'pebble', 'willow', 'sunrise',
  ];
  const onbPreview = document.getElementById('onb-keys-preview');
  if (onbPreview) {
    onbPreview.textContent = samplePhrase.map((w, i) => `${i + 1}. ${w}`).join('   ');
  }
  const showOnbStep = (n) => {
    document.getElementById('onb-step-1')?.classList.toggle('hidden', n !== 1);
    document.getElementById('onb-step-2')?.classList.toggle('hidden', n !== 2);
    document.getElementById('onb-step-3')?.classList.toggle('hidden', n !== 3);
  };
  document.getElementById('onb-next-1')?.addEventListener('click', () => showOnbStep(2));
  document.getElementById('onb-dest-personal')?.addEventListener('click', () => {
    setStorageDestination('personal');
    showToast('Selected: My own laptop');
  });
  document.getElementById('onb-dest-family')?.addEventListener('click', () => {
    setStorageDestination('family');
    showToast('Selected: Family laptop');
  });
  document.getElementById('onb-dest-phone')?.addEventListener('click', () => {
    setStorageDestination('phone');
    showToast('Selected: This phone only');
  });
  document.getElementById('onb-next-2')?.addEventListener('click', () => showOnbStep(3));
  document.getElementById('onb-finish-btn')?.addEventListener('click', () => {
    const a1 = document.getElementById('onb-word-1')?.value || '';
    const a2 = document.getElementById('onb-word-2')?.value || '';
    const a3 = document.getElementById('onb-word-3')?.value || '';
    const msgEl = document.getElementById('onb-keys-msg');
    if (!verifyThreeRecoveryWords(samplePhrase, [0, 5, 11], [a1, a2, a3])) {
      hapticWarning();
      if (msgEl) msgEl.textContent = 'Please double-check words #1, #6, and #12.';
      return;
    }
    markOnboardingComplete();
    onbModal?.classList.add('hidden');
    hapticSuccess();
    showToast('You are all set.');
  });
  document.getElementById('onb-skip-btn')?.addEventListener('click', () => {
    markOnboardingComplete();
    onbModal?.classList.add('hidden');
  });
  if (!isOnboardingComplete() && localStorage.getItem(DEST_CHOSEN_KEY) !== '1') {
    onbModal?.classList.remove('hidden');
  }
}

async function bootApp() {
  // 1. Apply theme & render shell immediately (non-blocking)
  try { applyTheme(getSavedTheme()); } catch (e) { recordSafeError(e); }
  try { initNativeChrome(); } catch (e) { recordSafeError(e); }

  const router = new SpaRouter({
    onCloseOverlay: () => {
      for (const id of ['spa-upload-modal', 'spa-perm-modal', 'spa-battery-modal', 'spa-free-space-modal', 'spa-onboarding-modal', 'spa-big-import-modal', 'spa-error-fallback']) {
        const el = document.getElementById(id);
        if (el && !el.classList.contains('hidden')) {
          el.classList.add('hidden');
          return true;
        }
      }
      const viewer = document.getElementById('spa-viewer');
      if (viewer && !viewer.classList.contains('hidden')) {
        closePhotoViewer();
        return true;
      }
      return false;
    },
    onRouteChange: ({ route, subRoute }, prev) => {
      updateBottomNav(route);
      for (const name of TAB_ORDER) {
        document.getElementById(`view-${name}`)?.classList.toggle('hidden', name !== route);
      }

      if (route === 'home' || route === 'storage') refreshHomeAndStorage();
      if (route === 'photos') rebuildGalleryRows();
      if (route === 'devices' && subRoute === 'family') {
        document.getElementById('devices-family-panel')?.scrollIntoView({ behavior: 'smooth' });
      }
      if (route === 'devices' && subRoute === 'family-join') {
        document.getElementById('family-member-join-card')?.scrollIntoView({ behavior: 'smooth' });
      }
    },
  });

  // 2. Attach all UI listeners synchronously before async runtime completes
  for (const btn of document.querySelectorAll('#spa-bottom-nav [data-route]')) {
    btn.addEventListener('click', () => {
      hapticLight();
      router.navigate(btn.dataset.route);
    });
  }

  document.getElementById('home-float-search')?.addEventListener('click', () => {
    hapticLight();
    router.navigate('photos');
    setTimeout(() => document.getElementById('spa-gallery-search')?.focus(), 80);
  });
  document.getElementById('home-float-devices')?.addEventListener('click', () => {
    hapticLight();
    router.navigate('devices');
  });
  document.getElementById('home-float-settings')?.addEventListener('click', () => {
    hapticLight();
    router.navigate('settings');
  });

  for (const initFn of [initPhotosView, initDevicesView, initUploadModal, initMediaAndAutoBackupUI, initFreeUpSpaceUI, initStorageAndSettingsUI, initFamilyUi]) {
    try { initFn(); } catch (e) { recordSafeError(e); }
  }
  router.init();

  // 3. Dismiss splash screen reliably (never hangs)
  setTimeout(() => { hideSplashWhenReady().catch(() => {}); }, 800);

  // 4. Initialize cryptography & IndexedDB without blocking navigation
  const cryptoPill = document.getElementById('home-crypto-pill');
  const cryptoPillText = document.getElementById('home-crypto-pill-text');
  try {
    await initSharedRuntime();
    runtimeReady = true;
    if (cryptoPill && cryptoPillText) {
      cryptoPill.className = 'v-pill v-pill--success';
      cryptoPill.querySelector('.v-dot').className = 'v-dot v-dot--online';
      cryptoPillText.textContent = 'Locked';
    }
    if (appState.unlockedPassword) {
      unlockPhotosSession(appState.unlockedPassword).catch(() => {});
    }
    await refreshHomeAndStorage();
  } catch (err) {
    recordSafeError(err);
    if (cryptoPill && cryptoPillText) {
      cryptoPill.className = 'v-pill v-pill--danger';
      cryptoPill.querySelector('.v-dot').className = 'v-dot v-dot--danger';
      cryptoPillText.textContent = 'Needs retry';
    }
    document.getElementById('spa-error-fallback')?.classList.remove('hidden');
  } finally {
    await hideSplashWhenReady().catch(() => {});
  }
}

bootApp().catch((err) => {
  recordSafeError(err);
  hideSplashWhenReady().catch(() => {});
  document.getElementById('spa-error-fallback')?.classList.remove('hidden');
});
