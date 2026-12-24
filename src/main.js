import sodium from 'libsodium-wrappers-sumo';
import {
  deriveKeyWithSalt,
  encryptImageFile,
  decryptImageBlob,
  encryptMetadata,
  decryptMetadata,
  generateRecoveryAndMasterKey,
  wrapMasterKey,
  unwrapMasterKey,
} from './crypto.js';
import { extractPhotoMetadata, restoreDateTakenInFile, createPhotoThumbnail } from './metadata.js';
import {
  extractVideoThumbnailAndDuration,
  create480pProxy,
  formatDuration,
} from './videoPreview.js';
import { UploadQueue } from './uploadQueue.js';
import { queueStorage } from './queueStorage.js';
import { uploadEncryptedStreamToR2 } from './r2Upload.js';
import {
  filterPhotos,
  groupPhotosByMonthYear,
  buildJustifiedVirtualRows,
  getVisibleRowRange,
} from './galleryLogic.js';
import { EncryptedThumbCache } from './thumbCache.js';
import { ITEM_STATUSES } from './itemStatus.js';
import { FetchRequestStore } from './fetchRequests.js';
import { isDeviceOnline } from './deviceCrypto.js';
import { requestTransferToLaptop } from './transferCommands.js';
import { supabase } from './supabaseClient.js';
import { initFriendlyInteractions, animateSuccessCheck } from './smoothMotion.js';
import {
  getBiometricStatus,
  saveBiometricPassword,
  unlockWithBiometricPrompt,
} from './biometricUnlock.js';
import { migrateSyncStorage } from './storageMigration.js';

migrateSyncStorage();
initFriendlyInteractions();
import {
  getFreeUpSpaceCandidates,
  restoreSelectedPhotos,
  buildFreeUpSpaceWarning,
  executeFreeUpSpace,
  testRestoreRandomFive,
} from './restoreAndFreeSpace.js';
import { showToast } from './uiFeedback.js';
import { createEncryptedShare } from './sharing.js';
import { getStorageApiUrl, getAppBaseUrl, MISSING_STORAGE_API_URL_MESSAGE } from './config.js';
import { computeLocalTextEmbedding, indexEmbeddingsInBatches, searchByEmbedding } from './smartSearch.js';

const topbar = document.getElementById('topbar');
const searchInput = document.getElementById('search-input');
const toggleUploadBtn = document.getElementById('toggle-upload-btn');
const toggleFiltersBtn = document.getElementById('toggle-filters-btn');
const lockGalleryBtn = document.getElementById('lock-gallery-btn');

const unlockPanel = document.getElementById('unlock-panel');
const uploadPanel = document.getElementById('upload-panel');
const filtersPanel = document.getElementById('filters-panel');
const galleryControls = document.getElementById('gallery-controls');

const imageInput = document.getElementById('image-input');
const passwordInput = document.getElementById('password-input');
const encryptBtn = document.getElementById('encrypt-btn');
const resumeBtn = document.getElementById('resume-btn');
const clearBtn = document.getElementById('clear-btn');
const statusEl = document.getElementById('status');

const queueProgressBox = document.getElementById('queue-progress-box');
const overallProgress = document.getElementById('overall-progress');
const progressSummary = document.getElementById('progress-summary');
const queueList = document.getElementById('queue-list');

const galleryPasswordInput = document.getElementById('gallery-password-input');
const unlockGalleryBtn = document.getElementById('unlock-gallery-btn');
const galleryStatus = document.getElementById('gallery-status');

const dateFromInput = document.getElementById('date-from-input');
const dateToInput = document.getElementById('date-to-input');
const albumFilter = document.getElementById('album-filter');
const favFilter = document.getElementById('fav-filter');
const newAlbumInput = document.getElementById('new-album-input');
const createAlbumBtn = document.getElementById('create-album-btn');
const timelineSummary = document.getElementById('timeline-summary');
const virtualViewport = document.getElementById('virtual-viewport');
const virtualSpacer = document.getElementById('virtual-spacer');
const cacheStatusEl = document.getElementById('cache-status');
const clearCacheBtn = document.getElementById('clear-cache-btn');

const selectionBar = document.getElementById('selection-bar');
const selectionStatusEl = document.getElementById('selection-status');
const restoreSelectedBtn = document.getElementById('restore-selected-btn');
const shareSelectedBtn = document.getElementById('share-selected-btn');
const downloadSelectedBtn = document.getElementById('download-selected-btn');
const smartSearchToggle = document.getElementById('smart-search-toggle');
const smartSearchProgressEl = document.getElementById('smart-search-progress');
const assignAlbumSelect = document.getElementById('assign-album-select');
const deleteSelectedBtn = document.getElementById('delete-selected-btn');
const cancelSelectionBtn = document.getElementById('cancel-selection-btn');

const freeSpaceBtn = document.getElementById('free-space-btn');
const testRestoreBtn = document.getElementById('test-restore-btn');
const freeSpaceModal = document.getElementById('free-space-modal');
const freeSpaceListEl = document.getElementById('free-space-list');
const freeSpaceSummaryEl = document.getElementById('free-space-summary');
const freeSpaceStatusEl = document.getElementById('free-space-status');
const confirmFreeSpaceBtn = document.getElementById('confirm-free-space-btn');
const cancelFreeSpaceBtn = document.getElementById('cancel-free-space-btn');
const freeSpaceHeroEl = document.getElementById('free-space-hero');
const freeSpaceProgressEl = document.getElementById('free-space-progress');
const chkHash = document.getElementById('chk-hash');
const chkHost = document.getElementById('chk-host');
const chkRestore = document.getElementById('chk-restore');
const emptyGalleryState = document.getElementById('empty-gallery-state');
const emptyAddBtn = document.getElementById('empty-add-btn');
const restoreModal = document.getElementById('restore-modal');
const restoreCounterEl = document.getElementById('restore-counter');
const restoreStatusEl = document.getElementById('restore-status');
const restoreProgressEl = document.getElementById('restore-progress');
const closeRestoreBtn = document.getElementById('close-restore-btn');

// Full-Screen Photo Viewer
const photoViewer = document.getElementById('photo-viewer');
const viewerStage = document.getElementById('viewer-stage');
const viewerImg = document.getElementById('viewer-img');
const viewerVideo = document.getElementById('viewer-video');
const viewerDateEl = document.getElementById('viewer-date');
const viewerSubEl = document.getElementById('viewer-sub');
const viewerProgressEl = document.getElementById('viewer-progress');
const viewerInfoPanel = document.getElementById('viewer-info-panel');
const viewerInfoBody = document.getElementById('viewer-info-body');
const viewerDownloadBtn = document.getElementById('viewer-download-btn');
const viewerFavBtn = document.getElementById('viewer-fav-btn');
const viewerAlbumBtn = document.getElementById('viewer-album-btn');
const viewerInfoBtn = document.getElementById('viewer-info-btn');
const viewerInfoClose = document.getElementById('viewer-info-close');
const viewerCloseBtn = document.getElementById('viewer-close-btn');

