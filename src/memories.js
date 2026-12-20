/**
 * On-device Memories engine (runs entirely from decrypted metadata index):
 * - "On this day" from past years
 * - Trip detection by clustering GPS + close dates
 * - Quiet daily highlight
 */
export function getOnThisDayMemories(photos, today = new Date()) {
  const m = today.getMonth();
  const d = today.getDate();
  const y = today.getFullYear();

  return (photos || []).filter((p) => {
    if (!p.dateTaken) return false;
    const dt = new Date(p.dateTaken);
    return dt.getMonth() === m && dt.getDate() === d && dt.getFullYear() < y;
  });
}

function haversineKm(a, b) {
  const R = 6371;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

export function detectTrips(photos, { maxGapDays = 3, maxDistKm = 80, minPhotos = 3 } = {}) {
  const withGps = (photos || [])
    .filter((p) => p.gps && p.dateTaken)
    .sort((a, b) => new Date(a.dateTaken) - new Date(b.dateTaken));

  const trips = [];
  let current = [];

  for (const p of withGps) {
    if (current.length === 0) {
      current.push(p);
      continue;
    }
    const prev = current[current.length - 1];
    const gapDays = (new Date(p.dateTaken) - new Date(prev.dateTaken)) / (24 * 60 * 60 * 1000);
    const dist = haversineKm(prev.gps, p.gps);
    if (gapDays <= maxGapDays && dist <= maxDistKm) {
      current.push(p);
    } else {
      if (current.length >= minPhotos) trips.push(current);
      current = [p];
    }
  }
  if (current.length >= minPhotos) trips.push(current);

  return trips.map((group, idx) => ({
    title: `Journey ${idx + 1}`,
    startDate: group[0].dateTaken,
    endDate: group[group.length - 1].dateTaken,
    photos: group,
  }));
}

export function getDailyHighlight(photos, today = new Date()) {
  if (!photos || photos.length === 0) return null;
  const seed = today.getFullYear() * 1000 + today.getMonth() * 40 + today.getDate();
  return photos[seed % photos.length];
}
