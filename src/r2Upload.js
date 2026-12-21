import { encryptFileStream } from './crypto.js';

const R2_MIN_PART_SIZE = 5 * 1024 * 1024; // S3/R2 requires >= 5 MB for all parts except the last

function concatChunks(chunks, totalLength) {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Stream-encrypt `file` in 4 MB chunks and upload to Cloudflare R2 via multipart upload.
 * Buffers only up to ~8 MB at a time so a 2 GB video never loads all into memory.
 */
export async function uploadEncryptedStreamToR2({
  file,
  password,
  prederived = null,
  workerUrl,
  workerToken = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_WORKER_TOKEN) || '',
  objectKey,
  fetchFn = fetch,
}) {
  const baseUrl = workerUrl.replace(/\/$/, '');
  const authHeaders = workerToken ? { Authorization: `Bearer ${workerToken}` } : {};

  const createRes = await fetchFn(`${baseUrl}/multipart/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify({ key: objectKey }),
  });
  if (!createRes.ok) {
    throw new Error(`Failed to start R2 multipart upload (${createRes.status})`);
  }
  const { uploadId } = await createRes.json();

  const uploadedParts = [];
  let partNumber = 1;
  let buffered = [];
  let bufferedSize = 0;

  async function flushPart(bytes) {
    const res = await fetchFn(
      `${baseUrl}/multipart/part?key=${encodeURIComponent(objectKey)}&uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: bytes,
      }
    );
    if (!res.ok) {
      throw new Error(`Part ${partNumber} upload failed (${res.status})`);
    }
    const partInfo = await res.json();
    uploadedParts.push({ partNumber, etag: partInfo.etag });
    partNumber++;
  }

  try {
    const result = await encryptFileStream(file, password, prederived, async (chunk) => {
      buffered.push(chunk);
      bufferedSize += chunk.length;

      if (bufferedSize >= R2_MIN_PART_SIZE) {
        const partBytes = concatChunks(buffered, bufferedSize);
        buffered = [];
        bufferedSize = 0;
        await flushPart(partBytes);
      }
    });

    if (bufferedSize > 0) {
      const lastPartBytes = concatChunks(buffered, bufferedSize);
      buffered = [];
      bufferedSize = 0;
      await flushPart(lastPartBytes);
    }

    const completeRes = await fetchFn(`${baseUrl}/multipart/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ key: objectKey, uploadId, parts: uploadedParts }),
    });
    if (!completeRes.ok) {
      throw new Error(`Failed to complete R2 multipart upload (${completeRes.status})`);
    }

    return {
      objectKey,
      partsCount: uploadedParts.length,
      originalSize: result.originalSize,
      encryptedSize: result.encryptedSize,
    };
  } catch (err) {
    await fetchFn(`${baseUrl}/multipart/abort`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ key: objectKey, uploadId }),
    }).catch(() => {});
    throw err;
  }
}
