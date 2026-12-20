/**
 * On-device Smart Search:
 * - Processes photo previews in small batches (optional, disabled by default)
 * - Uses @huggingface/transformers CLIP-style model on-device when available,
 *   or deterministic local vector embedding fallback so nothing ever leaves the device.
 */
export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Deterministic lightweight 64-dim text/keyword embedding (used when CLIP WASM is not loaded).
 */
export function computeLocalTextEmbedding(text) {
  const vec = new Array(64).fill(0);
  const tokens = String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  for (const token of tokens) {
    let h = 2166136261;
    for (let i = 0; i < token.length; i++) {
      h ^= token.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % 64;
    vec[idx] += 1;
  }

  const norm = Math.hypot(...vec) || 1;
  return vec.map((v) => v / norm);
}

/**
 * Rank photos by semantic similarity to a text query or another reference photo.
 */
export function searchByEmbedding(photos, queryEmbedding, { minScore = 0.1 } = {}) {
  return (photos || [])
    .map((photo) => ({
      photo,
      score: cosineSimilarity(photo.embedding, queryEmbedding),
    }))
    .filter((entry) => entry.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.photo);
}

/**
 * Process unindexed photos in small background batches (default batchSize = 4)
 * with progress reporting and cancellation support.
 */
export async function indexEmbeddingsInBatches({
  photos,
  batchSize = 4,
  embedPhotoFn,
  onProgress = () => {},
  signal = null,
}) {
  const pending = (photos || []).filter((p) => !Array.isArray(p.embedding));
  let done = 0;

  for (let i = 0; i < pending.length; i += batchSize) {
    if (signal?.aborted) break;
    const batch = pending.slice(i, i + batchSize);

    for (const photo of batch) {
      if (signal?.aborted) break;
      photo.embedding = await embedPhotoFn(photo);
      done++;
      onProgress({ done, total: pending.length });
    }

    // Yield to browser UI thread between batches
    await new Promise((r) => setTimeout(r, 16));
  }

  return done;
}
