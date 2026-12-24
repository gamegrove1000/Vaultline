export const RING_CIRCUMFERENCE = 289.03; // 2 * Math.PI * 46

export function formatSpeedAndEta(speedBps, etaSeconds) {
  if (!speedBps || speedBps <= 0) return '';
  const speedText =
    speedBps >= 1024 * 1024
      ? `${(speedBps / (1024 * 1024)).toFixed(1)} MB/s`
      : `${Math.max(1, Math.round(speedBps / 1024))} KB/s`;
  if (etaSeconds == null || !Number.isFinite(etaSeconds)) return speedText;
  if (etaSeconds < 60) return `${speedText} · About ${Math.max(1, etaSeconds)}s left`;
  const mins = Math.ceil(etaSeconds / 60);
  return `${speedText} · About ${mins} ${mins === 1 ? 'min' : 'mins'} left`;
}

/**
 * Renders an UploadManager snapshot into the Upload Sheet DOM without thrashing layout.
 * Uses safe DOM nodes (`textContent`) — never injects untrusted filenames as HTML.
 */
export function renderUploadSheetState({
  snapshot,
  els,
  onRetryItem,
}) {
  if (!snapshot || !els) return;
  const { stats, running, paused, stalled, stallMessage, currentSentence, finishLine, speedBps, etaSeconds, items } = snapshot;

  const hasItems = stats.total > 0;
  els.progressPanel?.classList.toggle('hidden', !hasItems);

  // 1. Overall progress ring ("3 of 9")
  const pct = stats.total > 0 ? Math.min(1, stats.completed / stats.total) : 0;
  if (els.ringArc) {
    const offset = RING_CIRCUMFERENCE * (1 - pct);
    els.ringArc.style.strokeDashoffset = offset.toFixed(2);
  }
  if (els.ringCount) {
    els.ringCount.textContent = `${stats.completed} of ${stats.total}`;
  }

  // 2. One plain sentence for current step (or finish line when done)
  if (els.stepSentence) {
    if (!running && finishLine) {
      els.stepSentence.textContent = finishLine;
    } else if (currentSentence) {
      els.stepSentence.textContent = currentSentence;
    } else if (running) {
      els.stepSentence.textContent = `Sending ${Math.min(stats.total, stats.completed + 1)} of ${stats.total}`;
    } else {
      els.stepSentence.textContent = '';
    }
  }

  // 3. Speed and time left
  if (els.speedEta) {
    els.speedEta.textContent = running && !paused ? formatSpeedAndEta(speedBps, etaSeconds) : '';
  }

  // 4. Slow connection banner (after 20s of no progress)
  if (els.stallBanner) {
    els.stallBanner.classList.toggle('hidden', !stalled);
  }
  if (els.stallText && stalled) {
    els.stallText.textContent = stallMessage || 'Still working, slow connection';
  }

  // 5. Controls: Pause/Resume, Cancel, Keep going in the background
  if (els.pauseBtn) {
    els.pauseBtn.disabled = !running && !paused;
    els.pauseBtn.textContent = paused ? 'Resume' : 'Pause';
  }
  if (els.cancelBtn) {
    els.cancelBtn.disabled = !running && !paused;
  }
  if (els.bgBtn) {
    els.bgBtn.disabled = !running && !paused;
  }

  // 6. Status line (finish line or paused note)
  if (els.statusEl) {
    if (!running && finishLine) {
      els.statusEl.textContent = finishLine;
    } else if (paused) {
      els.statusEl.textContent = currentSentence || 'Upload paused';
    } else {
      els.statusEl.textContent = '';
    }
  }

  // 7. Thumbnail strip (spinner / green tick / warning icon per photo)
  if (els.thumbStrip) {
    els.thumbStrip.replaceChildren();
    for (const item of items) {
      const tile = document.createElement('div');
      tile.style.cssText =
        'position:relative; width:56px; height:56px; border-radius:10px; overflow:hidden; flex-shrink:0; background:var(--bg-elevated); border:1px solid var(--border); display:flex; align-items:center; justify-content:center;';
      tile.title = item.filename || 'Photo';

      if (item.thumbUrl) {
        const img = document.createElement('img');
        img.src = item.thumbUrl;
        img.alt = '';
        img.style.cssText = 'width:100%; height:100%; object-fit:cover;';
        tile.appendChild(img);
      } else {
        const lbl = document.createElement('span');
        lbl.textContent = String(item.order || '');
        lbl.style.cssText = 'font-size:0.75rem; color:var(--text-muted);';
        tile.appendChild(lbl);
      }

      const badge = document.createElement('span');
      badge.style.cssText =
        'position:absolute; right:3px; bottom:3px; width:20px; height:20px; border-radius:999px; display:flex; align-items:center; justify-content:center; font-size:0.72rem; font-weight:700; color:#fff;';
      if (item.status === 'done' || item.status === 'skipped') {
        badge.style.background = '#2e8b57';
        badge.textContent = '✓';
        badge.setAttribute('aria-label', 'Done');
      } else if (item.status === 'failed') {
        badge.style.background = '#c0392b';
        badge.textContent = '!';
        badge.setAttribute('aria-label', 'Failed');
      } else if (item.status === 'active' || item.status === 'retrying') {
        badge.style.background = 'rgba(18,17,15,0.82)';
        badge.textContent = '◌';
        badge.setAttribute('aria-label', 'Working');
      } else {
        badge.style.background = 'rgba(18,17,15,0.55)';
        badge.textContent = '·';
        badge.setAttribute('aria-label', 'Waiting');
      }
      tile.appendChild(badge);
      els.thumbStrip.appendChild(tile);
    }
  }

  // 8. Per-photo failure list with one plain line + Retry button for that photo only
  if (els.failuresList) {
    const failedItems = items.filter((it) => it.status === 'failed');
    els.failuresList.classList.toggle('hidden', failedItems.length === 0);
    els.failuresList.replaceChildren();
    for (const item of failedItems) {
      const row = document.createElement('div');
      row.style.cssText =
        'display:flex; align-items:center; justify-content:space-between; gap:8px; padding:8px 10px; border-radius:10px; background:var(--danger-dim);';

      const msg = document.createElement('span');
      msg.style.cssText = 'font-size:0.82rem; color:var(--danger); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;';
      msg.textContent = `Photo ${item.order} failed: ${item.error || 'Could not send'}`;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'v-btn v-btn--sm';
      btn.textContent = 'Retry';
      btn.addEventListener('click', () => onRetryItem?.(item.id));

      row.append(msg, btn);
      els.failuresList.appendChild(row);
    }
  }

  // 9. Background floating pill when sheet is hidden but upload is still running
  if (els.bgPill) {
    const sheetHidden = els.modal?.classList.contains('hidden');
    els.bgPill.classList.toggle('hidden', !sheetHidden || (!running && !paused));
    if (els.bgPillLabel) {
      els.bgPillLabel.textContent = paused
        ? `Upload paused (${stats.completed} of ${stats.total})`
        : `Sending ${stats.completed} of ${stats.total}...`;
    }
  }
}
