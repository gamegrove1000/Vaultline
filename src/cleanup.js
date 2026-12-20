import { cosineSimilarity } from './smartSearch.js';

/**
 * Score a photo so the best copy is kept:
 * higher resolution first, then higher sharpness (not blurry).
 */
function qualityScore(photo) {
  const pixels = (photo.width || 0) * (photo.height || 0);
  const sharpness = typeof photo.sharpness === 'number' ? photo.sharpness : 1;
  return pixels * 1000 + sharpness;
}

/**
 * Find exact duplicates (same SHA-256) and near-duplicates (embedding similarity >= 0.92).
 * Suggests the best copy to keep in each group and marks the rest for removal.
 */
export function findDuplicateGroups(photos, { similarityThreshold = 0.92 } = {}) {
  const groups = [];
  const assigned = new Set();

  // 1. Exact duplicates by SHA-256
  const byHash = new Map();
  for (const p of photos) {
    if (!p.sha256 || p.trashed) continue;
    if (!byHash.has(p.sha256)) byHash.set(p.sha256, []);
    byHash.get(p.sha256).push(p);
  }

  for (const list of byHash.values()) {
    if (list.length > 1) {
      const sorted = [...list].sort((a, b) => qualityScore(b) - qualityScore(a));
      sorted.forEach((p) => assigned.add(p.id));
      groups.push({
        type: 'exact',
        keep: sorted[0],
        remove: sorted.slice(1),
      });
    }
  }

  // 2. Near-duplicates by embedding similarity
  const candidates = photos.filter(
    (p) => !assigned.has(p.id) && !p.trashed && Array.isArray(p.embedding)
  );
  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i];
    if (assigned.has(a.id)) continue;
    const near = [a];
    for (let j = i + 1; j < candidates.length; j++) {
      const b = candidates[j];
      if (assigned.has(b.id)) continue;
      if (cosineSimilarity(a.embedding, b.embedding) >= similarityThreshold) {
        near.push(b);
      }
    }
    if (near.length > 1) {
      const sorted = near.sort((x, y) => qualityScore(y) - qualityScore(x));
      sorted.forEach((p) => assigned.add(p.id));
      groups.push({
        type: 'near',
        keep: sorted[0],
        remove: sorted.slice(1),
      });
    }
  }

  return groups;
}

export function moveToTrash(photos, idsToTrash, nowMs = Date.now()) {
  const idSet = new Set(idsToTrash);
  return photos.map((p) => (idSet.has(p.id) ? { ...p, trashed: true, trashedAt: nowMs } : p));
}

export function restoreFromTrash(photos, idsToRestore) {
  const idSet = new Set(idsToRestore);
  return photos.map((p) => (idSet.has(p.id) ? { ...p, trashed: false, trashedAt: null } : p));
}

export function emptyTrash(photos) {
  return photos.filter((p) => !p.trashed);
}
