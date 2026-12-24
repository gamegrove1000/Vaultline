import { findDuplicateGroups, moveToTrash, emptyTrash } from './cleanup.js';
import { showToast } from './uiFeedback.js';
import { migrateSyncStorage } from './storageMigration.js';

migrateSyncStorage();

const dupsListEl = document.getElementById('dups-list');
const trashListEl = document.getElementById('trash-list');
const trashAllBtn = document.getElementById('trash-all-dups-btn');
const emptyTrashBtn = document.getElementById('empty-trash-btn');

let localIndex = [];
try {
  localIndex = JSON.parse(localStorage.getItem('subern_cleanup_index_v1') || '[]');
} catch {
  localIndex = [];
}

function saveIndex() {
  localStorage.setItem('subern_cleanup_index_v1', JSON.stringify(localIndex));
}

function render() {
  const groups = findDuplicateGroups(localIndex);
  if (groups.length === 0) {
    dupsListEl.textContent = 'No duplicates detected.';
  } else {
    const frag = document.createDocumentFragment();
    for (const g of groups) {
      const row = document.createElement('div');
      row.className = 'dup-row';
      row.textContent = `${g.type.toUpperCase()} • Keep: ${g.keep.filename} (${g.keep.width || '?'}×${g.keep.height || '?'}) • Remove: ${g.remove.map((r) => r.filename).join(', ')}`;
      frag.appendChild(row);
    }
    dupsListEl.replaceChildren(frag);
  }

  const trashed = localIndex.filter((p) => p.trashed);
  if (trashed.length === 0) {
    trashListEl.textContent = 'Trash is empty.';
  } else {
    const frag = document.createDocumentFragment();
    for (const t of trashed) {
      const row = document.createElement('div');
      row.className = 'dup-row';
      row.textContent = t.filename;
      frag.appendChild(row);
    }
    trashListEl.replaceChildren(frag);
  }
}

trashAllBtn.addEventListener('click', () => {
  const groups = findDuplicateGroups(localIndex);
  const toRemove = groups.flatMap((g) => g.remove.map((r) => r.id));
  if (toRemove.length === 0) {
    showToast('No duplicate items to move');
    return;
  }
  localIndex = moveToTrash(localIndex, toRemove);
  saveIndex();
  render();
  showToast(`Moved ${toRemove.length} item(s) to Trash`);
});

emptyTrashBtn.addEventListener('click', () => {
  const trashedCount = localIndex.filter((p) => p.trashed).length;
  if (trashedCount === 0) return;
  if (!window.confirm(`Permanently delete ${trashedCount} trashed item(s)? This cannot be undone.`)) {
    return;
  }
  localIndex = emptyTrash(localIndex);
  saveIndex();
  render();
  showToast('Trash emptied');
});

render();
