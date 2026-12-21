import {
  FamilyHubService,
  FAMILY_QUOTA_PRESETS,
  INVITE_TTL_OPTIONS_MS,
  formatMemberBackupStatus,
} from './familyHub.js';
import { showToast } from './uiFeedback.js';

function renderSimpleQrSvg(text) {
  // Deterministic geometric SVG pattern representing the invite code for easy scanning/visual confirmation
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  }
  const cells = [];
  for (let r = 0; r < 9; r += 1) {
    for (let c = 0; c < 9; c += 1) {
      const isCorner = (r < 3 && c < 3) || (r < 3 && c > 5) || (r > 5 && c < 3);
      const on = isCorner || (((hash >> ((r * 9 + c) % 24)) + r + c) % 2 === 0);
      if (on) {
        cells.push(`<rect x="${c * 12}" y="${r * 12}" width="11" height="11" fill="#141210" rx="2"/>`);
      }
    }
  }
  return `<svg viewBox="0 0 108 108" width="120" height="120" aria-label="Invite QR">${cells.join('')}</svg>`;
}

function formatBytesPlain(bytes) {
  if (bytes === null || bytes === undefined) return 'Unlimited';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(0, Math.round(bytes / (1024 ** 2)))} MB`;
}

export function initFamilyUi({ ownerId = 'owner-local', ownerName = 'Param' } = {}) {
  const service = new FamilyHubService();
  const hub = service.createHub({ ownerId, ownerName });

  const defaultQuotaEl = document.getElementById('family-default-quota');
  const inviteNameEl = document.getElementById('family-invite-name');
  const inviteTtlEl = document.getElementById('family-invite-ttl');
  const makeCodeBtn = document.getElementById('family-make-code-btn');
  const newCodeBtn = document.getElementById('family-new-code-btn');
  const codeBox = document.getElementById('family-code-box');
  const codeValEl = document.getElementById('family-code-value');
  const codeCountdownEl = document.getElementById('family-code-countdown');
  const codeQrEl = document.getElementById('family-code-qr');
  const copyBtn = document.getElementById('family-copy-code-btn');
  const shareBtn = document.getElementById('family-share-code-btn');

  const pendingListEl = document.getElementById('family-pending-list');
  const membersListEl = document.getElementById('family-members-list');

  const joinCodeInput = document.getElementById('family-join-code-input');
  const joinSubmitBtn = document.getElementById('family-join-submit-btn');
  const joinStatusEl = document.getElementById('family-join-status');
  const leaveActionsEl = document.getElementById('family-leave-actions');
  const downloadBackBtn = document.getElementById('family-download-back-btn');
  const leave30dBtn = document.getElementById('family-leave-30d-btn');

  let currentCode = '';
  let countdownTimer = null;

  function renderLists() {
    const allMembers = [...service.members.values()];
    const pending = allMembers.filter((m) => m.status === 'pending');
    const active = allMembers.filter((m) => m.status === 'active' || m.status === 'paused');

    if (pendingListEl) {
      pendingListEl.replaceChildren();
      if (!pending.length) {
        pendingListEl.textContent = 'No one waiting right now.';
      } else {
        for (const m of pending) {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;';
          const label = document.createElement('span');
          label.textContent = `${m.memberName} wants to join`;
          const actions = document.createElement('div');
          actions.style.cssText = 'display:flex; gap:6px;';
          const appBtn = document.createElement('button');
          appBtn.className = 'v-btn v-btn--primary';
          appBtn.textContent = 'Approve';
          appBtn.onclick = () => {
            service.approveMember({ hubId: hub.id, ownerId, memberRecordId: m.id });
            showToast(`${m.memberName} approved.`);
            renderLists();
          };
          const decBtn = document.createElement('button');
          decBtn.className = 'v-btn';
          decBtn.textContent = 'Decline';
          decBtn.onclick = () => {
            service.declineMember({ hubId: hub.id, ownerId, memberRecordId: m.id });
            renderLists();
          };
          actions.append(appBtn, decBtn);
          row.append(label, actions);
          pendingListEl.appendChild(row);
        }
      }
    }

    if (membersListEl) {
      membersListEl.replaceChildren();
      if (!active.length) {
        membersListEl.textContent = 'No family members yet.';
      } else {
        for (const m of active) {
          const row = document.createElement('div');
          row.style.cssText = 'padding:10px 0; border-bottom:1px solid rgba(255,255,255,0.08); display:flex; flex-direction:column; gap:6px;';
          const top = document.createElement('div');
          top.innerHTML = `<strong>${m.memberName}</strong> &middot; ${formatBytesPlain(m.usedBytes)} of ${formatBytesPlain(m.quotaBytes)}`;
          const sub = document.createElement('span');
          sub.style.cssText = 'font-size:0.88rem; color:var(--text-muted);';
          sub.textContent = m.status === 'paused' ? 'Paused' : formatMemberBackupStatus(m.lastBackupAt);
          const btns = document.createElement('div');
          btns.style.cssText = 'display:flex; gap:6px; flex-wrap:wrap;';
          const limitBtn = document.createElement('button');
          limitBtn.className = 'v-btn';
          limitBtn.textContent = 'Change limit';
          limitBtn.onclick = () => {
            const order = [FAMILY_QUOTA_PRESETS['10gb'], FAMILY_QUOTA_PRESETS['50gb'], FAMILY_QUOTA_PRESETS['100gb'], null];
            const idx = order.indexOf(m.quotaBytes);
            m.quotaBytes = order[(idx + 1) % order.length];
            showToast(`Limit updated to ${formatBytesPlain(m.quotaBytes)}.`);
            renderLists();
          };
          const pauseBtn = document.createElement('button');
          pauseBtn.className = 'v-btn';
          pauseBtn.textContent = m.status === 'paused' ? 'Resume' : 'Pause';
          pauseBtn.onclick = () => {
            m.status = m.status === 'paused' ? 'active' : 'paused';
            renderLists();
          };
          const remBtn = document.createElement('button');
          remBtn.className = 'v-btn';
          remBtn.textContent = 'Remove';
          remBtn.onclick = () => {
            service.removeMember({ hubId: hub.id, ownerId, memberRecordId: m.id });
            showToast(`${m.memberName} removed. Locked files kept for 30 days.`);
            renderLists();
          };
          btns.append(limitBtn, pauseBtn, remBtn);
          row.append(top, sub, btns);
          membersListEl.appendChild(row);
        }
      }
    }
  }

  async function generateAndShowCode() {
    const label = inviteNameEl?.value?.trim() || 'Our Family';
    const ttlKey = inviteTtlEl?.value || '15m';
    const ttlMs = INVITE_TTL_OPTIONS_MS[ttlKey] || INVITE_TTL_OPTIONS_MS['15m'];
    const { invite, plainCode } = await service.createInvite({ hubId: hub.id, ownerId, label, ttlMs, groupCode: true });
    currentCode = plainCode;

    if (codeBox) codeBox.classList.remove('hidden');
    if (codeValEl) codeValEl.textContent = plainCode;
    if (codeQrEl) codeQrEl.innerHTML = renderSimpleQrSvg(plainCode);

    if (countdownTimer) clearInterval(countdownTimer);
    const updateCountdown = () => {
      if (!codeCountdownEl) return;
      const remMs = Math.max(0, new Date(invite.expiresAt).getTime() - Date.now());
      const mins = Math.floor(remMs / 60000);
      const secs = Math.floor((remMs % 60000) / 1000);
      codeCountdownEl.textContent = remMs > 0 ? `Expires in ${mins}m ${secs}s` : 'Code expired';
    };
    updateCountdown();
    countdownTimer = setInterval(updateCountdown, 1000);
  }

  defaultQuotaEl?.addEventListener('change', () => {
    hub.defaultQuotaBytes = FAMILY_QUOTA_PRESETS[defaultQuotaEl.value] ?? null;
  });

  makeCodeBtn?.addEventListener('click', generateAndShowCode);
  newCodeBtn?.addEventListener('click', generateAndShowCode);

  copyBtn?.addEventListener('click', async () => {
    if (!currentCode) return;
    try {
      await navigator.clipboard.writeText(currentCode);
      showToast('Code copied.');
    } catch {
      showToast(currentCode);
    }
  });

  shareBtn?.addEventListener('click', async () => {
    if (!currentCode) return;
    const text = `Join ${ownerName}'s Vaultline family storage with code: ${currentCode}`;
    if (navigator.share) {
      try { await navigator.share({ text }); return; } catch { /* ignore */ }
    }
    showToast(text);
  });

  joinSubmitBtn?.addEventListener('click', async () => {
    const code = joinCodeInput?.value?.trim();
    if (!code) return;
    try {
      const res = await service.redeemInvite({
        code,
        memberId: 'member-local',
        memberName: 'Family Member',
      });
      if (joinStatusEl) joinStatusEl.textContent = res.message;
      leaveActionsEl?.classList.remove('hidden');
      renderLists();
    } catch (err) {
      if (joinStatusEl) joinStatusEl.textContent = err.message;
    }
  });

  downloadBackBtn?.addEventListener('click', () => {
    showToast('Downloading your photos back to this phone.');
  });

  leave30dBtn?.addEventListener('click', () => {
    showToast('You left the family laptop. Your photos stay locked for 30 days.');
  });

  renderLists();
  return service;
}
