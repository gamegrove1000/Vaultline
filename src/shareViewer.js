import { openEncryptedShare } from './sharing.js';
import { migrateSyncStorage } from './storageMigration.js';

migrateSyncStorage();

const shareTitle = document.getElementById('share-title');
const shareStatus = document.getElementById('share-status');
const shareGrid = document.getElementById('share-grid');
const pwBox = document.getElementById('share-password-box');
const pwInput = document.getElementById('share-password-input');
const unlockBtn = document.getElementById('share-unlock-btn');

const params = new URLSearchParams(window.location.search);
const shareId = params.get('id');
const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
const fragmentKey = hashParams.get('key');

function loadShareRecord(id) {
  try {
    const all = JSON.parse(localStorage.getItem('subern_shares_v1') || '{}');
    return all[id] || null;
  } catch {
    return null;
  }
}

async function tryOpen(password = '') {
  const record = loadShareRecord(shareId);
  if (!record) {
    shareStatus.textContent = 'Share link not found or removed.';
    return;
  }
  if (record.albumName) shareTitle.textContent = record.albumName;

  try {
    const res = await openEncryptedShare({ shareRecord: record, fragmentKey, password });
    pwBox.classList.add('hidden');
    shareStatus.textContent = res.viewOnly
      ? `${res.items.length} ITEM(S) • VIEW ONLY`
      : `${res.items.length} ITEM(S)`;

    shareGrid.replaceChildren();
    for (const item of res.items) {
      const card = document.createElement('div');
      card.className = 'v-card';
      const img = document.createElement('img');
      img.className = 'share-img';
      img.src = URL.createObjectURL(item.blob);
      img.alt = item.filename;

      const meta = document.createElement('div');
      meta.className = 'v-mono-label';
      meta.style.marginTop = 'var(--sp-2)';
      meta.textContent = item.filename;

      card.appendChild(img);
      card.appendChild(meta);

      if (!res.viewOnly) {
        const dl = document.createElement('a');
        dl.className = 'v-btn';
        dl.style.marginTop = 'var(--sp-2)';
        dl.style.textDecoration = 'none';
        dl.href = img.src;
        dl.download = item.filename;
        dl.textContent = 'Download';
        card.appendChild(dl);
      }

      shareGrid.appendChild(card);
    }
  } catch (err) {
    if (err.message.includes('Password required')) {
      pwBox.classList.remove('hidden');
    }
    shareStatus.textContent = err.message;
  }
}

unlockBtn.addEventListener('click', () => tryOpen(pwInput.value));
tryOpen();
