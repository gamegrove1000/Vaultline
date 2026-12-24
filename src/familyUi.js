import QRCode from 'qrcode';
import { Capacitor } from '@capacitor/core';
import {
  RealFamilyClient,
  FAMILY_QUOTA_PRESETS,
  GROUP_TTL_SECONDS,
  formatCodeLive,
  formatMemberBackupStatus,
  getOrCreateMemberBoxKeypair,
  generateGroupKey,
  wrapGroupKeyForMember,
} from './familyBackend.js';
import { showToast } from './uiFeedback.js';
import { triggerMilestoneMoment, playWelcomeToTheFamily } from './milestones.js';
import { hapticLight, hapticSuccess, hapticWarning } from './nativeBridge.js';
import {
  isCompleteJoinCode,
  mapJoinFailureReason,
  showWelcomeMoment,
} from './welcomeMoment.js';

function formatBytesPlain(bytes) {
  if (bytes === null || bytes === undefined) return 'Unlimited';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(0, Math.round(bytes / (1024 ** 2)))} MB`;
}

async function renderQrInto(el, text) {
  if (!el) return;
  try {
    const svg = await QRCode.toString(text, { type: 'svg', margin: 1, width: 120 });
    el.innerHTML = svg;
  } catch {
    el.textContent = text;
  }
}

function getLocalGroupKeyMap() {
  try {
    return JSON.parse(localStorage.getItem('subern_group_raw_keys_v1') || '{}');
  } catch {
    return {};
  }
}

function saveLocalGroupKey(groupId, rawKeyB64) {
  try {
    const map = getLocalGroupKeyMap();
    map[groupId] = rawKeyB64;
    localStorage.setItem('subern_group_raw_keys_v1', JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function initFamilyUi({ familyClient = new RealFamilyClient(), onDestinationChange = () => {}, onOpenFamilyAlbum = () => {} } = {}) {
  const isMobileNative = Capacitor.isNativePlatform() || /Android|iPhone|iPad/i.test(navigator.userAgent || '');

  // Personal vs Family two-tab switcher
  const tabPersonal = document.getElementById('devices-tab-personal');
  const tabFamily = document.getElementById('devices-tab-family');
  const pagePersonal = document.getElementById('devices-page-personal');
  const pageFamily = document.getElementById('devices-page-family');

  function switchDevicesSubpage(which) {
    const isFam = which === 'family';
    tabPersonal?.classList.toggle('v-btn--primary', !isFam);
    tabPersonal?.classList.toggle('v-btn--ghost', isFam);
    tabFamily?.classList.toggle('v-btn--primary', isFam);
    tabFamily?.classList.toggle('v-btn--ghost', !isFam);
    pagePersonal?.classList.toggle('hidden', isFam);
    pageFamily?.classList.toggle('hidden', !isFam);
    if (isFam) refreshFamilyState();
  }

  tabPersonal?.addEventListener('click', () => switchDevicesSubpage('personal'));
  tabFamily?.addEventListener('click', () => switchDevicesSubpage('family'));

  // ==================== CARD 1: FAMILY GROUP (FAM-) ====================
  const btnOpenCreateGroup = document.getElementById('btn-open-create-group');
  const btnOpenJoinGroup = document.getElementById('btn-open-join-group');
  const createGroupPanel = document.getElementById('family-group-create-panel');
  const joinGroupPanel = document.getElementById('family-group-join-panel');
  const activeGroupPanel = document.getElementById('family-group-active-panel');
  const groupBadge = document.getElementById('family-group-badge');

  const inviteNameEl = document.getElementById('family-invite-name');
  const inviteTtlEl = document.getElementById('family-invite-ttl');
  const maxUsesEl = document.getElementById('family-group-max-uses');
  const chkApproval = document.getElementById('chk-group-require-approval');
  const approvalRiskNote = document.getElementById('group-approval-risk-note');
  const makeCodeBtn = document.getElementById('family-make-code-btn');
  const newCodeBtn = document.getElementById('family-new-code-btn');
  const codeBox = document.getElementById('family-code-box');
  const codeValEl = document.getElementById('family-code-value');
  const codeCountdownEl = document.getElementById('family-code-countdown');
  const codeQrEl = document.getElementById('family-code-qr');
  const copyBtn = document.getElementById('family-copy-code-btn');
  const shareBtn = document.getElementById('family-share-code-btn');

  const joinCodeInput = document.getElementById('family-join-code-input');
  const pasteGroupBtn = document.getElementById('family-paste-group-code');
  const scanGroupQrBtn = document.getElementById('family-scan-group-qr');
  const groupYourNameEl = document.getElementById('family-group-your-name');
  const joinSubmitBtn = document.getElementById('family-join-submit-btn');
  const joinCheckingEl = document.getElementById('family-join-checking');
  const joinCheckingText = document.getElementById('family-join-checking-text');
  const joinWaitingEl = document.getElementById('family-join-waiting');
  const joinWaitingText = document.getElementById('family-join-waiting-text');
  const groupCancelWaitBtn = document.getElementById('family-group-cancel-wait-btn');
  const joinStatusEl = document.getElementById('family-join-status');

  const activeGroupTitle = document.getElementById('family-group-active-title');
  const chkAutoShare = document.getElementById('chk-family-auto-share');
  const pendingListEl = document.getElementById('family-pending-list');
  const membersListEl = document.getElementById('family-members-list');
  const leaveGroupBtn = document.getElementById('family-group-leave-btn');
  const viewAlbumBtn = document.getElementById('btn-view-family-album');

  // ==================== CARD 2: FAMILY LAPTOP (LAP-) ====================
  const btnOpenJoinLaptop = document.getElementById('btn-open-join-laptop');
  const btnSetupLaptopWeb = document.getElementById('btn-setup-family-laptop-web');
  const joinLaptopPanel = document.getElementById('family-laptop-join-panel');
  const ownerLaptopSetup = document.getElementById('family-laptop-owner-setup');
  const activeLaptopPanel = document.getElementById('family-laptop-active-panel');
  const laptopBadge = document.getElementById('family-laptop-badge');

  const laptopCodeInput = document.getElementById('family-laptop-code-input');
  const pasteLaptopBtn = document.getElementById('family-paste-laptop-code');
  const laptopYourNameEl = document.getElementById('family-laptop-your-name');
  const laptopJoinBtn = document.getElementById('family-laptop-join-btn');
  const laptopCheckingEl = document.getElementById('family-laptop-checking');
  const laptopCheckingText = document.getElementById('family-laptop-checking-text');
  const laptopWaitingEl = document.getElementById('family-laptop-waiting');
  const laptopWaitingText = document.getElementById('family-laptop-waiting-text');
  const laptopCancelWaitBtn = document.getElementById('family-laptop-cancel-wait-btn');
  const laptopJoinStatus = document.getElementById('family-laptop-join-status');

  const defaultQuotaEl = document.getElementById('family-default-quota');
  const laptopMakeCodeBtn = document.getElementById('family-laptop-make-code-btn');
  const laptopCodeDisplay = document.getElementById('family-laptop-code-display');

  const laptopStatusTitle = document.getElementById('family-laptop-status-title');
  const laptopUsageLine = document.getElementById('family-laptop-usage-line');
  const laptopPendingList = document.getElementById('family-laptop-pending-list');
  const laptopMembersList = document.getElementById('family-laptop-members-list');
  const downloadBackBtn = document.getElementById('family-download-back-btn');
  const leave30dBtn = document.getElementById('family-leave-30d-btn');

  // Show "Set up a family laptop" ONLY on desktop/laptop browsers (hidden on mobile phones!)
  if (!isMobileNative && btnSetupLaptopWeb) {
    btnSetupLaptopWeb.classList.remove('hidden');
  }

  let currentGroupId = null;
  let currentGroupCode = '';
  let currentLaptopId = null;
  let countdownTimer = null;
  let latestState = { groups: [], laptops: [] };

  btnOpenCreateGroup?.addEventListener('click', () => {
    createGroupPanel?.classList.toggle('hidden');
    joinGroupPanel?.classList.add('hidden');
  });
  btnOpenJoinGroup?.addEventListener('click', () => {
    joinGroupPanel?.classList.toggle('hidden');
    createGroupPanel?.classList.add('hidden');
  });
  chkApproval?.addEventListener('change', () => {
    approvalRiskNote?.classList.toggle('hidden', Boolean(chkApproval.checked));
  });

  // Live auto-formatting while typing or pasting codes; button enabled ONLY when complete
  const syncGroupJoinBtn = () => {
    if (joinSubmitBtn) joinSubmitBtn.disabled = !isCompleteJoinCode(joinCodeInput?.value || '');
  };
  const syncLaptopJoinBtn = () => {
    if (laptopJoinBtn) laptopJoinBtn.disabled = !isCompleteJoinCode(laptopCodeInput?.value || '');
  };

  joinCodeInput?.addEventListener('input', () => {
    joinCodeInput.value = formatCodeLive(joinCodeInput.value);
    syncGroupJoinBtn();
  });
  laptopCodeInput?.addEventListener('input', () => {
    laptopCodeInput.value = formatCodeLive(laptopCodeInput.value);
    syncLaptopJoinBtn();
  });

  pasteGroupBtn?.addEventListener('click', async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (joinCodeInput) joinCodeInput.value = formatCodeLive(txt);
      syncGroupJoinBtn();
    } catch {
      showToast('Long-press the code box to paste.');
    }
  });
  pasteLaptopBtn?.addEventListener('click', async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (laptopCodeInput) laptopCodeInput.value = formatCodeLive(txt);
      syncLaptopJoinBtn();
    } catch {
      showToast('Long-press the code box to paste.');
    }
  });
  scanGroupQrBtn?.addEventListener('click', () => {
    showToast('Point your phone camera QR scanner at the FAM- code, or paste the code directly.');
  });

  async function issueGroupCode(existingGroupId = null) {
    const kp = await getOrCreateMemberBoxKeypair();
    let groupId = existingGroupId || currentGroupId;
    if (!groupId) {
      const groupKey = await generateGroupKey();
      const mod = await import('libsodium-wrappers-sumo');
      const sodium = mod.default;
      await sodium.ready;
      const rawKeyB64 = sodium.to_base64(groupKey);
      const wrappedForSelf = await wrapGroupKeyForMember(groupKey, kp.publicKeyB64);

      const created = await familyClient.createFamilyGroup({
        name: inviteNameEl?.value?.trim() || 'Our Family',
        ownerName: 'Owner',
        requireApproval: chkApproval ? chkApproval.checked : true,
        publicKey: kp.publicKeyB64,
        wrappedGroupKey: wrappedForSelf,
      });
      if (!created.ok) {
        showToast(created.message || 'Sign in under Settings first.');
        return;
      }
      groupId = created.group_id;
      currentGroupId = groupId;
      saveLocalGroupKey(groupId, rawKeyB64);
    }

    const ttlSec = GROUP_TTL_SECONDS[inviteTtlEl?.value || '7d'] || GROUP_TTL_SECONDS['7d'];
    const maxUses = Number(maxUsesEl?.value || 10);
    const codeRes = await familyClient.createGroupCode({ groupId, ttlSeconds: ttlSec, maxUses });
    if (!codeRes.ok) {
      showToast(codeRes.message || 'Could not create group code.');
      return;
    }

    currentGroupCode = codeRes.code;
    codeBox?.classList.remove('hidden');
    if (codeValEl) codeValEl.textContent = currentGroupCode;
    await renderQrInto(codeQrEl, currentGroupCode);

    if (countdownTimer) clearInterval(countdownTimer);
    const updateCountdown = () => {
      if (!codeCountdownEl) return;
      const remMs = Math.max(0, new Date(codeRes.expires_at).getTime() - Date.now());
      const hrs = Math.floor(remMs / 3600000);
      const mins = Math.floor((remMs % 3600000) / 60000);
      codeCountdownEl.textContent = remMs > 0 ? `Expires in ${hrs}h ${mins}m` : 'This code has expired.';
    };
    updateCountdown();
    countdownTimer = setInterval(updateCountdown, 15000);
    await refreshFamilyState();
  }

  makeCodeBtn?.addEventListener('click', () => issueGroupCode(null));
  newCodeBtn?.addEventListener('click', () => issueGroupCode(currentGroupId));

  copyBtn?.addEventListener('click', async () => {
    if (!currentGroupCode) return;
    try {
      await navigator.clipboard.writeText(currentGroupCode);
      showToast('Family code copied');
    } catch {
      showToast(currentGroupCode);
    }
  });

  shareBtn?.addEventListener('click', async () => {
    if (!currentGroupCode) return;
    const text = `Join our family on Subern. Open Subern, go to Devices > Family > Join a family group and enter: ${currentGroupCode}`;
    if (navigator.share) {
      try { await navigator.share({ text }); return; } catch { /* ignore */ }
    }
    try { await navigator.clipboard.writeText(text); } catch {}
    showToast('Invite message copied to share on WhatsApp');
  });

  let groupJoinBusy = false;
  joinSubmitBtn?.addEventListener('click', async () => {
    if (groupJoinBusy) return;
    const rawCode = joinCodeInput?.value || '';
    if (!isCompleteJoinCode(rawCode)) {
      hapticWarning();
      if (joinStatusEl) joinStatusEl.textContent = 'Enter the full code (like FAM-4F7K-92QM).';
      return;
    }
    groupJoinBusy = true;
    joinSubmitBtn.disabled = true;
    joinCheckingEl?.classList.remove('hidden');
    if (joinCheckingText) joinCheckingText.textContent = 'Checking your code...';
    if (joinStatusEl) joinStatusEl.textContent = '';
    hapticLight();

    const slowTimer = setTimeout(() => {
      if (joinCheckingText) joinCheckingText.textContent = 'This is taking longer than usual. Still checking...';
    }, 15000);

    try {
      const kp = await getOrCreateMemberBoxKeypair();
      const res = await familyClient.redeemGroupCode({
        code: rawCode,
        displayName: groupYourNameEl?.value?.trim() || 'Family member',
        publicKey: kp.publicKeyB64,
      });
      if (!res?.ok) {
        hapticWarning();
        const msg = mapJoinFailureReason(res, 'group');
        if (joinStatusEl) joinStatusEl.textContent = msg;
        showToast(msg);
      } else {
        if (res.status === 'pending') {
          hapticLight();
          joinWaitingEl?.classList.remove('hidden');
          if (joinWaitingText) {
            joinWaitingText.textContent = `Waiting for ${res.owner_name || 'the owner'} to allow you`;
          }
          if (joinStatusEl) joinStatusEl.textContent = '';
        } else {
          hapticSuccess();
          playWelcomeToTheFamily({
            joinId: res.group_id || currentGroupId || rawCode.trim(),
            familyName: res.group_name || 'Your Family',
          }).catch(() => {});
          showWelcomeMoment({
            id: res.group_id || currentGroupId || rawCode,
            kind: 'group',
            name: res.group_name || 'your Family Group',
            ownerName: res.owner_name || '',
            onSendPhotos: () => onOpenFamilyAlbum(res.group_id || currentGroupId),
          });
        }
        await refreshFamilyState();
      }
    } finally {
      clearTimeout(slowTimer);
      joinCheckingEl?.classList.add('hidden');
      groupJoinBusy = false;
      syncGroupJoinBtn();
    }
  });

  groupCancelWaitBtn?.addEventListener('click', async () => {
    if (currentGroupId) {
      await familyClient.leaveGroup({ groupId: currentGroupId }).catch(() => {});
    }
    joinWaitingEl?.classList.add('hidden');
    if (joinStatusEl) joinStatusEl.textContent = 'Join request cancelled.';
    await refreshFamilyState();
  });

  chkAutoShare?.addEventListener('change', async () => {
    if (!currentGroupId) return;
    await familyClient.setAutoShareNewPhotos({ groupId: currentGroupId, autoShareNew: chkAutoShare.checked });
    showToast(chkAutoShare.checked ? 'Auto-sharing new photos with family' : 'Auto-share turned off');
  });

  leaveGroupBtn?.addEventListener('click', async () => {
    if (!currentGroupId) return;
    const res = await familyClient.leaveGroup({ groupId: currentGroupId });
    if (res.ok) {
      currentGroupId = null;
      showToast('You left the family group. Your own photos stay safe with you.');
      await refreshFamilyState();
    }
  });

  viewAlbumBtn?.addEventListener('click', () => onOpenFamilyAlbum(currentGroupId));

  // ==================== FAMILY LAPTOP ACTIONS ====================
  btnOpenJoinLaptop?.addEventListener('click', () => {
    joinLaptopPanel?.classList.toggle('hidden');
    ownerLaptopSetup?.classList.add('hidden');
  });
  btnSetupLaptopWeb?.addEventListener('click', () => {
    ownerLaptopSetup?.classList.toggle('hidden');
    joinLaptopPanel?.classList.add('hidden');
  });

  laptopMakeCodeBtn?.addEventListener('click', async () => {
    const devId = `web-laptop-${navigator.platform || 'pc'}`.replace(/[^a-zA-Z0-9_-]/g, '');
    await familyClient.registerDevice({ id: devId, name: 'Browser Family Laptop', type: 'laptop' });
    const quotaKey = defaultQuotaEl?.value || '50gb';
    const reg = await familyClient.registerFamilyLaptop({
      deviceId: devId,
      name: 'Family Laptop',
      ownerName: 'Owner',
      defaultQuotaBytes: FAMILY_QUOTA_PRESETS[quotaKey],
    });
    if (!reg.ok) {
      showToast(reg.message || 'Sign in first.');
      return;
    }
    currentLaptopId = reg.laptop_id;
    const codeRes = await familyClient.createLaptopCode({ laptopId: reg.laptop_id, deviceId: devId });
    if (codeRes.ok && laptopCodeDisplay) {
      laptopCodeDisplay.textContent = codeRes.code;
      await refreshFamilyState();
    } else {
      showToast(codeRes.message || 'Could not generate laptop code.');
    }
  });

  let laptopJoinBusy = false;
  laptopJoinBtn?.addEventListener('click', async () => {
    if (laptopJoinBusy) return;
    const rawCode = laptopCodeInput?.value || '';
    if (!isCompleteJoinCode(rawCode)) {
      hapticWarning();
      if (laptopJoinStatus) laptopJoinStatus.textContent = 'Enter the full code (like LAP-4F7K-92QM).';
      return;
    }
    laptopJoinBusy = true;
    laptopJoinBtn.disabled = true;
    laptopCheckingEl?.classList.remove('hidden');
    if (laptopCheckingText) laptopCheckingText.textContent = 'Checking your code...';
    if (laptopJoinStatus) laptopJoinStatus.textContent = '';
    hapticLight();

    const slowTimer = setTimeout(() => {
      if (laptopCheckingText) laptopCheckingText.textContent = 'This is taking longer than usual. Still checking...';
    }, 15000);

    try {
      const res = await familyClient.redeemLaptopCode({
        code: rawCode,
        displayName: laptopYourNameEl?.value?.trim() || 'Family phone',
      });
      if (!res?.ok) {
        hapticWarning();
        const msg = mapJoinFailureReason(res, 'laptop');
        if (laptopJoinStatus) laptopJoinStatus.textContent = msg;
        showToast(msg);
      } else {
        if (res.status === 'pending') {
          hapticLight();
          laptopWaitingEl?.classList.remove('hidden');
          if (laptopWaitingText) {
            laptopWaitingText.textContent = `Waiting for ${res.owner_name || 'the laptop owner'} to allow you`;
          }
          if (laptopJoinStatus) laptopJoinStatus.textContent = '';
        } else {
          hapticSuccess();
          playWelcomeToTheFamily({
            joinId: res.laptop_id || currentLaptopId || rawCode.trim(),
            familyName: res.laptop_name || 'Family Laptop',
          }).catch(() => {});
          showWelcomeMoment({
            id: res.laptop_id || currentLaptopId || rawCode,
            kind: 'laptop',
            name: res.laptop_name || 'Family laptop',
            ownerName: res.owner_name || '',
            quotaBytes: res.quota_bytes,
            onSendPhotos: () => document.getElementById('home-open-upload')?.click(),
          });
        }
        await refreshFamilyState();
      }
    } finally {
      clearTimeout(slowTimer);
      laptopCheckingEl?.classList.add('hidden');
      laptopJoinBusy = false;
      syncLaptopJoinBtn();
    }
  });

  laptopCancelWaitBtn?.addEventListener('click', async () => {
    if (currentLaptopId) {
      await familyClient.leaveFamilyLaptop({ laptopId: currentLaptopId }).catch(() => {});
    }
    laptopWaitingEl?.classList.add('hidden');
    if (laptopJoinStatus) laptopJoinStatus.textContent = 'Connection request cancelled.';
    await refreshFamilyState();
  });

  downloadBackBtn?.addEventListener('click', () => {
    showToast('Request sent. The family laptop will upload your locked originals for download when it is on.');
  });

  leave30dBtn?.addEventListener('click', async () => {
    if (!currentLaptopId) return;
    const res = await familyClient.leaveFamilyLaptop({ laptopId: currentLaptopId });
    if (res.ok) {
      currentLaptopId = null;
      onDestinationChange('personal');
      showToast('Disconnected from family laptop. Your locked files are kept for 30 days.');
      await refreshFamilyState();
    }
  });

  async function refreshFamilyState() {
    const state = await familyClient.getMyFamilyState();
    if (!state.ok) return;
    latestState = state;

    // Render Card 1: Family Group
    const grp = state.groups?.[0] || null;
    if (grp) {
      currentGroupId = grp.id;
      activeGroupPanel?.classList.remove('hidden');
      if (groupBadge) {
        groupBadge.textContent =
          grp.my_status === 'pending' ? `Waiting for ${grp.owner_name}`
          : grp.my_status === 'declined' ? 'Declined'
          : "You're in";
      }
      if (activeGroupTitle) activeGroupTitle.textContent = `${grp.name} (${grp.album_count || 0} shared)`;
      if (chkAutoShare) chkAutoShare.checked = Boolean(grp.my_auto_share_new);

      if (grp.my_status === 'pending') {
        joinWaitingEl?.classList.remove('hidden');
        if (joinWaitingText) joinWaitingText.textContent = `Waiting for ${grp.owner_name} to allow you`;
      } else {
        joinWaitingEl?.classList.add('hidden');
      }
      if (grp.my_status === 'active' && grp.my_role !== 'owner') {
        showWelcomeMoment({
          id: grp.id,
          kind: 'group',
          name: grp.name,
          ownerName: grp.owner_name,
          onSendPhotos: () => onOpenFamilyAlbum(grp.id),
        });
      }
      if (grp.my_status === 'declined' && joinStatusEl) {
        joinStatusEl.textContent = `${grp.owner_name} said no. You can ask again.`;
      }

      const pending = (grp.members || []).filter((m) => m.status === 'pending');
      const active = (grp.members || []).filter((m) => m.status === 'active');

      if (pendingListEl) {
        pendingListEl.replaceChildren();
        if (!pending.length) {
          pendingListEl.textContent = 'No one waiting right now.';
        } else {
          for (const m of pending) {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex; justify-content:space-between; align-items:center; gap:8px; margin-top:6px;';
            const lbl = document.createElement('span');
            lbl.textContent = `${m.display_name} wants to join`;
            const btns = document.createElement('div');
            btns.style.cssText = 'display:flex; gap:6px;';
            if (grp.my_role === 'owner') {
              const appBtn = document.createElement('button');
              appBtn.className = 'v-btn v-btn--primary v-btn--sm';
              appBtn.textContent = 'Approve';
              appBtn.onclick = async () => {
                let wrappedKey = null;
                if (m.public_key) {
                  const rawB64 = getLocalGroupKeyMap()[grp.id];
                  if (rawB64) {
                    const mod = await import('libsodium-wrappers-sumo');
                    const sodium = mod.default;
                    await sodium.ready;
                    wrappedKey = await wrapGroupKeyForMember(sodium.from_base64(rawB64), m.public_key);
                  }
                }
                await familyClient.approveGroupMember({ groupId: grp.id, memberUserId: m.user_id, wrappedGroupKey: wrappedKey });
                showToast(`${m.display_name} approved`);
                triggerMilestoneMoment('family_member_approved').catch(() => {});
                refreshFamilyState();
              };
              const decBtn = document.createElement('button');
              decBtn.className = 'v-btn v-btn--sm';
              decBtn.textContent = 'Decline';
              decBtn.onclick = async () => {
                await familyClient.declineGroupMember({ groupId: grp.id, memberUserId: m.user_id });
                refreshFamilyState();
              };
              btns.append(appBtn, decBtn);
            }
            row.append(lbl, btns);
            pendingListEl.appendChild(row);
          }
        }
      }

      if (membersListEl) {
        membersListEl.replaceChildren();
        for (const m of active) {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex; justify-content:space-between; align-items:center; gap:8px; padding:4px 0;';
          const lbl = document.createElement('span');
          lbl.textContent = `${m.display_name}${m.role === 'owner' ? ' (owner)' : ''}`;
          row.appendChild(lbl);
          if (grp.my_role === 'owner' && m.role !== 'owner') {
            const remBtn = document.createElement('button');
            remBtn.className = 'v-btn v-btn--sm';
            remBtn.textContent = 'Remove';
            remBtn.onclick = async () => {
              // Rotate group key for remaining active members
              const rotatedKey = await generateGroupKey();
              const mod = await import('libsodium-wrappers-sumo');
              const sodium = mod.default;
              await sodium.ready;
              saveLocalGroupKey(grp.id, sodium.to_base64(rotatedKey));
              const rotatedWrapped = {};
              for (const peer of active) {
                if (peer.user_id !== m.user_id && peer.public_key) {
                  rotatedWrapped[peer.user_id] = await wrapGroupKeyForMember(rotatedKey, peer.public_key);
                }
              }
              await familyClient.removeGroupMember({ groupId: grp.id, memberUserId: m.user_id, rotatedWrappedKeys: rotatedWrapped });
              showToast(`${m.display_name} removed and group key rotated`);
              refreshFamilyState();
            };
            row.appendChild(remBtn);
          }
          membersListEl.appendChild(row);
        }
      }
    } else {
      activeGroupPanel?.classList.add('hidden');
      if (groupBadge) groupBadge.textContent = 'Shared album';
    }

    // Render Card 2: Family Laptop
    const lap = state.laptops?.[0] || null;
    if (lap) {
      currentLaptopId = lap.id;
      activeLaptopPanel?.classList.remove('hidden');
      const online = lap.last_heartbeat && Date.now() - new Date(lap.last_heartbeat).getTime() <= 120000;
      if (laptopStatusTitle) {
        laptopStatusTitle.textContent = `${lap.name} (${online ? 'Online' : 'Off — photos wait safely in cloud'})`;
      }
      if (lap.my_status === 'active') {
        laptopWaitingEl?.classList.add('hidden');
        if (laptopBadge) laptopBadge.textContent = 'Connected';
        onDestinationChange('family', lap.id);
        if (laptopUsageLine) {
          laptopUsageLine.textContent = `${formatBytesPlain(lap.my_used_bytes)} of ${formatBytesPlain(lap.my_quota_bytes)} used · ${formatMemberBackupStatus(lap.my_last_backup_at)}`;
        }
        showWelcomeMoment({
          id: lap.id,
          kind: 'laptop',
          name: lap.name,
          ownerName: lap.owner_name,
          quotaBytes: lap.my_quota_bytes,
          onSendPhotos: () => document.getElementById('home-open-upload')?.click(),
        });
      } else if (lap.my_status === 'pending') {
        if (laptopBadge) laptopBadge.textContent = `Waiting for ${lap.owner_name}`;
        laptopWaitingEl?.classList.remove('hidden');
        if (laptopWaitingText) laptopWaitingText.textContent = `Waiting for ${lap.owner_name} to allow you`;
      } else if (lap.my_status === 'declined') {
        laptopWaitingEl?.classList.add('hidden');
        if (laptopBadge) laptopBadge.textContent = 'Declined';
        if (laptopJoinStatus) laptopJoinStatus.textContent = `${lap.owner_name} said no. You can ask again.`;
      } else if (lap.my_status === 'owner') {
        if (laptopBadge) laptopBadge.textContent = 'Your family laptop';
        if (laptopUsageLine && typeof lap.free_disk_bytes === 'number') {
          laptopUsageLine.textContent = `Free disk space: ${formatBytesPlain(lap.free_disk_bytes)}`;
        }
      }

      if (laptopPendingList && lap.my_status === 'owner') {
        laptopPendingList.replaceChildren();
        for (const pm of (lap.members || []).filter((m) => m.status === 'pending')) {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex; justify-content:space-between; align-items:center; gap:8px; margin-top:6px;';
          row.innerHTML = `<span>${pm.display_name} wants to connect. Allow?</span>`;
          const btns = document.createElement('div');
          btns.style.cssText = 'display:flex; gap:6px;';
          const allowBtn = document.createElement('button');
          allowBtn.className = 'v-btn v-btn--primary v-btn--sm';
          allowBtn.textContent = 'Allow';
          allowBtn.onclick = async () => {
            await familyClient.approveLaptopMember({ laptopId: lap.id, memberUserId: pm.user_id });
            triggerMilestoneMoment('family_member_approved').catch(() => {});
            refreshFamilyState();
          };
          const decBtn = document.createElement('button');
          decBtn.className = 'v-btn v-btn--sm';
          decBtn.textContent = 'Decline';
          decBtn.onclick = async () => {
            await familyClient.declineLaptopMember({ laptopId: lap.id, memberUserId: pm.user_id });
            refreshFamilyState();
          };
          btns.append(allowBtn, decBtn);
          row.appendChild(btns);
          laptopPendingList.appendChild(row);
        }
      }

      if (laptopMembersList && lap.my_status === 'owner') {
        laptopMembersList.replaceChildren();
        for (const am of (lap.members || []).filter((m) => m.status === 'active')) {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex; justify-content:space-between; align-items:center; gap:8px; padding:4px 0;';
          row.innerHTML = `<span>${am.display_name} · ${formatBytesPlain(am.used_bytes)} / ${formatBytesPlain(am.quota_bytes)} · ${formatMemberBackupStatus(am.last_backup_at)}</span>`;
          const rem = document.createElement('button');
          rem.className = 'v-btn v-btn--sm';
          rem.textContent = 'Remove';
          rem.onclick = async () => {
            await familyClient.removeLaptopMember({ laptopId: lap.id, memberUserId: am.user_id });
            showToast(`${am.display_name} removed. Files kept 30 days.`);
            refreshFamilyState();
          };
          row.appendChild(rem);
          laptopMembersList.appendChild(row);
        }
      }
    } else {
      activeLaptopPanel?.classList.add('hidden');
    }
  }

  // 10-second polling fallback + Supabase Realtime subscription when available
  setInterval(() => {
    if (!pageFamily?.classList.contains('hidden')) {
      refreshFamilyState().catch(() => {});
    }
  }, 10000);

  if (familyClient.supabase?.channel) {
    try {
      familyClient.supabase
        .channel('subern-family-live')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'family_group_members' }, () => refreshFamilyState())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'family_laptop_members' }, () => refreshFamilyState())
        .subscribe();
    } catch {
      // 10-second polling handles updates reliably
    }
  }

  return {
    switchDevicesSubpage,
    refreshFamilyState,
    getActiveGroupId: () => currentGroupId,
    getActiveFamilyLaptopId: () => currentLaptopId,
    getLatestState: () => latestState,
  };
}
