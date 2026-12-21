import { queueStorage } from './queueStorage.js';
import { ITEM_STATUSES } from './itemStatus.js';
import { isDeviceOnline } from './deviceCrypto.js';
import { initFriendlyInteractions, animateScreenEntrance } from './smoothMotion.js';

function getTimeGreeting() {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good morning';
  if (hr < 17) return 'Good afternoon';
  return 'Good evening';
}

async function initHome() {
  initFriendlyInteractions();
  animateScreenEntrance('.v-stagger');

  const greetingEl = document.getElementById('home-greeting-text');
  if (greetingEl) greetingEl.textContent = getTimeGreeting();

  const laptopLineEl = document.getElementById('home-laptop-line');
  const laptopDotEl = document.getElementById('home-laptop-dot');
  const photoCountEl = document.getElementById('home-photo-count');
  const spaceCardEl = document.getElementById('home-space-card');

  try {
    const items = await queueStorage.getAllVaultItems();
    if (photoCountEl) {
      photoCountEl.textContent =
        items.length === 0
          ? 'No photos yet — tap Add new to start'
          : `${items.length} ${items.length === 1 ? 'photo' : 'photos'} backed up`;
    }
    const waitingCount = items.filter(
      (i) => !i.storageStatus || i.storageStatus === ITEM_STATUSES.VAULT_ONLY
    ).length;
    const safeBothCount = items.filter(
      (i) => i.storageStatus === ITEM_STATUSES.VAULT_AND_HOST
    ).length;

    const devicesState = JSON.parse(localStorage.getItem('vaultline_devices_server_v1') || 'null');
    const hostDev = devicesState?.devices?.find((d) => d.type === 'host' && !d.revoked);
    const laptopOnline = hostDev ? isDeviceOnline(hostDev.lastSeen) : false;

    if (laptopDotEl) {
      laptopDotEl.classList.toggle('v-status-dot--online', laptopOnline);
    }

    if (!laptopOnline) {
      laptopLineEl.textContent =
        'Your laptop is off. Photos will move over when it turns on.';
    } else if (waitingCount > 0) {
      laptopLineEl.textContent = `${waitingCount} ${waitingCount === 1 ? 'photo' : 'photos'} waiting for your laptop`;
    } else {
      laptopLineEl.textContent = 'Your laptop is up to date';
    }

    if (safeBothCount > 0 && spaceCardEl) {
      spaceCardEl.classList.remove('hidden');
    }
  } catch {
    laptopLineEl.textContent = 'Your laptop is off. Photos will move over when it turns on.';
  }
}

initHome();