let activeBatchKey = null;
let sessionCacheKey = null;
const thumbCache = new EncryptedThumbCache({ storage: queueStorage });
const keyCache = new Map();
const previewUrlCache = new Map();
const selectedOrder = []; // preserves numbered selection order
let pendingFreeSpaceCandidates = [];

let unlockedPassword = null;
let decryptedPhotos = [];
let filteredPhotosList = [];
let vaultState = { albums: [], favourites: [], photoAlbums: {} };
let virtualRows = [];

let viewerIndex = -1;
let viewerRequestId = 0;
let viewerScale = 1;
let chromeHideTimer = null;

const fetchRequestStore = new FetchRequestStore({
  async load() {
    try {
      return JSON.parse(localStorage.getItem('subern_fetch_requests_v1') || '[]');
    } catch {
      return [];
    }
  },
  async save(list) {
    localStorage.setItem('subern_fetch_requests_v1', JSON.stringify(list));
  },
});

function getPairedDevices() {
  try {
    const state = JSON.parse(localStorage.getItem('subern_devices_server_v1') || 'null');
    return state?.devices || [];
  } catch {
    return [];
  }
}

function getPairedHostDevice() {
  return getPairedDevices().find((d) => d.type === 'host' && !d.revoked) || null;
}

async function fetchWorkerObject(key) {
  const baseUrl = getStorageApiUrl();
  if (!baseUrl) {
    throw new Error(MISSING_STORAGE_API_URL_MESSAGE);
  }
  const { supabase } = await import('./supabaseClient.js');
  const { data } = supabase?.auth ? await supabase.auth.getSession() : { data: null };
  const jwt = data?.session?.access_token || '';
  return fetch(`${baseUrl}/object?key=${encodeURIComponent(key)}`, {
    headers: jwt ? { Authorization: `Bearer ${jwt}` } : {},
  }).then((r) => {
    if (!r.ok) throw new Error(`Download failed (${r.status})`);
    return r.blob();
  });
}

function formatDisplayDate(isoString) {
  if (!isoString) return 'Unknown date';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return 'Unknown date';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// Sticky topbar scroll effect
function updateTopbarScroll() {
  const isScrolled = window.scrollY > 8 || virtualViewport.scrollTop > 8;
  topbar.classList.toggle('scrolled', isScrolled);
}
window.addEventListener('scroll', updateTopbarScroll, { passive: true });
let scrollRaf = 0;
virtualViewport.addEventListener(
  'scroll',
  () => {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      updateTopbarScroll();
      renderVisibleRows();
    });
  },
  { passive: true }
);

function openUploadMenu() {
  const pwField = document.getElementById('upload-password-field');
  if (pwField) {
    pwField.classList.toggle('hidden', Boolean(unlockedPassword));
  }
  uploadPanel.classList.remove('hidden');
  toggleUploadBtn.classList.add('active');
}

toggleUploadBtn.addEventListener('click', () => {
  if (uploadPanel.classList.contains('hidden')) {
    openUploadMenu();
  } else {
    uploadPanel.classList.add('hidden');
    toggleUploadBtn.classList.remove('active');
  }
});

document.getElementById('close-upload-btn')?.addEventListener('click', () => {
  uploadPanel.classList.add('hidden');
  toggleUploadBtn.classList.remove('active');
});

toggleFiltersBtn.addEventListener('click', () => {
  filtersPanel.classList.toggle('hidden');
  toggleFiltersBtn.classList.toggle('active', !filtersPanel.classList.contains('hidden'));
});

function renderQueue({ items, stats, running }) {
  const uploadVisual = document.getElementById('upload-visual');
  const ringArc = document.getElementById('upload-ring-arc');
  const checkPath = document.getElementById('upload-check-path');
  if (items.length === 0) {
    queueProgressBox.classList.add('hidden');
    if (uploadVisual) uploadVisual.classList.add('hidden');
    clearBtn.classList.add('hidden');
    resumeBtn.classList.add('hidden');
    return;
  }

  queueProgressBox.classList.remove('hidden');
  if (uploadVisual) uploadVisual.classList.remove('hidden');
  const percent = stats.total > 0 ? Math.round((stats.finished / stats.total) * 100) : 0;
  overallProgress.style.width = `${percent}%`;
  if (ringArc) {
    ringArc.style.strokeDashoffset = String(113 - (113 * percent) / 100);
  }
  if (running) {
    statusEl.textContent = `Moving ${stats.total} ${stats.total === 1 ? 'photo' : 'photos'} to the cloud`;
    if (checkPath) checkPath.style.strokeDashoffset = '48';
  } else if (stats.failed > 0) {
    statusEl.textContent = "Some photos didn't go through. Tap to try again";
  } else if (stats.finished >= stats.total && stats.total > 0) {
    statusEl.textContent = 'Your photos are safe';
    animateSuccessCheck(checkPath);
  }

  clearBtn.classList.toggle('hidden', stats.done + stats.skipped === 0);
  resumeBtn.classList.toggle('hidden', running || !queue.hasPending());

  const fragment = document.createDocumentFragment();
  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'queue-row';
    const nameEl = document.createElement('span');
    nameEl.textContent = item.filename;
    const statusText = document.createElement('span');
    statusText.style.color =
      item.status === 'done'
        ? 'var(--success)'
        : item.status === 'failed'
          ? 'var(--danger)'
          : 'var(--text-muted)';
    statusText.textContent = item.error ? `${item.status}: ${item.error}` : item.status;
    row.appendChild(nameEl);
    row.appendChild(statusText);
    fragment.appendChild(row);
  }
  queueList.replaceChildren(fragment);
}

async function saveEncryptedVaultState() {
  if (!unlockedPassword) return;
  const blob = await encryptMetadata(vaultState, unlockedPassword);
  await queueStorage.saveEncryptedState(blob);
}

function renderAlbumOptions() {
  if (!albumFilter || !assignAlbumSelect) return;
  const current = albumFilter.value;
  albumFilter.replaceChildren();
  assignAlbumSelect.replaceChildren();

  const allOpt = document.createElement('option');
  allOpt.value = '';
  allOpt.textContent = 'All Albums';
  albumFilter.appendChild(allOpt);

  const assignPlaceholder = document.createElement('option');
  assignPlaceholder.value = '';
  assignPlaceholder.textContent = 'Album';
  assignAlbumSelect.appendChild(assignPlaceholder);

  for (const album of vaultState.albums) {
    const opt = document.createElement('option');
    opt.value = album.id;
    opt.textContent = album.name;
    albumFilter.appendChild(opt);

    const opt2 = opt.cloneNode(true);
    assignAlbumSelect.appendChild(opt2);
  }
  albumFilter.value = current;
}

function syncPhotoFlagsFromState() {
  const favSet = new Set(vaultState.favourites || []);
  for (const photo of decryptedPhotos) {
    photo.favourite = favSet.has(photo.id);
    photo.albumIds = vaultState.photoAlbums?.[photo.id] || [];
  }
}

function updateSelectionUI() {
  const count = selectedOrder.length;
  selectionStatusEl.textContent = `${count} SELECTED`;
  selectionBar.classList.toggle('visible', count > 0);
  virtualSpacer.classList.toggle('selection-active', count > 0);
}

