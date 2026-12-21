import { initSharedRuntime, appState } from './appState.js';
import { SpaRouter } from './spaRouter.js';
import { initNativeChrome, hideSplashWhenReady, hapticSuccess, hapticWarning } from './nativeBridge.js';
import {
  initFriendlyInteractions,
  animateTabTransition,
  animateCardsFirstTime,
  animateCountNumber,
  animateSuccessCheck,
  animateCloudPulse,
  animatePhotoOpen,
  animatePhotoClose,
} from './smoothMotion.js';
import { ITEM_STATUSES } from './itemStatus.js';
import { isDeviceOnline } from './deviceCrypto.js';
import { requestTransferToLaptop, loadLaptopTransferStatus } from './transferCommands.js';
import { showToast } from './uiFeedback.js';
import {
  getBiometricStatus,
  saveBiometricPassword,
  unlockWithBiometricPrompt,
} from './biometricUnlock.js';
import { EncryptedThumbCache } from './thumbCache.js';
import { VirtualGalleryController, decryptBlobOffThread } from './spaGallery.js';
import { buildJustifiedVirtualRows, filterPhotos, groupPhotosByMonthYear } from './galleryLogic.js';
import { deriveKeyWithSalt, encryptMetadata, createKeyCheck, generateRecoveryAndMasterKey, wrapMasterKey, recoveryPhraseToMasterKey, verifyMasterKey } from './crypto.js';
import { extractPhotoMetadata, createPhotoThumbnail } from './metadata.js';
import { uploadEncryptedStreamToR2 } from './r2Upload.js';
import { moveToTrash, restoreFromTrash } from './cleanup.js';
import { getFreeUpSpaceCandidates, executeFreeUpSpace } from './restoreAndFreeSpace.js';
import { RateLimiter } from './rateLimit.js';

const TAB_ORDER = ['home', 'photos', 'laptop', 'keys', 'more'];
const authLimiter = new RateLimiter({ maxAttempts: 5, windowMs: 15 * 60 * 1000, lockoutMs: 15 * 60 * 1000 });
const thumbCache = new EncryptedThumbCache();

let galleryController = null;
let galleryRows = [];
let favMode = false;
let searchTerm = '';
let selectedIds = new Set();
let viewerPhotoIndex = -1;
let viewerThumbRect = null;

function getGreeting() {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good morning';
  if (hr < 17) return 'Good afternoon';
  return 'Good evening';
}

function updateBottomNav(activeRoute) {
  for (const btn of document.querySelectorAll('#spa-bottom-nav [data-route]')) {
    btn.classList.toggle('active', btn.dataset.route === activeRoute);
  }
}

async function refreshHomeView() {
  const greetingEl = document.getElementById('home-greeting-text');
  if (greetingEl) greetingEl.textContent = getGreeting();

  const items = await appState.queueStorage.getAllVaultItems();
  const countEl = document.getElementById('home-photo-count');
  if (countEl) {
    countEl.textContent = items.length === 0
      ? 'No photos yet — tap Upload photos to start'
      : `${items.length} ${items.length === 1 ? 'photo' : 'photos'} backed up`;
  }

  const waiting = items.filter((i) => !i.storageStatus || i.storageStatus === ITEM_STATUSES.VAULT_ONLY).length;
  const safeBoth = items.filter((i) => i.storageStatus === ITEM_STATUSES.VAULT_AND_HOST).length;

  const devicesState = JSON.parse(localStorage.getItem('vaultline_devices_server_v1') || 'null');
  const hostDev = devicesState?.devices?.find((d) => d.type === 'host' && !d.revoked);
  const laptopOnline = hostDev ? isDeviceOnline(hostDev.lastSeen) : false;

  const dotEl = document.getElementById('home-laptop-dot');
  if (dotEl) dotEl.classList.toggle('v-status-dot--online', laptopOnline);

  const lineEl = document.getElementById('home-laptop-line');
  if (lineEl) {
    if (!laptopOnline) {
      lineEl.textContent = 'Your laptop is off. Photos will move over when it turns on.';
    } else if (waiting > 0) {
      lineEl.textContent = `${waiting} ${waiting === 1 ? 'photo' : 'photos'} waiting for your laptop`;
    } else {
      lineEl.textContent = 'Your laptop is up to date';
    }
  }

  const spaceCard = document.getElementById('home-space-card');
  if (spaceCard) spaceCard.classList.toggle('hidden', safeBoth === 0);
}

