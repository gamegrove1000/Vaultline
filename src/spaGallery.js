import { getVisibleRowRange } from './galleryLogic.js';
import { decryptBlobOffThread } from './workerDecryptClient.js';

/**
 * High-performance virtualized photo viewport controller:
 * - Renders only visible rows + small overscan buffer
 * - Lazy-loads thumbnails via IntersectionObserver + decoding="async"
 * - Preloads next 20 thumbnails ahead of scroll direction
 * - Revokes object URLs when photos leave the active window
 */
export class VirtualGalleryController {
  constructor({
    viewportEl,
    spacerEl,
    getRows,
    createTileEl,
    loadThumbUrl,
    preloadThumb,
  }) {
    this.viewportEl = viewportEl;
    this.spacerEl = spacerEl;
    this.getRows = getRows;
    this.createTileEl = createTileEl;
    this.loadThumbUrl = loadThumbUrl;
    this.preloadThumb = preloadThumb;

    this.activeUrls = new Map();
    this.lastScrollTop = 0;
    this.rafId = 0;
    this.observer =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                if (entry.isIntersecting) {
                  const img = entry.target;
                  const photoId = img.dataset.photoId;
                  if (photoId && !img.dataset.loaded) {
                    img.dataset.loaded = '1';
                    this.loadThumbUrl(photoId, img);
                  }
                  this.observer.unobserve(img);
                }
              }
            },
            { root: viewportEl, rootMargin: '300px 0px' }
          )
        : null;
  }

  attach() {
    this.viewportEl?.addEventListener(
      'scroll',
      () => {
        if (this.rafId) return;
        this.rafId = requestAnimationFrame(() => {
          this.rafId = 0;
          this.render();
        });
      },
      { passive: true }
    );
  }

  revokeOutsideWindow(visiblePhotoIds) {
    for (const [id, url] of this.activeUrls.entries()) {
      if (!visiblePhotoIds.has(id)) {
        URL.revokeObjectURL(url);
        this.activeUrls.delete(id);
      }
    }
  }

  render() {
    const rows = this.getRows();
    const totalHeight = rows.length ? rows[rows.length - 1].top + rows[rows.length - 1].height : 0;
    this.spacerEl.style.height = `${totalHeight}px`;

    const scrollTop = this.viewportEl.scrollTop || 0;
    const scrollingDown = scrollTop >= this.lastScrollTop;
    this.lastScrollTop = scrollTop;

    const viewHeight = this.viewportEl.clientHeight || 640;
    const visibleRows = getVisibleRowRange(rows, scrollTop, viewHeight, 3);
    const startIndex = visibleRows.length ? rows.indexOf(visibleRows[0]) : 0;
    const endIndex = visibleRows.length ? startIndex + visibleRows.length : 0;

    const visibleIds = new Set();
    const frag = document.createDocumentFragment();

    for (const row of visibleRows) {
      const rowEl = document.createElement('div');
      rowEl.className = 'm-row';
      rowEl.style.position = 'absolute';
      rowEl.style.top = `${row.top}px`;
      rowEl.style.left = '0';
      rowEl.style.right = '0';
      rowEl.style.height = `${row.height}px`;
      rowEl.style.display = 'flex';
      rowEl.style.gap = '4px';

      if (row.type === 'header') {
        const hdr = document.createElement('div');
        hdr.className = 'v-display-md';
        hdr.style.padding = '10px 4px';
        hdr.textContent = row.label;
        rowEl.appendChild(hdr);
      } else {
        for (const item of row.items || []) {
          visibleIds.add(item.photo.id);
          const tile = this.createTileEl(item.photo, item.width, item.height);
          const img = tile.querySelector('img');
          if (img) {
            img.decoding = 'async';
            img.loading = 'lazy';
            img.dataset.photoId = item.photo.id;
            if (this.activeUrls.has(item.photo.id)) {
              img.src = this.activeUrls.get(item.photo.id);
              img.classList.add('loaded');
            } else if (this.observer) {
              this.observer.observe(img);
            } else {
              this.loadThumbUrl(item.photo.id, img);
            }
          }
          rowEl.appendChild(tile);
        }
      }
      frag.appendChild(rowEl);
    }

    this.spacerEl.replaceChildren(frag);
    this.revokeOutsideWindow(visibleIds);

    // Preload next 20 thumbnails ahead of scroll direction
    if (this.preloadThumb) {
      const aheadIds = [];
      if (scrollingDown) {
        for (let i = endIndex; i < rows.length && aheadIds.length < 20; i++) {
          for (const item of rows[i].items || []) {
            if (aheadIds.length < 20) aheadIds.push(item.photo.id);
          }
        }
      } else {
        for (let i = startIndex - 1; i >= 0 && aheadIds.length < 20; i--) {
          for (const item of rows[i].items || []) {
            if (aheadIds.length < 20) aheadIds.push(item.photo.id);
          }
        }
      }
      for (const id of aheadIds) {
        this.preloadThumb(id);
      }
    }
  }
}

export { decryptBlobOffThread };
