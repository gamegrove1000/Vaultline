/**
 * General Files Vault helpers (PDF, text, audio, documents, any file).
 */
export function getFilePreviewKind(mimeType = '', filename = '') {
  const m = mimeType.toLowerCase();
  const f = filename.toLowerCase();
  if (m === 'application/pdf' || f.endsWith('.pdf')) return 'pdf';
  if (m.startsWith('text/') || /\.(txt|md|json|csv|log)$/i.test(f)) return 'text';
  if (m.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|flac)$/i.test(f)) return 'audio';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  return 'binary';
}

export function filterFilesByFolder(files, folder = '') {
  return (files || []).filter((f) => (f.folder || '') === folder);
}