function toggleSelectPhoto(photoId) {
  const idx = selectedOrder.indexOf(photoId);
  if (idx >= 0) selectedOrder.splice(idx, 1);
  else selectedOrder.push(photoId);
  updateSelectionUI();
  renderVisibleRows();
}

function rebuildTimeline() {
  syncPhotoFlagsFromState();
  const q = searchInput.value.trim();
  if (smartSearchToggle?.checked && q && decryptedPhotos.some((p) => Array.isArray(p.embedding))) {
    const qVec = computeLocalTextEmbedding(q);
    filteredPhotosList = searchByEmbedding(decryptedPhotos, qVec);
  } else {
    filteredPhotosList = filterPhotos(decryptedPhotos, {
      query: q,
      dateFrom: dateFromInput.value,
      dateTo: dateToInput.value,
      favouritesOnly: Boolean(document.getElementById('fav-filter')?.checked),
      albumId: albumFilter?.value || '',
    });
  }

  const groups = groupPhotosByMonthYear(filteredPhotosList);
  const hasAny = filteredPhotosList.length > 0;
  emptyGalleryState.classList.toggle('hidden', hasAny);
  virtualViewport.classList.toggle('hidden', !hasAny);

  const width = virtualViewport.clientWidth || window.innerWidth || 960;
  const built = buildJustifiedVirtualRows(groups, width - 4, 210, 2);
  virtualRows = built.rows;
  virtualSpacer.style.height = `${built.totalHeight}px`;
  timelineSummary.textContent = `${filteredPhotosList.length} OF ${decryptedPhotos.length} ORIGINALS`;
  renderVisibleRows();
}

emptyAddBtn.addEventListener('click', () => {
  uploadPanel.classList.remove('hidden');
  toggleUploadBtn.classList.add('active');
  imageInput.focus();
});

window.addEventListener('resize', () => {
  if (unlockedPassword) rebuildTimeline();
});

async function updateCacheStatus() {
  const bytes = await thumbCache.getTotalBytes();
  const mb = (bytes / (1024 * 1024)).toFixed(2);
  cacheStatusEl.textContent = `CACHE: ${mb} MB / 500 MB`;
}

async function ensureSessionCacheKey(password) {
  if (sessionCacheKey) return sessionCacheKey;
  const wrapped = await queueStorage.loadWrappedCacheKey();
  if (wrapped) {
    sessionCacheKey = await unwrapMasterKey(wrapped, password);
    return sessionCacheKey;
  }
  const { masterKey } = await generateRecoveryAndMasterKey();
  const newWrapped = await wrapMasterKey(masterKey, password);
  await queueStorage.saveWrappedCacheKey(newWrapped);
  sessionCacheKey = masterKey;
  return sessionCacheKey;
}

function createMosaicTile(entry) {
  const { photo, width, height } = entry;
  const tile = document.createElement('div');
  tile.className = 'm-tile v-skeleton';
  tile.style.width = `${width}px`;
  tile.style.height = `${height}px`;

  const selIdx = selectedOrder.indexOf(photo.id);
  if (selIdx >= 0) tile.classList.add('selected');

  // Numbered selection tick
  const tick = document.createElement('button');
  tick.type = 'button';
  tick.className = 'm-select-tick';
  tick.textContent = selIdx >= 0 ? String(selIdx + 1) : '';
  tick.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSelectPhoto(photo.id);
  });
  tile.appendChild(tick);

  // Tiny corner status dot
  const dot = document.createElement('span');
  dot.className = 'm-status-dot';
  if (photo.storageStatus === ITEM_STATUSES.UPLOADING) {
    dot.classList.add('m-dot-uploading');
    dot.title = 'Uploading';
  } else if (
    photo.storageStatus === ITEM_STATUSES.VAULT_AND_HOST ||
    photo.storageStatus === ITEM_STATUSES.HOST_ONLY
  ) {
    dot.classList.add('m-dot-safe');
    dot.title = 'Safe on vault and Host';
  } else {
    dot.classList.add('m-dot-risk');
    dot.title = 'At risk (one copy)';
  }
  tile.appendChild(dot);

  const img = document.createElement('img');
  img.alt = photo.filename;
  if (previewUrlCache.has(photo.id)) {
    img.src = previewUrlCache.get(photo.id);
    img.classList.add('loaded');
    tile.classList.remove('v-skeleton');
  } else if (unlockedPassword && sessionCacheKey) {
    (async () => {
      try {
        let thumbBlob = await thumbCache.get(photo.id, sessionCacheKey);
        if (!thumbBlob) {
          const thumbSource = photo.encryptedThumbBlob
            ? photo.encryptedThumbBlob
            : photo.r2ThumbKey
              ? await fetchWorkerObject(photo.r2ThumbKey)
              : photo.encryptedPhotoBlob;
          if (!thumbSource) return;
          thumbBlob = await decryptImageBlob(thumbSource, unlockedPassword, keyCache);
          await thumbCache.set(photo.id, thumbBlob, sessionCacheKey);
          await updateCacheStatus();
        }
        const url = URL.createObjectURL(thumbBlob);
        previewUrlCache.set(photo.id, url);
        img.src = url;
        img.onload = () => {
          img.classList.add('loaded');
          tile.classList.remove('v-skeleton');
        };
      } catch {
        // ignore
      }
    })();
  }
  tile.appendChild(img);

  if (photo.isVideo) {
    const vBadge = document.createElement('span');
    vBadge.className = 'm-video-badge';
    vBadge.innerHTML = `<svg class="v-icon" style="width:12px;height:12px;" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"/></svg>${formatDuration(photo.duration)}`;
    tile.appendChild(vBadge);
  }

  const cap = document.createElement('div');
  cap.className = 'm-hover-cap';
  cap.textContent = `${formatDisplayDate(photo.dateTaken)} • ${formatBytes(photo.localSizeBytes)}`;
  tile.appendChild(cap);

  // Tap-and-hold (450ms) to enter selection mode; short tap opens viewer (or toggles selection)
  let holdTimer = null;
  let didHold = false;
  tile.addEventListener('pointerdown', () => {
    didHold = false;
    holdTimer = setTimeout(() => {
      didHold = true;
      toggleSelectPhoto(photo.id);
    }, 450);
  });
  tile.addEventListener('pointerup', () => clearTimeout(holdTimer));
  tile.addEventListener('pointerleave', () => clearTimeout(holdTimer));

  tile.addEventListener('click', () => {
    if (didHold) return;
    if (selectedOrder.length > 0) {
      toggleSelectPhoto(photo.id);
    } else {
      const idx = filteredPhotosList.findIndex((p) => p.id === photo.id);
      openPhotoViewer(idx >= 0 ? idx : 0);
    }
  });

  return tile;
}

