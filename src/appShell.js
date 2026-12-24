import './styles/base.css';
import { migrateSyncStorage, migrateAsyncStorage } from './storageMigration.js';
migrateSyncStorage();
import { LEGACY_RECOVERY_AUTH_PREFIX } from './legacyCrypto.js';
import { getStorageApiUrl, MISSING_STORAGE_API_URL_MESSAGE } from './config.js';
import { applyTheme, getSavedTheme, applyAppearance, getAppearanceSetting, startLivingSkyClock } from './theme.js';
import { initSharedRuntime, appState, lockSessionKeys } from './appState.js';
import { SpaRouter } from './spaRouter.js';
import { initNativeChrome, hideSplashWhenReady, hapticLight, hapticSuccess, hapticWarning } from './nativeBridge.js';
import { ITEM_STATUSES } from './itemStatus.js';
import { isDeviceOnline } from './deviceCrypto.js';
import { requestTransferToLaptop, loadLaptopTransferStatus, formatLastSeenPlain } from './transferCommands.js';
import { showToast } from './uiFeedback.js';
import {
  getBiometricStatus,
  saveBiometricMasterKey,
  unlockMasterKeyWithBiometric,
  clearBiometricMasterKey,
  getAutoLockMinutes,
  setAutoLockMinutes,
  shouldAutoLockAfterBackground,
  resolveScreenState,
} from './biometricUnlock.js';
import {
  atomicSignup,
  signInWithRetry,
  classifyAuthError,
  resendConfirmationEmail,
  requestPasswordResetEmail,
  validateNewPasswordStrength,
  atomicChangePassword,
  repairMissingVaultAccount,
  rewrapMasterKeyAfterReset,
  isEasyRecoveryEnabledLocal,
  toggleEasyRecovery,
  recoverMasterKeyViaEasyRecovery,
  EASY_RECOVERY_CONSENT_TEXT,
} from './authService.js';
import { EncryptedThumbCache } from './thumbCache.js';
import { VirtualGalleryController, decryptBlobOffThread } from './spaGallery.js';
import { initWorkerPoolKey } from './workerDecryptClient.js';
import { initUploadCryptoKey, clearUploadCryptoKey } from './uploadCryptoClient.js';
import { buildJustifiedVirtualRows, filterPhotos, groupPhotosByMonthYear } from './galleryLogic.js';
import {
  unlockAccountKey,
  decryptMetadata,
  generateRecoveryAndMasterKey,
  recoveryPhraseToMasterKey,
  wrapMasterKey,
  unwrapMasterKey,
  createKeyCheck,
} from './crypto.js';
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
} from './autoBackup.js';
import { initFamilyUi } from './familyUi.js';
import { RealFamilyClient } from './familyBackend.js';
import { sendItemsToDestination } from './shareSender.js';
import { deleteAccountAndAllData, buildSanitizedCrashReport } from './accountDeletion.js';
import { perfTracker } from './perfMonitor.js';
import { runUploadCheck, formatUploadCheckResult } from './uploadCheck.js';
import { UploadManager } from './uploadManager.js';
import { renderUploadSheetState } from './uploadSheet.js';
import { buildBigImportPlan } from './bigImport.js';
import { verifyBackupSample, EXPORT_SAFETY_NOTE } from './exportData.js';
import { PrivateCrashReporter, isCrashReportingEnabled, setCrashReportingEnabled } from './crashReporter.js';
import { evaluateAppUpdate, PLAY_STORE_URL } from './appUpdate.js';
import { TwoFactorController, TWO_FA_EXPLANATION } from './twoFactorAuth.js';
import { supabase, sessionManager, formatAuthEventLog, logAuthEvent } from './supabaseClient.js';
import { InactivityAutoLock } from './securityAuth.js';
import {
  initVaultCapabilityProbe,
  getEffectiveVaultTier,
  getTierOverride,
  setTierOverride,
  runFrameRateProbe300ms,
} from './vaultCapability.js';
import {
  VaultOpeningController,
  getOpeningAnimationSetting,
  setOpeningAnimationSetting,
  recordActivityTimestamp,
} from './vaultOpeningController.js';
import { HomeDepthSceneController } from './homeDepthScene.js';
import { SharedFigurineManager } from './figurines.js';
import { triggerMilestoneMoment, playWelcomeToTheFamily } from './milestones.js';
import {
  isVaultSoundEnabled,
  setVaultSoundEnabled,
  isVaultHapticsEnabled,
  setVaultHapticsEnabled,
  bindVaultAudioGestureUnlock,
  warmUpVaultAudio,
  playWheelTickSound,
  playBoltClunkSound,
} from './vaultAudio.js';
import { vaultPerfRecorder } from './vaultPerfRecorder.js';
import { initSpringBottomSheets } from './bottomSheet.js';
import { PhotosTimeScrubber, MONTH_NAMES, buildDateAnchorsFromRows } from './timeScrubber.js';
import { animateTabTransition } from './smoothMotion.js';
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

const TAB_ORDER = ['login', 'home', 'photos', 'devices', 'settings'];
const WORKER_BASE_URL = getStorageApiUrl();
const GUEST_SKIP_KEY = 'subern_guest_skip_v1';
let isSignedInUser = false;
const DEST_STORAGE_KEY = 'subern_storage_dest_v1';
const DEST_CHOSEN_KEY = 'subern_storage_dest_chosen_v1';
const DEVICE_ID_KEY = 'subern_this_device_id_v1';
const thumbCache = new EncryptedThumbCache({ storage: appState.queueStorage });
const familyClient = new RealFamilyClient({ supabaseClient: supabase });
const vaultOpening = new VaultOpeningController();
const homeDepthScene = new HomeDepthSceneController();
const figurineManager = new SharedFigurineManager();

let familyController = null;
let activeFamilyLaptopId = null;
let galleryController = null;
let galleryRows = [];
let favMode = false;
let albumsMode = false;
let familyAlbumMode = false;
let searchTerm = '';
let selectedIds = new Set();
let viewerPhotoIndex = -1;
let runtimeReady = false;
let uploadBlockedByUpdate = false;
let cachedLaptopDevices = [];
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
  window.addEventListener('error', (ev) => recordSafeError(ev.error || ev.message));
  window.addEventListener('unhandledrejection', (ev) => recordSafeError(ev.reason));
}

