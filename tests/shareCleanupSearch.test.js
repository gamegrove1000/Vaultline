import test from 'node:test';
import assert from 'node:assert/strict';
import sodium from 'libsodium-wrappers-sumo';
import {
  createEncryptedShare,
  openEncryptedShare,
  sealAlbumKeyForMember,
  unsealAlbumKeyForMember,
} from '../src/sharing.js';
import { findDuplicateGroups, moveToTrash, restoreFromTrash, emptyTrash } from '../src/cleanup.js';
import {
  computeLocalTextEmbedding,
  indexEmbeddingsInBatches,
  searchByEmbedding,
} from '../src/smartSearch.js';

test('encrypted share keeps key in URL fragment, supports password, expiry, view-only, and revoke', async () => {
  const fileBytes = new Uint8Array([1, 2, 3, 4, 5]);
  const { shareRecord, url } = await createEncryptedShare({
    items: [{ blob: new Blob([fileBytes], { type: 'image/jpeg' }), filename: 'sunset.jpg' }],
    albumName: 'Trip',
    password: 'share-secret',
    viewOnly: true,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });

  // Key must be in #key= fragment, not query string
  assert.ok(url.includes('#key='));
  const fragmentKey = decodeURIComponent(url.split('#key=')[1]);

  // Wrong password fails
  await assert.rejects(() => openEncryptedShare({ shareRecord, fragmentKey, password: 'wrong' }));

  // Right password succeeds
  const opened = await openEncryptedShare({ shareRecord, fragmentKey, password: 'share-secret' });
  assert.equal(opened.viewOnly, true);
  assert.equal(opened.albumName, 'Trip');
  assert.deepEqual(new Uint8Array(await opened.items[0].blob.arrayBuffer()), fileBytes);

  // Expired fails
  await assert.rejects(
    () => openEncryptedShare({ shareRecord, fragmentKey, password: 'share-secret', nowMs: Date.now() + 120_000 }),
    { message: 'This share link has expired.' }
  );

  // Revoked fails
  shareRecord.revoked = true;
  await assert.rejects(
    () => openEncryptedShare({ shareRecord, fragmentKey, password: 'share-secret' }),
    { message: 'This share link has been revoked.' }
  );
});

test('shared family album key exchanges via public-key encryption', async () => {
  await sodium.ready;
  const albumKey = sodium.randombytes_buf(32);
  const memberKp = sodium.crypto_box_keypair();
  const sealed = await sealAlbumKeyForMember(albumKey, sodium.to_base64(memberKp.publicKey));
  const unsealed = await unsealAlbumKeyForMember(
    sealed,
    sodium.to_base64(memberKp.publicKey),
    sodium.to_base64(memberKp.privateKey)
  );
  assert.deepEqual(unsealed, albumKey);
});

test('Cleanup finds exact and near duplicates, keeps best resolution/sharpness, and manages Trash', () => {
  const beachVec = computeLocalTextEmbedding('beach sunset');
  const photos = [
    { id: '1', filename: 'a-low.jpg', sha256: 'same', width: 800, height: 600, sharpness: 1 },
    { id: '2', filename: 'a-high.jpg', sha256: 'same', width: 4000, height: 3000, sharpness: 2 },
    { id: '3', filename: 'b-blur.jpg', sha256: 'h3', width: 2000, height: 1500, sharpness: 0.2, embedding: beachVec },
    { id: '4', filename: 'b-sharp.jpg', sha256: 'h4', width: 2000, height: 1500, sharpness: 5.0, embedding: beachVec },
  ];

  const groups = findDuplicateGroups(photos);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].type, 'exact');
  assert.equal(groups[0].keep.id, '2');
  assert.equal(groups[1].type, 'near');
  assert.equal(groups[1].keep.id, '4');

  const trashed = moveToTrash(photos, ['1', '3']);
  assert.equal(trashed.filter((p) => p.trashed).length, 2);

  const restored = restoreFromTrash(trashed, ['1']);
  assert.equal(restored.filter((p) => p.trashed).length, 1);

  const emptied = emptyTrash(restored);
  assert.equal(emptied.length, 3);
});

test('Smart Search indexes in batches and ranks matching embeddings', async () => {
  const photos = [
    { id: '1', filename: 'beach ocean sand' },
    { id: '2', filename: 'birthday cake candles' },
    { id: '3', filename: 'red car highway' },
  ];

  const progressEvents = [];
  await indexEmbeddingsInBatches({
    photos,
    batchSize: 2,
    embedPhotoFn: async (p) => computeLocalTextEmbedding(p.filename),
    onProgress: (e) => progressEvents.push(e),
  });

  assert.equal(progressEvents.length, 3);
  const results = searchByEmbedding(photos, computeLocalTextEmbedding('birthday cake'));
  assert.equal(results[0].id, '2');
});