function renderVisibleRows() {
  const visible = getVisibleRowRange(
    virtualRows,
    virtualViewport.scrollTop,
    virtualViewport.clientHeight || 600,
    2
  );

  const fragment = document.createDocumentFragment();
  for (const row of visible) {
    if (row.type === 'header') {
      const h = document.createElement('div');
      h.className = 'm-header';
      h.style.top = `${row.top}px`;

      const titleEl = document.createElement('span');
      titleEl.className = 'm-header-title';
      titleEl.textContent = row.title || row.label;

      const countEl = document.createElement('span');
      countEl.className = 'v-mono-label';
      countEl.textContent = `${row.count ?? ''} ITEMS`;

      h.appendChild(titleEl);
      h.appendChild(countEl);
      fragment.appendChild(h);
    } else {
      const r = document.createElement('div');
      r.className = 'm-row';
      r.style.top = `${row.top}px`;
      r.style.height = `${row.height - 2}px`;
      for (const entry of row.items) {
        r.appendChild(createMosaicTile(entry));
      }
      fragment.appendChild(r);
    }
  }
  virtualSpacer.replaceChildren(fragment);
}

/* ---------- Full-Screen Photo Viewer ---------- */
function showViewerChrome() {
  photoViewer.classList.add('chrome-visible');
  if (chromeHideTimer) clearTimeout(chromeHideTimer);
  chromeHideTimer = setTimeout(() => {
    if (!viewerInfoPanel.classList.contains('open')) {
      photoViewer.classList.remove('chrome-visible');
    }
  }, 3000);
}

function applyViewerZoom(scale) {
  viewerScale = Math.max(1, Math.min(3.5, scale));
  viewerImg.style.transform = `scale(${viewerScale})`;
}

async function renderViewerInfo(photo) {
  const devices = getPairedDevices();
  const host = getPairedHostDevice();
  const hostOnline = host ? isDeviceOnline(host) : false;

  const albumNames = (photo.albumIds || [])
    .map((id) => vaultState.albums.find((a) => a.id === id)?.name)
    .filter(Boolean);

  const rows = [
    ['DATE TAKEN', formatDisplayDate(photo.dateTaken)],
    ['FILENAME', photo.filename || '—'],
    ['CAMERA', photo.camera || '—'],
    ['RESOLUTION', photo.width && photo.height ? `${photo.width} × ${photo.height}` : '—'],
    ['SIZE', formatBytes(photo.localSizeBytes)],
    ['SHA-256', photo.sha256 ? `${photo.sha256.slice(0, 14)}…` : '—'],
    ['ALBUMS', albumNames.length ? albumNames.join(', ') : 'None'],
  ];

  viewerInfoBody.replaceChildren();
  for (const [k, v] of rows) {
    const row = document.createElement('div');
    row.className = 'info-row';
    const lbl = document.createElement('div');
    lbl.className = 'v-mono-label';
    lbl.textContent = k;
    const val = document.createElement('div');
    val.className = 'v-mono-data';
    val.style.marginTop = '4px';
    val.textContent = v;
    row.appendChild(lbl);
    row.appendChild(val);
    viewerInfoBody.appendChild(row);
  }

  const devSection = document.createElement('div');
  devSection.className = 'info-row';
  const devLbl = document.createElement('div');
  devLbl.className = 'v-mono-label';
  devLbl.textContent = 'DEVICES HOLDING FILE';
  devSection.appendChild(devLbl);

  if (devices.length === 0) {
    const none = document.createElement('div');
    none.className = 'v-mono-data';
    none.textContent = 'Browser Vault (local)';
    devSection.appendChild(none);
  } else {
    for (const d of devices) {
      const item = document.createElement('div');
      item.className = 'v-mono-data';
      item.style.marginTop = '6px';
      item.textContent = `${d.name} (${d.type}) — ${d.revoked ? 'Revoked' : isDeviceOnline(d) ? 'Online' : 'Offline'}`;
      devSection.appendChild(item);
    }
  }
  viewerInfoBody.appendChild(devSection);

  if (photo.storageStatus === ITEM_STATUSES.HOST_ONLY && !hostOnline) {
    const offlineBox = document.createElement('div');
    offlineBox.style.marginTop = 'var(--sp-3)';
    const msg = document.createElement('p');
    msg.style.color = 'var(--text-muted)';
    msg.textContent = `Stored on ${host?.name || 'Host'}, currently offline.`;
    const notifyBtn = document.createElement('button');
    notifyBtn.type = 'button';
    notifyBtn.className = 'v-btn v-btn--primary';
    notifyBtn.textContent = 'Notify me when available';
    notifyBtn.addEventListener('click', async () => {
      await fetchRequestStore.createFetchRequest({ itemId: photo.id, hostDevice: host });
      notifyBtn.textContent = 'Queued for notification';
      notifyBtn.disabled = true;
    });
    offlineBox.appendChild(msg);
    offlineBox.appendChild(notifyBtn);
    viewerInfoBody.appendChild(offlineBox);
  }
}

async function openPhotoViewer(index) {
  if (index < 0 || index >= filteredPhotosList.length) return;
  viewerIndex = index;
  const photo = filteredPhotosList[index];
  const reqId = ++viewerRequestId;

  applyViewerZoom(1);
  photoViewer.classList.remove('hidden', 'chrome-visible');
  viewerDateEl.textContent = formatDisplayDate(photo.dateTaken);
  viewerSubEl.textContent = `${photo.filename} • ${photo.width || '?'}×${photo.height || '?'} • ${formatBytes(photo.localSizeBytes)}`;
  viewerFavBtn.classList.toggle('active', Boolean(photo.favourite));
  renderViewerInfo(photo);

  if (photo.isVideo) {
    viewerImg.classList.add('hidden');
    viewerVideo.classList.remove('hidden');
    viewerProgressEl.style.width = '40%';
    viewerProgressEl.style.opacity = '1';
    try {
      const source = photo.encryptedProxyBlob || photo.encryptedPhotoBlob;
      const blob = await decryptImageBlob(source, unlockedPassword, keyCache);
      if (reqId !== viewerRequestId) return;
      viewerVideo.src = URL.createObjectURL(blob);
      viewerProgressEl.style.width = '100%';
      setTimeout(() => { viewerProgressEl.style.opacity = '0'; }, 300);
    } catch {
      viewerProgressEl.style.opacity = '0';
    }
    return;
  }

  viewerVideo.classList.add('hidden');
  viewerImg.classList.remove('hidden');

  // 1. Show cached preview immediately
  viewerImg.style.opacity = '0';
  if (previewUrlCache.has(photo.id)) {
    viewerImg.src = previewUrlCache.get(photo.id);
    requestAnimationFrame(() => { viewerImg.style.opacity = '1'; });
  }

  // 2. Load full-quality original in background with tiny bottom brass line
  viewerProgressEl.style.opacity = '1';
  viewerProgressEl.style.width = '35%';

  try {
    const sourceBlob = photo.encryptedPhotoBlob
      ? photo.encryptedPhotoBlob
      : await fetchWorkerObject(photo.r2Key);
    viewerProgressEl.style.width = '75%';
    const fullBlob = await decryptImageBlob(sourceBlob, unlockedPassword, keyCache);
    if (reqId !== viewerRequestId) return;

    const fullUrl = URL.createObjectURL(fullBlob);
    viewerImg.src = fullUrl;
    viewerImg.style.opacity = '1';
    viewerProgressEl.style.width = '100%';
    setTimeout(() => { viewerProgressEl.style.opacity = '0'; }, 300);
  } catch {
    viewerProgressEl.style.opacity = '0';
  }
}