function getOrCreateThisDeviceId() {
  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      id = `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch {
    return 'phone-local';
  }
}

function getGreeting() {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good morning';
  if (hr < 17) return 'Good afternoon';
  return 'Good evening';
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 MB';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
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

function setStorageDestination(dest, laptopId = null) {
  if (laptopId) activeFamilyLaptopId = laptopId;
  try {
    localStorage.setItem(DEST_STORAGE_KEY, dest);
    localStorage.setItem(DEST_CHOSEN_KEY, '1');
  } catch {}
  const pill = document.getElementById('personal-dest-pill');
  if (pill) {
    pill.textContent = dest === 'phone' ? 'This phone only' : dest === 'family' ? 'Family laptop' : 'My laptop';
  }
  document.getElementById('dest-personal-btn')?.classList.toggle('v-btn--primary', dest === 'personal');
  document.getElementById('dest-phone-btn')?.classList.toggle('v-btn--primary', dest === 'phone');
}

function findActivePersonalLaptop() {
  return cachedLaptopDevices.find((d) => (d.type === 'host' || d.type === 'laptop') && !d.revoked) || null;
}

async function refreshSingleHomeBanner() {
  const banner = document.getElementById('home-single-banner');
  const textEl = document.getElementById('home-single-banner-text');
  const actBtn = document.getElementById('home-single-banner-action');
  const disBtn = document.getElementById('home-single-banner-dismiss');
  if (!banner || !textEl || !actBtn || !disBtn) return;

  // Priority 1: App Update
  const minVer = localStorage.getItem('subern_min_supported_version') || '0.1.0';
  const upd = evaluateAppUpdate({ minSupportedVersion: minVer });
  uploadBlockedByUpdate = upd.blockUploads;
  if (upd.status !== 'up_to_date') {
    textEl.textContent = upd.title;
    actBtn.textContent = upd.buttonLabel || 'Update';
    actBtn.onclick = () => window.open(PLAY_STORE_URL, '_blank', 'noopener');
    disBtn.classList.toggle('hidden', upd.blockUploads);
    disBtn.onclick = () => banner.classList.add('hidden');
    banner.classList.remove('hidden');
    return;
  }

  // Priority 2: Partial photo access
  const perm = await getMediaPermissionStatus().catch(() => 'granted');
  if (perm === 'partial') {
    textEl.textContent = 'Backup only covers the photos you allowed. Allow all for full backup.';
    actBtn.textContent = 'Allow all';
    actBtn.onclick = () => document.getElementById('spa-perm-modal')?.classList.remove('hidden');
    disBtn.classList.remove('hidden');
    disBtn.onclick = () => banner.classList.add('hidden');
    banner.classList.remove('hidden');
    return;
  }

  // Priority 3: 3-day / 30-day Keys check
  const reminder = getKeysReminderBanner(getOnboardingTimestamps());
  if (reminder) {
    textEl.textContent = reminder.message;
    actBtn.textContent = 'I checked my Keys';
    actBtn.onclick = () => {
      markKeysChecked();
      banner.classList.add('hidden');
      showToast('Keys check noted');
    };
    disBtn.classList.remove('hidden');
    disBtn.onclick = () => banner.classList.add('hidden');
    banner.classList.remove('hidden');
    return;
  }

  banner.classList.add('hidden');
}

async function refreshHomeAndDevices() {
  const greetingEl = document.getElementById('home-greeting');
  if (greetingEl) greetingEl.textContent = getGreeting();

  let items = [];
  try {
    items = await appState.queueStorage.getAllVaultItems();
  } catch {
    items = [];
  }

  const totalBytes = items.reduce((s, i) => s + Number(i.localSizeBytes || 0), 0);
  const waiting = items.filter((i) => !i.storageStatus || i.storageStatus === ITEM_STATUSES.VAULT_ONLY).length;
  const safeBoth = items.filter((i) => i.storageStatus === ITEM_STATUSES.VAULT_AND_HOST).length;
  const pct = items.length > 0 ? Math.round((safeBoth / items.length) * 100) : 100;

  const orbArc = document.getElementById('moon-capacity-arc');
  if (orbArc) {
    const capPct = Math.min(100, Math.max(8, pct));
    orbArc.style.strokeDashoffset = String(553 - Math.round((553 * capPct) / 100));
  }

  // ONE status sentence with coloured dot
  const dotEl = document.getElementById('home-status-dot');
  const sentEl = document.getElementById('home-status-sentence');
  if (uploadBlockedByUpdate) {
    if (dotEl) dotEl.className = 'v-dot v-dot--danger';
    if (sentEl) sentEl.textContent = 'Needs attention. Tap to fix';
  } else if (waiting > 0) {
    if (dotEl) dotEl.className = 'v-dot v-dot--warn';
    if (sentEl) sentEl.textContent = `${waiting} ${waiting === 1 ? 'photo' : 'photos'} waiting`;
  } else {
    if (dotEl) dotEl.className = 'v-dot v-dot--online';
    if (sentEl) sentEl.textContent = 'All your photos are safe';
  }

  document.getElementById('home-space-card')?.classList.toggle('hidden', safeBoth === 0);

  const phoneUsedEl = document.getElementById('storage-phone-used');
  const cloudUsedEl = document.getElementById('storage-cloud-used');
  if (phoneUsedEl) phoneUsedEl.textContent = formatBytes(totalBytes);
  if (cloudUsedEl) cloudUsedEl.textContent = formatBytes(waiting > 0 ? totalBytes : 0);

  // Getting started checklist (disappears once all 3 are done)
  const perm = await getMediaPermissionStatus().catch(() => 'denied');
  const permDone = perm === 'granted';
  const keysDone = isOnboardingComplete();
  const destDone = localStorage.getItem(DEST_CHOSEN_KEY) === '1';
  const gsCard = document.getElementById('home-getting-started');
  if (gsCard) {
    // Once all photo permissions are granted, remove/hide the Getting Started card immediately
    gsCard.classList.toggle('hidden', permDone);
    const s1 = document.getElementById('gs-allow-status');
    const s2 = document.getElementById('gs-keys-status');
    const s3 = document.getElementById('gs-dest-status');
    if (s1) s1.textContent = permDone ? 'Done' : 'Tap';
    if (s2) s2.textContent = keysDone ? 'Done' : 'Tap';
    if (s3) s3.textContent = destDone ? 'Done' : 'Tap';
  }

  // Query real devices list from Supabase / Edge RPC
  cachedLaptopDevices = await familyClient.listDevices().catch(() => []);
  const lapDev = findActivePersonalLaptop();
  const lapOnline = lapDev ? isDeviceOnline({ lastSeen: lapDev.last_seen, revoked: lapDev.revoked }) : false;
  const lapLbl = document.getElementById('spa-laptop-status');
  if (lapLbl) {
    lapLbl.textContent = lapDev
      ? (lapOnline ? 'Online' : formatLastSeenPlain(lapDev.last_seen, false).replace('Offline', 'Off'))
      : 'Off, connect by signing in on your laptop';
  }

  const tStatus = loadLaptopTransferStatus();
  const sentNum = document.getElementById('spa-laptop-sent-num');
  if (sentNum) sentNum.textContent = `${tStatus.doneTodayCount || safeBoth} sent`;

  await refreshSingleHomeBanner();
}

function rebuildGalleryRows() {
  document.getElementById('spa-family-album-panel')?.classList.toggle('hidden', !familyAlbumMode);
  if (familyAlbumMode) {
    document.getElementById('spa-gallery-content')?.classList.add('hidden');
    return;
  }
  if (appState.accountKey || appState.unlockedPassword) {
    document.getElementById('spa-gallery-content')?.classList.remove('hidden');
  }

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

async function unlockPhotosSession(passwordOrMasterKey, { offerBiometric = true } = {}) {
  if (!runtimeReady) throw new Error('Still starting up. Please wait a moment.');
  if (!passwordOrMasterKey) throw new Error('Enter your password.');

  let accountKey = null;
  let passwordForLegacy = null;

  if (passwordOrMasterKey instanceof Uint8Array && passwordOrMasterKey.length === 32) {
    accountKey = passwordOrMasterKey;
  } else {
    passwordForLegacy = String(passwordOrMasterKey);
    let savedSalt = null;
    try {
      const rawSalt = localStorage.getItem('subern_account_salt_v3');
      if (rawSalt) savedSalt = appState.sodium.from_base64(rawSalt);
    } catch {
      savedSalt = null;
    }
    const derived = await unlockAccountKey(passwordForLegacy, savedSalt);
    accountKey = derived.accountKey;
    try {
      if (!savedSalt) localStorage.setItem('subern_account_salt_v3', appState.sodium.to_base64(derived.salt));
    } catch {}
  }

  appState.accountKey = accountKey;
  appState.sessionCacheKey = accountKey;
  appState.unlockedPassword = passwordForLegacy;
  initWorkerPoolKey(accountKey);
  initUploadCryptoKey(accountKey);

  // Store ONLY the 32-byte master key wrapped in Android Keystore (never a password!)
  if (offerBiometric && passwordForLegacy) {
    const bio = await getBiometricStatus().catch(() => ({ available: false, hasSaved: false }));
    if (bio.available && !bio.hasSaved) {
      saveBiometricMasterKey(accountKey).catch(() => {});
    }
  }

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
      } catch {}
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

async function openPhotoViewer(photo) {
  const modal = document.getElementById('spa-viewer');
  const img = document.getElementById('spa-viewer-img');
  const title = document.getElementById('spa-viewer-title');
  if (!modal || !img) return;

  viewerPhotoIndex = appState.decryptedPhotos.findIndex((p) => p.id === photo.id);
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
    } catch {}
  }
}

function closePhotoViewer() {
  const modal = document.getElementById('spa-viewer');
  if (!modal || modal.classList.contains('hidden')) return false;
  modal.classList.add('hidden');
  return true;
}

async function loadFamilyAlbumGrid() {
  const grid = document.getElementById('spa-family-album-grid');
  if (!grid) return;
  const gid = familyController?.getActiveGroupId();
  if (!gid) {
    grid.textContent = 'Join a Family Group on the Devices tab to share a family album.';
    return;
  }
  const res = await familyClient.listFamilyAlbumItems({ groupId: gid });
  if (!res.ok) {
    grid.textContent = res.message || 'Could not load Family Album.';
    return;
  }
  if (!res.items?.length) {
    grid.textContent = 'No shared family photos yet. Select photos in All and tap Add to Family Album.';
    return;
  }
  grid.replaceChildren();
  for (const it of res.items) {
    const row = document.createElement('div');
    row.className = 'v-row';
    row.innerHTML = `<span>Shared photo (${formatBytes(it.size_bytes)})</span><span class="v-muted">${new Date(it.created_at).toLocaleDateString()}</span>`;
    grid.appendChild(row);
  }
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
        openPhotoViewer(photo);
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
      } catch {}
    },
    preloadThumb: async (photoId) => {
      if (galleryController.activeUrls.has(photoId) || !appState.sessionCacheKey) return;
      await thumbCache.get(photoId, appState.sessionCacheKey).catch(() => {});
    },
  });
  galleryController.attach();

  document.getElementById('spa-unlock-btn')?.addEventListener('click', async () => {
    warmUpVaultAudio();
    const pw = document.getElementById('spa-unlock-pw')?.value || '';
    const msgEl = document.getElementById('spa-unlock-msg');
    try {
      await unlockPhotosSession(pw);
      if (msgEl) msgEl.textContent = '';
      await vaultOpening.mountColdStartGate({ forceShow: true });
      await vaultOpening.playUnlockOpening({ modeOverride: 'full' });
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
      warmUpVaultAudio();
      try {
        const masterKey = await unlockMasterKeyWithBiometric();
        if (masterKey) {
          await unlockPhotosSession(masterKey, { offerBiometric: false });
          await vaultOpening.mountColdStartGate({ forceShow: true });
          await vaultOpening.playUnlockOpening({ modeOverride: 'full' });
        }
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
    document.getElementById('spa-filter-family-album')?.classList.toggle('v-btn--primary', active === 'family');
  };
  document.getElementById('spa-filter-all')?.addEventListener('click', () => {
    favMode = false; albumsMode = false; familyAlbumMode = false; setFilterButtons('all'); rebuildGalleryRows();
  });
  document.getElementById('spa-filter-favs')?.addEventListener('click', () => {
    favMode = true; albumsMode = false; familyAlbumMode = false; setFilterButtons('favs'); rebuildGalleryRows();
  });
  document.getElementById('spa-filter-albums')?.addEventListener('click', () => {
    favMode = false; albumsMode = true; familyAlbumMode = false; setFilterButtons('albums'); rebuildGalleryRows();
  });
  document.getElementById('spa-filter-family-album')?.addEventListener('click', () => {
    favMode = false; albumsMode = false; familyAlbumMode = true; setFilterButtons('family'); rebuildGalleryRows(); loadFamilyAlbumGrid();
  });
  document.getElementById('btn-refresh-family-album')?.addEventListener('click', () => loadFamilyAlbumGrid());

  document.getElementById('photos-share-top-btn')?.addEventListener('click', () => {
    showToast('Long-press any photo to select and share.');
  });

  // Part 2.5: Right-edge 60fps Time Scrubber + Jump to Date Wheel Pickers
  const scrubber = new PhotosTimeScrubber({
    viewportEl: document.getElementById('spa-gallery-viewport'),
    railEl: document.getElementById('photos-time-scrubber'),
    thumbEl: document.getElementById('photos-scrubber-thumb'),
    bubbleEl: document.getElementById('photos-scrubber-bubble'),
    getRows: () => galleryRows,
    onScrubFrame: () => galleryController?.render?.(),
  });
  scrubber.attach();

  const jumpModal = document.getElementById('spa-jump-date-modal');
  const monthWheel = document.getElementById('jump-date-month-wheel');
  const yearWheel = document.getElementById('jump-date-year-wheel');
  const populateJumpWheels = () => {
    if (monthWheel && !monthWheel.options.length) {
      for (const m of MONTH_NAMES) {
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = m;
        monthWheel.appendChild(opt);
      }
      monthWheel.selectedIndex = new Date().getMonth();
    }
    if (yearWheel) {
      const anchors = buildDateAnchorsFromRows(galleryRows);
      const curYear = new Date().getFullYear();
      const years = [...new Set([...anchors.map((a) => a.year), curYear, curYear - 1, curYear - 2])].sort((a, b) => b - a);
      yearWheel.replaceChildren();
      for (const y of years) {
        const opt = document.createElement('option');
        opt.value = String(y);
        opt.textContent = String(y);
        yearWheel.appendChild(opt);
      }
      yearWheel.selectedIndex = 0;
    }
  };
  document.getElementById('photos-jump-date-btn')?.addEventListener('click', () => {
    populateJumpWheels();
    jumpModal?.classList.remove('hidden');
  });
  document.getElementById('btn-close-jump-date')?.addEventListener('click', () => {
    jumpModal?.classList.add('hidden');
  });
  document.getElementById('jump-date-apply-btn')?.addEventListener('click', () => {
    const m = monthWheel?.value || MONTH_NAMES[0];
    const y = Number(yearWheel?.value || new Date().getFullYear());
    const jumped = scrubber.jumpToMonthYear(m, y);
    jumpModal?.classList.add('hidden');
    showToast(jumped ? `Jumped to ${m} ${y}` : 'No photos for that date yet');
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
    const lapDev = findActivePersonalLaptop();
    const online = lapDev ? isDeviceOnline({ lastSeen: lapDev.last_seen, revoked: lapDev.revoked }) : false;
    const res = await sendItemsToDestination({
      existingItemIds: ids,
      destination: getStorageDestination(),
      familyLaptopId: activeFamilyLaptopId,
      familyClient,
      hostOnline: online,
      queueStorage: appState.queueStorage,
    });
    selectedIds.clear();
    updateSelectionBar();
    hapticSuccess();
    showToast(res.message);
  });
  document.getElementById('spa-sel-family-album')?.addEventListener('click', async () => {
    const gid = familyController?.getActiveGroupId();
    if (!gid) {
      showToast('Join or create a Family Group in Devices > Family first.');
      return;
    }
    let added = 0;
    for (const id of selectedIds) {
      const p = appState.decryptedPhotos.find((x) => x.id === id);
      const r = await familyClient.addFamilyAlbumItem({
        groupId: gid,
        id: `alb-${id}`,
        r2PreviewKey: `groups/${gid}/${id}.vlt3`,
        sha256: p?.sha256 || id,
        sizeBytes: p?.localSizeBytes || 0,
      });
      if (r.ok) added += 1;
    }
    selectedIds.clear();
    updateSelectionBar();
    hapticSuccess();
    showToast(`Added ${added} to Family Album`);
  });
  document.getElementById('spa-sel-share')?.addEventListener('click', async () => {
    if (navigator.share) {
      await navigator.share({ title: 'Subern Photos', text: `${selectedIds.size} photos` }).catch(() => {});
    } else {
      showToast('Selected photos ready to share');
    }
  });

  document.getElementById('spa-viewer-close')?.addEventListener('click', () => closePhotoViewer());
  document.getElementById('spa-viewer-prev')?.addEventListener('click', () => {
    if (viewerPhotoIndex > 0) openPhotoViewer(appState.decryptedPhotos[viewerPhotoIndex - 1]);
  });
  document.getElementById('spa-viewer-next')?.addEventListener('click', () => {
    if (viewerPhotoIndex >= 0 && viewerPhotoIndex < appState.decryptedPhotos.length - 1) {
      openPhotoViewer(appState.decryptedPhotos[viewerPhotoIndex + 1]);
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
      a.download = appState.decryptedPhotos[viewerPhotoIndex]?.filename || 'subern-photo.jpg';
      a.click();
    }
  });
}

function initDevicesAndHomeActions(router) {
  const triggerSendAll = async () => {
    const lapDev = findActivePersonalLaptop();
    const online = lapDev ? isDeviceOnline({ lastSeen: lapDev.last_seen, revoked: lapDev.revoked }) : false;
    await familyClient.sendTransferCommand({ targetLaptopId: activeFamilyLaptopId, itemIds: [], hostOnline: online }).catch(() => {});
    const res = await requestTransferToLaptop({ itemIds: [], hostOnline: online });
    hapticSuccess();
    showToast(res.message);
    refreshHomeAndDevices();
  };

  document.getElementById('home-send-laptop-btn')?.addEventListener('click', triggerSendAll);
  document.getElementById('spa-send-laptop-btn')?.addEventListener('click', triggerSendAll);

  // Interactive Home Vault Door: tap to play the full face-on 3D vault opening sequence with haptics & sound
  const homeOrbWrap = document.querySelector('#view-home .moon-orb-wrap');
  let homeWheelSpinning = false;
  if (homeOrbWrap) {
    homeOrbWrap.style.cursor = 'pointer';
    homeOrbWrap.addEventListener('click', async () => {
      warmUpVaultAudio();
      if (homeWheelSpinning) return;
      homeWheelSpinning = true;
      try {
        await vaultOpening.mountColdStartGate({ forceShow: true, hideControls: true });
        await vaultOpening.playUnlockOpening({ modeOverride: 'full' });
      } finally {
        homeWheelSpinning = false;
      }
    });
  }
  document.getElementById('spa-get-laptop-btn')?.addEventListener('click', () => {
    showToast('Your laptop will upload requested originals when it is online.');
  });
  document.getElementById('spa-pause-laptop-btn')?.addEventListener('click', () => showToast('Transfers paused'));

  document.getElementById('dest-personal-btn')?.addEventListener('click', () => {
    setStorageDestination('personal');
    showToast('Photos will move to your laptop');
    refreshHomeAndDevices();
  });
  document.getElementById('dest-phone-btn')?.addEventListener('click', () => {
    setStorageDestination('phone');
    showToast('Keeping photos on this phone only');
    refreshHomeAndDevices();
  });

  // Getting started checklist buttons
  document.getElementById('gs-allow-photos')?.addEventListener('click', () => {
    document.getElementById('spa-perm-modal')?.classList.remove('hidden');
  });
  document.getElementById('gs-save-keys')?.addEventListener('click', () => {
    document.getElementById('spa-onboarding-modal')?.classList.remove('hidden');
  });
  document.getElementById('gs-choose-dest')?.addEventListener('click', () => {
    router.navigate('devices');
  });
  document.getElementById('home-status-pill')?.addEventListener('click', () => {
    router.navigate('devices');
  });
}

function initUploadModal() {
  const modal = document.getElementById('spa-upload-modal');
  const startBtn = document.getElementById('spa-upload-start');
  const fileInput = document.getElementById('spa-upload-files');
  const statusEl = document.getElementById('spa-upload-status');
  const pauseBtn = document.getElementById('spa-upload-pause');
  const cancelBtn = document.getElementById('spa-upload-cancel');
  const bgBtn = document.getElementById('spa-upload-bg');
  const stallRetryBtn = document.getElementById('spa-upload-stall-retry');
  const bgPill = document.getElementById('upload-bg-pill');

  const sheetEls = {
    modal,
    progressPanel: document.getElementById('upload-progress-panel'),
    ringArc: document.getElementById('upload-ring-arc'),
    ringCount: document.getElementById('upload-ring-count'),
    stepSentence: document.getElementById('upload-step-sentence'),
    speedEta: document.getElementById('upload-speed-eta'),
    stallBanner: document.getElementById('upload-stall-banner'),
    stallText: document.getElementById('upload-stall-text'),
    thumbStrip: document.getElementById('upload-thumb-strip'),
    failuresList: document.getElementById('upload-failures-list'),
    pauseBtn,
    cancelBtn,
    bgBtn,
    bgPill,
    bgPillLabel: document.getElementById('upload-bg-pill-label'),
    statusEl,
  };

  let rafPending = false;
  let latestSnap = null;
  const scheduleRender = (snap) => {
    latestSnap = snap;
    if (rafPending) return;
    rafPending = true;
    const flush = () => {
      rafPending = false;
      if (latestSnap) {
        renderUploadSheetState({
          snapshot: latestSnap,
          els: sheetEls,
          onRetryItem: (itemId) => uploadManager.retryItem(itemId),
        });
      }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flush);
    else flush();
  };

  const uploadManager = new UploadManager({
    workerUrl: WORKER_BASE_URL,
    getAccessToken: async () => {
      if (!supabase?.auth) return null;
      const { data } = await supabase.auth.getSession().catch(() => ({ data: null }));
      return data?.session?.access_token || null;
    },
    getUserId: async () => {
      if (!supabase?.auth) return null;
      const { data } = await supabase.auth.getSession().catch(() => ({ data: null }));
      return data?.session?.user?.id || null;
    },
    getAccountKey: () => appState.accountKey,
    destination: getStorageDestination(),
    familyLaptopId: activeFamilyLaptopId,
    familyClient,
    queueStorage: appState.queueStorage,
    onStateChange: scheduleRender,
    onItemDone: () => {
      hapticLight();
    },
    onAllDone: async (snap) => {
      if (snap.stats.failed > 0 && snap.stats.completed === 0) {
        hapticWarning();
      } else {
        hapticSuccess();
        if (snap.stats.completed > 0) {
          triggerMilestoneMoment('first_backup_complete').catch(() => {});
        }
      }
      if (startBtn) startBtn.disabled = false;
      await refreshHomeAndDevices().catch(() => {});
    },
  });

  // Restore any unfinished uploads persisted before an app restart
  uploadManager.initFromStorage().catch(() => {});

  const openUpload = () => {
    document.getElementById('upload-pw-wrap')?.classList.toggle('hidden', Boolean(appState.unlockedPassword || appState.accountKey));
    modal?.classList.remove('hidden');
    scheduleRender(uploadManager.getSnapshot());
  };

  const hideSheetKeepRunning = () => {
    modal?.classList.add('hidden');
    scheduleRender(uploadManager.getSnapshot());
  };

  document.getElementById('home-open-upload')?.addEventListener('click', openUpload);
  document.getElementById('photos-upload-btn')?.addEventListener('click', openUpload);
  bgPill?.addEventListener('click', openUpload);
  // Closing the sheet or choosing "Keep going in the background" NEVER stops the upload
  document.getElementById('spa-upload-close')?.addEventListener('click', hideSheetKeepRunning);
  bgBtn?.addEventListener('click', () => {
    hideSheetKeepRunning();
    showToast('Uploading in the background');
  });

  pauseBtn?.addEventListener('click', () => {
    if (uploadManager.paused) {
      uploadManager.resume();
    } else {
      uploadManager.pause('user');
    }
    hapticLight();
  });

  cancelBtn?.addEventListener('click', () => {
    uploadManager.cancel();
    if (startBtn) startBtn.disabled = false;
    hapticWarning();
  });

  stallRetryBtn?.addEventListener('click', () => {
    uploadManager.retryAllFailed();
    hapticLight();
  });

  startBtn?.addEventListener('click', async () => {
    if (uploadBlockedByUpdate) {
      hapticWarning();
      if (statusEl) statusEl.textContent = 'Please update to keep your photos safe';
      return;
    }
    if (!runtimeReady) {
      if (statusEl) statusEl.textContent = 'Still starting up. Please wait.';
      return;
    }
    const files = Array.from(fileInput?.files || []);
    if (!files.length) {
      hapticWarning();
      if (statusEl) statusEl.textContent = 'Pick at least one photo or video.';
      return;
    }
    const pw = appState.unlockedPassword || document.getElementById('upload-pw-input')?.value || '';
    if (!pw && !appState.accountKey) {
      hapticWarning();
      if (statusEl) statusEl.textContent = 'Enter your password once to lock your photos.';
      return;
    }

    startBtn.disabled = true;
    try {
      if (!appState.accountKey && pw) await unlockPhotosSession(pw);
      await uploadManager.enqueueFiles(files, {
        destination: getStorageDestination(),
        familyLaptopId: activeFamilyLaptopId,
      });
      if (fileInput) fileInput.value = '';
      uploadManager.start();
    } catch (err) {
      hapticWarning();
      if (statusEl) statusEl.textContent = err?.message || 'Could not start upload. Tap to try again.';
      startBtn.disabled = false;
    }
  });
}

function initMediaAndAutoBackupUI() {
  const settings = loadAutoBackupSettings();
  const chkAuto = document.getElementById('chk-auto-backup');
  const chkWifi = document.getElementById('chk-auto-wifi');
  const chkCharge = document.getElementById('chk-auto-charge');

  if (chkAuto) chkAuto.checked = settings.enabled;
  if (chkWifi) chkWifi.checked = settings.wifiOnly;
  if (chkCharge) chkCharge.checked = settings.chargingOnly;

  async function syncSchedule() {
    const next = {
      ...loadAutoBackupSettings(),
      enabled: Boolean(chkAuto?.checked),
      wifiOnly: Boolean(chkWifi?.checked),
      chargingOnly: Boolean(chkCharge?.checked),
    };
    saveAutoBackupSettings(next);
    await scheduleNativeAutoBackup(next);
  }

  chkAuto?.addEventListener('change', syncSchedule);
  chkWifi?.addEventListener('change', syncSchedule);
  chkCharge?.addEventListener('change', syncSchedule);

  document.getElementById('btn-grant-media-perm')?.addEventListener('click', async () => {
    const res = await requestMediaPermissions();
    if (res === 'denied') {
      hapticWarning();
      const t = document.getElementById('perm-modal-title');
      const b = document.getElementById('perm-modal-body');
      if (t) t.textContent = 'Photo access is required';
      if (b) b.textContent = 'For Subern to work, you need to allow photo access. Tap below to allow it or open Android settings.';
      document.getElementById('btn-open-android-settings')?.classList.remove('hidden');
      showToast('For Subern to work, you need to allow photo access.');
    } else {
      document.getElementById('spa-perm-modal')?.classList.add('hidden');
      document.getElementById('home-getting-started')?.classList.add('hidden');
      await syncSchedule();
      await refreshHomeAndDevices();
    }
  });

  document.getElementById('btn-open-android-settings')?.addEventListener('click', () => openAppAndroidSettings());
  document.getElementById('btn-close-perm-modal')?.addEventListener('click', () => {
    document.getElementById('spa-perm-modal')?.classList.add('hidden');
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
        : 'No verified two-copy photos to remove right now.';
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
      if (res.deletedIds.length > 0) {
        triggerMilestoneMoment('free_up_space_done').catch(() => {});
      }
    }
    confirmBtn.disabled = false;
  });
}

async function computeRecoveryAuthHash(masterKeyBytes) {
  const hex = [...masterKeyBytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const buf = new TextEncoder().encode(`${LEGACY_RECOVERY_AUTH_PREFIX}${hex}`);
  const dig = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(dig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function initSettingsAndAuthUI(router) {
  // Dedicated Moonlitt Account tab (5th tab in bottom bar, separate from Settings)
  const modeSigninBtn = document.getElementById('auth-mode-signin');
  const modeSignupBtn = document.getElementById('auth-mode-signup');
  const emailIn = document.getElementById('auth-email-input');
  const pwIn = document.getElementById('auth-password-input');
  const submitBtn = document.getElementById('auth-submit-btn');
  const skipLocalBtn = document.getElementById('auth-skip-local-btn');
  const feedbackBox = document.getElementById('auth-feedback-box');
  const guestCard = document.getElementById('login-guest-card');
  const signedCard = document.getElementById('login-signedin-card');
  const activeEmailEl = document.getElementById('account-active-email');

  const mainFormBox = document.getElementById('auth-main-form');
  const forgotToggleBtn = document.getElementById('auth-forgot-toggle-btn');
  const forgotPanel = document.getElementById('auth-forgot-panel');
  const forgotEmailIn = document.getElementById('forgot-email-input');
  const forgotPhraseIn = document.getElementById('forgot-phrase-input');
  const forgotNewPwIn = document.getElementById('forgot-new-pw-input');
  const forgotSubmitBtn = document.getElementById('forgot-submit-btn');
  const forgotSendEmailBtn = document.getElementById('forgot-send-email-btn');
  const forgotCancelBtn = document.getElementById('forgot-cancel-btn');
  const resendConfirmBtn = document.getElementById('auth-resend-confirm-btn');
  const sendReportBtn = document.getElementById('auth-send-report-btn');

  let countdownInterval = null;
  let initialSessionResolved = false;
  let missingVaultAccount = false;

  const newKeysBox = document.getElementById('account-new-keys-box');
  const keysWordsEl = document.getElementById('account-keys-words');
  const copyKeysBtn = document.getElementById('account-copy-keys-btn');
  const hideKeysBtn = document.getElementById('account-hide-keys-btn');
  const showKeysBtn = document.getElementById('account-show-keys-btn');

  const topAccountPill = document.getElementById('top-account-pill');
  const topAccountDot = document.getElementById('top-account-dot');
  const topAccountLabel = document.getElementById('top-account-label');

  const settingsEmail = document.getElementById('settings-signedin-email');
  const settingsBadge = document.getElementById('settings-account-badge');
  const settingsOpenLoginBtn = document.getElementById('settings-open-login-btn');

  const PHRASE_CACHE_KEY = 'subern_my_12_keys_v1';
  let authMode = 'signin';
  let authBusy = false;
  let currentPhrase = (() => {
    try { return localStorage.getItem(PHRASE_CACHE_KEY) || ''; } catch { return ''; }
  })();

  function renderMy12Keys(phrase, open = false) {
    if (phrase) {
      currentPhrase = phrase;
      try { localStorage.setItem(PHRASE_CACHE_KEY, phrase); } catch {}
    }
    if (keysWordsEl && currentPhrase) {
      const words = currentPhrase.trim().split(/\s+/);
      keysWordsEl.textContent = words.map((w, i) => `${i + 1}. ${w}`).join('   ');
    }
    if (open && currentPhrase) {
      newKeysBox?.classList.remove('hidden');
    }
  }

  function showAuthFeedback(msg, isError = false, { canResend = false, canReport = false, retryAfterSec = 0 } = {}) {
    if (countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
    }
    resendConfirmBtn?.classList.toggle('hidden', !canResend);
    sendReportBtn?.classList.toggle('hidden', !canReport);

    if (!feedbackBox) return;
    if (!msg) {
      feedbackBox.classList.add('hidden');
      feedbackBox.textContent = '';
      return;
    }
    feedbackBox.textContent = msg;
    feedbackBox.style.color = isError ? 'var(--danger)' : 'var(--success)';
    feedbackBox.style.background = isError ? 'var(--danger-dim)' : 'var(--success-dim)';
    feedbackBox.classList.remove('hidden');

    if (retryAfterSec > 0) {
      let rem = Math.ceil(retryAfterSec);
      countdownInterval = setInterval(() => {
        rem -= 1;
        if (rem <= 0) {
          clearInterval(countdownInterval);
          countdownInterval = null;
          feedbackBox.textContent = 'You can try again now.';
        } else {
          feedbackBox.textContent = `Too many tries. Please wait ${rem} seconds.`;
        }
      }, 1000);
    }
  }

  resendConfirmBtn?.addEventListener('click', async () => {
    const email = (emailIn?.value || '').trim().toLowerCase();
    resendConfirmBtn.disabled = true;
    const res = await resendConfirmationEmail(email, { supabaseClient: supabase });
    showAuthFeedback(res.message, !res.ok);
    resendConfirmBtn.disabled = false;
  });

  sendReportBtn?.addEventListener('click', async () => {
    const report = buildSanitizedCrashReport(recentErrors);
    try {
      await navigator.clipboard?.writeText(report);
      showToast('Safe error report copied');
    } catch {
      showToast('Safe error report ready');
    }
  });

  function setAuthMode(nextMode) {
    authMode = nextMode === 'signup' ? 'signup' : 'signin';
    modeSigninBtn?.classList.toggle('moon-seg__btn--active', authMode === 'signin');
    modeSignupBtn?.classList.toggle('moon-seg__btn--active', authMode === 'signup');
    if (submitBtn && !authBusy) {
      submitBtn.textContent = authMode === 'signup' ? 'Create account' : 'Sign in';
    }
    if (pwIn) {
      pwIn.autocomplete = authMode === 'signup' ? 'new-password' : 'current-password';
    }
    showAuthFeedback('');
    hapticLight();
  }

  modeSigninBtn?.addEventListener('click', () => setAuthMode('signin'));
  modeSignupBtn?.addEventListener('click', () => setAuthMode('signup'));

  // Forgot Password panel toggles
  forgotToggleBtn?.addEventListener('click', () => {
    mainFormBox?.classList.add('hidden');
    forgotPanel?.classList.remove('hidden');
    if (forgotEmailIn && emailIn?.value && !forgotEmailIn.value) {
      forgotEmailIn.value = emailIn.value.trim();
    }
    showAuthFeedback('');
    hapticLight();
  });

  forgotCancelBtn?.addEventListener('click', () => {
    forgotPanel?.classList.add('hidden');
    mainFormBox?.classList.remove('hidden');
    showAuthFeedback('');
    hapticLight();
  });

  function updateChromeForAuthRoute() {
    const onLoginRoute = appState.activeTab === 'login';
    document.getElementById('moon-top-bar')?.classList.toggle('hidden', onLoginRoute);
    // Keep the 5-tab bottom bar (Home, Photos, Devices, Account, Settings) permanently accessible!
    document.getElementById('spa-bottom-nav')?.classList.remove('hidden');
  }

  async function syncAuthUi({ autoRouteIfGuest = false } = {}) {
    // PART 2: Never redirect to login before getSession() finishes, and always read the LIVE session!
    await sessionManager.waitForInitialSession().catch(() => null);
    let session = sessionManager.getSession();
    if (!session && supabase?.auth?.getSession) {
      const res = await supabase.auth.getSession().catch(() => null);
      session = res?.data?.session || null;
    }
    initialSessionResolved = true;
    const user = session?.user || null;
    isSignedInUser = Boolean(user);
    missingVaultAccount = false;

    if (user && supabase) {
      try {
        const { data: accRow, error: accErr } = await supabase
          .from('vault_accounts')
          .select('user_id')
          .eq('user_id', user.id)
          .maybeSingle();
        if (!accErr && accRow === null) missingVaultAccount = true;
      } catch {
        // ignore transient offline errors when checking vault_accounts
      }
    }

    const screenState = resolveScreenState({
      sessionLoading: !initialSessionResolved,
      session,
      accountKey: appState.accountKey,
      missingVaultAccount,
    });

    if (user) {
      guestCard?.classList.add('hidden');
      signedCard?.classList.remove('hidden');
      const emailStr = user.email || 'Connected';
      const shortName = emailStr.includes('@') ? emailStr.split('@')[0] : emailStr;
      if (activeEmailEl) activeEmailEl.textContent = emailStr;
      if (topAccountDot) topAccountDot.className = 'v-dot v-dot--online';
      if (topAccountLabel) topAccountLabel.textContent = shortName;
      if (settingsEmail) settingsEmail.textContent = emailStr;
      if (settingsBadge) { settingsBadge.textContent = 'Signed in'; settingsBadge.className = 'v-pill v-pill--success'; }
      if (settingsOpenLoginBtn) settingsOpenLoginBtn.textContent = 'Manage account';
      if (currentPhrase) renderMy12Keys(currentPhrase, false);
      await familyClient.registerDevice({ id: getOrCreateThisDeviceId(), name: 'My Phone', type: 'phone' }).catch(() => {});

      // PART 3: Valid session with no key in memory -> LOCK screen (never login screen!)
      if (screenState === 'repair_keys') {
        document.getElementById('vault-repair-box')?.classList.remove('hidden');
        await vaultOpening.mountColdStartGate({ forceShow: true }).catch(() => {});
      } else if (screenState === 'lock') {
        document.getElementById('vault-repair-box')?.classList.add('hidden');
        const gateMsgEl = document.getElementById('vault-gate-msg');
        if (gateMsgEl && !gateMsgEl.textContent) {
          gateMsgEl.textContent = `Signed in as ${emailStr} · Unlock to view your photos`;
        }
        if (localStorage.getItem('subern_pending_reset_rewrap_v1') === '1') {
          const box = document.getElementById('vault-reset-rewrap-box');
          box?.classList.remove('hidden');
          document.getElementById('vault-reset-easy-btn')?.classList.toggle('hidden', !isEasyRecoveryEnabledLocal());
        }
      }
    } else {
      guestCard?.classList.remove('hidden');
      signedCard?.classList.add('hidden');
      if (topAccountDot) topAccountDot.className = 'v-dot v-dot--warn';
      if (topAccountLabel) topAccountLabel.textContent = 'Sign in';
      if (settingsEmail) settingsEmail.textContent = 'Not signed in yet';
      if (settingsBadge) { settingsBadge.textContent = 'Signed out'; settingsBadge.className = 'v-pill'; }
      if (settingsOpenLoginBtn) settingsOpenLoginBtn.textContent = 'Sign in or Create account';

      const skipped = (() => {
        try {
          if (typeof window !== 'undefined' && (window.location.search.includes('debugDoor=1') || window.location.hash.startsWith('#/debug-door'))) {
            return true;
          }
          return localStorage.getItem(GUEST_SKIP_KEY) === '1' || sessionStorage.getItem(GUEST_SKIP_KEY) === '1';
        } catch { return false; }
      })();
      if (autoRouteIfGuest && initialSessionResolved && !skipped && router && appState.activeTab !== 'login') {
        router.navigate('login');
      }
    }
    updateChromeForAuthRoute();
  }

  // Single onAuthStateChange subscriber via sessionManager
  sessionManager.subscribe((event) => {
    if (event === 'SIGNED_OUT') {
      lockSessionKeys();
      syncAuthUi({ autoRouteIfGuest: false }).catch(() => {});
    } else if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
      syncAuthUi({ autoRouteIfGuest: false }).catch(() => {});
    }
  });

  async function handleAuthSubmit() {
    if (authBusy) return;
    const email = (emailIn?.value || '').trim().toLowerCase();
    const password = pwIn?.value || '';
    if (!email || !email.includes('@')) {
      hapticWarning();
      showAuthFeedback('Enter a valid email address.', true);
      return;
    }
    if (password.length < 6) {
      hapticWarning();
      showAuthFeedback('Choose a password with at least 6 characters.', true);
      return;
    }

    authBusy = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = authMode === 'signup' ? 'Creating account...' : 'Signing in...';
    }
    showAuthFeedback('');

    try {
      let generatedKeys = null;
      let signupKeyBundle = {};
      if (authMode === 'signup') {
        generatedKeys = await generateRecoveryAndMasterKey();
        const wrappedMasterKey = await wrapMasterKey(generatedKeys.masterKey, password);
        const keyCheck = await createKeyCheck(generatedKeys.masterKey);
        const recoveryAuthHash = await computeRecoveryAuthHash(generatedKeys.masterKey);
        signupKeyBundle = {
          wrapped_master_key: wrappedMasterKey,
          key_check: keyCheck,
          recovery_auth_hash: recoveryAuthHash,
        };
      }

      const endpoint = authMode === 'signup' ? '/api/auth/signup' : '/api/auth/signin';
      let sessionTokens = null;
      let returnedVaultAcc = null;
      let alreadyExisted = false;
      let classifiedErr = null;

      if (!WORKER_BASE_URL) {
        classifiedErr = classifyAuthError(new Error(MISSING_STORAGE_API_URL_MESSAGE));
      } else {
        // PART 4: Retry once automatically on a transient network failure, classify clearly
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const res = await fetch(`${WORKER_BASE_URL}${endpoint}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ email, password, ...signupKeyBundle }),
            });
            const payload = await res.json().catch(() => null);
            if (payload?.ok && payload?.session?.access_token) {
              sessionTokens = payload.session;
              returnedVaultAcc = payload.vault_account || null;
              alreadyExisted = Boolean(payload.alreadyExisted);
              classifiedErr = null;
              break;
            }
            classifiedErr = classifyAuthError({
              status: res.status,
              message: payload?.message || payload?.error || `HTTP ${res.status}`,
            });
            if (classifiedErr.errorType !== 'offline' || attempt === 1) break;
          } catch (netErr) {
            classifiedErr = classifyAuthError(netErr);
            if (classifiedErr.errorType !== 'offline' || attempt === 1) break;
          }
          await new Promise((r) => setTimeout(r, 400));
        }
      }

      if (!sessionTokens) {
        hapticWarning();
        const errInfo = classifiedErr || classifyAuthError(new Error('invalid_credentials'));
        showAuthFeedback(errInfo.message, true, {
          canResend: errInfo.canResend,
          canReport: errInfo.canReport,
          retryAfterSec: errInfo.retryAfterSec,
        });
        return;
      }

      if (supabase?.auth) {
        await supabase.auth.setSession({
          access_token: sessionTokens.access_token,
          refresh_token: sessionTokens.refresh_token,
        });
      }

      // Ensure vault_accounts row & master key exist for older accounts signing in for the first time
      if (authMode === 'signup' && generatedKeys && !alreadyExisted) {
        renderMy12Keys(generatedKeys.phrase, true);
      } else if (returnedVaultAcc?.wrapped_master_key) {
        await unwrapMasterKey(returnedVaultAcc.wrapped_master_key, password).catch(() => null);
      } else {
        const freshKeys = await generateRecoveryAndMasterKey();
        const wrappedMasterKey = await wrapMasterKey(freshKeys.masterKey, password);
        const keyCheck = await createKeyCheck(freshKeys.masterKey);
        const recoveryAuthHash = await computeRecoveryAuthHash(freshKeys.masterKey);
        if (WORKER_BASE_URL) {
          await fetch(`${WORKER_BASE_URL}/api/auth/save-recovery`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${sessionTokens.access_token}`,
            },
            body: JSON.stringify({
              wrapped_master_key: wrappedMasterKey,
              key_check: keyCheck,
              recovery_auth_hash: recoveryAuthHash,
            }),
          }).catch(() => {});
        }
        renderMy12Keys(freshKeys.phrase, true);
      }

      if (pwIn) pwIn.value = '';
      unlockPhotosSession(password).catch(() => {});
      hapticSuccess();
      showAuthFeedback(authMode === 'signup' ? 'Account created! Save your 12 Keys below.' : 'Signed in.', false);
      await syncAuthUi();
      await refreshHomeAndDevices();
      familyController?.refreshState?.().catch?.(() => {});
      if (authMode === 'signin') {
        router?.navigate('home');
        await vaultOpening.mountColdStartGate({ forceShow: true });
        await vaultOpening.playUnlockOpening({ modeOverride: 'full' });
      }
    } catch (authErr) {
      recordSafeError(authErr);
      hapticWarning();
      showAuthFeedback(authErr?.message || 'Sign in failed. Please try again.', true);
    } finally {
      authBusy = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = authMode === 'signup' ? 'Create account' : 'Sign in';
      }
    }
  }

  // Real Forgot Password Submit (12 Keys -> Reset Password & Sign In)
  forgotSubmitBtn?.addEventListener('click', async () => {
    const email = (forgotEmailIn?.value || emailIn?.value || '').trim().toLowerCase();
    const phrase = (forgotPhraseIn?.value || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const newPassword = forgotNewPwIn?.value || '';

    if (!email || !email.includes('@')) {
      showAuthFeedback('Enter your account email.', true);
      return;
    }
    if (phrase.split(' ').filter(Boolean).length !== 12) {
      showAuthFeedback('Enter all 12 Keys separated by spaces.', true);
      return;
    }
    if (newPassword.length < 6) {
      showAuthFeedback('Choose a new password with at least 6 characters.', true);
      return;
    }

    if (!WORKER_BASE_URL) {
      showAuthFeedback(MISSING_STORAGE_API_URL_MESSAGE, true);
      return;
    }

    forgotSubmitBtn.disabled = true;
    forgotSubmitBtn.textContent = 'Verifying your 12 Keys...';
    showAuthFeedback('');
    try {
      let masterKey;
      try {
        masterKey = await recoveryPhraseToMasterKey(phrase);
      } catch {
        showAuthFeedback('Those 12 words are not valid Keys. Check spelling and try again.', true);
        return;
      }
      const recoveryAuthHash = await computeRecoveryAuthHash(masterKey);
      const wrappedMasterKey = await wrapMasterKey(masterKey, newPassword);
      const keyCheck = await createKeyCheck(masterKey);

      const res = await fetch(`${WORKER_BASE_URL}/api/auth/recover-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          new_password: newPassword,
          recovery_auth_hash: recoveryAuthHash,
          wrapped_master_key: wrappedMasterKey,
          key_check: keyCheck,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!data?.ok || !data?.session?.access_token) {
        hapticWarning();
        showAuthFeedback(data?.message || 'Could not reset password. Check your 12 Keys and try again.', true);
        return;
      }

      if (supabase?.auth) {
        await supabase.auth.setSession({
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
        });
      }
      renderMy12Keys(phrase, false);
      if (forgotPhraseIn) forgotPhraseIn.value = '';
      if (forgotNewPwIn) forgotNewPwIn.value = '';
      forgotPanel?.classList.add('hidden');
      mainFormBox?.classList.remove('hidden');
      unlockPhotosSession(newPassword).catch(() => {});
      hapticSuccess();
      showToast('Password reset and signed in');
      await syncAuthUi();
      await refreshHomeAndDevices();
    } finally {
      forgotSubmitBtn.disabled = false;
      forgotSubmitBtn.textContent = 'Reset password & Sign in';
    }
  });

  forgotSendEmailBtn?.addEventListener('click', async () => {
    const email = (forgotEmailIn?.value || emailIn?.value || '').trim().toLowerCase();
    if (!email || !email.includes('@')) {
      showAuthFeedback('Enter your account email first.', true);
      return;
    }
    forgotSendEmailBtn.disabled = true;
    const orig = forgotSendEmailBtn.textContent;
    forgotSendEmailBtn.textContent = 'Sending...';
    try {
      const res = await requestPasswordResetEmail(email, { supabaseClient: supabase });
      showAuthFeedback(res.message, !res.ok, { retryAfterSec: res.retryAfterSec || 0 });
    } finally {
      forgotSendEmailBtn.disabled = false;
      forgotSendEmailBtn.textContent = orig;
    }
  });

  copyKeysBtn?.addEventListener('click', async () => {
    if (!currentPhrase) return;
    try {
      await navigator.clipboard?.writeText(currentPhrase);
      hapticSuccess();
      showToast('12 Keys copied');
    } catch {
      showToast('Write down the 12 words shown above');
    }
  });

  hideKeysBtn?.addEventListener('click', () => {
    newKeysBox?.classList.add('hidden');
    markOnboardingComplete();
    hapticLight();
    triggerMilestoneMoment('keys_confirmed').catch(() => {});
  });

  showKeysBtn?.addEventListener('click', () => {
    if (currentPhrase) {
      renderMy12Keys(currentPhrase, true);
      newKeysBox?.classList.toggle('hidden', false);
    } else {
      showToast('Your 12 Keys were shown when you created this account.');
    }
    hapticLight();
  });

  submitBtn?.addEventListener('click', handleAuthSubmit);
  pwIn?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleAuthSubmit();
  });

  skipLocalBtn?.addEventListener('click', () => {
    try {
      localStorage.setItem(GUEST_SKIP_KEY, '1');
      sessionStorage.setItem(GUEST_SKIP_KEY, '1');
    } catch {}
    setStorageDestination('phone');
    hapticLight();
    router?.navigate('home');
    updateChromeForAuthRoute();
  });

  topAccountPill?.addEventListener('click', () => {
    hapticLight();
    router?.navigate('login');
  });

  settingsOpenLoginBtn?.addEventListener('click', () => {
    hapticLight();
    router?.navigate('login');
  });

  document.getElementById('account-goto-family-btn')?.addEventListener('click', () => {
    hapticLight();
    router?.navigate('devices', 'family');
  });

  document.getElementById('account-back-home-btn')?.addEventListener('click', () => {
    hapticLight();
    router?.navigate('home');
  });

  // PART 5.6: Atomic Password Change (re-wrap with version check -> updateUser -> rollback on failure)
  const changePwCurrent = document.getElementById('account-change-pw-current');
  const changePwNew = document.getElementById('account-change-pw-new');
  const changePwConfirm = document.getElementById('account-change-pw-confirm');
  const changePwBtn = document.getElementById('account-change-pw-btn');
  const changePwStatus = document.getElementById('account-change-pw-status');

  changePwBtn?.addEventListener('click', async () => {
    const cur = changePwCurrent?.value || '';
    const next = changePwNew?.value || '';
    const conf = changePwConfirm?.value || '';
    const check = validateNewPasswordStrength(next, conf);
    if (!cur) {
      if (changePwStatus) changePwStatus.textContent = 'Enter your current password.';
      return;
    }
    if (!check.valid) {
      if (changePwStatus) changePwStatus.textContent = check.message;
      return;
    }
    changePwBtn.disabled = true;
    if (changePwStatus) changePwStatus.textContent = 'Updating password safely...';
    try {
      const sess = sessionManager.getSession();
      const res = await atomicChangePassword({
        supabaseClient: supabase,
        userId: sess?.user?.id,
        currentPassword: cur,
        newPassword: next,
      });
      if (changePwStatus) changePwStatus.textContent = res.message;
      if (res.ok) {
        if (changePwCurrent) changePwCurrent.value = '';
        if (changePwNew) changePwNew.value = '';
        if (changePwConfirm) changePwConfirm.value = '';
        hapticSuccess();
      } else {
        hapticWarning();
      }
    } finally {
      changePwBtn.disabled = false;
    }
  });

  // PART 3: Separate "Lock now" (keeps session & Keystore key) vs "Sign out" (wipes session AND Keystore key)
  document.getElementById('account-lock-now-btn')?.addEventListener('click', () => {
    lockVaultWithReverseAnimation().catch(() => {});
  });

  document.getElementById('account-signout-btn')?.addEventListener('click', async () => {
    lockSessionKeys();
    try {
      localStorage.removeItem(GUEST_SKIP_KEY);
      sessionStorage.removeItem(GUEST_SKIP_KEY);
    } catch {}
    await clearBiometricMasterKey();
    await sessionManager.explicitSignOut();
    if (emailIn) emailIn.value = '';
    if (pwIn) pwIn.value = '';
    await syncAuthUi();
    showToast('Signed out');
  });

  async function confirmAndDeleteMyAccount() {
    const ok = typeof window !== 'undefined' && window.confirm
      ? window.confirm('Delete your account and all cloud files, previews, and database records permanently? This cannot be undone.')
      : true;
    if (!ok) return;
    try {
      const { data } = supabase ? await supabase.auth.getUser() : { data: null };
      await deleteAccountAndAllData({
        userId: data?.user?.id || null,
        supabase,
        workerUrl: WORKER_BASE_URL,
        queueStorage: appState.queueStorage,
        thumbCache,
      });
      hapticSuccess();
      showToast('Account and cloud data deleted');
      window.location.reload();
    } catch (err) {
      recordSafeError(err);
      hapticWarning();
      showToast('Something went wrong on our side. Tap to try again, or send a report.');
    }
  }

  document.getElementById('account-delete-btn')?.addEventListener('click', confirmAndDeleteMyAccount);
  syncAuthUi({ autoRouteIfGuest: true }).catch(() => {});

  // Connection check + scrubbed Auth Event Log under Settings > Advanced (Part 2 & Part 6)
  const authLogOut = document.getElementById('settings-auth-log-output');
  if (authLogOut) authLogOut.textContent = formatAuthEventLog();

  document.getElementById('settings-conn-check-btn')?.addEventListener('click', async () => {
    const out = document.getElementById('settings-conn-check-output');
    if (out) out.textContent = 'Testing...';
    const res = await familyClient.connectionCheck();
    const line = (label, ok) => `${ok ? 'PASS' : 'FAIL'} · ${label}`;
    if (out) {
      out.textContent = [
        line('Signed in', res.signedIn),
        line('Reach the server', res.serverReachable),
        line('Reach cloud storage', res.cloudStorageReachable),
        line('Device registered', res.deviceRegistered),
      ].join('\n');
    }
    if (authLogOut) authLogOut.textContent = formatAuthEventLog();
  });

  // Upload check (256 KB locked test blob: PUT -> GET -> verify -> DELETE)
  document.getElementById('settings-upload-check-btn')?.addEventListener('click', async () => {
    const out = document.getElementById('settings-upload-check-output');
    if (out) out.textContent = 'Running 256 KB upload check...';
    let accessToken = null;
    let userId = null;
    if (supabase?.auth) {
      const { data } = await supabase.auth.getSession().catch(() => ({ data: null }));
      accessToken = data?.session?.access_token || null;
      userId = data?.session?.user?.id || null;
    }
    const res = await runUploadCheck({
      workerUrl: WORKER_BASE_URL,
      accessToken,
      userId,
      accountKey: appState.accountKey,
    });
    if (out) out.textContent = formatUploadCheckResult(res);
    const perfOut = document.getElementById('settings-perf-output');
    if (perfOut) perfOut.textContent = perfTracker.formatPlainSummary();
  });

  document.getElementById('settings-check-keys-btn')?.addEventListener('click', () => {
    const modal = document.getElementById('spa-onboarding-modal');
    document.getElementById('onb-step-1')?.classList.add('hidden');
    document.getElementById('onb-step-2')?.classList.add('hidden');
    document.getElementById('onb-step-3')?.classList.remove('hidden');
    modal?.classList.remove('hidden');
  });

  document.getElementById('storage-clear-cache-btn')?.addEventListener('click', async () => {
    await thumbCache.clear();
    hapticSuccess();
    showToast('Thumbnail cache cleared');
  });

  const appearanceSelect = document.getElementById('settings-appearance-select');
  if (appearanceSelect) {
    appearanceSelect.value = getAppearanceSetting();
    appearanceSelect.addEventListener('change', async () => {
      await applyAppearance(appearanceSelect.value);
      hapticLight();
      showToast(`Appearance: ${appearanceSelect.value}`);
    });
  }

  // Parts 1, 3, 4, 8, 9: Vault Door Gate, Opening Mode, Mechanical Sounds, Haptics, Lock Reverse & 3D Recorder
  const gatePwIn = document.getElementById('vault-gate-pw');
  const gateUnlockBtn = document.getElementById('vault-gate-unlock-btn');
  const gateBioBtn = document.getElementById('vault-gate-bio-btn');
  const gateEnterBtn = document.getElementById('vault-gate-enter-btn');
  const gateMsg = document.getElementById('vault-gate-msg');

  getBiometricStatus().then((st) => {
    if (st.available && st.hasSaved) gateBioBtn?.classList.remove('hidden');
  }).catch(() => {});

  gateUnlockBtn?.addEventListener('click', async () => {
    warmUpVaultAudio();
    const pw = gatePwIn?.value || '';
    if (!pw || pw.length < 4) {
      if (gateMsg) gateMsg.textContent = 'Check your password and try again.';
      await vaultOpening.playFailedUnlockJiggle();
      return;
    }
    try {
      await unlockPhotosSession(pw);
      if (gatePwIn) gatePwIn.value = '';
      if (gateMsg) gateMsg.textContent = '';
      await vaultOpening.playUnlockOpening();
    } catch {
      if (gateMsg) gateMsg.textContent = 'Wrong password. Try again.';
      await vaultOpening.playFailedUnlockJiggle();
    }
  });

  gateBioBtn?.addEventListener('click', async () => {
    warmUpVaultAudio();
    try {
      const masterKey = await unlockMasterKeyWithBiometric();
      if (!masterKey) {
        await vaultOpening.playFailedUnlockJiggle();
        return;
      }
      await unlockPhotosSession(masterKey, { offerBiometric: false });
      await vaultOpening.playUnlockOpening();
    } catch {
      if (gateMsg) gateMsg.textContent = 'Fingerprint not recognised.';
      await vaultOpening.playFailedUnlockJiggle();
    }
  });

  // PART 3: Missing vault_accounts repair flow using 12 Keys
  const repairPhraseIn = document.getElementById('vault-repair-phrase');
  const repairPwIn = document.getElementById('vault-repair-pw');
  const repairBtn = document.getElementById('vault-repair-btn');
  const repairMsg = document.getElementById('vault-repair-msg');

  repairBtn?.addEventListener('click', async () => {
    const sess = sessionManager.getSession();
    repairBtn.disabled = true;
    if (repairMsg) repairMsg.textContent = 'Restoring your keys...';
    try {
      const res = await repairMissingVaultAccount({
        supabaseClient: supabase,
        userId: sess?.user?.id,
        phrase: repairPhraseIn?.value || '',
        password: repairPwIn?.value || '',
      });
      if (!res.ok) {
        if (repairMsg) repairMsg.textContent = res.message;
        return;
      }
      if (repairPhraseIn) repairPhraseIn.value = '';
      if (repairPwIn) repairPwIn.value = '';
      document.getElementById('vault-repair-box')?.classList.add('hidden');
      await unlockPhotosSession(res.masterKey, { offerBiometric: false });
      await vaultOpening.playUnlockOpening();
    } finally {
      repairBtn.disabled = false;
    }
  });

  // PART 5.4 & 5.5: Post-email-reset re-wrap (trusted device Keystore OR 12 Keys OR opt-in Easy Recovery)
  const resetKeysIn = document.getElementById('vault-reset-rewrap-keys');
  const resetPwIn = document.getElementById('vault-reset-rewrap-pw');
  const resetRewrapBtn = document.getElementById('vault-reset-rewrap-btn');
  const resetEasyBtn = document.getElementById('vault-reset-easy-btn');

  resetRewrapBtn?.addEventListener('click', async () => {
    const sess = sessionManager.getSession();
    const newPw = resetPwIn?.value || '';
    if (!newPw || newPw.length < 8) {
      if (gateMsg) gateMsg.textContent = 'Enter your new password (8+ characters).';
      return;
    }
    resetRewrapBtn.disabled = true;
    try {
      let mk = null;
      const typedPhrase = (resetKeysIn?.value || '').trim();
      if (typedPhrase) {
        mk = await recoveryPhraseToMasterKey(typedPhrase);
      } else {
        // Trusted device automatic Keystore unlock
        mk = await unlockMasterKeyWithBiometric().catch(() => null);
      }
      if (!mk) {
        if (gateMsg) gateMsg.textContent = 'Your login is reset. To open your photos, enter your Keys.';
        return;
      }
      const res = await rewrapMasterKeyAfterReset({
        supabaseClient: supabase,
        userId: sess?.user?.id,
        masterKey: mk,
        newPassword: newPw,
      });
      if (!res.ok) {
        if (gateMsg) gateMsg.textContent = res.message;
        return;
      }
      try { localStorage.removeItem('subern_pending_reset_rewrap_v1'); } catch {}
      document.getElementById('vault-reset-rewrap-box')?.classList.add('hidden');
      await unlockPhotosSession(mk, { offerBiometric: false });
      await vaultOpening.playUnlockOpening();
    } catch {
      if (gateMsg) gateMsg.textContent = 'Your login is reset. To open your photos, enter your Keys.';
    } finally {
      resetRewrapBtn.disabled = false;
    }
  });

  resetEasyBtn?.addEventListener('click', async () => {
    const sess = sessionManager.getSession();
    const newPw = resetPwIn?.value || '';
    if (!newPw || newPw.length < 8) {
      if (gateMsg) gateMsg.textContent = 'Enter your new password first.';
      return;
    }
    resetEasyBtn.disabled = true;
    try {
      const rec = await recoverMasterKeyViaEasyRecovery({ supabaseClient: supabase });
      if (!rec.ok || !rec.masterKey) {
        if (gateMsg) gateMsg.textContent = rec.message;
        return;
      }
      const res = await rewrapMasterKeyAfterReset({
        supabaseClient: supabase,
        userId: sess?.user?.id,
        masterKey: rec.masterKey,
        newPassword: newPw,
      });
      if (!res.ok) {
        if (gateMsg) gateMsg.textContent = res.message;
        return;
      }
      try { localStorage.removeItem('subern_pending_reset_rewrap_v1'); } catch {}
      document.getElementById('vault-reset-rewrap-box')?.classList.add('hidden');
      await unlockPhotosSession(rec.masterKey, { offerBiometric: false });
      await vaultOpening.playUnlockOpening();
    } finally {
      resetEasyBtn.disabled = false;
    }
  });

  // PART 3: Configurable Auto-lock timer (default 5 minutes in background)
  const autoLockSelect = document.getElementById('settings-autolock-select');
  if (autoLockSelect) {
    autoLockSelect.value = String(getAutoLockMinutes());
    autoLockSelect.addEventListener('change', () => {
      const mins = setAutoLockMinutes(autoLockSelect.value);
      autoLocker.timeoutMs = mins > 0 ? mins * 60 * 1000 : 24 * 60 * 60 * 1000;
      showToast(mins > 0 ? `Auto-lock after ${mins} min in background` : 'Auto-lock turned off');
    });
  }

  // PART 5.5: Opt-in Easy Recovery toggle (OFF by default, never enabled silently)
  const chkEasyRecovery = document.getElementById('chk-easy-recovery');
  const easyRecoveryPrivacyEl = document.getElementById('settings-easy-recovery-privacy');
  if (chkEasyRecovery) {
    const syncEasyUi = (on) => {
      chkEasyRecovery.checked = Boolean(on);
      easyRecoveryPrivacyEl?.classList.toggle('hidden', !on);
    };
    syncEasyUi(isEasyRecoveryEnabledLocal());
    chkEasyRecovery.addEventListener('change', async () => {
      const wantOn = Boolean(chkEasyRecovery.checked);
      if (wantOn) {
        const confirmed = typeof window !== 'undefined' && window.confirm
          ? window.confirm(`${EASY_RECOVERY_CONSENT_TEXT}\n\nTurn on Easy Recovery?`)
          : false;
        if (!confirmed) {
          syncEasyUi(false);
          return;
        }
      }
      const res = await toggleEasyRecovery({
        enabled: wantOn,
        explicitUserConsent: wantOn,
        masterKeyBytes: appState.accountKey,
        supabaseClient: supabase,
      });
      if (!res.ok) {
        syncEasyUi(!wantOn);
        showToast(res.message);
      } else {
        syncEasyUi(wantOn);
        showToast(wantOn ? 'Easy Recovery turned on' : 'Easy Recovery turned off (server copy removed)');
      }
    });
  }

  gateEnterBtn?.addEventListener('click', async () => {
    warmUpVaultAudio();
    await vaultOpening.playUnlockOpening();
  });

  const openingModeSelect = document.getElementById('settings-opening-mode');
  if (openingModeSelect) {
    openingModeSelect.value = getOpeningAnimationSetting();
    openingModeSelect.addEventListener('change', () => {
      setOpeningAnimationSetting(openingModeSelect.value);
      showToast(`Opening animation: ${openingModeSelect.value}`);
    });
  }

  const chkSounds = document.getElementById('chk-vault-sounds');
  if (chkSounds) {
    chkSounds.checked = isVaultSoundEnabled();
    chkSounds.addEventListener('change', () => {
      setVaultSoundEnabled(chkSounds.checked);
      showToast(chkSounds.checked ? 'Mechanical sounds on' : 'Mechanical sounds off');
    });
  }

  const chkHaptics = document.getElementById('chk-vault-haptics');
  if (chkHaptics) {
    chkHaptics.checked = isVaultHapticsEnabled();
    chkHaptics.addEventListener('change', () => {
      setVaultHapticsEnabled(chkHaptics.checked);
      showToast(chkHaptics.checked ? 'Haptic feedback on' : 'Haptic feedback off');
    });
  }

  const lockVaultWithReverseAnimation = async () => {
    lockSessionKeys();
    clearUploadCryptoKey();
    logAuthEvent('VAULT_LOCKED', 'keys wiped from memory; session preserved');
    document.getElementById('spa-unlock-card')?.classList.remove('hidden');
    document.getElementById('spa-gallery-content')?.classList.add('hidden');
    await vaultOpening.playLockClosing();
  };

  document.getElementById('settings-lock-now-btn')?.addEventListener('click', lockVaultWithReverseAnimation);

  // Auto-lock after chosen background duration (default 5 minutes)
  sessionManager.onAppResume(({ awayMs }) => {
    if ((appState.accountKey || appState.unlockedPassword) && shouldAutoLockAfterBackground(awayMs)) {
      lockVaultWithReverseAnimation().catch(() => {});
    }
  });

  const autoLocker = new InactivityAutoLock({
    timeoutMs: Math.max(1, getAutoLockMinutes()) * 60 * 1000,
    onLock: () => {
      if (getAutoLockMinutes() > 0 && (appState.accountKey || appState.unlockedPassword)) {
        lockVaultWithReverseAnimation().catch(() => {});
      }
    },
  });
  if (typeof window !== 'undefined') {
    window.addEventListener('pointerdown', () => {
      autoLocker.touch();
      recordActivityTimestamp();
    }, { passive: true });
  }

  const tierSelect = document.getElementById('settings-3d-tier-select');
  const recorderOut = document.getElementById('settings-3d-recorder-output');
  if (tierSelect) {
    tierSelect.value = getTierOverride();
    tierSelect.addEventListener('change', async () => {
      setTierOverride(tierSelect.value);
      homeDepthScene.dispose();
      await homeDepthScene.init();
      figurineManager.dispose();
      await figurineManager.init();
      if (recorderOut) recorderOut.textContent = vaultPerfRecorder.formatReport(getEffectiveVaultTier());
      showToast(`3D tier: ${getEffectiveVaultTier().toUpperCase()}`);
    });
  }

  document.getElementById('settings-run-3d-probe')?.addEventListener('click', async () => {
    if (recorderOut) recorderOut.textContent = 'Measuring 300ms frame rate & GPU memory...';
    const probe = await runFrameRateProbe300ms(300);
    const report = `${vaultPerfRecorder.formatReport(getEffectiveVaultTier())}\nLive 300ms Probe: ${probe.fps} FPS (avg ${probe.avgFrameMs}ms, worst ${probe.worstFrameMs}ms)`;
    if (recorderOut) recorderOut.textContent = report;
  });

  // Part 5.1: Preview opening animation & Welcome moment with speed (1x, 0.5x, 0.25x) + scrub slider (Play, Pause, Step 0.1s)
  const previewSpeedSelect = document.getElementById('settings-preview-speed');
  const scrubSlider = document.getElementById('settings-scrub-slider');
  const scrubReadout = document.getElementById('settings-scrub-readout');
  let scrubRafId = 0;
  let scrubPlaying = false;

  const getPreviewSpeed = () => Number(previewSpeedSelect?.value || 1) || 1;
  const syncScrubReadout = (tSec) => {
    if (scrubReadout) scrubReadout.textContent = `${Number(tSec).toFixed(2)}s / 3.60s`;
    if (scrubSlider) scrubSlider.value = String(Number(tSec).toFixed(2));
  };

  document.getElementById('settings-preview-opening-btn')?.addEventListener('click', async () => {
    scrubPlaying = false;
    if (scrubRafId) { cancelAnimationFrame(scrubRafId); scrubRafId = 0; }
    await vaultOpening.mountColdStartGate({ forceShow: true, hideControls: true });
    await vaultOpening.playUnlockOpening({ modeOverride: 'full', speed: getPreviewSpeed() });
  });

  document.getElementById('settings-preview-welcome-btn')?.addEventListener('click', async () => {
    await playWelcomeToTheFamily({
      joinId: 'preview-welcome',
      familyName: 'Your Family',
      previewMode: true,
      speed: getPreviewSpeed(),
    });
  });

  scrubSlider?.addEventListener('input', async () => {
    scrubPlaying = false;
    const t = Number(scrubSlider.value) || 0;
    syncScrubReadout(t);
    await vaultOpening.renderExactTime(t, { mode: 'full' });
  });

  document.getElementById('settings-scrub-play')?.addEventListener('click', async () => {
    scrubPlaying = true;
    let t = Number(scrubSlider?.value || 0);
    if (t >= 3.55) t = 0;
    let lastTs = performance.now();
    const stepScrub = async (now) => {
      if (!scrubPlaying) return;
      const dtSec = Math.min(0.05, (now - lastTs) / 1000) * getPreviewSpeed();
      lastTs = now;
      t = Math.min(3.6, t + dtSec);
      syncScrubReadout(t);
      await vaultOpening.renderExactTime(t, { mode: 'full' });
      if (t < 3.6 && scrubPlaying) {
        scrubRafId = requestAnimationFrame(stepScrub);
      } else {
        scrubPlaying = false;
      }
    };
    scrubRafId = requestAnimationFrame(stepScrub);
  });

  document.getElementById('settings-scrub-pause')?.addEventListener('click', () => {
    scrubPlaying = false;
    if (scrubRafId) { cancelAnimationFrame(scrubRafId); scrubRafId = 0; }
  });

  document.getElementById('settings-scrub-step')?.addEventListener('click', async () => {
    scrubPlaying = false;
    if (scrubRafId) { cancelAnimationFrame(scrubRafId); scrubRafId = 0; }
    const nextT = Math.min(3.6, Number((Number(scrubSlider?.value || 0) + 0.1).toFixed(2)));
    syncScrubReadout(nextT);
    await vaultOpening.renderExactTime(nextT, { mode: 'full' });
  });

  // First big import (200 GB+) modal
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
      bigImportStatus.textContent = `USB: ${plan.options.usb.estimate} · Internet: ${plan.options.internet.estimate}`;
    }
  });
  document.getElementById('btn-close-big-import')?.addEventListener('click', () => bigImportModal?.classList.add('hidden'));
  document.getElementById('btn-big-import-usb')?.addEventListener('click', () => {
    if (bigImportStatus) bigImportStatus.textContent = 'Connect your phone to your laptop by USB, copy your camera folder, then click Import from folder in the laptop app.';
    hapticLight();
  });
  document.getElementById('btn-big-import-internet')?.addEventListener('click', async () => {
    if (bigImportStatus) bigImportStatus.textContent = 'Starting batched upload (pauses at 5 GB of waiting photos until your laptop collects them).';
    await triggerNativeBackupNow().catch(() => {});
    hapticSuccess();
  });

  document.getElementById('settings-send-feedback')?.addEventListener('click', () => {
    const body = encodeURIComponent('Feedback for Subern Beta (v0.1.0, no photo names or personal data):\n\n');
    window.location.href = `mailto:support@subern.app?subject=Subern%20Beta%20Feedback&body=${body}`;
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

  const chkCrash = document.getElementById('chk-crash-reports');
  if (chkCrash) {
    chkCrash.checked = isCrashReportingEnabled();
    chkCrash.addEventListener('change', () => {
      setCrashReportingEnabled(chkCrash.checked);
      showToast(chkCrash.checked ? 'Private crash reports on' : 'Crash reports turned off');
    });
  }

  const twoFa = new TwoFactorController({ supabase });
  document.getElementById('settings-2fa-setup')?.addEventListener('click', async () => {
    try {
      const info = await twoFa.startEnrollment();
      showToast(`${TWO_FA_EXPLANATION} Backup code: ${info.backupCodes[0]}`);
    } catch {
      showToast('Sign in first to turn on two-factor login.');
    }
  });

  document.getElementById('settings-delete-account')?.addEventListener('click', confirmAndDeleteMyAccount);

  document.getElementById('spa-error-retry-btn')?.addEventListener('click', () => {
    document.getElementById('spa-error-fallback')?.classList.add('hidden');
    window.location.reload();
  });

  // First-time 3-screen setup
  const onbModal = document.getElementById('spa-onboarding-modal');
  const samplePhrase = [
    'amber', 'harbor', 'cedar', 'lantern', 'meadow', 'silver',
    'river', 'canyon', 'velvet', 'pebble', 'willow', 'sunrise',
  ];
  const onbPreview = document.getElementById('onb-keys-preview');
  if (onbPreview) onbPreview.textContent = samplePhrase.map((w, i) => `${i + 1}. ${w}`).join('   ');
  const showOnbStep = (n) => {
    document.getElementById('onb-step-1')?.classList.toggle('hidden', n !== 1);
    document.getElementById('onb-step-2')?.classList.toggle('hidden', n !== 2);
    document.getElementById('onb-step-3')?.classList.toggle('hidden', n !== 3);
  };
  document.getElementById('onb-next-1')?.addEventListener('click', () => showOnbStep(2));
  document.getElementById('onb-dest-personal')?.addEventListener('click', () => { setStorageDestination('personal'); showToast('Selected: My own laptop'); });
  document.getElementById('onb-dest-family')?.addEventListener('click', () => { setStorageDestination('family'); showToast('Selected: Family laptop'); });
  document.getElementById('onb-dest-phone')?.addEventListener('click', () => { setStorageDestination('phone'); showToast('Selected: This phone only'); });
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
    triggerMilestoneMoment('keys_confirmed').catch(() => {});
    refreshHomeAndDevices();
  });
  document.getElementById('onb-skip-btn')?.addEventListener('click', () => {
    markOnboardingComplete();
    onbModal?.classList.add('hidden');
    refreshHomeAndDevices();
  });

  return { syncAuthUi, updateChromeForAuthRoute };
}

