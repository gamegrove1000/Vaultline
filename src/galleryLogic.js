export const HEADER_HEIGHT = 44;
export const ROW_HEIGHT = 270;

/**
 * Filter decrypted photo index entirely in the browser.
 */
export function filterPhotos(
  photos,
  { query = '', dateFrom = '', dateTo = '', favouritesOnly = false, albumId = '' } = {}
) {
  const q = query.trim().toLowerCase();
  const fromTime = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : null;
  const toTime = dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : null;

  return photos.filter((p) => {
    if (q && !(p.filename || '').toLowerCase().includes(q)) return false;
    if (favouritesOnly && !p.favourite) return false;
    if (albumId && !(p.albumIds || []).includes(albumId)) return false;

    if (fromTime !== null || toTime !== null) {
      if (!p.dateTaken) return false;
      const t = new Date(p.dateTaken).getTime();
      if (Number.isNaN(t)) return false;
      if (fromTime !== null && t < fromTime) return false;
      if (toTime !== null && t > toTime) return false;
    }

    return true;
  });
}

/**
 * Group photos by Month and Year using dateTaken, sorted newest-first.
 */
export function groupPhotosByMonthYear(photos) {
  const sorted = [...photos].sort((a, b) => {
    const ta = a.dateTaken ? new Date(a.dateTaken).getTime() : 0;
    const tb = b.dateTaken ? new Date(b.dateTaken).getTime() : 0;
    return tb - ta;
  });

  const groupsMap = new Map();
  const monthFormatter = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });

  for (const photo of sorted) {
    let key = 'unknown';
    let label = 'Unknown Date';

    if (photo.dateTaken) {
      const d = new Date(photo.dateTaken);
      if (!Number.isNaN(d.getTime())) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        key = `${y}-${m}`;
        label = monthFormatter.format(d);
      }
    }

    if (!groupsMap.has(key)) {
      groupsMap.set(key, { key, label, photos: [] });
    }
    groupsMap.get(key).photos.push(photo);
  }

  return Array.from(groupsMap.values());
}

/**
 * Flatten grouped timeline into fixed-position rows for virtual scrolling.
 */
export function buildVirtualRows(groups, columns = 3) {
  const rows = [];
  let top = 0;

  for (const group of groups) {
    rows.push({
      type: 'header',
      label: `${group.label} (${group.photos.length})`,
      top,
      height: HEADER_HEIGHT,
    });
    top += HEADER_HEIGHT;

    for (let i = 0; i < group.photos.length; i += columns) {
      rows.push({
        type: 'row',
        items: group.photos.slice(i, i + columns),
        top,
        height: ROW_HEIGHT,
      });
      top += ROW_HEIGHT;
    }
  }

  return { rows, totalHeight: top };
}

/**
 * Return only the rows intersecting [scrollTop, scrollTop + viewportHeight] (plus overscan).
 */
export function getVisibleRowRange(rows, scrollTop, viewportHeight, overscan = 2) {
  if (rows.length === 0) return [];

  // Binary search for the first row whose bottom > scrollTop
  let lo = 0;
  let hi = rows.length - 1;
  let first = rows.length;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const row = rows[mid];
    if (row.top + row.height > scrollTop) {
      first = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  const start = Math.max(0, first - overscan);
  const maxBottom = scrollTop + viewportHeight;
  let end = first;

  while (end < rows.length && rows[end].top < maxBottom) {
    end++;
  }
  end = Math.min(rows.length, end + overscan);

  return rows.slice(start, end);
}

/**
 * Build edge-to-edge justified mosaic rows preserving each photo's real aspect ratio
 * with 2px gaps, compatible with `getVisibleRowRange` virtual scrolling.
 */
export function buildJustifiedVirtualRows(
  groups,
  containerWidth = 960,
  targetRowHeight = 210,
  gap = 2
) {
  const safeWidth = Math.max(280, containerWidth);
  const rows = [];
  let top = 0;

  for (const group of groups) {
    rows.push({
      type: 'header',
      title: group.label,
      count: group.photos.length,
      label: `${group.label} (${group.photos.length})`,
      top,
      height: 56,
    });
    top += 56;

    let currentRow = [];
    let aspectSum = 0;

    for (let i = 0; i < group.photos.length; i++) {
      const p = group.photos[i];
      const ar =
        p.width && p.height && p.height > 0 ? Math.max(0.45, Math.min(2.6, p.width / p.height)) : 4 / 3;
      currentRow.push({ photo: p, ar });
      aspectSum += ar;

      const totalGap = gap * Math.max(0, currentRow.length - 1);
      const rowHeight = (safeWidth - totalGap) / aspectSum;

      if (rowHeight <= targetRowHeight) {
        const finalH = Math.max(120, Math.round(rowHeight));
        rows.push({
          type: 'row',
          items: currentRow.map((entry) => ({
            photo: entry.photo,
            width: Math.floor(finalH * entry.ar),
            height: finalH,
          })),
          top,
          height: finalH + gap,
        });
        top += finalH + gap;
        currentRow = [];
        aspectSum = 0;
      }
    }

    // Leftover last row in group: keep natural targetRowHeight without stretching awkwardly
    if (currentRow.length > 0) {
      const finalH = targetRowHeight;
      rows.push({
        type: 'row',
        items: currentRow.map((entry) => ({
          photo: entry.photo,
          width: Math.floor(finalH * entry.ar),
          height: finalH,
        })),
        top,
        height: finalH + gap,
      });
      top += finalH + gap;
    }
  }

  return { rows, totalHeight: top };
}