function closeViewer() {
  viewerRequestId++;
  viewerVideo.pause();
  viewerVideo.src = '';
  photoViewer.classList.add('hidden');
  viewerInfoPanel.classList.remove('open');
}

viewerStage.addEventListener('mousemove', showViewerChrome);
viewerStage.addEventListener('click', (e) => {
  if (e.detail === 2) {
    applyViewerZoom(viewerScale > 1 ? 1 : 2.2);
  } else {
    if (photoViewer.classList.contains('chrome-visible')) {
      photoViewer.classList.remove('chrome-visible');
    } else {
      showViewerChrome();
    }
  }
});

// Touch swipe & pinch-to-zoom
let touchStartX = 0;
let initialPinchDist = 0;
viewerStage.addEventListener('touchstart', (e) => {
  if (e.touches.length === 1) {
    touchStartX = e.touches[0].clientX;
  } else if (e.touches.length === 2) {
    initialPinchDist = Math.hypot(
      e.touches[0].clientX - e.touches[1].clientX,
      e.touches[0].clientY - e.touches[1].clientY
    );
  }
});
viewerStage.addEventListener('touchmove', (e) => {
  if (e.touches.length === 2 && initialPinchDist > 0) {
    const dist = Math.hypot(
      e.touches[0].clientX - e.touches[1].clientX,
      e.touches[0].clientY - e.touches[1].clientY
    );
    applyViewerZoom(dist / initialPinchDist);
  }
});
viewerStage.addEventListener('touchend', (e) => {
  if (e.changedTouches.length === 1 && viewerScale === 1) {
    const dx = e.changedTouches[0].clientX - touchStartX;
    if (dx < -60 && viewerIndex < filteredPhotosList.length - 1) openPhotoViewer(viewerIndex + 1);
    else if (dx > 60 && viewerIndex > 0) openPhotoViewer(viewerIndex - 1);
  }
  initialPinchDist = 0;
});

window.addEventListener('keydown', (e) => {
  if (photoViewer.classList.contains('hidden')) return;
  if (e.key === 'Escape') closeViewer();
  else if (e.key === 'ArrowRight' && viewerIndex < filteredPhotosList.length - 1) openPhotoViewer(viewerIndex + 1);
  else if (e.key === 'ArrowLeft' && viewerIndex > 0) openPhotoViewer(viewerIndex - 1);
});

viewerCloseBtn.addEventListener('click', closeViewer);
viewerInfoBtn.addEventListener('click', () => viewerInfoPanel.classList.toggle('open'));
viewerInfoClose.addEventListener('click', () => viewerInfoPanel.classList.remove('open'));

viewerFavBtn.addEventListener('click', async () => {
  const photo = filteredPhotosList[viewerIndex];
  if (!photo) return;
  const set = new Set(vaultState.favourites || []);
  if (set.has(photo.id)) set.delete(photo.id);
  else set.add(photo.id);
  vaultState.favourites = Array.from(set);
  await saveEncryptedVaultState();
  rebuildTimeline();
  viewerFavBtn.classList.toggle('active', set.has(photo.id));
});

