import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterPhotos,
  groupPhotosByMonthYear,
  buildVirtualRows,
  getVisibleRowRange,
} from '../src/galleryLogic.js';

test('groups photos by month and year newest-first', () => {
  const photos = [
    { id: '1', filename: 'a.jpg', dateTaken: '2023-01-10T10:00:00.000Z' },
    { id: '2', filename: 'b.jpg', dateTaken: '2025-12-01T10:00:00.000Z' },
    { id: '3', filename: 'c.jpg', dateTaken: '2025-12-20T10:00:00.000Z' },
  ];

  const groups = groupPhotosByMonthYear(photos);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].key, '2025-12');
  assert.equal(groups[0].photos.map((p) => p.id).join(','), '3,2');
  assert.equal(groups[1].key, '2023-01');
});

test('filters photos by filename, date range, favourites, and album', () => {
  const photos = [
    { id: '1', filename: 'beach-sunset.jpg', dateTaken: '2024-06-15T12:00:00.000Z', favourite: true, albumIds: ['alb-1'] },
    { id: '2', filename: 'mountain.jpg', dateTaken: '2024-08-01T12:00:00.000Z', favourite: false, albumIds: ['alb-1'] },
    { id: '3', filename: 'beach-morning.jpg', dateTaken: '2023-05-01T12:00:00.000Z', favourite: true, albumIds: [] },
  ];

  assert.equal(filterPhotos(photos, { query: 'BEACH' }).length, 2);
  assert.equal(filterPhotos(photos, { dateFrom: '2024-01-01', dateTo: '2024-07-01' }).length, 1);
  assert.equal(filterPhotos(photos, { favouritesOnly: true }).length, 2);
  assert.equal(filterPhotos(photos, { albumId: 'alb-1', favouritesOnly: true }).length, 1);
});

test('virtual scrolling handles 5,000 photos by returning only visible rows', () => {
  const photos = Array.from({ length: 5000 }, (_, i) => ({
    id: `p-${i}`,
    filename: `photo-${i}.jpg`,
    dateTaken: new Date(2020, i % 60, 15).toISOString(),
  }));

  const groups = groupPhotosByMonthYear(photos);
  const { rows, totalHeight } = buildVirtualRows(groups, 3);
  assert.ok(rows.length > 1600);
  assert.ok(totalHeight > 400000);

  const visibleAtTop = getVisibleRowRange(rows, 0, 580, 2);
  assert.ok(visibleAtTop.length > 0 && visibleAtTop.length <= 10);

  const visibleMid = getVisibleRowRange(rows, totalHeight / 2, 580, 2);
  assert.ok(visibleMid.length > 0 && visibleMid.length <= 10);
});
