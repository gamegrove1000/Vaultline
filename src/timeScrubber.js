/**
 * PART 2.5: Photos Right-Edge Time Scrubber & Jump-to-Date Wheel Pickers.
 * - Dragging shows a floating date bubble ("March 2026"), scrolls gallery at 60fps
 * - Light haptic tick per month change, stronger medium haptic per year change
 * - "Jump to date" bottom sheet with Month & Year wheel pickers
 */
import { hapticLight, hapticSuccess } from './nativeBridge.js';

export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * Extract sorted header anchors from virtual gallery rows.
 */
export function buildDateAnchorsFromRows(rows = []) {
  const anchors = [];
  for (const row of rows) {
    if (row.type === 'header' && row.label) {
      const parts = String(row.label).trim().split(/\s+/);
      const year = Number(parts[parts.length - 1]) || new Date().getFullYear();
      const monthName = parts.slice(0, -1).join(' ') || 'January';
      anchors.push({
        label: row.label,
        monthName,
        year,
        top: Number(row.top) || 0,
      });
    }
  }
  return anchors;
}

/**
 * Find the date anchor corresponding to a vertical scroll offset.
 */
export function findAnchorForScrollTop(anchors, scrollTop) {
  if (!anchors || !anchors.length) return null;
  let chosen = anchors[0];
  for (const a of anchors) {
    if (a.top <= scrollTop + 24) chosen = a;
    else break;
  }
  return chosen;
}

export class PhotosTimeScrubber {
  constructor({ viewportEl, railEl, thumbEl, bubbleEl, getRows, onScrubFrame }) {
    this.viewportEl = viewportEl;
    this.railEl = railEl;
    this.thumbEl = thumbEl;
    this.bubbleEl = bubbleEl;
    this.getRows = getRows;
    this.onScrubFrame = onScrubFrame;
    this.dragging = false;
    this.lastLabel = '';
    this.lastYear = null;
    this.hideTimer = 0;
    this.rafId = 0;
  }

  attach() {
    if (!this.viewportEl || !this.railEl) return;

    const syncThumbFromScroll = () => {
      if (this.dragging) return;
      const maxScroll = Math.max(1, this.viewportEl.scrollHeight - this.viewportEl.clientHeight);
      const ratio = Math.max(0, Math.min(1, this.viewportEl.scrollTop / maxScroll));
      this.positionThumb(ratio);
    };

    this.viewportEl.addEventListener('scroll', syncThumbFromScroll, { passive: true });

    const scrubAtClientY = (clientY) => {
      const rect = this.railEl.getBoundingClientRect();
      if (rect.height <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      this.positionThumb(ratio);

      if (this.rafId) return;
      this.rafId = requestAnimationFrame(() => {
        this.rafId = 0;
        const rows = this.getRows();
        const totalHeight = rows.length ? rows[rows.length - 1].top + rows[rows.length - 1].height : 0;
        const maxScroll = Math.max(0, totalHeight - (this.viewportEl.clientHeight || 640));
        const nextTop = Math.round(ratio * maxScroll);
        this.viewportEl.scrollTop = nextTop;

        const anchors = buildDateAnchorsFromRows(rows);
        const anchor = findAnchorForScrollTop(anchors, nextTop);
        if (anchor && this.bubbleEl) {
          this.bubbleEl.textContent = anchor.label;
          this.bubbleEl.classList.remove('hidden');
          this.bubbleEl.style.transform = `translate3d(0, ${Math.round(ratio * Math.max(1, rect.height - 44))}px, 0)`;

          if (anchor.label !== this.lastLabel) {
            const yearChanged = this.lastYear !== null && anchor.year !== this.lastYear;
            this.lastLabel = anchor.label;
            this.lastYear = anchor.year;
            if (yearChanged) {
              hapticSuccess(); // Stronger haptic per year
            } else {
              hapticLight(); // Light haptic tick per month
            }
          }
        }
        this.onScrubFrame?.();
      });
    };

    this.railEl.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      clearTimeout(this.hideTimer);
      this.railEl.setPointerCapture?.(e.pointerId);
      scrubAtClientY(e.clientY);
    });

    this.railEl.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      scrubAtClientY(e.clientY);
    });

    const endDrag = () => {
      if (!this.dragging) return;
      this.dragging = false;
      this.hideTimer = setTimeout(() => {
        this.bubbleEl?.classList.add('hidden');
      }, 650);
    };
    this.railEl.addEventListener('pointerup', endDrag);
    this.railEl.addEventListener('pointercancel', endDrag);
  }

  positionThumb(ratio) {
    if (!this.thumbEl || !this.railEl) return;
    const trackH = Math.max(40, this.railEl.clientHeight - 44);
    this.thumbEl.style.transform = `translate3d(0, ${Math.round(ratio * trackH)}px, 0)`;
  }

  jumpToMonthYear(monthName, year) {
    const rows = this.getRows();
    const anchors = buildDateAnchorsFromRows(rows);
    if (!anchors.length || !this.viewportEl) return false;
    const exact = anchors.find((a) => a.monthName === monthName && a.year === Number(year));
    const sameYear = anchors.find((a) => a.year === Number(year));
    const target = exact || sameYear || anchors[0];
    this.viewportEl.scrollTop = target.top;
    hapticSuccess();
    return true;
  }
}