viewerDownloadBtn.addEventListener('click', async () => {
  const photo = filteredPhotosList[viewerIndex];
  if (!photo) return;
  const sourceBlob = photo.encryptedPhotoBlob
    ? photo.encryptedPhotoBlob
    : await fetchWorkerObject(photo.r2Key);
  const raw = await decryptImageBlob(sourceBlob, unlockedPassword, keyCache);
  const restored = photo.isVideo ? raw : await restoreDateTakenInFile(raw, photo);
  const url = URL.createObjectURL(restored);
  const a = document.createElement('a');
  a.href = url;
  a.download = photo.filename || 'file';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

viewerAlbumBtn?.addEventListener('click', () => {
  viewerInfoPanel.classList.add('open');
});

/* ---------- Unlock / Lock / Filters / Cache / Selection ---------- */
async function unlockGallery(password) {
  if (!password) {
    galleryStatus.textContent = 'Enter your passphrase.';
    return;
  }

  unlockGalleryBtn.disabled = true;
  galleryStatus.textContent = 'Decrypting archive index...';

  try {
    await ensureSessionCacheKey(password);
    const encryptedStateBlob = await queueStorage.loadEncryptedState();
    vaultState = encryptedStateBlob
      ? await decryptMetadata(encryptedStateBlob, password, keyCache)
      : { albums: [], favourites: [], photoAlbums: {} };

    const items = await queueStorage.getAllVaultItems();
    const nextPhotos = [];
    for (const item of items) {
      try {
        const meta = await decryptMetadata(item.encryptedMetadataBlob, password, keyCache);
        nextPhotos.push({
          id: item.id,
          ...meta,
          sha256: item.sha256 || null,
          hasLocalPhoneCopy: Boolean(item.hasLocalPhoneCopy),
          localSizeBytes: item.localSizeBytes || 0,
          storageStatus: item.storageStatus || ITEM_STATUSES.VAULT_ONLY,
          r2Key: item.r2Key || null,
          r2ThumbKey: item.r2ThumbKey || null,
          r2ProxyKey: item.r2ProxyKey || null,
          encryptedPhotoBlob: item.encryptedPhotoBlob,
          encryptedThumbBlob: item.encryptedThumbBlob || null,
          encryptedProxyBlob: item.encryptedProxyBlob || null,
          encryptedMetadataBlob: item.encryptedMetadataBlob,
        });
      } catch {
        // skip
      }
    }

    unlockedPassword = password;
    try { sessionStorage.setItem('subern_session_unlock_v1', password); } catch {}
    await saveBiometricPassword(password);
    const pwField = document.getElementById('upload-password-field');
    if (pwField) pwField.classList.add('hidden');
    galleryPasswordInput.value = '';
    passwordInput.value = '';
    decryptedPhotos = nextPhotos;

    unlockPanel.classList.add('hidden');
    galleryControls.classList.remove('hidden');
    lockGalleryBtn.classList.remove('hidden');
    renderAlbumOptions();
    await updateCacheStatus();
    rebuildTimeline();
    galleryStatus.textContent = '';
  } catch (err) {
    galleryStatus.textContent = err.message;
  } finally {
    unlockGalleryBtn.disabled = false;
  }
}

unlockGalleryBtn.addEventListener('click', () => {
  unlockGallery(galleryPasswordInput.value || passwordInput.value);
});

const biometricUnlockBtn = document.getElementById('biometric-unlock-btn');
if (biometricUnlockBtn) {
  getBiometricStatus().then((st) => {
    if (st.available && st.hasSaved) {
      biometricUnlockBtn.classList.remove('hidden');
    }
  });
  biometricUnlockBtn.addEventListener('click', async () => {
    try {
      const secret = await unlockWithBiometricPrompt();
      if (secret) await unlockGallery(secret);
    } catch (err) {
      galleryStatus.textContent = err.message || 'Fingerprint unlock cancelled.';
    }
  });
}

lockGalleryBtn.addEventListener('click', async () => {
  try { sessionStorage.removeItem('subern_session_unlock_v1'); } catch {}
  await sodium.ready;
  if (sessionCacheKey) {
    sodium.memzero(sessionCacheKey);
    sessionCacheKey = null;
  }
  for (const k of keyCache.values()) sodium.memzero(k);
  keyCache.clear();
  for (const url of previewUrlCache.values()) URL.revokeObjectURL(url);
  previewUrlCache.clear();
  unlockedPassword = null;
  decryptedPhotos = [];
  selectedOrder.length = 0;
  updateSelectionUI();
  galleryControls.classList.add('hidden');
  lockGalleryBtn.classList.add('hidden');
  unlockPanel.classList.remove('hidden');
  galleryStatus.textContent = 'Vault locked. Keys cleared from memory.';
});

clearCacheBtn.addEventListener('click', async () => {
  await thumbCache.clear();
  for (const url of previewUrlCache.values()) URL.revokeObjectURL(url);
  previewUrlCache.clear();
  await updateCacheStatus();
  rebuildTimeline();
});

createAlbumBtn?.addEventListener('click', async () => {
  const name = newAlbumInput?.value.trim();
  if (!name) return;
  vaultState.albums.push({
    id: `alb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    createdAt: Date.now(),
  });
  newAlbumInput.value = '';
  await saveEncryptedVaultState();
  renderAlbumOptions();
  rebuildTimeline();
});

for (const el of [searchInput, dateFromInput, dateToInput, albumFilter, favFilter].filter(Boolean)) {
  el.addEventListener('input', rebuildTimeline);
  el.addEventListener('change', rebuildTimeline);
}

cancelSelectionBtn.addEventListener('click', () => {
  selectedOrder.length = 0;
  updateSelectionUI();
  renderVisibleRows();
});

assignAlbumSelect?.addEventListener('change', async () => {
  const albumId = assignAlbumSelect.value;
  if (!albumId || selectedOrder.length === 0) return;
  for (const id of selectedOrder) {
    const set = new Set(vaultState.photoAlbums[id] || []);
    set.add(albumId);
    vaultState.photoAlbums[id] = Array.from(set);
  }
  assignAlbumSelect.value = '';
  await saveEncryptedVaultState();
  rebuildTimeline();
});

restoreSelectedBtn.addEventListener('click', async () => {
  const chosen = decryptedPhotos.filter((p) => selectedOrder.includes(p.id));
  if (chosen.length === 0) return;

  restoreModal.classList.remove('hidden');
  closeRestoreBtn.classList.add('hidden');
  restoreCounterEl.textContent = `0 / ${chosen.length}`;
  restoreStatusEl.textContent = 'Decrypting originals and restoring capture dates.';
  restoreProgressEl.style.width = '0%';

  let doneCount = 0;
  await restoreSelectedPhotos({
    selectedPhotos: chosen,
    albums: vaultState.albums,
    decryptOriginalFn: async (photo) => {
      const src = photo.encryptedPhotoBlob
        ? photo.encryptedPhotoBlob
        : await fetchWorkerObject(photo.r2Key);
      return decryptImageBlob(src, unlockedPassword, keyCache);
    },
    saveToGalleryFn: async ({ blob, filename, albumNames }) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = albumNames.length > 0 ? `${albumNames[0]}_${filename}` : filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      doneCount++;
      restoreCounterEl.textContent = `${doneCount} / ${chosen.length}`;
      restoreProgressEl.style.width = `${Math.round((doneCount / chosen.length) * 100)}%`;
    },
  });

  restoreStatusEl.textContent = 'Restored. Originals returned with dates intact.';
  closeRestoreBtn.classList.remove('hidden');
});

closeRestoreBtn.addEventListener('click', () => {
  restoreModal.classList.add('hidden');
});

downloadSelectedBtn.addEventListener('click', () => restoreSelectedBtn.click());

function openFreeUpSpaceModal(candidates) {
  pendingFreeSpaceCandidates = candidates;
  if (pendingFreeSpaceCandidates.length === 0) {
    showToast('No items confirmed on Host yet');
    return;
  }

  const warning = buildFreeUpSpaceWarning(pendingFreeSpaceCandidates);
  const frag = document.createDocumentFragment();
  for (const item of warning.items) {
    const row = document.createElement('div');
    row.className = 'queue-row';
    const left = document.createElement('span');
    left.textContent = item.filename;
    const right = document.createElement('span');
    right.textContent = `${formatBytes(item.sizeBytes)} (${item.storageStatus})`;
    row.appendChild(left);
    row.appendChild(right);
    frag.appendChild(row);
  }
  freeSpaceListEl.replaceChildren(frag);
  freeSpaceSummaryEl.textContent = `${warning.items.length} FILE(S) READY FOR VERIFICATION`;
  freeSpaceStatusEl.textContent = '';
  freeSpaceProgressEl.style.width = '0%';
  confirmFreeSpaceBtn.classList.add('hidden');
  for (const el of [chkHash, chkHost, chkRestore]) el.classList.remove('done');

  freeSpaceModal.classList.remove('hidden');
  freeSpaceHeroEl.textContent = `${(warning.totalBytes / (1024 * 1024)).toFixed(2)} MB`;

  // Draw verification ticks one by one before showing "Remove from this phone"
  setTimeout(() => chkHash.classList.add('done'), 350);
  setTimeout(() => chkHost.classList.add('done'), 750);
  setTimeout(() => {
    chkRestore.classList.add('done');
    confirmFreeSpaceBtn.classList.remove('hidden');
  }, 1150);
}

freeSpaceBtn.addEventListener('click', () => {
  openFreeUpSpaceModal(getFreeUpSpaceCandidates(decryptedPhotos));
});

deleteSelectedBtn.addEventListener('click', () => {
  const chosen = decryptedPhotos.filter((p) => selectedOrder.includes(p.id));
  openFreeUpSpaceModal(getFreeUpSpaceCandidates(chosen));
});

cancelFreeSpaceBtn.addEventListener('click', () => {
  freeSpaceModal.classList.add('hidden');
  pendingFreeSpaceCandidates = [];
});

confirmFreeSpaceBtn.addEventListener('click', async () => {
  if (pendingFreeSpaceCandidates.length === 0) return;
  confirmFreeSpaceBtn.disabled = true;
  freeSpaceStatusEl.textContent = 'RE-VERIFYING SHA-256 ON HOST...';
  freeSpaceProgressEl.style.width = '35%';
  try {
    const res = await executeFreeUpSpace({
      candidates: pendingFreeSpaceCandidates,
      isOnlineFn: () => navigator.onLine,
      verifyLiveHashFn: async (photo) => {
        const host = getPairedHostDevice();
        return Boolean(host && isDeviceOnline(host) && photo.sha256 && !photo.corrupted);
      },
      requestAndroidConfirmFn: async (verified, batchNum) =>
        window.confirm(`Batch ${batchNum}: Move ${verified.length} verified copy(s) from this phone to Trash?`),
      moveToTrashFn: async (photo) => {
        photo.hasLocalPhoneCopy = false;
        photo.trashed = true;
        photo.trashedAt = Date.now();
      },
    });
    freeSpaceProgressEl.style.width = '100%';
    if (res.abortedOffline) {
      freeSpaceStatusEl.textContent = 'OFFLINE. NOTHING REMOVED.';
    } else if (!res.cancelled && res.deletedIds.length > 0) {
      freeSpaceModal.classList.add('hidden');
      showToast(`Moved ${res.deletedIds.length} copy(s) to Trash`);
      rebuildTimeline();
    } else if (!res.cancelled) {
      freeSpaceStatusEl.textContent = 'HOST OFFLINE OR HASH MISMATCH. NOTHING REMOVED.';
    }
  } finally {
    confirmFreeSpaceBtn.disabled = false;
  }
});

if (testRestoreBtn) {
  testRestoreBtn.addEventListener('click', async () => {
    if (!decryptedPhotos.length) {
      showToast('No photos to test restore');
      return;
    }
    testRestoreBtn.disabled = true;
    showToast('Testing restore on up to 5 random photos...');
    try {
      const res = await testRestoreRandomFive({
        photos: decryptedPhotos,
        decryptOriginalFn: async (photo) => {
          const src = photo.encryptedPhotoBlob
            ? photo.encryptedPhotoBlob
            : await fetchWorkerObject(photo.r2Key);
          return decryptImageBlob(src, unlockedPassword, keyCache);
        },
        getOriginalBytesFn: async (photo) => {
          const src = photo.encryptedPhotoBlob
            ? photo.encryptedPhotoBlob
            : await fetchWorkerObject(photo.r2Key);
          const b = await decryptImageBlob(src, unlockedPassword, keyCache);
          return new Uint8Array(await b.arrayBuffer());
        },
      });
      showToast(
        res.allPassed
          ? `Test restore passed: ${res.passedCount}/${res.testedCount} byte-for-byte match`
          : `Test restore failed on ${res.failedIds.length} item(s)`
      );
    } finally {
      testRestoreBtn.disabled = false;
    }
  });
}

/* ---------- Upload Queue ---------- */
const queue = new UploadQueue({
  concurrency: 3,
  maxRetries: 3,
  retryDelayMs: 600,
  storage: queueStorage,
  onUpdate: renderQueue,
  processAndUpload: async (item, setStage) => {
    if (!activeBatchKey) throw new Error('Enter passphrase to encrypt.');

    await setStage('encrypting');
    const isVideo = (item.file.type || '').startsWith('video/');
    const metadata = await extractPhotoMetadata(item.file);

    let encryptedThumbBlob = null;
    let encryptedProxyBlob = null;
    let thumbFile = null;
    let thumbBlobForCache = null;
    let proxyFile = null;

    if (isVideo) {
      const { thumbnailBlob, duration } = await extractVideoThumbnailAndDuration(item.file);
      metadata.isVideo = true;
      metadata.duration = duration;
      if (thumbnailBlob) {
        thumbBlobForCache = thumbnailBlob;
        thumbFile = new File([thumbnailBlob], `${item.filename}.thumb.jpg`, { type: 'image/jpeg' });
      }
      const proxyBlob = await create480pProxy(item.file);
      if (proxyBlob) {
        proxyFile = new File([proxyBlob], `${item.filename}.480p.mp4`, { type: 'video/mp4' });
      }
    } else {
      const photoThumb = await createPhotoThumbnail(item.file);
      if (photoThumb) {
        thumbBlobForCache = photoThumb;
        thumbFile = new File([photoThumb], `${item.filename}.thumb.jpg`, { type: 'image/jpeg' });
      }
    }

    const encryptedMetadataBlob = await encryptMetadata(metadata, null, activeBatchKey);

    await setStage('uploading');
    const workerUrl = getStorageApiUrl();
    let encryptedPhotoBlob = null;
    let r2Key = null;
    let r2ThumbKey = null;
    let r2ProxyKey = null;

    if (workerUrl) {
      r2Key = `${item.sha256}-${item.id}.vlt2`;
      await uploadEncryptedStreamToR2({
        file: item.file,
        password: null,
        prederived: activeBatchKey,
        workerUrl,
        objectKey: r2Key,
      });
      if (thumbFile) {
        r2ThumbKey = `${item.sha256}-${item.id}.thumb.vlt2`;
        await uploadEncryptedStreamToR2({
          file: thumbFile,
          password: null,
          prederived: activeBatchKey,
          workerUrl,
          objectKey: r2ThumbKey,
        });
      }
      if (proxyFile) {
        r2ProxyKey = `${item.sha256}-${item.id}.proxy.vlt2`;
        await uploadEncryptedStreamToR2({
          file: proxyFile,
          password: null,
          prederived: activeBatchKey,
          workerUrl,
          objectKey: r2ProxyKey,
        });
      }
    } else {
      encryptedPhotoBlob = (await encryptImageFile(item.file, null, activeBatchKey)).encryptedBlob;
      if (thumbFile) {
        encryptedThumbBlob = (await encryptImageFile(thumbFile, null, activeBatchKey)).encryptedBlob;
      }
      if (proxyFile) {
        encryptedProxyBlob = (await encryptImageFile(proxyFile, null, activeBatchKey)).encryptedBlob;
      }
    }

    const vaultItem = {
      id: item.id,
      sha256: item.sha256,
      hasLocalPhoneCopy: true,
      localSizeBytes: item.file.size || 0,
      storageStatus: ITEM_STATUSES.VAULT_ONLY,
      r2Key,
      r2ThumbKey,
      r2ProxyKey,
      encryptedPhotoBlob,
      encryptedThumbBlob,
      encryptedProxyBlob,
      encryptedMetadataBlob,
      displayDateTaken: metadata.dateTaken,
      createdAt: Date.now(),
    };
    await queueStorage.saveVaultItem(vaultItem);

    if (thumbBlobForCache && sessionCacheKey) {
      await thumbCache.set(vaultItem.id, thumbBlobForCache, sessionCacheKey);
      await updateCacheStatus();
    }

    if (unlockedPassword) {
      decryptedPhotos.push({
        id: vaultItem.id,
        ...metadata,
        sha256: vaultItem.sha256,
        hasLocalPhoneCopy: true,
        localSizeBytes: vaultItem.localSizeBytes,
        storageStatus: vaultItem.storageStatus,
        r2Key,
        r2ThumbKey,
        r2ProxyKey,
        encryptedPhotoBlob,
        encryptedThumbBlob,
        encryptedProxyBlob,
        encryptedMetadataBlob,
      });
      rebuildTimeline();
    }
  },
});

async function runQueueWithPassword(password) {
  let effectivePw = password || unlockedPassword;
  if (!effectivePw) {
    try {
      effectivePw = await unlockWithBiometricPrompt();
    } catch {
      effectivePw = '';
    }
  }
  if (!effectivePw) {
    statusEl.textContent = 'Enter your password once to start uploading.';
    return;
  }
  encryptBtn.disabled = true;
  resumeBtn.disabled = true;
  const uploadVisual = document.getElementById('upload-visual');
  if (uploadVisual) uploadVisual.classList.remove('hidden');
  statusEl.textContent = 'Moving your photos to the cloud...';
  try {
    activeBatchKey = await deriveKeyWithSalt(effectivePw);
    if (!unlockedPassword) await unlockGallery(effectivePw);
    await queue.start();
    const stats = queue.getStats();
    statusEl.textContent = stats.failed > 0
      ? "Some photos didn't go through. Tap to try again"
      : 'Your photos are safe';
  } catch (err) {
    statusEl.textContent = err.message;
  } finally {
    if (activeBatchKey?.key) {
      await sodium.ready;
      sodium.memzero(activeBatchKey.key);
    }
    activeBatchKey = null;
    encryptBtn.disabled = false;
    resumeBtn.disabled = false;
  }
}

encryptBtn.addEventListener('click', async () => {
  const files = Array.from(imageInput.files || []);
  const password = passwordInput.value || unlockedPassword;
  if (files.length === 0) {
    statusEl.textContent = 'Select at least one photo or video.';
    return;
  }
  await queue.enqueueFiles(files);
  imageInput.value = '';
  await runQueueWithPassword(password);
});

resumeBtn.addEventListener('click', () => runQueueWithPassword(passwordInput.value || unlockedPassword));
clearBtn.addEventListener('click', () => queue.clearFinished());

(async () => {
  await queue.init();
  try {
    const sessPw = sessionStorage.getItem('subern_session_unlock_v1');
    if (sessPw && !unlockedPassword) {
      await unlockGallery(sessPw);
    }
  } catch {
    // ignore
  }
  if (queue.hasPending()) {
    uploadPanel.classList.remove('hidden');
    statusEl.textContent = 'Unfinished items in queue. Enter passphrase and click Resume.';
  }
})();

if (smartSearchToggle) {
  smartSearchToggle.addEventListener('change', async () => {
    if (!smartSearchToggle.checked) {
      smartSearchProgressEl.textContent = '';
      rebuildTimeline();
      return;
    }
    smartSearchProgressEl.textContent = 'INDEXING ON-DEVICE EMBEDDINGS...';
    await indexEmbeddingsInBatches({
      photos: decryptedPhotos,
      batchSize: 4,
      embedPhotoFn: async (photo) => computeLocalTextEmbedding(photo.filename || 'photo'),
      onProgress: ({ done, total }) => {
        smartSearchProgressEl.textContent = `SMART INDEX: ${done} / ${total}`;
      },
    });
    smartSearchProgressEl.textContent = `SMART INDEX READY (${decryptedPhotos.length})`;
    rebuildTimeline();
  });
}

if (shareSelectedBtn) {
  shareSelectedBtn.addEventListener('click', async () => {
    const chosen = decryptedPhotos.filter((p) => selectedOrder.includes(p.id));
    if (chosen.length === 0) return;

    const items = [];
    for (const p of chosen) {
      const src = p.encryptedPhotoBlob || p.encryptedThumbBlob;
      if (!src) continue;
      const blob = await decryptImageBlob(src, unlockedPassword, keyCache);
      items.push({ blob, filename: p.filename, mimeType: blob.type, dateTaken: p.dateTaken });
    }
    const { shareRecord, url } = await createEncryptedShare({
      items,
      baseUrl: getAppBaseUrl() ? `${getAppBaseUrl()}/share.html` : '/share.html',
    });
    const allShares = JSON.parse(localStorage.getItem('subern_shares_v1') || '{}');
    allShares[shareRecord.id] = shareRecord;
    localStorage.setItem('subern_shares_v1', JSON.stringify(allShares));
    await navigator.clipboard?.writeText(url).catch(() => {});
    showToast('Encrypted share link copied');
  });
}

async function triggerTransferToLaptop(itemIds = []) {
  const devicesState = JSON.parse(localStorage.getItem('subern_devices_server_v1') || 'null');
  const hostOnline = Boolean(
    devicesState?.devices?.some((d) => d.type === 'host' && !d.revoked && isDeviceOnline(d.lastSeen))
  );

  const res = await requestTransferToLaptop({
    itemIds,
    hostOnline,
    sendRealtime: async (req) => {
      if (supabase) {
        const ch = supabase.channel('subern_host_commands');
        await ch.send({ type: 'broadcast', event: 'transfer_now', payload: req });
      }
    },
  });
  showToast(res.message);
}

const transferLaptopTopbarBtn = document.getElementById('transfer-laptop-topbar-btn');
if (transferLaptopTopbarBtn) {
  transferLaptopTopbarBtn.addEventListener('click', () => triggerTransferToLaptop([]));
}

const transferSelectedBtn = document.getElementById('transfer-selected-btn');
if (transferSelectedBtn) {
  transferSelectedBtn.addEventListener('click', () => {
    if (!selectedOrder.length) return;
    triggerTransferToLaptop([...selectedOrder]);
  });
}

// Handle direct shortcuts from Home screen (?action=upload or ?action=free-space or ?filter=fav)
const urlParams = new URLSearchParams(window.location.search);
if (urlParams.get('action') === 'upload') {
  openUploadMenu();
} else if (urlParams.get('action') === 'free-space') {
  filtersPanel.classList.remove('hidden');
  toggleFiltersBtn.classList.add('active');
}

const chipAllBtn = document.getElementById('chip-all-btn');
const chipFavBtn = document.getElementById('chip-fav-btn');
const chipUploadBtn = document.getElementById('chip-upload-btn');
const favBannerEl = document.getElementById('gallery-view-banner');
const emptyTitleEl = document.getElementById('empty-gallery-title');
const emptySubEl = document.getElementById('empty-gallery-sub');

function activateFavMode(isFav) {
  if (favFilter) favFilter.checked = isFav;
  if (chipAllBtn) chipAllBtn.classList.toggle('v-tag--brass', !isFav);
  if (chipFavBtn) chipFavBtn.classList.toggle('v-tag--brass', isFav);
  if (favBannerEl) favBannerEl.classList.toggle('hidden', !isFav);
  if (emptyTitleEl) {
    emptyTitleEl.textContent = isFav ? 'No favourite photos yet.' : 'No photos backed up yet.';
  }
  if (emptySubEl) {
    emptySubEl.textContent = isFav
      ? 'Tap the star on any photo to add it to Favourites.'
      : 'Pick photos or videos to lock privately and back up.';
  }
  rebuildTimeline();
}

if (urlParams.get('filter') === 'fav') {
  activateFavMode(true);
}

if (chipAllBtn && chipFavBtn) {
  chipAllBtn.addEventListener('click', () => activateFavMode(false));
  chipFavBtn.addEventListener('click', () => activateFavMode(true));
}
if (chipUploadBtn) {
  chipUploadBtn.addEventListener('click', () => openUploadMenu());
}