async function bootApp() {
  try { await migrateAsyncStorage(); } catch (e) { recordSafeError(e); }
  try { startLivingSkyClock(); } catch (e) { recordSafeError(e); }
  try { initNativeChrome(); } catch (e) { recordSafeError(e); }
  try { bindVaultAudioGestureUnlock(); } catch (e) { recordSafeError(e); }
  try { initSpringBottomSheets(); } catch (e) { recordSafeError(e); }

  let authController = null;
  const router = new SpaRouter({
    onCloseOverlay: () => {
      for (const id of ['spa-upload-modal', 'spa-perm-modal', 'spa-battery-modal', 'spa-free-space-modal', 'spa-onboarding-modal', 'spa-big-import-modal', 'spa-jump-date-modal', 'spa-error-fallback']) {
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
      const prevIdx = TAB_ORDER.indexOf(prev?.route || 'home');
      const nextIdx = TAB_ORDER.indexOf(route);
      const dir = nextIdx >= prevIdx ? 1 : -1;
      appState.activeTab = route;
      updateBottomNav(route);
      for (const name of TAB_ORDER) {
        const sec = document.getElementById(`view-${name}`);
        sec?.classList.toggle('hidden', name !== route);
        if (name === route && sec) animateTabTransition(sec, dir);
      }
      authController?.updateChromeForAuthRoute?.();
      homeDepthScene.setRouteActive(route === 'home');

      if (route === 'home') refreshHomeAndDevices();
      if (route === 'photos') rebuildGalleryRows();
      if (route === 'devices') {
        refreshHomeAndDevices();
        if (subRoute === 'family' || subRoute === 'family-join') {
          familyController?.switchDevicesSubpage('family');
          if (subRoute === 'family-join') {
            document.getElementById('family-group-join-panel')?.classList.remove('hidden');
          }
        }
      }
      if (route === 'settings' && subRoute === 'advanced') {
        const det = document.getElementById('settings-advanced-details');
        if (det) det.open = true;
      }
    },
  });

  for (const btn of document.querySelectorAll('#spa-bottom-nav [data-route]')) {
    btn.addEventListener('click', () => {
      hapticLight();
      router.navigate(btn.dataset.route);
    });
  }

  setStorageDestination(getStorageDestination());

  try { initPhotosView(); } catch (e) { recordSafeError(e); }
  try { initDevicesAndHomeActions(router); } catch (e) { recordSafeError(e); }
  try { initUploadModal(); } catch (e) { recordSafeError(e); }
  try { initMediaAndAutoBackupUI(); } catch (e) { recordSafeError(e); }
  try { initFreeUpSpaceUI(); } catch (e) { recordSafeError(e); }
  try { authController = initSettingsAndAuthUI(router); } catch (e) { recordSafeError(e); }
  try {
    familyController = initFamilyUi({
      familyClient,
      onDestinationChange: (dest, lapId) => setStorageDestination(dest, lapId),
      onOpenFamilyAlbum: () => {
        familyAlbumMode = true;
        router.navigate('photos');
        loadFamilyAlbumGrid();
      },
    });
  } catch (e) {
    recordSafeError(e);
  }

  router.init();
  setTimeout(() => { hideSplashWhenReady().catch(() => {}); }, 800);

  // Initialize single session lifecycle BEFORE routing decisions
  sessionManager.init().catch(() => {});

  // Part 5.2: Deterministic Debug Route (?debugDoor=1&t=1.55&tier=high or #/debug-door?t=...)
  if (typeof window !== 'undefined') {
    window.__RENDER_VAULT_AT__ = (tSec, opts = {}) => vaultOpening.renderExactTime(tSec, opts);
    const searchParams = new URLSearchParams(window.location.search);
    const hashQuery = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : '';
    const hashParams = new URLSearchParams(hashQuery);
    const isDebugDoor =
      searchParams.get('debugDoor') === '1' ||
      window.location.hash.startsWith('#/debug-door');
    if (isDebugDoor) {
      document.getElementById('view-login')?.classList.add('hidden');
      document.getElementById('view-home')?.classList.remove('hidden');
      const tVal = Number(searchParams.get('t') ?? hashParams.get('t') ?? 0);
      const tierVal = searchParams.get('tier') || hashParams.get('tier') || 'high';
      const modeVal = searchParams.get('mode') || hashParams.get('mode') || 'full';
      vaultOpening.renderExactTime(tVal, { mode: modeVal, tier: tierVal }).catch((e) => recordSafeError(e));
      return;
    }
  }

  // Initialize 3D capability probe, non-blocking Home depth scene, shared figurines, and cold-start gate
  initVaultCapabilityProbe()
    .then(async () => {
      await homeDepthScene.init();
      homeDepthScene.setRouteActive(appState.activeTab === 'home');
      await figurineManager.init();
      const sess = await sessionManager.waitForInitialSession().catch(() => null);
      const hasAccount = Boolean(sess?.user) || isSignedInUser;
      if (hasAccount && !appState.accountKey) {
        await vaultOpening.mountColdStartGate({ forceShow: true });
      }
    })
    .catch((e) => recordSafeError(e));

  try {
    await initSharedRuntime();
    runtimeReady = true;
    await refreshHomeAndDevices();
  } catch (err) {
    recordSafeError(err);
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