function rebuildGalleryRows() {
  const filtered = filterPhotos(appState.decryptedPhotos, {
    search: searchTerm,
    favouritesOnly: favMode,
  });
  const groups = groupPhotosByMonthYear(filtered);
  const width = document.getElementById('spa-gallery-viewport')?.clientWidth || window.innerWidth || 360;
  const built = buildJustifiedVirtualRows(groups, width, 130, 4);
  galleryRows = built.rows || [];

  const emptyEl = document.getElementById('spa-gallery-empty');
  const viewportEl = document.getElementById('spa-gallery-viewport');
  if (emptyEl && viewportEl) {
    emptyEl.classList.toggle('hidden', filtered.length > 0);
    viewportEl.classList.toggle('hidden', filtered.length === 0);
  }
  galleryController?.render();
}

async function unlockPhotosSession(password) {
  if (!password) throw new Error('Enter your password.');
  const { sodium } = appState;
  const keyInfo = await deriveKeyWithSalt(password);
  appState.unlockedPassword = password;
  appState.sessionCacheKey = keyInfo.key;
  try { sessionStorage.setItem('vaultline_session_unlock_v1', password); } catch {}
  await saveBiometricPassword(password);

  const rawItems = await appState.queueStorage.getAllVaultItems();
  const next = [];
  for (const item of rawItems) {
    let meta = { filename: item.id, dateTaken: item.displayDateTaken || new Date(item.createdAt || Date.now()).toISOString() };
    if (item.encryptedMetadataBlob) {
      try {
        const decMeta = await decryptBlobOffThread(item.encryptedMetadataBlob, password);
        meta = JSON.parse(await decMeta.text());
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
      tile.style.width = `${w}px`;
      tile.style.height = `${h}px`;
      tile.style.position = 'relative';
      tile.style.borderRadius = '12px';
      tile.style.overflow = 'hidden';
      tile.style.flexShrink = '0';

      const img = document.createElement('img');
      img.alt = photo.filename || 'Photo';
      img.style.width = '100%';
      img.style.height = '100%';
      img.style.objectFit = 'cover';
      img.style.opacity = '0';
      img.style.transition = 'opacity 180ms ease';
      img.onload = () => {
        img.style.opacity = '1';
        tile.classList.remove('v-skeleton');
      };

      tile.appendChild(img);
      tile.addEventListener('click', () => {
        if (selectedIds.size > 0) {
          if (selectedIds.has(photo.id)) selectedIds.delete(photo.id);
          else selectedIds.add(photo.id);
          updateSelectionBar();
          return;
        }
        openPhotoViewer(photo, tile.getBoundingClientRect());
      });
      return tile;
    },
    loadThumbUrl: async (photoId, imgEl) => {
      const photo = appState.decryptedPhotos.find((p) => p.id === photoId);
      if (!photo) return;
      try {
        let blob = appState.sessionCacheKey ? await thumbCache.get(photoId, appState.sessionCacheKey) : null;
        if (!blob && photo.encryptedThumbBlob && appState.unlockedPassword) {
          blob = await decryptBlobOffThread(photo.encryptedThumbBlob, appState.unlockedPassword);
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

  // Pull-to-refresh gentle bounce
  let pullStartY = 0;
  viewportEl.addEventListener('touchstart', (e) => {
    if (viewportEl.scrollTop <= 0) pullStartY = e.touches[0].clientY;
  }, { passive: true });
  viewportEl.addEventListener('touchend', (e) => {
    if (pullStartY && e.changedTouches[0].clientY - pullStartY > 70 && viewportEl.scrollTop <= 0) {
      rebuildGalleryRows();
      showToast('Photos refreshed');
    }
    pullStartY = 0;
  }, { passive: true });

  document.getElementById('spa-unlock-btn')?.addEventListener('click', async () => {
    const pw = document.getElementById('spa-unlock-pw')?.value || '';
    try {
      await unlockPhotosSession(pw);
    } catch (err) {
      hapticWarning();
      showToast(err.message);
    }
  });

  const bioBtn = document.getElementById('spa-bio-btn');
  if (bioBtn) {
    getBiometricStatus().then((st) => {
      if (st.available && st.hasSaved) bioBtn.classList.remove('hidden');
    });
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

  document.getElementById('spa-search-input')?.addEventListener('input', (e) => {
    searchTerm = e.target.value || '';
    rebuildGalleryRows();
  });

  document.getElementById('spa-chip-all')?.addEventListener('click', () => {
    favMode = false;
    document.getElementById('spa-chip-all')?.classList.add('v-tag--brass');
    document.getElementById('spa-chip-fav')?.classList.remove('v-tag--brass');
    rebuildGalleryRows();
  });

  document.getElementById('spa-chip-fav')?.addEventListener('click', () => {
    favMode = true;
    document.getElementById('spa-chip-fav')?.classList.add('v-tag--brass');
    document.getElementById('spa-chip-all')?.classList.remove('v-tag--brass');
    rebuildGalleryRows();
  });

  if (appState.unlockedPassword) {
    unlockPhotosSession(appState.unlockedPassword).catch(() => {});
  }
}

function updateSelectionBar() {
  const bar = document.getElementById('spa-selection-bar');
  const lbl = document.getElementById('spa-sel-count');
  if (bar) bar.classList.toggle('hidden', selectedIds.size === 0);
  if (lbl) lbl.textContent = `${selectedIds.size} selected`;
}

async function openPhotoViewer(photo, thumbRect) {
  const modal = document.getElementById('spa-viewer');
  const img = document.getElementById('spa-viewer-img');
  if (!modal || !img) return;

  viewerPhotoIndex = appState.decryptedPhotos.findIndex((p) => p.id === photo.id);
  viewerThumbRect = thumbRect;

  const cachedUrl = galleryController?.activeUrls.get(photo.id);
  if (cachedUrl) img.src = cachedUrl;
  modal.classList.remove('hidden');
  animatePhotoOpen(img, thumbRect);

  // Upgrade to full quality in background
  if (photo.encryptedPhotoBlob && appState.unlockedPassword) {
    try {
      const fullBlob = await decryptBlobOffThread(photo.encryptedPhotoBlob, appState.unlockedPassword);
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
  await animatePhotoClose(img, viewerThumbRect);
  modal.classList.add('hidden');
  return true;
}

function initLaptopView() {
  const sendBtn = document.getElementById('spa-send-laptop-btn');
  const pauseBtn = document.getElementById('spa-pause-laptop-btn');
  const getBtn = document.getElementById('spa-get-laptop-btn');

  function renderLaptop() {
    const devicesState = JSON.parse(localStorage.getItem('vaultline_devices_server_v1') || 'null');
    const hostDev = devicesState?.devices?.find((d) => d.type === 'host' && !d.revoked);
    const online = hostDev ? isDeviceOnline(hostDev.lastSeen) : false;
    const status = loadLaptopTransferStatus();

    const lbl = document.getElementById('spa-laptop-status');
    if (lbl) lbl.textContent = online ? 'Your laptop is on and ready' : 'Your laptop is off. Photos will move over when it turns on.';

    const sentEl = document.getElementById('spa-laptop-sent-num');
    if (sentEl) animateCountNumber(sentEl, status.doneTodayCount || 0, ' photos sent');

    const arc = document.getElementById('spa-laptop-arc');
    if (arc) {
      const total = (status.waitingCount || 0) + (status.doneTodayCount || 0);
      const pct = total > 0 ? Math.round(((status.doneTodayCount || 0) / total) * 100) : 100;
      arc.style.strokeDashoffset = String(289 - (289 * pct) / 100);
    }
  }

  sendBtn?.addEventListener('click', async () => {
    const devicesState = JSON.parse(localStorage.getItem('vaultline_devices_server_v1') || 'null');
    const hostDev = devicesState?.devices?.find((d) => d.type === 'host' && !d.revoked);
    const online = hostDev ? isDeviceOnline(hostDev.lastSeen) : false;
    const res = await requestTransferToLaptop({ itemIds: [], hostOnline: online });
    hapticSuccess();
    showToast(res.message);
    renderLaptop();
  });

  getBtn?.addEventListener('click', () => {
    showToast('Your laptop is off. Turn on Vaultline Laptop to fetch older originals.');
  });

  pauseBtn?.addEventListener('click', () => {
    showToast('Paused');
  });

  document.getElementById('spa-clear-cache-btn')?.addEventListener('click', async () => {
    await thumbCache.clear();
    hapticSuccess();
    showToast('Preview cache cleared');
  });

  renderLaptop();
}

function initUploadModal() {
  const modal = document.getElementById('spa-upload-modal');
  const startBtn = document.getElementById('spa-upload-start-btn');
  const fileInput = document.getElementById('spa-upload-input');
  const statusEl = document.getElementById('spa-upload-status');
  const cloudIcon = document.getElementById('spa-upload-cloud');
  const checkPath = document.getElementById('spa-upload-check');

  document.getElementById('spa-close-upload')?.addEventListener('click', () => modal?.classList.add('hidden'));

  startBtn?.addEventListener('click', async () => {
    const files = Array.from(fileInput?.files || []);
    if (!files.length) {
      hapticWarning();
      if (statusEl) statusEl.textContent = 'Pick at least one photo or video.';
      return;
    }
    const pw = appState.unlockedPassword || document.getElementById('spa-upload-pw')?.value || '';
    if (!pw) {
      hapticWarning();
      if (statusEl) statusEl.textContent = 'Enter your password once to upload.';
      return;
    }

    startBtn.disabled = true;
    animateCloudPulse(cloudIcon);
    if (statusEl) statusEl.textContent = `Moving ${files.length} ${files.length === 1 ? 'photo' : 'photos'} to the cloud`;

    try {
      const keyInfo = await deriveKeyWithSalt(pw);
      const workerUrl = import.meta.env.VITE_WORKER_URL;
      for (const f of files) {
        const meta = await extractPhotoMetadata(f);
        const thumb = await createPhotoThumbnail(f);
        const encMeta = await encryptMetadata(meta, null, keyInfo);
        const id = `ph-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        let r2Key = null;
        if (workerUrl) {
          r2Key = `${id}.vlt2`;
          await uploadEncryptedStreamToR2({ file: f, password: null, prederived: keyInfo, workerUrl, objectKey: r2Key });
        }
        await appState.queueStorage.saveVaultItem({
          id,
          sha256: id,
          localSizeBytes: f.size,
          storageStatus: ITEM_STATUSES.VAULT_ONLY,
          r2Key,
          encryptedMetadataBlob: encMeta,
          displayDateTaken: meta.dateTaken,
          createdAt: Date.now(),
        });
      }
      if (!appState.unlockedPassword) await unlockPhotosSession(pw);
      animateSuccessCheck(checkPath);
      hapticSuccess();
      if (statusEl) statusEl.textContent = 'Your photos are safe';
      fileInput.value = '';
      await refreshHomeView();
    } catch (err) {
      hapticWarning();
      if (statusEl) statusEl.textContent = "Some photos didn't go through. Tap to try again";
    } finally {
      startBtn.disabled = false;
    }
  });
}

async function loadLazyMoreScreen(subRoute) {
  const container = document.getElementById('spa-more-body');
  if (!container) return;
  container.textContent = 'Loading...';
  if (subRoute === 'cleanup') {
    const mod = await import('./cleanup.js');
    container.textContent = `Trash & duplicates ready (${typeof mod.moveToTrash === 'function' ? 'Active' : ''}).`;
  } else if (subRoute === 'files') {
    await import('./filesVault.js');
    container.textContent = 'Files vault ready.';
  } else if (subRoute === 'memories') {
    await import('./memories.js');
    container.textContent = 'Memories ready.';
  } else {
    container.textContent = 'More tools ready.';
  }
}

async function bootApp() {
  await initNativeChrome();
  await initSharedRuntime();
  initFriendlyInteractions();

  const router = new SpaRouter({
    onCloseOverlay: () => {
      const uploadModal = document.getElementById('spa-upload-modal');
      if (uploadModal && !uploadModal.classList.contains('hidden')) {
        uploadModal.classList.add('hidden');
        return true;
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
      const prevIdx = TAB_ORDER.indexOf(prev?.route || 'home');
      const nextIdx = TAB_ORDER.indexOf(route);
      const dir = nextIdx >= prevIdx ? 1 : -1;

      for (const name of TAB_ORDER) {
        const el = document.getElementById(`view-${name}`);
        if (el) el.classList.toggle('hidden', name !== route);
      }

      const activeView = document.getElementById(`view-${route}`);
      animateTabTransition(activeView, dir);
      animateCardsFirstTime(activeView);

      if (route === 'home') refreshHomeView();
      if (route === 'photos') rebuildGalleryRows();
      if (route === 'more') loadLazyMoreScreen(subRoute);
    },
  });

  for (const btn of document.querySelectorAll('#spa-bottom-nav [data-route]')) {
    btn.addEventListener('click', () => router.navigate(btn.dataset.route));
  }

  document.getElementById('home-open-upload')?.addEventListener('click', () => {
    document.getElementById('upload-pw-wrap')?.classList.toggle('hidden', Boolean(appState.unlockedPassword));
    document.getElementById('spa-upload-modal')?.classList.remove('hidden');
  });
  document.getElementById('spa-viewer-close')?.addEventListener('click', () => closePhotoViewer());

  initPhotosView();
  initLaptopView();
  initUploadModal();
  await refreshHomeView();

  router.init();
  await hideSplashWhenReady();
}

bootApp();
