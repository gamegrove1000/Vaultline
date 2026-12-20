const authView = document.getElementById('auth-view');
const dashboardView = document.getElementById('dashboard-view');

const emailInput = document.getElementById('email-input');
const passwordInput = document.getElementById('password-input');
const loginBtn = document.getElementById('login-btn');
const pairCodeInput = document.getElementById('pair-code-input');
const pairBtn = document.getElementById('pair-btn');
const authStatus = document.getElementById('auth-status');

const accountLabel = document.getElementById('account-label');
const folderPathEl = document.getElementById('folder-path');
const itemsListEl = document.getElementById('items-list');
const chooseFolderBtn = document.getElementById('choose-folder-btn');
const importFolderBtn = document.getElementById('import-folder-btn');
const importStatusEl = document.getElementById('import-status');
const refreshBtn = document.getElementById('refresh-btn');
const logoutBtn = document.getElementById('logout-btn');

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function renderState(state) {
  if (!state.loggedIn) {
    authView.classList.remove('hidden');
    dashboardView.classList.add('hidden');
    return;
  }

  authView.classList.add('hidden');
  dashboardView.classList.remove('hidden');
  accountLabel.textContent = `Signed in as: ${state.email}`;
  folderPathEl.textContent = state.storageFolder || 'No storage folder selected yet.';

  if (!state.items || state.items.length === 0) {
    itemsListEl.textContent = state.storageFolder
      ? 'This storage folder is empty.'
      : 'Choose a storage folder above to see your vault items.';
    return;
  }

  const frag = document.createDocumentFragment();
  for (const item of state.items) {
    const row = document.createElement('div');
    row.className = 'item-row';

    const left = document.createElement('span');
    left.textContent = `${item.name} (${formatBytes(item.sizeBytes)})`;

    const right = document.createElement('strong');
    right.textContent = item.status;

    row.appendChild(left);
    row.appendChild(right);
    frag.appendChild(row);
  }
  itemsListEl.replaceChildren(frag);
}

loginBtn.addEventListener('click', async () => {
  const email = emailInput.value.trim();
  const password = passwordInput.value;
  if (!email || !password) {
    authStatus.textContent = 'Please enter your email and password.';
    return;
  }
  const state = await window.vaultHost.login(email);
  passwordInput.value = '';
  renderState(state);
});

pairBtn.addEventListener('click', async () => {
  const code = pairCodeInput.value.trim();
  if (!code) {
    authStatus.textContent = 'Please enter your 6-character pairing code.';
    return;
  }
  const state = await window.vaultHost.pair(code);
  pairCodeInput.value = '';
  renderState(state);
});

chooseFolderBtn.addEventListener('click', async () => {
  const state = await window.vaultHost.chooseFolder();
  if (state) renderState(state);
});

window.vaultHost.onImportProgress((prog) => {
  importStatusEl.textContent =
    `Scanned ${prog.processed} • Imported ${prog.imported} • Skipped ${prog.skipped} (${prog.currentFile})`;
});

importFolderBtn.addEventListener('click', async () => {
  importFolderBtn.disabled = true;
  importStatusEl.textContent = 'Scanning folder...';
  try {
    const res = await window.vaultHost.importFromFolder();
    if (res) {
      importStatusEl.textContent =
        `Done: ${res.imported} imported, ${res.skipped} duplicates skipped.`;
      const state = await window.vaultHost.getState();
      renderState(state);
    } else {
      importStatusEl.textContent = '';
    }
  } catch (err) {
    importStatusEl.textContent = err.message;
  } finally {
    importFolderBtn.disabled = false;
  }
});

refreshBtn.addEventListener('click', async () => {
  const state = await window.vaultHost.getState();
  renderState(state);
});

logoutBtn.addEventListener('click', async () => {
  const state = await window.vaultHost.logout();
  renderState(state);
});

(async () => {
  const state = await window.vaultHost.getState();
  renderState(state);
})();
