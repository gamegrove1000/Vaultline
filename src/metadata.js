import exifr from 'exifr';
import piexifModule from 'piexifjs';

const piexif = piexifModule.default || piexifModule;

function toIsoDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function formatExifDate(isoString) {
  const d = new Date(isoString);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}:${pad(d.getMonth() + 1)}:${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

async function getBrowserImageDimensions(file) {
  if (typeof createImageBitmap !== 'function') return { width: null, height: null };
  try {
    const bitmap = await createImageBitmap(file);
    const dims = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return dims;
  } catch {
    return { width: null, height: null };
  }
}

/**
 * Extract photo metadata in the browser using exifr.
 * Returns filename, mimeType, dateTaken, gps, camera, width, height, orientation.
 */
export async function extractPhotoMetadata(file) {
  let parsed = {};
  try {
    parsed = (await exifr.parse(file, { tiff: true, exif: true, gps: true })) || {};
  } catch {
    parsed = {};
  }

  const dateTaken =
    toIsoDate(parsed.DateTimeOriginal) ||
    toIsoDate(parsed.CreateDate) ||
    toIsoDate(parsed.ModifyDate) ||
    toIsoDate(file.lastModified) ||
    null;

  const gps =
    typeof parsed.latitude === 'number' && typeof parsed.longitude === 'number'
      ? { latitude: parsed.latitude, longitude: parsed.longitude }
      : null;

  const cameraParts = [parsed.Make, parsed.Model]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  const camera = cameraParts.length > 0 ? cameraParts.join(' ') : null;

  let width = parsed.ExifImageWidth || parsed.ImageWidth || null;
  let height = parsed.ExifImageHeight || parsed.ImageHeight || null;
  if (!width || !height) {
    const dims = await getBrowserImageDimensions(file);
    width = width || dims.width;
    height = height || dims.height;
  }

  return {
    filename: file.name || 'photo',
    mimeType: file.type || 'application/octet-stream',
    dateTaken,
    gps,
    camera,
    width,
    height,
    orientation: parsed.Orientation ?? null,
  };
}

function uint8ToBinaryString(bytes) {
  let str = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    str += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return str;
}

function binaryStringToUint8(str) {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    bytes[i] = str.charCodeAt(i);
  }
  return bytes;
}

/**
 * Write the original dateTaken back into a JPEG file's EXIF headers on download
 * so photo apps do not show today's date.
 */
export async function restoreDateTakenInFile(blob, metadata) {
  if (!metadata?.dateTaken) return blob;

  const isJpeg =
    blob.type === 'image/jpeg' ||
    /\.jpe?g$/i.test(metadata.filename || '');
  if (!isJpeg) return blob;

  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const binary = uint8ToBinaryString(bytes);

    let exifObj;
    try {
      exifObj = piexif.load(binary);
    } catch {
      exifObj = { '0th': {}, Exif: {}, GPS: {}, Interop: {}, '1st': {}, thumbnail: null };
    }

    const exifDate = formatExifDate(metadata.dateTaken);
    exifObj['0th'] = exifObj['0th'] || {};
    exifObj.Exif = exifObj.Exif || {};
    exifObj['0th'][piexif.ImageIFD.DateTime] = exifDate;
    exifObj.Exif[piexif.ExifIFD.DateTimeOriginal] = exifDate;
    exifObj.Exif[piexif.ExifIFD.DateTimeDigitized] = exifDate;

    const exifBytes = piexif.dump(exifObj);
    const updatedBinary = piexif.insert(exifBytes, binary);
    const updatedBytes = binaryStringToUint8(updatedBinary);

    return new Blob([updatedBytes], { type: blob.type || 'image/jpeg' });
  } catch {
    return blob;
  }
}

/**
 * Generate a lightweight ~100-150 KB JPEG preview for a photo.
 * Uses Android's native MediaStore.loadThumbnail binary when `nativeId` + `nativeThumbFn`
 * are available, falling back to a fast resized canvas JPEG otherwise.
 */
export async function createPhotoThumbnail(file, { nativeId = null, mediaType = 'image', nativeThumbFn = null } = {}) {
  // 1. Prefer system MediaStore.loadThumbnail binary when available
  if (nativeId && typeof nativeThumbFn === 'function') {
    try {
      const nativeBlob = await nativeThumbFn({ id: nativeId, mediaType, size: 720 });
      if (nativeBlob && nativeBlob.size > 0) return nativeBlob;
    } catch {
      // fall back to canvas below
    }
  }

  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return null;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const maxW = 960;
    const scale = bitmap.width > maxW ? maxW / bitmap.width : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();

    const toJpeg = (q) => new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/jpeg', q));
    let blob = await toJpeg(0.78);
    // Keep preview in the ~100-150 KB sweet spot
    if (blob && blob.size > 155 * 1024) {
      blob = await toJpeg(0.62);
    }
    return blob;
  } catch {
    return null;
  }
}
