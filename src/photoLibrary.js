import { Capacitor, registerPlugin } from '@capacitor/core';

const PhotoLibrary = registerPlugin('PhotoLibrary');

export async function getMediaPermissionStatus() {
  if (!Capacitor.isNativePlatform()) return 'granted';
  try {
    const res = await PhotoLibrary.getPermissionStatus();
    return res.status || 'denied';
  } catch {
    return 'denied';
  }
}

export async function requestMediaPermissions() {
  if (!Capacitor.isNativePlatform()) return 'granted';
  try {
    const res = await PhotoLibrary.requestMediaPermissions();
    return res.status || 'denied';
  } catch {
    return 'denied';
  }
}

export async function openAppAndroidSettings() {
  if (!Capacitor.isNativePlatform()) return;
  await PhotoLibrary.openAppSettings();
}

export async function openBatterySettings() {
  if (!Capacitor.isNativePlatform()) return;
  await PhotoLibrary.openBatteryOptimizationSettings();
}

export async function listPhoneMedia({ offset = 0, limit = 200 } = {}) {
  if (!Capacitor.isNativePlatform()) return [];
  const res = await PhotoLibrary.listMedia({ offset, limit });
  return res.items || [];
}

export async function readMediaChunk({ id, mediaType = 'image', offset = 0, length = 1024 * 1024 }) {
  if (!Capacitor.isNativePlatform()) return { data: '', bytesRead: 0, eof: true };
  return PhotoLibrary.readChunk({ id, mediaType, offset, length });
}

export async function getNativeThumbnailBlob({ id, mediaType = 'image', size = 320 }) {
  if (!Capacitor.isNativePlatform()) return null;
  const res = await PhotoLibrary.getNativeThumbnail({ id, mediaType, size });
  if (!res?.path) return null;
  const url = Capacitor.convertFileSrc(res.path);
  const resp = await fetch(url);
  return resp.ok ? resp.blob() : null;
}

export async function hashMediaFileNative({ id, mediaType = 'image' }) {
  if (!Capacitor.isNativePlatform()) return null;
  return PhotoLibrary.hashMediaFile({ id, mediaType });
}

export async function readMediaChunkBinary({ id, mediaType = 'image', offset = 0, length = 4 * 1024 * 1024 }) {
  if (!Capacitor.isNativePlatform()) return { bytes: new Uint8Array(0), bytesRead: 0, eof: true };
  const res = await PhotoLibrary.stageChunkBinary({ id, mediaType, offset, length });
  if (!res?.path || !res.bytesRead) return { bytes: new Uint8Array(0), bytesRead: 0, eof: true };
  const url = Capacitor.convertFileSrc(res.path);
  const resp = await fetch(url);
  const buf = await resp.arrayBuffer();
  return { bytes: new Uint8Array(buf), bytesRead: res.bytesRead, eof: Boolean(res.eof) };
}

export async function requestNativeDeletePhotos(ids) {
  if (!Capacitor.isNativePlatform()) {
    return { deleted: true, cancelled: false };
  }
  return PhotoLibrary.requestDeletePhotos({ ids });
}

export async function scheduleNativeAutoBackup({ enabled, wifiOnly, chargingOnly }) {
  if (!Capacitor.isNativePlatform()) return;
  await PhotoLibrary.scheduleAutoBackup({ enabled, wifiOnly, chargingOnly });
}

export async function triggerNativeBackupNow() {
  if (!Capacitor.isNativePlatform()) return;
  await PhotoLibrary.runBackupNow();
}

export function getPhoneBackupBadge(photo, backedUpHashes = new Set(), waitingIds = new Set()) {
  if (photo.sha256 && backedUpHashes.has(photo.sha256)) return 'Backed up';
  if (waitingIds.has(photo.id)) return 'Waiting';
  return 'Not backed up';
}
