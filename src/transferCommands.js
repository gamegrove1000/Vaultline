import sodium from 'libsodium-wrappers-sumo';

const TRANSFER_QUEUE_KEY = 'vaultline_laptop_transfer_requests_v1';
const TRANSFER_STATUS_KEY = 'vaultline_laptop_transfer_status_v1';

/**
 * Create a signed command for the Laptop Host using this paired device's Ed25519 key.
 */
export async function createSignedTransferCommand({
  action, // 'transfer_now' | 'pause' | 'resume' | 'cancel'
  itemIds = [],
  deviceId,
  signPrivateKeyB64,
}) {
  await sodium.ready;
  const payload = JSON.stringify({
    action,
    itemIds,
    deviceId,
    timestamp: new Date().toISOString(),
  });
  const sig = sodium.crypto_sign_detached(
    new TextEncoder().encode(payload),
    sodium.from_base64(signPrivateKeyB64)
  );
  return {
    deviceId,
    payload,
    signature: sodium.to_base64(sig),
  };
}

/**
 * Format last-seen time in calm plain English.
 */
export function formatLastSeenPlain(lastSeenIso, isOnline) {
  if (isOnline) return 'Online';
  if (!lastSeenIso) return 'Offline';
  const diffMs = Math.max(0, Date.now() - new Date(lastSeenIso).getTime());
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Offline, last seen just now';
  if (mins < 60) return `Offline, last seen ${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Offline, last seen ${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const days = Math.floor(hrs / 24);
  return `Offline, last seen ${days} day${days === 1 ? '' : 's'} ago`;
}

/**
 * Queue/dispatch a "Transfer to laptop now" command.
 * Deduplicates repeat presses for items already waiting.
 * Honestly distinguishes between Online (started immediately) and Offline (waiting).
 */
export async function requestTransferToLaptop({
  itemIds = [],
  hostOnline = false,
  sendRealtime = async () => {},
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
}) {
  const existing = loadWaitingRequests(storage);
  const existingSet = new Set(existing.flatMap((r) => r.itemIds || []));
  const uniqueIds = [...new Set(itemIds)].filter((id) => !existingSet.has(id));

  if (itemIds.length > 0 && uniqueIds.length === 0) {
    return {
      status: 'duplicate_ignored',
      addedCount: 0,
      message: 'Already in the transfer queue.',
    };
  }

  const req = {
    id: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    itemIds: uniqueIds,
    allWaiting: itemIds.length === 0,
    status: hostOnline ? 'started' : 'waiting',
    createdAt: new Date().toISOString(),
  };

  if (hostOnline) {
    await sendRealtime(req);
    saveWaitingRequests([...existing, req], storage);
    return {
      status: 'started',
      addedCount: uniqueIds.length,
      message: 'Transfer started',
    };
  }

  saveWaitingRequests([...existing, req], storage);
  return {
    status: 'waiting',
    addedCount: uniqueIds.length,
    message: 'Laptop is offline. It will start the moment it is turned on and connected.',
  };
}

export function loadWaitingRequests(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return [];
  try {
    return JSON.parse(storage.getItem(TRANSFER_QUEUE_KEY) || '[]');
  } catch {
    return [];
  }
}

export function saveWaitingRequests(list, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return;
  storage.setItem(TRANSFER_QUEUE_KEY, JSON.stringify(list));
}

export function loadLaptopTransferStatus(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return getDefaultTransferStatus();
  try {
    return JSON.parse(storage.getItem(TRANSFER_STATUS_KEY) || 'null') || getDefaultTransferStatus();
  } catch {
    return getDefaultTransferStatus();
  }
}

export function saveLaptopTransferStatus(status, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return;
  storage.setItem(TRANSFER_STATUS_KEY, JSON.stringify(status));
}

export function getDefaultTransferStatus() {
  return {
    hostOnline: false,
    lastSeen: null,
    powerState: { onBattery: false, batteryPercent: 100 },
    waitingCount: 0,
    transferringCount: 0,
    doneTodayCount: 0,
    currentFile: null,
    speedBps: 0,
    etaSeconds: 0,
    remainingBytes: 0,
    waitingVaultBytes: 0,
    paused: false,
    pauseReason: '',
    failures: [],
    history: [],
  };
}
