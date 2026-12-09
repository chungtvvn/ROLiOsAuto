let autoRefreshInterval = null;
let currentSummaryData = null;

// Thông báo nổi (Toast) dùng chung cho toàn bộ giao diện Cluster Manager
function showToast(message, durationMs = 3800) {
  let container = document.getElementById('rolToastContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'rolToastContainer';
    container.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:99999;display:flex;flex-direction:column;gap:8px;max-width:420px;pointer-events:none;';
    document.body.appendChild(container);
  }
  const el = document.createElement('div');
  el.textContent = String(message || '');
  el.style.cssText = 'background:rgba(15,23,42,0.95);color:#f8fafc;border:1px solid rgba(56,189,248,0.45);padding:10px 14px;border-radius:10px;font-size:13px;line-height:1.4;box-shadow:0 8px 24px rgba(0,0,0,0.45);transition:opacity 0.25s ease;opacity:0;';
  container.appendChild(el);
  requestAnimationFrame(() => { el.style.opacity = '1'; });
  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 280);
  }, durationMs);
}

// Initialization
document.addEventListener('DOMContentLoaded', () => {
  const dateEl = document.getElementById('dailyReportDate');
  if (dateEl && !dateEl.value) {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    dateEl.value = `${y}-${m}-${d}`;
    dateEl.addEventListener('change', () => fetchDailyGroupReport());
  }
  fetchClusterSummary();
  fetchDailyGroupReport();
  startAutoRefresh();
});

function toggleAutoRefresh(enabled) {
  if (enabled) {
    startAutoRefresh();
  } else {
    clearInterval(autoRefreshInterval);
    autoRefreshInterval = null;
  }
}

function startAutoRefresh() {
  if (autoRefreshInterval) clearInterval(autoRefreshInterval);
  autoRefreshInterval = setInterval(fetchClusterSummary, 2500);
}

// Fetch live cluster state
async function fetchClusterSummary() {
  try {
    const res = await fetch('/api/cluster/summary');
    if (!res.ok) throw new Error('Network error');
    const data = await res.json();
    currentSummaryData = data;
    renderSummary(data);
    fetchDailyGroupReport();
  } catch (e) {
    console.error('Fetch error:', e);
    document.getElementById('headerOnlineCount').innerText = 'Mất kết nối máy chủ';
  }
}

// Render Top Summary Cards
function renderSummary(data) {
  const { totals, clusters } = data;

  // Header status
  document.getElementById('headerOnlineCount').innerText = `${totals.onlineCount} / ${totals.totalCount} Máy Đang Online`;

  // Total Zen
  document.getElementById('totalZenCombined').innerText = `${(totals.totalZenCombined || 0).toLocaleString()} Zen`;
  document.getElementById('totalZenBag').innerText = (totals.totalGold || 0).toLocaleString();
  document.getElementById('totalZenVault').innerText = (totals.totalVaultGold || 0).toLocaleString();

  // Jewels
  const j = totals.jewels || {};
  document.getElementById('totalBless').innerText = j.bless || 0;
  document.getElementById('totalSoul').innerText = j.soul || 0;
  document.getElementById('totalChaos').innerText = j.chaos || 0;
  document.getElementById('totalLife').innerText = j.life || 0;
  document.getElementById('totalCreation').innerText = j.creation || 0;
  document.getElementById('totalHarmony').innerText = j.harmony || 0;
  document.getElementById('totalFeather').innerText = j.feather || 0;
  document.getElementById('totalCrest').innerText = j.crest || 0;
  document.getElementById('totalExc').innerText = (totals.items && totals.items.excellent) || 0;

  // Slots
  const sl = totals.slots || {};
  const usedSlots = (sl.total || 0) - (sl.empty || 0);
  document.getElementById('totalSlotSummary').innerText = `${usedSlots} / ${sl.total || 0} Ô Đã Dùng`;
  const pct = sl.total > 0 ? Math.round((usedSlots / sl.total) * 100) : 0;
  document.getElementById('totalSlotBar').style.width = `${pct}%`;
  const blockedTxt = (totals.blockedCount > 0) ? ` (đã loại ${totals.blockedCount} acc Block)` : '';
  document.getElementById('slotDetailSub').innerText = `Còn trống ${sl.empty || 0} ô chứa trên ${totals.totalCount} máy${blockedTxt}`;

  // Render Blocked Accounts Summary, IP Alerts & Clusters
  renderBlockedResourcesBanner(data.blockedStats);
  renderIpLimitBanner(data);
  renderClusters(clusters);
}

function renderBlockedResourcesBanner(bs) {
  const banner = document.getElementById('blockedResourcesBanner');
  if (!banner) return;
  if (!bs || !bs.blockedCount) {
    banner.style.display = 'none';
    banner.innerHTML = '';
    return;
  }
  const j = bs.jewels || {};
  const it = bs.items || {};
  const rows = (bs.accounts || []).map(acc => `
    <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; background:rgba(15,23,42,0.7); border:1px solid rgba(239,68,68,0.35); padding:6px 10px; border-radius:6px; font-size:12px;">
      <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px;">
        <span style="color:#fca5a5; font-weight:700;">⛔ ${escDailyHtml(acc.charName)}</span>
        <span style="color:#94a3b8; font-size:11px;">(${escDailyHtml(acc.ip)}${acc.level ? ' · Lv ' + acc.level : ''})</span>
        <span style="background:rgba(239,68,68,0.18); color:#fecaca; padding:1px 6px; border-radius:4px; font-size:11px;">${escDailyHtml(acc.reason || 'Blocked')}</span>
      </div>
      <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px;">
        <span style="color:#facc15;">🪙 ${Number(acc.totalZen || 0).toLocaleString()} Zen</span>
        <span style="color:#38bdf8;">💎 ${acc.jewelsTotal || 0} Ngọc (B:${acc.jewels?.bless || 0}/S:${acc.jewels?.soul || 0}/C:${acc.jewels?.chaos || 0}/L:${acc.jewels?.life || 0}) · Exc:${acc.excellent || 0} · Anc:${acc.ancient || 0}</span>
        <button class="btn btn-secondary btn-xs" style="padding:2px 7px; font-size:11px; background:#059669; color:#fff; border:none; border-radius:4px; cursor:pointer;" onclick="toggleDeviceBlock('${acc.ip}', '${escDailyHtml(acc.charName)}', false)">✅ Mở Block</button>
        <button class="btn btn-secondary btn-xs" style="padding:2px 7px; font-size:11px; background:#0284c7; color:#fff; border:none; border-radius:4px; cursor:pointer;" onclick="openDeviceProxyModal('${acc.ip}')">🌐 Đổi Cụm/SOCKS</button>
        <button class="btn btn-secondary btn-xs" style="padding:2px 7px; font-size:11px; background:#b91c1c; color:#fff; border:none; border-radius:4px; cursor:pointer;" onclick="removeDeviceAccount('${acc.ip}', '${escDailyHtml(acc.charName)}')">🗑️ Xóa</button>
      </div>
    </div>
  `).join('');

  banner.style.display = 'block';
  banner.innerHTML = `
    <div style="background: rgba(127, 29, 29, 0.25); border: 1.5px solid rgba(239, 68, 68, 0.65); border-radius: 10px; padding: 12px 16px;">
      <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
        <div style="font-size:13px; font-weight:700; color:#fca5a5;">
          ⛔ TÀI NGUYÊN ĐÃ LOẠI BỎ TỪ ${bs.blockedCount} TÀI KHOẢN / THIẾT BỊ BỊ BLOCK (Không tính vào Tổng Sạch)
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:8px; font-size:12px;">
          <span style="background:rgba(15,23,42,0.8); padding:3px 8px; border-radius:6px; color:#facc15;">🪙 Zen đã trừ: <b>${Number(bs.totalZenCombined || 0).toLocaleString()}</b></span>
          <span style="background:rgba(15,23,42,0.8); padding:3px 8px; border-radius:6px; color:#38bdf8;">💎 B:${j.bless || 0} · S:${j.soul || 0} · C:${j.chaos || 0} · L:${j.life || 0} · Cr:${j.creation || 0} · Har:${j.harmony || 0}</span>
          <span style="background:rgba(15,23,42,0.8); padding:3px 8px; border-radius:6px; color:#fbbf24;">✨ Exc:${it.excellent || 0} · Anc:${it.ancient || 0}</span>
        </div>
      </div>
      <div style="display:flex; flex-direction:column; gap:6px;">${rows}</div>
    </div>
  `;
}

let ipBeaconDurationChoice = 120;

function escJsAttr(val) {
  return String(val ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
}

function isBrightHexColor(hex) {
  const clean = String(hex || '').replace('#', '').trim();
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) > 0.62;
}

async function triggerIpBeacon(mode, ipGroupKey = '') {
  const durEl = document.getElementById('ipBeaconDurationSelect');
  if (durEl && parseInt(durEl.value, 10) > 0) {
    ipBeaconDurationChoice = parseInt(durEl.value, 10);
  }
  const curBeacon = (currentSummaryData && currentSummaryData.ipBeacon) || {};
  let finalMode = mode;
  // Bấm lại vào đúng nhóm đang sáng -> tắt nhanh tiện lợi
  if (mode === 'group' && curBeacon.active && curBeacon.mode === 'group' && curBeacon.ipGroupKey === ipGroupKey) {
    finalMode = 'off';
  }
  try {
    const res = await fetch('/api/cluster/ip_beacon', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: finalMode,
        ipGroupKey,
        duration: ipBeaconDurationChoice
      })
    });
    const json = await res.json();
    if (!res.ok || json.error) {
      showToast('❌ ' + (json.error || 'Không thể phát tín hiệu Báo Cụm IP'));
      return;
    }
    showToast(json.message || 'Đã cập nhật Báo Màu Cụm IP!');
    await fetchClusterSummary();
  } catch (e) {
    alert('Lỗi gọi Báo Cụm IP: ' + e.message);
  }
}

function toggleQuickAllIpBeacon() {
  const banner = document.getElementById('ipLimitAlertBanner');
  if (banner) {
    banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  const curBeacon = (currentSummaryData && currentSummaryData.ipBeacon) || {};
  if (curBeacon.active && curBeacon.mode === 'all') {
    triggerIpBeacon('off');
  } else {
    triggerIpBeacon('all');
  }
}

function renderIpLimitBanner(data) {
  const banner = document.getElementById('ipLimitAlertBanner');
  if (!banner) return;
  const groups = data.ipGroups || [];
  const alerts = data.ipAlerts || [];
  const maxPerIp = data.maxAccountsPerIp || 5;
  const beacon = data.ipBeacon || { active: false, mode: 'off', ipGroupKey: '', remainingSec: 0 };

  const navBtn = document.getElementById('navIpBeaconBtn');
  if (navBtn) {
    if (beacon.active) {
      navBtn.innerHTML = `<span class="icon">🔦</span> Đang Báo IP (${beacon.remainingSec}s) • Tắt`;
      navBtn.style.background = 'linear-gradient(135deg, #ef4444, #dc2626)';
    } else {
      navBtn.innerHTML = `<span class="icon">🎨</span> Báo Màu Cụm IP`;
      navBtn.style.background = 'linear-gradient(135deg, #0284c7, #7c3aed)';
    }
  }

  if (!groups.length && !alerts.length) {
    banner.style.display = 'none';
    banner.innerHTML = '';
    return;
  }

  const dangerAlerts = alerts.filter(a => a.severity === 'danger');
  const fullAlerts = alerts.filter(a => a.severity === 'full');

  let alertBoxesHtml = '';
  if (dangerAlerts.length) {
    alertBoxesHtml += dangerAlerts.map(a => `
      <div style="background: rgba(127, 29, 29, 0.45); border: 1.5px solid #ef4444; color: #fecaca; padding: 10px 14px; border-radius: 8px; margin-top: 8px; font-size: 13px; font-weight: 600;">
        ${escDailyHtml(a.message)} <span style="color:#fca5a5;">(Máy bị khóa: ${escDailyHtml((a.blockedDevices || []).join(', '))})</span>
      </div>
    `).join('');
  } else if (fullAlerts.length) {
    alertBoxesHtml += fullAlerts.map(a => `
      <div style="background: rgba(120, 53, 15, 0.35); border: 1px solid #f59e0b; color: #fde68a; padding: 8px 12px; border-radius: 8px; margin-top: 8px; font-size: 12px;">
        ${escDailyHtml(a.message)}
      </div>
    `).join('');
  }

  const groupCardsHtml = groups.map(g => {
    const grpColor = g.colorHex || '#10b981';
    const textOnColor = isBrightHexColor(grpColor) ? '#090d16' : '#ffffff';
    const isThisSelected = beacon.active && (beacon.mode === 'all' || beacon.ipGroupKey === g.ipGroupKey);
    const isThisMuted = beacon.active && beacon.mode === 'group' && beacon.ipGroupKey !== g.ipGroupKey;
    const capColor = g.isOverLimit ? '#ef4444' : (g.isFull ? '#f59e0b' : '#34d399');
    const mainIpStr = g.exitIp
      ? `IP: ${g.exitIp}`
      : (g.isDirect ? 'IP Gốc (Không Proxy)' : `SOCKS5: ${g.hostPort || g.label}`);
    const subSockStr = (g.exitIp && g.hostPort && !g.isDirect) ? `SOCKS5: ${g.hostPort}` : (g.isDirect ? 'Trực tiếp Wi-Fi LAN' : '');

    const membersHtml = (g.members || []).map(m => {
      const mLabel = m.charName ? `${escDailyHtml(m.charName)} (.${escDailyHtml(m.shortIp)})` : escDailyHtml(m.ip);
      const dot = m.blocked ? '⛔' : (m.online ? '🟢' : '💤');
      const pillBg = m.online ? 'rgba(30, 41, 59, 0.95)' : 'rgba(15, 23, 42, 0.55)';
      const pillCol = m.blocked ? '#fca5a5' : (m.online ? '#f8fafc' : '#64748b');
      return `<span style="display:inline-flex; align-items:center; gap:4px; padding:2px 7px; border-radius:5px; font-size:11px; font-weight:600; background:${pillBg}; color:${pillCol}; border:1px solid ${m.online ? grpColor + '66' : '#334155'};" title="LAN: ${escDailyHtml(m.ip)}${m.server ? ' • ' + escDailyHtml(m.server) : ''}">
        ${dot} ${mLabel}
      </span>`;
    }).join('');

    const isSingleActive = beacon.active && beacon.mode === 'group' && beacon.ipGroupKey === g.ipGroupKey;
    const btnLabel = isSingleActive
      ? `⏹ Đang Báo Nhóm Này (${beacon.remainingSec}s) — Bấm Tắt`
      : `🔦 Báo Nhóm Này (${g.onlineCount ?? g.count}/${g.count} máy)`;

    return `
      <div class="ip-group-card ${isThisSelected ? 'beacon-selected' : ''} ${isThisMuted ? 'beacon-dimmed' : ''}" style="--grp-color: ${grpColor};">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
          <div style="display:flex; align-items:center; gap:7px;">
            <span style="width:13px; height:13px; border-radius:50%; background:${grpColor}; box-shadow:0 0 10px ${grpColor}; display:inline-block;"></span>
            <span style="font-size:13px; font-weight:800; color:${grpColor};">${escDailyHtml(g.groupCode || 'NHÓM IP')}</span>
            <span style="font-size:11px; color:#cbd5e1; font-weight:600;">(${escDailyHtml(g.colorName || '')})</span>
          </div>
          <span style="padding:2px 8px; border-radius:999px; font-size:11px; font-weight:800; color:${capColor}; background:rgba(15,23,42,0.85); border:1px solid ${capColor};">
            ${g.count}/${maxPerIp} Acc
          </span>
        </div>

        <div style="display:flex; justify-content:space-between; align-items:baseline; gap:8px; background:rgba(2, 6, 23, 0.65); padding:6px 9px; border-radius:7px; border:1px solid ${grpColor}44;">
          <span style="font-family:monospace; font-size:14px; font-weight:800; color:#f8fafc;">🌐 ${escDailyHtml(mainIpStr)}</span>
          ${subSockStr ? `<span style="font-size:10.5px; color:#94a3b8; font-family:monospace;">${escDailyHtml(subSockStr)}</span>` : ''}
        </div>

        <div style="display:flex; flex-wrap:wrap; gap:4px; min-height:24px;">
          ${membersHtml}
        </div>

        <button class="btn btn-sm" style="width:100%; margin-top:auto; font-weight:800; font-size:12px; padding:6px 10px; border:none; border-radius:7px; cursor:pointer; background:${isSingleActive ? '#ef4444' : grpColor}; color:${isSingleActive ? '#ffffff' : textOnColor};" onclick="triggerIpBeacon('group', '${escJsAttr(g.ipGroupKey)}')">
          ${btnLabel}
        </button>
      </div>
    `;
  }).join('');

  const activeStatusPill = beacon.active
    ? `<span style="display:inline-flex; align-items:center; gap:6px; padding:4px 11px; border-radius:999px; font-size:12px; font-weight:800; background:${beacon.colorHex ? beacon.colorHex + '28' : 'rgba(16,185,129,0.22)'}; color:${beacon.colorHex || '#34d399'}; border:1.5px solid ${beacon.colorHex || '#10b981'};">
        🔦 ĐANG HIỂN THỊ TRÊN MÁY: ${escDailyHtml(beacon.groupCode || 'TẤT CẢ NHÓM IP')}${beacon.groupLabel ? ' • ' + escDailyHtml(beacon.groupLabel) : ''} (${beacon.remainingSec}s)
      </span>`
    : `<span style="font-size:12px; color:#94a3b8;">Chọn 1 nhóm bên dưới hoặc bấm <b>Báo Tất Cả Nhóm IP</b> để các máy cùng IP đồng loạt sáng màu + hiện địa chỉ IP</span>`;

  banner.style.display = 'block';
  banner.innerHTML = `
    <div style="background: rgba(15, 23, 42, 0.84); border: 1px solid ${dangerAlerts.length ? '#ef4444' : (beacon.active ? (beacon.colorHex || '#38bdf8') : '#334155')}; border-radius: 12px; padding: 14px 16px;">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
        <div style="display:flex; flex-direction:column; gap:4px;">
          <div style="font-size:14px; font-weight:800; color:${dangerAlerts.length ? '#f87171' : '#38bdf8'};">
            🎨 CỤM MÁY CÙNG ĐỊA CHỈ IP & BÁO MÀU ĐỒNG LOẠT (${groups.length} NHÓM • TỐI ĐA ${maxPerIp} ACC/IP)
          </div>
          <div>${activeStatusPill}</div>
        </div>
        <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px;">
          <label style="font-size:11.5px; color:#cbd5e1; display:inline-flex; align-items:center; gap:5px; background:#1e293b; padding:4px 8px; border-radius:7px; border:1px solid #334155;">
            <span>⏱️ Hiện:</span>
            <select id="ipBeaconDurationSelect" onchange="ipBeaconDurationChoice=parseInt(this.value,10)||120" style="background:#0f172a; color:#38bdf8; border:1px solid #475569; border-radius:4px; padding:2px 5px; font-weight:700; font-size:11.5px;">
              <option value="60" ${ipBeaconDurationChoice === 60 ? 'selected' : ''}>60 giây</option>
              <option value="120" ${ipBeaconDurationChoice === 120 ? 'selected' : ''}>2 phút</option>
              <option value="300" ${ipBeaconDurationChoice === 300 ? 'selected' : ''}>5 phút</option>
              <option value="600" ${ipBeaconDurationChoice === 600 ? 'selected' : ''}>10 phút</option>
            </select>
          </label>
          <button class="btn btn-sm" style="background: linear-gradient(135deg, #0284c7, #7c3aed); color:#fff; font-weight:800; padding:6px 12px; border:none; border-radius:7px; cursor:pointer;" onclick="triggerIpBeacon('all')">
            🌈 Báo Tất Cả Nhóm IP (${groups.length} màu)
          </button>
          ${beacon.active ? `
          <button class="btn btn-sm" style="background:#ef4444; color:#fff; font-weight:800; padding:6px 12px; border:none; border-radius:7px; cursor:pointer;" onclick="triggerIpBeacon('off')">
            ✖ Tắt Báo IP Toàn Cụm
          </button>
          ` : ''}
        </div>
      </div>
      ${alertBoxesHtml}
      <div class="ip-group-grid">
        ${groupCardsHtml}
      </div>
    </div>
  `;
}

async function regroupClustersByIp() {
  try {
    const res = await fetch('/api/cluster/regroup_by_ip', { method: 'POST' });
    const json = await res.json();
    showToast('✅ ' + (json.message || 'Đã gom cụm theo SOCKS5/IP!'));
    fetchClusterSummary();
  } catch (e) {
    alert('Lỗi gom cụm theo IP: ' + e.message);
  }
}

// Render IP-Grouped Cluster Sections
function renderClusters(clusters) {
  const container = document.getElementById('clustersContainer');
  if (!clusters || !clusters.length) {
    container.innerHTML = `<div class="empty-state">Không có cụm thiết bị nào. Nhấn "Quét Mạng LAN" để tìm máy.</div>`;
    return;
  }

  const beacon = (currentSummaryData && currentSummaryData.ipBeacon) || { active: false, mode: 'off', ipGroupKey: '' };
  let html = '';
  clusters.forEach((c) => {
    const isPerDevSocks = !!c.isPerDeviceProxyCluster;
    const isProxyOn = !isPerDevSocks && c.proxy && c.proxy.enabled;
    const resolvedExitIp = c.ipExitIp || c.exitIp || '';
    const proxyText = isPerDevSocks
      ? `Mỗi máy 1 SOCKS5 riêng (${c.deviceDetails.length} máy)`
      : (isProxyOn
          ? (resolvedExitIp ? `IP ${resolvedExitIp} • ${c.proxy.host}:${c.proxy.port}` : `SOCKS5: ${c.proxy.host}:${c.proxy.port}`)
          : (resolvedExitIp ? `IP Gốc: ${resolvedExitIp}` : `IP Gốc (Không Proxy)`));
    const proxyClass = (isProxyOn || isPerDevSocks) ? 'active' : 'inactive';
    const cap = c.ipCapacity || { count: c.deviceDetails.length, max: 5, isFull: false, isOverLimit: false };
    const capColor = isPerDevSocks ? '#38bdf8' : (cap.isOverLimit ? '#ef4444' : (cap.isFull ? '#f59e0b' : '#10b981'));
    const capText = isPerDevSocks
      ? `🛡️ ${c.deviceDetails.length} Máy (SOCKS Riêng)`
      : (cap.isOverLimit
          ? `⛔ ${cap.count}/${cap.max} Acc (QUÁ GIỚI HẠN)`
          : (cap.isFull ? `⚠️ ${cap.count}/${cap.max} Acc (Đầy)` : `✅ ${cap.count}/${cap.max} Acc`));
    const onlineDevs = c.deviceDetails.filter(d => d.online);
    const tradeReadyCount = onlineDevs.filter(d => d.data && (d.data.level || 0) >= 220 && d.data.quest_trade && (d.data.quest_trade.trade_eligible || d.data.quest_trade.q220_completed)).length;
    const cColor = c.ipGroupColor || '#38bdf8';
    const cColorText = isBrightHexColor(cColor) ? '#090d16' : '#ffffff';
    const isClusterBeaconOn = !isPerDevSocks && beacon.active && (beacon.mode === 'all' || (c.ipGroupKey && beacon.ipGroupKey === c.ipGroupKey));
    const isClusterBeaconSingle = !isPerDevSocks && beacon.active && beacon.mode === 'group' && c.ipGroupKey && beacon.ipGroupKey === c.ipGroupKey;
    const isClusterMuted = !isPerDevSocks && beacon.active && beacon.mode === 'group' && c.ipGroupKey && beacon.ipGroupKey !== c.ipGroupKey;

    html += `
      <div class="cluster-block ${isClusterBeaconOn ? 'ip-cluster-selected' : ''} ${isClusterMuted ? 'ip-cluster-muted' : ''}" style="--beacon-color: ${cColor}; border-left: 5px solid ${cColor}; ${cap.isOverLimit ? 'border: 1.5px solid #ef4444; box-shadow: 0 0 20px rgba(239,68,68,0.18);' : ''}">
        <div class="cluster-header">
          <div class="cluster-title-wrap">
            ${c.ipGroupCode ? `<span style="display:inline-flex; align-items:center; gap:5px; padding:3px 9px; border-radius:999px; font-size:11.5px; font-weight:800; background:${cColor}; color:${cColorText};">🎨 ${escDailyHtml(c.ipGroupCode)}${(!isPerDevSocks && c.ipGroupColorName) ? ' • ' + escDailyHtml(c.ipGroupColorName) : ''}</span>` : ''}
            <h2 class="cluster-title" style="cursor:pointer;" title="Bấm để đổi tên nhóm này" onclick="renameClusterPrompt('${c.id}', '${escJsAttr(c.name)}')">${escDailyHtml(c.name)} ✏️</h2>
            <span class="proxy-pill ${proxyClass}">${(isProxyOn || isPerDevSocks) ? '🛡️' : '⚠️'} ${escDailyHtml(proxyText)}</span>
            <span style="padding:3px 9px; border-radius:999px; font-size:12px; font-weight:700; color:${capColor}; background:rgba(15,23,42,0.7); border:1px solid ${capColor};">${capText}</span>
            ${tradeReadyCount > 0 ? `<span style="padding:3px 9px; border-radius:999px; font-size:12px; font-weight:700; color:#6ee7b7; background:rgba(16,185,129,0.16); border:1px solid #10b981;">🎓 ${tradeReadyCount}/${onlineDevs.length} Trade OK</span>` : ''}
            <span style="font-size: 13px; color: #94a3b8;">(${onlineDevs.length} / ${c.deviceDetails.length} Online)</span>
          </div>
          <div class="cluster-controls" style="display:flex; flex-wrap:wrap; gap:6px; align-items:center;">
            ${(!isPerDevSocks && c.ipGroupKey) ? `<button class="btn btn-sm" style="background:${isClusterBeaconSingle ? '#ef4444' : cColor}; color:${isClusterBeaconSingle ? '#fff' : cColorText}; font-weight:800; border:none;" onclick="triggerIpBeacon('group', '${escJsAttr(c.ipGroupKey)}')" title="Đồng loạt hiện màu ${escDailyHtml(c.ipGroupColorName || '')} + địa chỉ IP trên tất cả máy thuộc cụm IP này">${isClusterBeaconSingle ? '⏹ Tắt Báo IP Cụm' : '🔦 Báo Màu Cụm IP'}</button>` : ''}
            <button class="btn btn-secondary btn-sm" onclick="sendClusterCmd('${c.id}', 'start')">▶ Chạy All</button>
            <button class="btn btn-secondary btn-sm" onclick="sendClusterCmd('${c.id}', 'stop')">⏸ Dừng All</button>
            <button class="btn btn-secondary btn-sm" onclick="sendClusterCmd('${c.id}', 'deposit_zen')">🏦 Cất Zen All</button>
            <select id="clusterPreset_${c.id}" class="btn-sm" style="background:#1e293b; color:#38bdf8; border:1px solid #0284c7; border-radius:6px; padding:4px 8px; font-weight:700;">
              <option value="0">🌲 Noria (Lv 1-20)</option>
              <option value="1">⚔️ Lorencia (Lv 1-25)</option>
              <option value="14">❄️ Devias 1 (Lv 20-25)</option>
              <option value="15">❄️ Devias 2 (Lv 25-35)</option>
              <option value="2">❄️ Devias 3 (Lv 35-79)</option>
              <option value="3" selected>❄️ Devias 4 (Lv 70-110)</option>
              <option value="16">❄️ Devias 3+4 Gộp (Lv 80-149)</option>
              <option value="4">🌊 Atlans 1 (Lv 70-130)</option>
              <option value="5">🗼 Lost Tower 1 (Lv 75-135)</option>
              <option value="6">💀 Dungeon 3 (Lv 90-150)</option>
              <option value="7">🌊 Atlans 2 (Lv 130-180)</option>
              <option value="8">🗼 Lost Tower 7 (Lv 130-190)</option>
              <option value="9">🌊 Atlans 3 (Lv 150-220)</option>
              <option value="10">🏜️ Tarkan 1 (Lv 180-240)</option>
              <option value="11">🏜️ Tarkan 2 (Lv 220-280)</option>
              <option value="12">🌿 Aida 1 (Lv 220-320)</option>
              <option value="13">☁️ Icarus (Lv 260-400)</option>
            </select>
            <button class="btn btn-secondary btn-sm" style="background:#0369a1; color:#fff;" onclick="syncClusterPreset('${c.id}')">🚀 Chuyển Bãi Cụm</button>
            <button class="btn btn-secondary btn-sm" style="background:#0d9488; color:#fff;" onclick="autoShareZenInCluster('${c.id}')">🤝 Chia Sẻ Zen & Trade</button>
            <button class="btn btn-secondary btn-sm" style="background:#7c3aed; color:#fff;" onclick="syncClusterDailyTrade('${c.id}')">💎 Gom Đồ Nhóm IP</button>
            ${!isPerDevSocks ? `<button class="btn btn-accent btn-sm" onclick="openClusterProxyModal('${c.id}')">🌐 Proxy Cụm</button>` : ''}
            <button class="btn btn-primary btn-sm" onclick="openClusterConfigModal('${c.id}')">⚙️ Cấu Hình</button>
          </div>
        </div>
        ${cap.isOverLimit ? `
          <div style="background: rgba(127, 29, 29, 0.55); border: 1px solid #ef4444; color: #fecaca; padding: 8px 12px; border-radius: 8px; margin: 10px 0 6px 0; font-size: 12.5px; font-weight: 600;">
            ⛔ CẢNH BÁO GIỚI HẠN IP: Cụm dùng chung IP này đã có ${cap.count}/${cap.max} máy! Thiết bị thứ 6 trở đi đã bị khóa (không được phép chạy). Hãy đổi SOCKS5 riêng cho máy bị thừa.
          </div>
        ` : ''}
        <div class="devices-grid">
    `;

    // Render ALL devices in cluster (including 6th+ flagged cards if overloaded)
    c.deviceDetails.forEach((d) => {
      html += renderDeviceCard(d, c.id);
    });

    // Only pad up to 5 empty slots on shared Direct IP cluster (not on per-device SOCKS5 list)
    const emptyCount = isPerDevSocks ? 0 : Math.max(0, 5 - c.deviceDetails.length);
    for (let i = 0; i < emptyCount; i++) {
      html += `
        <div class="device-card empty-slot" style="border-style: dashed; justify-content: center; align-items: center; min-height: 240px; color: #64748b;">
          <span style="font-size: 28px; margin-bottom: 6px;">📱</span>
          <span style="font-size: 12px; font-weight: 600;">Khe Máy #${c.deviceDetails.length + i + 1}</span>
          <span style="font-size: 11px;">Chờ kết nối...</span>
        </div>
      `;
    }

    html += `
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
}

// Render individual bot card
function renderDeviceCard(dev, clusterId) {
  const allClusters = (currentSummaryData && currentSummaryData.clusters) || [];
  const clusterOptions = allClusters.map(c => `
    <option value="${c.id}" ${c.id === clusterId ? 'selected' : ''}>${c.name}</option>
  `).join('');

  const devProxy = (dev.savedProxy) || (dev.data && dev.data.proxy) || (currentSummaryData && currentSummaryData.deviceProxies && currentSummaryData.deviceProxies[dev.ip]) || {};
  const isDevProxyOn = !!devProxy.enabled;
  const devProxyHost = devProxy.host || '';
  const devProxyPort = devProxy.port || 1080;
  const devExitIp = devProxy.proxy_ip && /^\d{1,3}(\.\d{1,3}){3}$/.test(devProxy.proxy_ip) ? devProxy.proxy_ip : '';
  const devProxyText = isDevProxyOn ? (devExitIp ? `${devExitIp} (${devProxyHost}:${devProxyPort})` : `${devProxyHost}:${devProxyPort}`) : 'IP Gốc (Tắt)';
  const devProxyTitle = isDevProxyOn ? `Proxy SOCKS5: ${devProxyHost}:${devProxyPort}${devExitIp ? ' | Exit IP: ' + devExitIp : ''}` : 'Đang sử dụng IP mạng LAN gốc';
  const isOverBlocked = !!dev.overLimitBlocked;
  const isAccBlocked = !!dev.isBlocked;
  const blockBadgeName = (dev.data && dev.data.character_name) || dev.lastCharName || dev.ip;
  const slotNum = dev.ipSlotIndex || 0;
  const grpColor = dev.ipGroupColor || '#64748b';
  const grpTextCol = isBrightHexColor(grpColor) ? '#090d16' : '#ffffff';
  const grpCode = dev.ipGroupCode || 'NHÓM IP';
  const grpColorName = dev.ipGroupColorName || '';
  const grpTotal = dev.ipCountInGroup || 5;
  const resolvedIpDisplay = dev.ipExitIp || devExitIp || (isDevProxyOn ? `${devProxyHost}:${devProxyPort}` : 'IP Gốc');
  const beacon = (currentSummaryData && currentSummaryData.ipBeacon) || { active: false, mode: 'off', ipGroupKey: '' };
  const isBeaconMatch = beacon.active && (beacon.mode === 'all' || (dev.ipGroupKey && beacon.ipGroupKey === dev.ipGroupKey));
  const isBeaconMuted = beacon.active && beacon.mode === 'group' && dev.ipGroupKey && beacon.ipGroupKey !== dev.ipGroupKey;
  const beaconCardCls = `${isBeaconMatch ? 'ip-beacon-active' : ''} ${isBeaconMuted ? 'ip-beacon-muted' : ''}`.trim();
  const beaconTopBannerHtml = isBeaconMatch ? `
    <div class="ip-beacon-card-banner" style="background:${grpColor}; color:${grpTextCol};">
      <span>🎨 ${escDailyHtml(grpCode)}${grpColorName ? ' (' + escDailyHtml(grpColorName) + ')' : ''} • #${slotNum}/${grpTotal}</span>
      <span style="font-family:monospace; font-size:12.5px; font-weight:900;">🌐 ${escDailyHtml(resolvedIpDisplay)}</span>
    </div>
  ` : '';
  const ipMiniGroupRowHtml = dev.ipGroupKey ? `
    <div class="ip-group-mini-row" style="border-color:${grpColor}66;">
      <span style="display:inline-flex; align-items:center; gap:5px; color:${grpColor}; font-weight:800; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
        <span style="width:8px; height:8px; border-radius:50%; background:${grpColor}; display:inline-block; flex-shrink:0;"></span>
        ${escDailyHtml(grpCode)}: <b style="color:#f8fafc; font-family:monospace;">${escDailyHtml(resolvedIpDisplay)}</b> <span style="color:#94a3b8; font-weight:600;">(#${slotNum}/${grpTotal})</span>
      </span>
      <button class="btn btn-xs" style="padding:2px 6px; font-size:10px; font-weight:800; background:${grpColor}; color:${grpTextCol}; border:none; border-radius:4px; cursor:pointer; flex-shrink:0;" onclick="triggerIpBeacon('group', '${escJsAttr(dev.ipGroupKey)}')" title="Báo sáng đồng loạt tất cả máy cùng ${escDailyHtml(grpCode)}">🔦 Báo Cụm</button>
    </div>
  ` : '';

  if (!dev.online || !dev.data) {
    return `
      <div class="device-card offline ${beaconCardCls}" style="--beacon-color:${grpColor}; ${(isOverBlocked || isAccBlocked) ? 'border: 2px solid #ef4444; background: rgba(127, 29, 29, 0.2);' : ''}">
        ${beaconTopBannerHtml}
        ${isAccBlocked ? `<div style="background:#991b1b; color:#fecaca; font-size:11px; font-weight:700; padding:4px 8px; border-radius:6px; margin-bottom:6px; text-align:center;">⛔ ACC BỊ BLOCK (${escDailyHtml(dev.blockedReason || 'Đã loại tài nguyên')})</div>` : ''}
        ${isOverBlocked ? `<div style="background:#dc2626; color:#fff; font-size:11px; font-weight:700; padding:4px 8px; border-radius:6px; margin-bottom:8px; text-align:center;">⛔ BỊ CHẶN (#${slotNum}/5 CÙNG IP) — Vượt giới hạn IP</div>` : ''}
        <div class="dev-top">
          <div class="dev-char">
            <div class="dev-avatar">💤</div>
            <div>
              <div class="dev-name">${dev.lastCharName ? escDailyHtml(dev.lastCharName) + ' (Offline)' : 'Thiết Bị Mất Kết Nối'}</div>
              <div class="dev-class">${dev.ip}</div>
            </div>
          </div>
        </div>
        <div class="dev-ip-row">
          <span>IP: ${dev.ip}</span>
          <span style="color:#ef4444">Offline</span>
        </div>
        ${ipMiniGroupRowHtml}
        <!-- Cụm & Cấu Hình Proxy Từng Máy -->
        <div style="display:flex; gap:6px; margin: 6px 0 8px 0;">
          <div style="flex:1; background: rgba(245, 158, 11, 0.09); border: 1px solid rgba(245, 158, 11, 0.25); border-radius: 6px; padding: 3px 6px; display:flex; align-items:center; justify-content:space-between; font-size:11px;">
            <span style="color:#fbbf24; font-weight:700;">📁 Cụm:</span>
            <select style="background:#1e293b; color:#f8fafc; border:1px solid #475569; border-radius:4px; font-size:10.5px; padding:1px 4px; max-width:130px; cursor:pointer;" onchange="changeDeviceCluster('${dev.ip}', this.value)">
              ${clusterOptions}
            </select>
          </div>
          <div style="background: rgba(56, 189, 248, 0.09); border: 1px solid rgba(56, 189, 248, 0.25); border-radius: 6px; padding: 3px 6px; display:flex; align-items:center; gap:4px; font-size:11px;">
            <span style="color:${isDevProxyOn ? '#38bdf8' : '#94a3b8'}; font-weight:600; max-width:90px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${devProxyTitle}">
              ${isDevProxyOn ? '🛡️' : '🌐'} ${devProxyText}
            </span>
            <button class="btn btn-secondary btn-xs" style="padding:1px 5px; font-size:10px; background:#0284c7; color:#fff; border:none; border-radius:3px; cursor:pointer;" onclick="openDeviceProxyModal('${dev.ip}')">Sửa</button>
          </div>
        </div>
        <div style="font-size: 12px; color: #f87171; margin: 10px 0; text-align: center;">
          Không phản hồi cổng 8888 (Có thể máy đã tắt hoặc đổi IP)
        </div>
        <div class="dev-card-actions" style="display:flex; flex-wrap:wrap; gap:6px;">
          <button class="btn btn-accent btn-sm" style="flex:1;" onclick="triggerSubnetScan()">🔍 Quét Lại IP</button>
          <button class="btn btn-sm" style="background:${isAccBlocked ? '#059669' : '#991b1b'}; color:#fff;" onclick="toggleDeviceBlock('${dev.ip}', '${escDailyHtml(blockBadgeName)}', ${!isAccBlocked})">${isAccBlocked ? '✅ Mở Block' : '⛔ Block'}</button>
          <button class="btn btn-sm" style="background:#b91c1c; color:#fff;" onclick="removeDeviceAccount('${dev.ip}', '${escDailyHtml(blockBadgeName)}')">🗑️ Xóa</button>
        </div>
      </div>
    `;
  }

  const d = dev.data;
  const inv = d.inventory || {};
  const hpPct = d.hp_percent || 0;
  const mpPct = d.mp_percent || 0;
  const isBattery = d.battery_saver && d.battery_saver.is_active;
  const isWhite = d.pk && d.pk.is_white_name;

  let avatar = '⚔️';
  if ((d.character_class || '').includes('Wizard')) avatar = '🧙‍♂️';
  else if ((d.character_class || '').includes('Elf')) avatar = '🧝‍♀️';
  else if ((d.character_class || '').includes('Knight')) avatar = '⚔️';
  else if ((d.character_class || '').includes('Gladiator')) avatar = '⚡';
  else if ((d.character_class || '').includes('Lord')) avatar = '👑';

  const running = d.bot_running;
  const farmerFlags = (currentSummaryData && currentSummaryData.farmerFlags) || {};
  const charLower = (d.character_name || '').toLowerCase();
  const isFarmer = (d.is_farmer !== undefined)
    ? !!d.is_farmer
    : (farmerFlags[dev.ip] !== undefined ? farmerFlags[dev.ip] !== false : !charLower.includes('supervip'));
  const act = d.activity || {};
  const actState = act.state || (running ? 'Đang chạy Auto' : 'Tạm dừng');
  const monsterName = act.monster_name || (d.map_name ? `${d.map_name} Quái vật` : 'Quái vật');
  const distToSpot = act.dist_to_spot !== undefined ? act.dist_to_spot : (d.target_spot && d.coord ? (Math.abs(d.coord.x - d.target_spot.x) + Math.abs(d.coord.y - d.target_spot.y)) : 0);
  const activeRouteName = (d.routes && d.routes.active_route_id && d.routes.saved_routes)
    ? ((d.routes.saved_routes.find(r => r.id === d.routes.active_route_id) || {}).name || 'Lộ trình riêng')
    : 'Tự tìm đường (A*)';

  const devId = (d && d.device_id) || '';
  const devIdShort = devId ? (devId.length > 12 ? devId.substring(0, 8) + '...' + devId.slice(-4) : devId) : '';
  const devProxyInfo = (d && d.proxy) || {};
  const hasIpCheck = !!(devProxyInfo.real_ip && devProxyInfo.proxy_ip);
  const isIpMatched = hasIpCheck && (devProxyInfo.real_ip === devProxyInfo.proxy_ip || devProxyInfo.ip_match);
  const isQ150Done = !!(d.quest_trade && d.quest_trade.q150_evolved);
  const isQ220Done = !!(d.quest_trade && (d.quest_trade.q220_completed || d.quest_trade.trade_eligible));
  const canTrade = isQ220Done && (d.level || 0) >= 220;

  return `
    <div class="device-card ${canTrade && !isOverBlocked && !isAccBlocked ? 'q150-trade-ready' : ''} ${beaconCardCls}" style="--beacon-color:${grpColor}; ${(isOverBlocked || isAccBlocked) ? 'border: 2px solid #ef4444; box-shadow: 0 0 16px rgba(239,68,68,0.35); background: rgba(127,29,29,0.16);' : ''}">
      ${beaconTopBannerHtml}
      ${isAccBlocked ? `<div style="background:#991b1b; color:#fecaca; font-size:11px; font-weight:700; padding:5px 8px; border-radius:6px; margin-bottom:6px; text-align:center;">⛔ TÀI KHOẢN BỊ BLOCK (${escDailyHtml(dev.blockedReason || 'Đã loại tài nguyên khỏi Tổng Sạch')})</div>` : ''}
      ${isOverBlocked ? `<div style="background:#dc2626; color:#fff; font-size:11px; font-weight:700; padding:5px 8px; border-radius:6px; margin-bottom:8px; text-align:center;">⛔ BỊ CHẶN (#${slotNum}/5 CÙNG IP) — Đổi SOCKS5 để chạy</div>` : ''}
      ${canTrade ? `<div class="q150-trade-banner"><span>🏅 XONG NV 220 • 🤝 TRADE OK</span><button class="btn btn-xs" style="background:#10b981; color:#052e16; font-weight:800; padding:2px 7px; border-radius:4px; border:none; cursor:pointer; font-size:10px;" onclick="openTransferValuablesModal('${dev.ip}')" title="Chuyển Đồ Quý + Ngọc từ máy này sang 1 nhân vật đích">💎 Chuyển Đồ</button></div>` : ((d.level || 0) >= 220 && !isQ220Done ? `<div class="q150-pending-banner">⏳ Đang làm NV 220 Marlon (Chưa Trade)</div>` : ((d.level || 0) >= 150 && !isQ150Done ? `<div class="q150-pending-banner">⏳ Đang làm NV 150 (Chưa Trade)</div>` : ''))}
      ${(d.login_cooldown && d.login_cooldown.in_cooldown && d.login_cooldown.remaining_seconds > 0) ? `<div style="background:#b45309; color:#fef3c7; font-size:11px; font-weight:700; padding:4px 8px; border-radius:6px; margin-bottom:6px; text-align:center;">${d.login_cooldown.reason === 'server_maintenance' ? '🛠️ Server bảo trì' : '☕ Đang nghỉ chống bot'} — Còn ${Math.floor(d.login_cooldown.remaining_seconds / 60)}p ${d.login_cooldown.remaining_seconds % 60}s</div>` : ''}
      <div class="dev-top">
        <div class="dev-char">
          <div class="dev-avatar">${avatar}</div>
          <div>
            <div class="dev-name">${d.character_name || 'Hero'}</div>
            <div class="dev-class">${d.character_class || ''}</div>
          </div>
        </div>
        <div class="dev-level">Lv.${d.level || 1}</div>
      </div>

      <div class="dev-ip-row">
        <span>IP: ${dev.ip}</span>
        <span>${d.server || ''}</span>
      </div>
      ${ipMiniGroupRowHtml}

      ${devId ? `
      <div style="display:flex; justify-content:space-between; align-items:center; background:rgba(15, 23, 42, 0.45); padding:2px 6px; border-radius:4px; font-size:10px; margin-bottom:5px; border:1px solid #334155;">
        <span style="color:#94a3b8;">📱 ID: <b style="color:#fbbf24; font-family:monospace;" title="${devId}">${devIdShort}</b></span>
        ${hasIpCheck ? (isIpMatched ? '<span style="color:#f87171; font-weight:700;">🚨 Trùng IP Thật</span>' : '<span style="color:#34d399; font-weight:700;">🟢 Độc lập</span>') : (isDevProxyOn ? '<span style="color:#38bdf8; font-size:9.5px;">🛡️ Qua Proxy</span>' : '<span style="color:#94a3b8; font-size:9.5px;">🌐 IP Gốc</span>')}
      </div>
      ` : ''}

      <!-- Cụm & Cấu Hình Proxy Từng Máy -->
      <div style="display:flex; gap:6px; margin: 5px 0 7px 0;">
        <div style="flex:1; background: rgba(245, 158, 11, 0.09); border: 1px solid rgba(245, 158, 11, 0.25); border-radius: 6px; padding: 3px 6px; display:flex; align-items:center; justify-content:space-between; font-size:11px;">
          <span style="color:#fbbf24; font-weight:700;">📁 Cụm:</span>
          <select style="background:#1e293b; color:#f8fafc; border:1px solid #475569; border-radius:4px; font-size:10.5px; padding:1px 4px; max-width:130px; cursor:pointer;" onchange="changeDeviceCluster('${dev.ip}', this.value)">
            ${clusterOptions}
          </select>
        </div>
        <div style="background: rgba(56, 189, 248, 0.09); border: 1px solid rgba(56, 189, 248, 0.25); border-radius: 6px; padding: 3px 6px; display:flex; align-items:center; gap:4px; font-size:11px;">
          <span style="color:${isDevProxyOn ? '#38bdf8' : '#94a3b8'}; font-weight:600; max-width:90px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${devProxyTitle}">
            ${isDevProxyOn ? '🛡️' : '🌐'} ${devProxyText}
          </span>
          <button class="btn btn-secondary btn-xs" style="padding:1px 5px; font-size:10px; background:#0284c7; color:#fff; border:none; border-radius:3px; cursor:pointer;" onclick="openDeviceProxyModal('${dev.ip}')">Sửa</button>
        </div>
      </div>

      <div class="stat-bar-group">
        <div class="stat-bar-row">
          <span>HP</span>
          <div class="bar-track"><div class="bar-fill-hp" style="width: ${hpPct}%"></div></div>
          <span>${hpPct}%</span>
        </div>
        <div class="stat-bar-row">
          <span>MP</span>
          <div class="bar-track"><div class="bar-fill-mp" style="width: ${mpPct}%"></div></div>
          <span>${mpPct}%</span>
        </div>
      </div>

      <!-- Vị trí & Bãi Train (Ở Đâu) -->
      <div class="dev-loc" style="display:flex; justify-content:space-between; align-items:center; background: rgba(255, 255, 255, 0.04); padding: 5px 8px; border-radius: 6px; margin: 6px 0; font-size: 11px;">
        <span>📍 Ở: <b>${d.map_name || 'Làng'}</b> (${d.coord ? d.coord.x : 0}, ${d.coord ? d.coord.y : 0})</span>
        <span style="color:#94a3b8">🎯 Bãi: <b>(${d.target_spot ? d.target_spot.x : 0}, ${d.target_spot ? d.target_spot.y : 0})</b></span>
      </div>

      <!-- Đang làm gì (Activity State & Action Detail) -->
      <div style="background: rgba(16, 185, 129, 0.08); border: 1px solid rgba(16, 185, 129, 0.25); border-radius: 6px; padding: 5px 8px; margin-bottom: 5px; font-size: 11px;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom: 2px;">
          <span style="color:#34d399; font-weight:700;">⚡ ${actState}</span>
          <span style="color:#94a3b8; font-size:10px;">Cách bãi: <b>${distToSpot} ô</b></span>
        </div>
        <div style="color:#cbd5e1; font-size:10.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${d.status_text || ''}">
          ${d.status_text || 'Đang sẵn sàng...'}
        </div>
      </div>

      <!-- Đang đánh quái gì (Target Monster) -->
      <div style="background: rgba(168, 85, 247, 0.08); border: 1px solid rgba(168, 85, 247, 0.25); border-radius: 6px; padding: 5px 8px; margin-bottom: 6px; font-size: 11px; display:flex; justify-content:space-between; align-items:center;">
        <span style="color:#c084fc; font-weight:700;">👾 Mục tiêu / Quái:</span>
        <span style="color:#f8fafc; font-weight:600; max-width:180px; text-align:right; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${monsterName}">${monsterName}</span>
      </div>

      <!-- Lộ trình di chuyển -->
      <div class="dev-route-row" style="font-size: 11px; margin-bottom: 6px; background: rgba(30, 41, 59, 0.6); padding: 4px 8px; border-radius: 6px; display: flex; justify-content: space-between; align-items: center; border: 1px solid #334155;">
        <span style="color: #38bdf8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 140px;">
          🗺️ Lộ trình: <b>${activeRouteName}</b>
        </span>
        <button class="btn btn-secondary btn-xs" style="padding: 2px 7px; font-size: 10px; background: #0284c7; color: #fff; border: none; border-radius: 4px; cursor: pointer;" onclick="openDeviceRoutePicker('${dev.ip}')">
          ${(d.routes && d.routes.is_recording) ? '🔴 Đang Ghi' : '🗺️ Ghi/Chọn'}
        </button>
      </div>

      <!-- Bãi Tuần Tra Đa Điểm -->
      ${(d.patrol_preset) ? `
      <div style="font-size: 11px; margin-bottom: 6px; background: rgba(56, 189, 248, 0.08); padding: 4px 8px; border-radius: 6px; display: flex; justify-content: space-between; align-items: center; border: 1px solid rgba(56, 189, 248, 0.25);">
        <span style="color: #38bdf8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 170px;" title="${d.patrol_preset.preset_name || ''}">
          🔄 Bãi: <b>${d.patrol_preset.preset_name || 'Tùy chỉnh'}</b>
        </span>
        <span style="color: #94a3b8; font-size: 10px;">${d.patrol_preset.waypoints_count || 0} điểm</span>
      </div>
      ` : ''}

      <!-- Elf Hộ Vệ / Theo Sau & Buff -->
      ${((d.character_class || '').includes('Elf') || (d.elf_pocket_buff && d.elf_pocket_buff.enabled)) ? `
      <div style="font-size: 11px; margin-bottom: 6px; background: rgba(16, 185, 129, 0.08); padding: 4px 8px; border-radius: 6px; display: flex; justify-content: space-between; align-items: center; border: 1px solid rgba(16, 185, 129, 0.25);">
        <span style="color: ${d.elf_pocket_buff && d.elf_pocket_buff.enabled ? '#34d399' : '#94a3b8'}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 170px;">
          🧚 Hộ Vệ: <b>${d.elf_pocket_buff && d.elf_pocket_buff.enabled ? `Theo ${d.elf_pocket_buff.target_name || '---'}` : 'Tắt'}</b>
        </span>
        <button class="btn btn-secondary btn-xs" style="padding: 2px 7px; font-size: 10px; background: #059669; color: #fff; border: none; border-radius: 4px; cursor: pointer;" onclick="quickToggleElfPocket('${dev.ip}', ${d.elf_pocket_buff && d.elf_pocket_buff.enabled ? 1 : 0}, '${d.elf_pocket_buff ? (d.elf_pocket_buff.target_name || '') : ''}')">
          ${d.elf_pocket_buff && d.elf_pocket_buff.enabled ? 'Tắt' : 'Bật'}
        </button>
      </div>` : ''}

      <div class="dev-badges">
        <span class="badge-pill ${isBattery ? 'battery' : ''}">${isBattery ? '⚡ Tiết Kiệm Pin' : '🖥️ Bình thường'}</span>
        <span class="badge-pill ${isWhite ? 'pk-white' : 'pk-red'}">${isWhite ? '🛡️ Chữ Trắng (PK: 0)' : '⚠️ PK Sát Nhân'}</span>
        ${(d.starter_patrol && d.starter_patrol.enabled) ? `<span class="badge-pill" style="background:#f59e0b;color:#000;font-weight:700">🌱 Tân Thủ <20</span>` : ''}
      </div>

      <div class="dev-loot-mini">
        <span class="loot-tag">💎 B: <b>${inv.bless || 0}</b></span>
        <span class="loot-tag">🔵 S: <b>${inv.soul || 0}</b></span>
        <span class="loot-tag">🟡 C: <b>${inv.chaos || 0}</b></span>
        <span class="loot-tag">✨ Exc: <b>${inv.excellent_items || 0}</b></span>
        <span class="loot-tag">🎒 Trống: <b>${inv.empty_slots || 0}</b></span>
      </div>

      <div class="dev-zen-row">
        <span>Túi: ${(d.gold || 0).toLocaleString()}</span>
        <span>Kho: ${(d.vault_gold || 0).toLocaleString()}</span>
      </div>

      <div class="dev-card-actions">
        <button class="btn ${running ? 'btn-danger' : 'btn-accent'} btn-sm" ${(!running && isOverBlocked) ? 'disabled style="opacity:0.45; cursor:not-allowed;" title="Bị khóa vì quá 5 máy trên 1 IP"' : ''} onclick="toggleBot('${dev.ip}', ${running})">
          ${running ? '⏸ Dừng' : (isOverBlocked ? '⛔ Khóa' : '▶ Chạy')}
        </button>
        <button class="btn btn-secondary btn-sm" onclick="depositBotZen('${dev.ip}')" title="Cất Zen vào Kho">
          🏦 Cất Zen
        </button>
        <button class="btn btn-secondary btn-sm" onclick="mixBotJewels('${dev.ip}')" title="Nén Bless/Soul >= 10 viên từ xa">
          💎 Nén
        </button>
        <button class="btn btn-secondary btn-sm" onclick="toggleBattery('${dev.ip}')">
          ⚡ Pin
        </button>
        <button class="btn btn-info btn-sm" onclick="openRemoteControlModal('${dev.ip}', '${d.character_name || ''}')" title="Xem màn hình & điều khiển từ xa">
          📱 Xem
        </button>
        <button class="btn btn-secondary btn-sm" onclick="openSingleDeviceConfig('${dev.ip}')">
          ⚙️ Sửa
        </button>
        <button class="btn btn-sm" style="background:${isFarmer ? '#0f766e' : '#b45309'}; color:#fff;" onclick="toggleDeviceFarmer('${dev.ip}', ${!isFarmer})" title="${isFarmer ? 'Đang là Farmer: Tự chọn Sv Free & nghỉ định kỳ. Bấm để chuyển sang 1 Sv cố định' : 'Không phải Farmer: Chỉ dùng 1 Sv cố định & không tự nghỉ. Bấm để bật Farmer'}">
          ${isFarmer ? '🌾 Farmer' : '👑 1 Sv'}
        </button>
        <button class="btn btn-sm" style="background:${isAccBlocked ? '#059669' : '#991b1b'}; color:#fff;" onclick="toggleDeviceBlock('${dev.ip}', '${escDailyHtml(blockBadgeName)}', ${!isAccBlocked})" title="${isAccBlocked ? 'Bỏ đánh dấu Block' : 'Đánh dấu Acc bị Block & loại khỏi tổng sạch'}">
          ${isAccBlocked ? '✅ Mở' : '⛔ Block'}
        </button>
        <button class="btn btn-sm" style="background:#b91c1c; color:#fff;" onclick="removeDeviceAccount('${dev.ip}', '${escDailyHtml(blockBadgeName)}')" title="Xóa khỏi cụm & báo cáo">
          🗑️ Xóa
        </button>
      </div>
    </div>
  `;
}

// Command Actions
async function sendClusterCmd(clusterId, action, params = {}) {
  const cluster = currentSummaryData.clusters.find(c => c.id === clusterId);
  if (!cluster || !cluster.devices.length) return;

  try {
    const res = await fetch('/api/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targets: cluster.devices, action, params })
    });
    const json = await res.json();
    if (!res.ok || json.success === false) {
      alert(json.error || json.message || 'Lệnh bị từ chối!');
    } else if (json.blockedWarning) {
      alert('⚠️ Một số thiết bị bị CHẶN do vượt quá 5 acc/IP:\n' + json.blockedWarning);
    }
    fetchClusterSummary();
  } catch (e) {
    alert('Lỗi gửi lệnh: ' + e.message);
  }
}

async function toggleBot(ip, currentlyRunning) {
  const action = currentlyRunning ? 'stop' : 'start';
  const res = await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targets: [ip], action })
  });
  const json = await res.json();
  if (!res.ok || json.success === false) {
    alert(json.error || json.message || 'Không thể thực hiện lệnh!');
  }
  fetchClusterSummary();
}

async function depositBotZen(ip) {
  await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targets: [ip], action: 'deposit_zen' })
  });
  fetchClusterSummary();
}

async function mixBotJewels(ip) {
  await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targets: [ip], action: 'mix_jewels', params: { gem: 0, bundle: 0 } })
  });
  await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targets: [ip], action: 'mix_jewels', params: { gem: 1, bundle: 0 } })
  });
  fetchClusterSummary();
}

async function toggleBattery(ip) {
  await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targets: [ip], action: 'battery_saver', params: { toggle: 'toggle' } })
  });
  fetchClusterSummary();
}

// Subnet Scan
async function triggerSubnetScan() {
  const btn = event.target;
  const original = btn.innerHTML;
  btn.innerHTML = `<span class="icon">⏳</span> Đang quét...`;
  btn.disabled = true;

  try {
    await fetch('/api/scan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    setTimeout(fetchClusterSummary, 2000);
  } finally {
    setTimeout(() => {
      btn.innerHTML = original;
      btn.disabled = false;
    }, 3000);
  }
}

// Modal controls
function openModal(id) {
  document.getElementById(id).classList.add('open');
}
function closeModal(id) {
  document.getElementById(id).classList.remove('open');
}

async function quickToggleElfPocket(ip, isEnabled, currentTarget) {
  let target = prompt('Nhập tên nhân vật cần Elf theo sau buff (VD: Soul1111):', currentTarget || 'Soul1111');
  if (target === null) return;
  await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targets: [ip],
      action: 'toggle_elf_pocket_buff',
      params: {
        enabled: isEnabled ? '0' : '1',
        target_name: target.trim()
      }
    })
  });
  fetchClusterSummary();
}

// Config Modal Handlers
function openSingleDeviceConfig(ip) {
  document.getElementById('configTargetIps').value = JSON.stringify([ip]);
  document.getElementById('configModalTitle').innerText = `⚙️ Cấu Hình Bot (${ip})`;

  // Điền trước thông số từ dữ liệu hiện có của máy
  if (currentSummaryData && currentSummaryData.clusters) {
    for (const c of currentSummaryData.clusters) {
      const dev = (c.deviceDetails || []).find(d => d.ip === ip);
      if (dev && dev.data) {
        const d = dev.data;
        if (d.combat_mode !== undefined) document.getElementById('cfgCombatMode').value = String(d.combat_mode);
        if (d.farm_radius !== undefined) document.getElementById('cfgFarmRadius').value = String(d.farm_radius);
        if (d.attack_range !== undefined) {
          const ar = parseFloat(d.attack_range);
          if (ar >= 4.8) document.getElementById('cfgAttackRange').value = '5.0';
          else if (ar >= 4.0) document.getElementById('cfgAttackRange').value = '4.2';
          else if (ar >= 3.0) document.getElementById('cfgAttackRange').value = '3.5';
          else document.getElementById('cfgAttackRange').value = '0';
        }
        if (d.stats) {
          document.getElementById('cfgAutoStats').checked = !!d.stats.auto_add_enabled;
          if (d.stats.selected_stat_type !== undefined) document.getElementById('cfgStatType').value = String(d.stats.selected_stat_type);
        }
        if (d.party) {
          document.getElementById('cfgPartyElfBuff').checked = !!d.party.elf_buff_party;
        }
        const cfgFarmerEl = document.getElementById('cfgIsFarmer');
        if (cfgFarmerEl) {
          const cName = (d.character_name || '').toLowerCase();
          cfgFarmerEl.checked = (d.is_farmer !== undefined) ? !!d.is_farmer : !cName.includes('supervip');
        }
        if (d.patrol_preset && d.patrol_preset.selected_index !== undefined && d.patrol_preset.selected_index >= 0) {
          document.getElementById('cfgPatrolPreset').value = String(d.patrol_preset.selected_index);
        }
        if (d.elf_pocket_buff) {
          document.getElementById('cfgElfPocket').checked = !!d.elf_pocket_buff.enabled;
          document.getElementById('cfgElfTarget').value = d.elf_pocket_buff.target_name || '';
          document.getElementById('cfgElfDist').value = d.elf_pocket_buff.follow_dist || 3;
          document.getElementById('cfgElfInterval').value = d.elf_pocket_buff.buff_interval || 15;
          document.getElementById('cfgElfBuffDmg').checked = d.elf_pocket_buff.buff_damage !== false;
          document.getElementById('cfgElfBuffDef').checked = d.elf_pocket_buff.buff_defense !== false;
          document.getElementById('cfgElfBuffHeal').checked = d.elf_pocket_buff.buff_heal !== false;
        }
        if (d.inventory) {
          document.getElementById('cfgAutoMixJewels').checked = !!d.inventory.auto_mix_jewels;
        }
        if (d.chat) {
          document.getElementById('cfgCasualChat').checked = d.chat.casual_enabled !== false;
          document.getElementById('cfgSpotWarning').checked = false;
          document.getElementById('cfgTradeBroadcast').checked = !!d.chat.trade_broadcast_enabled;
          document.getElementById('cfgTradeInterval').value = d.chat.trade_interval || 180;
          document.getElementById('cfgTradeMsg').value = d.chat.trade_message || '';
        }
        break;
      }
    }
  }

  openModal('configModal');
}

function openClusterConfigModal(clusterId) {
  const cluster = currentSummaryData.clusters.find(c => c.id === clusterId);
  if (!cluster) return;
  document.getElementById('configTargetIps').value = JSON.stringify(cluster.devices);
  document.getElementById('configModalTitle').innerText = `⚙️ Đồng Bộ Cấu Hình Cho ${cluster.name}`;
  openModal('configModal');
}

async function saveAndApplyConfig() {
  const targets = JSON.parse(document.getElementById('configTargetIps').value || '[]');
  if (!targets.length) return;

  const config = {
    combat_mode: document.getElementById('cfgCombatMode').value,
    farm_radius: document.getElementById('cfgFarmRadius').value,
    attack_range: document.getElementById('cfgAttackRange').value,
    auto_add_stats: document.getElementById('cfgAutoStats').checked ? '1' : '0',
    stat_type: document.getElementById('cfgStatType').value,
    loot_jewels: document.getElementById('cfgLootJewels').checked ? '1' : '0',
    loot_excellent: document.getElementById('cfgLootExc').checked ? '1' : '0',
    loot_ancient: document.getElementById('cfgLootAnc').checked ? '1' : '0',
    loot_zen: document.getElementById('cfgLootZen').checked ? '1' : '0',
    loot_quest: document.getElementById('cfgLootQuest').checked ? '1' : '0',
    loot_level3_luck_opt: document.getElementById('cfgLootLuckOpt').checked ? '1' : '0',
    nav_kill_hostile: document.getElementById('cfgNavKillHostile').checked ? '1' : '0',
    party_elf_buff: document.getElementById('cfgPartyElfBuff').checked ? '1' : '0',
    is_farmer: document.getElementById('cfgIsFarmer') && document.getElementById('cfgIsFarmer').checked ? '1' : '0',
    party_members: document.getElementById('cfgPartyMembers').value.trim(),
    selected_level_preset: document.getElementById('cfgPatrolPreset') ? document.getElementById('cfgPatrolPreset').value : '0',
    elf_pocket_buff_enabled: document.getElementById('cfgElfPocket').checked ? '1' : '0',
    elf_follow_target_name: document.getElementById('cfgElfTarget').value.trim(),
    elf_follow_dist: document.getElementById('cfgElfDist').value,
    elf_buff_damage: document.getElementById('cfgElfBuffDmg').checked ? '1' : '0',
    elf_buff_defense: document.getElementById('cfgElfBuffDef').checked ? '1' : '0',
    elf_buff_heal: document.getElementById('cfgElfBuffHeal').checked ? '1' : '0',
    elf_buff_interval: document.getElementById('cfgElfInterval').value,
    auto_mix_jewels: document.getElementById('cfgAutoMixJewels').checked ? '1' : '0',
    casual_chat_enabled: document.getElementById('cfgCasualChat').checked ? '1' : '0',
    spot_warning_enabled: '0',
    trade_broadcast_enabled: document.getElementById('cfgTradeBroadcast').checked ? '1' : '0',
    trade_interval: document.getElementById('cfgTradeInterval').value,
    trade_message: document.getElementById('cfgTradeMsg').value.trim()
  };

  await fetch('/api/sync_config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targets, config })
  });

  closeModal('configModal');
  fetchClusterSummary();
}

async function sendQuickChatFromModal() {
  const targets = JSON.parse(document.getElementById('configTargetIps').value || '[]');
  const msg = document.getElementById('cfgQuickChatMsg').value.trim();
  if (!targets.length || !msg) return alert('Vui lòng nhập tin nhắn chat!');

  await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targets, action: 'send_chat', params: { msg } })
  });

  document.getElementById('cfgQuickChatMsg').value = '';
  alert('Đã gửi tin chat tới thiết bị!');
}

// ==========================================
// CẤU HÌNH PROXY RIÊNG BIỆT CHO TỪNG MÁY
// ==========================================
function openDeviceProxyModal(ip) {
  let dev = null;
  let devClusterName = '';
  if (currentSummaryData && currentSummaryData.clusters) {
    for (const c of currentSummaryData.clusters) {
      const found = c.deviceDetails.find(d => d.ip === ip);
      if (found) {
        dev = found;
        devClusterName = c.name;
        break;
      }
    }
  }

  const charName = (dev && dev.data && dev.data.character_name) || 'Chưa rõ';
  document.getElementById('deviceProxyIp').value = ip;
  document.getElementById('deviceProxyModalTitle').innerText = `🌐 Cài Đặt Proxy Cho Máy [${charName}]`;
  document.getElementById('deviceProxyTargetName').innerText = `${charName} (${ip}) - [${devClusterName || 'Chưa rõ cụm'}]`;
  document.getElementById('deviceProxyQuickPaste').value = '';

  // Lấy proxy đã lưu trong config hoặc từ device status
  const p = (dev && dev.savedProxy) || (dev && dev.data && dev.data.proxy) || (currentSummaryData && currentSummaryData.deviceProxies && currentSummaryData.deviceProxies[ip]) || {};

  document.getElementById('deviceProxyEnabled').checked = !!p.enabled;
  document.getElementById('deviceProxyHost').value = p.host || '';
  document.getElementById('deviceProxyPort').value = p.port || 1080;
  document.getElementById('deviceProxyUser').value = p.user || '';
  document.getElementById('deviceProxyPass').value = p.pass || '';

  // Cập nhật thông tin IP Thật, IP Proxy, Device ID
  const devData = (dev && dev.data) || {};
  const proxyMeta = devData.proxy || {};
  const realIp = proxyMeta.real_ip || proxyMeta.lan_ip || ip || '---';
  const proxyIp = proxyMeta.proxy_ip || (p.enabled ? (p.host || '---') : 'Đang tắt proxy (dùng IP Thật)');
  const devId = devData.device_id || '---';

  const realElem = document.getElementById('deviceRealIpDisplay');
  const proxyElem = document.getElementById('deviceProxyIpDisplay');
  const badgeElem = document.getElementById('deviceIpMatchBadge');
  const devIdElem = document.getElementById('deviceDeviceIdDisplay');

  if (realElem) realElem.innerText = realIp;
  if (proxyElem) proxyElem.innerText = proxyIp;
  if (devIdElem) {
    devIdElem.innerText = devId;
    devIdElem.title = devId;
  }

  if (badgeElem) {
    if (proxyMeta.real_ip && proxyMeta.proxy_ip) {
      badgeElem.style.display = 'inline-block';
      if (proxyMeta.real_ip === proxyMeta.proxy_ip || proxyMeta.ip_match) {
        badgeElem.style.background = 'rgba(239, 68, 68, 0.2)';
        badgeElem.style.color = '#f87171';
        badgeElem.style.border = '1px solid #ef4444';
        badgeElem.innerText = '🚨 Trùng IP Thật';
      } else {
        badgeElem.style.background = 'rgba(16, 185, 129, 0.2)';
        badgeElem.style.color = '#34d399';
        badgeElem.style.border = '1px solid #10b981';
        badgeElem.innerText = '🟢 Khác IP Thật';
      }
    } else {
      badgeElem.style.display = 'none';
    }
  }

  openModal('deviceProxyModal');
}

function handleDeviceProxyQuickPaste(val) {
  val = (val || '').trim();
  if (val.includes(':')) {
    const parts = val.split(':');
    if (parts.length >= 4) {
      document.getElementById('deviceProxyHost').value = parts[0].trim();
      document.getElementById('deviceProxyPort').value = parseInt(parts[1].trim()) || 1080;
      document.getElementById('deviceProxyUser').value = parts[2].trim();
      document.getElementById('deviceProxyPass').value = parts[3].trim();
      document.getElementById('deviceProxyEnabled').checked = true;
    } else if (parts.length === 2) {
      document.getElementById('deviceProxyHost').value = parts[0].trim();
      document.getElementById('deviceProxyPort').value = parseInt(parts[1].trim()) || 1080;
      document.getElementById('deviceProxyEnabled').checked = true;
    }
  }
}

async function saveAndApplyDeviceProxy() {
  const ip = document.getElementById('deviceProxyIp').value;
  let host = document.getElementById('deviceProxyHost').value.trim();
  let port = parseInt(document.getElementById('deviceProxyPort').value) || 1080;
  let user = document.getElementById('deviceProxyUser').value.trim();
  let pass = document.getElementById('deviceProxyPass').value.trim();

  if (host.includes(':')) {
    const parts = host.split(':');
    if (parts.length >= 4) {
      host = parts[0].trim();
      port = parseInt(parts[1].trim()) || 1080;
      user = parts[2].trim();
      pass = parts[3].trim();
    } else if (parts.length === 2) {
      host = parts[0].trim();
      port = parseInt(parts[1].trim()) || 1080;
    }
  }

  const proxy = {
    enabled: document.getElementById('deviceProxyEnabled').checked,
    host,
    port,
    user,
    pass
  };

  try {
    const res = await fetch('/api/device/proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, proxy })
    });
    const json = await res.json();
    if (!res.ok || json.success === false) {
      alert(json.error || json.message || 'Không thể áp dụng Proxy vì giới hạn 5 acc/IP!');
      return;
    }
    alert(json.message || 'Đã cập nhật Proxy cho máy thành công!');
    closeModal('deviceProxyModal');
    fetchClusterSummary();
  } catch (e) {
    alert('Lỗi kết nối khi lưu proxy: ' + e.message);
  }
}

async function disableDeviceProxy() {
  const ip = document.getElementById('deviceProxyIp').value;
  if (!confirm(`Bạn có chắc muốn TẮT Proxy và dùng IP Gốc cho máy ${ip}?`)) return;

  const proxy = {
    enabled: false,
    host: '',
    port: 1080,
    user: '',
    pass: ''
  };

  try {
    const res = await fetch('/api/device/proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, proxy })
    });
    const json = await res.json();
    if (!res.ok || json.success === false) {
      alert(json.error || json.message || 'Không thể tắt Proxy vì IP gốc đã đủ 5 máy!');
      return;
    }
    alert(json.message || 'Đã tắt Proxy, máy đang dùng IP gốc!');
    closeModal('deviceProxyModal');
    fetchClusterSummary();
  } catch (e) {
    alert('Lỗi kết nối: ' + e.message);
  }
}

// Kiểm tra IP Thật và IP Proxy từ thiết bị
async function checkDeviceIp(ip) {
  if (!ip) return;
  const realElem = document.getElementById('deviceRealIpDisplay');
  const proxyElem = document.getElementById('deviceProxyIpDisplay');
  const badgeElem = document.getElementById('deviceIpMatchBadge');
  if (realElem) realElem.innerText = 'Đang kiểm tra...';
  if (proxyElem) proxyElem.innerText = 'Đang kiểm tra...';
  if (badgeElem) badgeElem.style.display = 'none';

  try {
    const res = await fetch('/api/device/check_ip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip })
    });
    const json = await res.json();
    if (json.success) {
      const realIp = json.real_ip || '---';
      const proxyIp = json.proxy_ip || '---';
      if (realElem) realElem.innerText = realIp;
      if (proxyElem) proxyElem.innerText = proxyIp;

      const devIdElem = document.getElementById('deviceDeviceIdDisplay');
      if (devIdElem && json.device_id) {
        devIdElem.innerText = json.device_id;
        devIdElem.title = json.device_id;
      }

      if (badgeElem) {
        badgeElem.style.display = 'inline-block';
        if (json.ip_match || (realIp !== '---' && realIp === proxyIp)) {
          badgeElem.style.background = 'rgba(239, 68, 68, 0.2)';
          badgeElem.style.color = '#f87171';
          badgeElem.style.border = '1px solid #ef4444';
          badgeElem.innerText = '🚨 Trùng IP Thật';
        } else {
          badgeElem.style.background = 'rgba(16, 185, 129, 0.2)';
          badgeElem.style.color = '#34d399';
          badgeElem.style.border = '1px solid #10b981';
          badgeElem.innerText = '🟢 Khác IP Thật';
        }
      }
    } else {
      alert('Không thể kiểm tra IP: ' + (json.error || 'Lỗi không xác định'));
    }
  } catch (e) {
    alert('Lỗi khi kiểm tra IP: ' + e.message);
  }
}

// Đổi Device ID ngẫu nhiên mới & xóa sạch dữ liệu tài khoản cũ
async function randomizeDeviceDeviceId(ip) {
  if (!ip) return;
  const ok = confirm(`⚠️ CẢNH BÁO XÓA TÀI KHOẢN CŨ ⚠️\n\nBạn có chắc chắn muốn:\n1. Sinh Device ID (IDFV) MỚI NGẪU NHIÊN?\n2. XÓA SẠCH toàn bộ dữ liệu tài khoản game cũ (Keychain, PlayerPrefs, WebKit Cache, Cookies)?\n3. Tránh hoàn toàn bị phát hiện dùng tài khoản cũ trên thiết bị ${ip}?\n\nGame sẽ biến máy thành THIẾT BỊ MỚI 100%!`);
  if (!ok) return;

  try {
    const res = await fetch('/api/device/randomize_device_id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip })
    });
    const json = await res.json();
    if (json.success) {
      alert(`✅ ${json.message}\nDevice ID mới: ${json.device_id || ''}`);
      const devIdElem = document.getElementById('deviceDeviceIdDisplay');
      if (devIdElem && json.device_id) {
        devIdElem.innerText = json.device_id;
        devIdElem.title = json.device_id;
      }
      fetchClusterSummary();
    } else {
      alert('❌ Thất bại: ' + (json.error || 'Lỗi không xác định'));
    }
  } catch (e) {
    alert('Lỗi kết nối: ' + e.message);
  }
}

// ==========================================
// ĐIỀU CHỈNH GÁN MÁY NÀO VÀO CỤM NÀO
// ==========================================
async function changeDeviceCluster(ip, targetClusterId) {
  if (targetClusterId === 'new') {
    fetchClusterSummary();
    openDeviceProxyModal(ip);
    return;
  }
  const targetCluster = (currentSummaryData.clusters || []).find(c => c.id === targetClusterId);
  const targetName = targetCluster ? targetCluster.name : targetClusterId;

  if (!confirm(`Chuyển máy ${ip} vào "${targetName}"?`)) {
    fetchClusterSummary();
    return;
  }

  try {
    const res = await fetch('/api/cluster/move_device', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, targetClusterId })
    });
    const json = await res.json();
    if (!res.ok || json.success === false) {
      alert(json.error || json.message || 'Không thể chuyển cụm!');
      fetchClusterSummary();
      return;
    }
    showToast(json.message || 'Đã chuyển cụm thành công!');
    fetchClusterSummary();
  } catch (e) {
    alert('Lỗi khi chuyển cụm: ' + e.message);
    fetchClusterSummary();
  }
}

async function toggleDeviceFarmer(ip, nextIsFarmer) {
  try {
    const res = await fetch('/api/cluster/set_farm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, isFarmer: !!nextIsFarmer })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      alert(data.error || 'Không thể đổi chế độ Farmer!');
      return;
    }
    if (typeof showToast === 'function') showToast(data.message);
    fetchClusterSummary();
  } catch (e) {
    alert('Lỗi khi đổi chế độ Farmer: ' + e.message);
  }
}

async function toggleDeviceBlock(ip, charName, blocked) {
  let reason = 'Tài khoản bị Block';
  if (blocked) {
    const input = prompt(`Đánh dấu [${charName || ip}] là tài khoản bị Block?\nTài nguyên (Zen, Ngọc, Đồ) của tài khoản này sẽ được thống kê riêng và loại khỏi tổng sạch.\n\nNhập lý do (nếu có):`, 'Account bị Block');
    if (input === null) return;
    reason = input.trim() || 'Account bị Block';
  } else {
    if (!confirm(`Bỏ đánh dấu Block cho [${charName || ip}] và tính lại vào tổng sạch?`)) return;
  }

  try {
    const res = await fetch('/api/device/toggle_block', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, charName, blocked: !!blocked, reason })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      alert(data.error || 'Không thể cập nhật trạng thái Block!');
      return;
    }
    showToast(data.message);
    fetchClusterSummary();
    fetchDailyGroupReport();
  } catch (err) {
    alert('Lỗi kết nối khi cập nhật trạng thái Block: ' + err.message);
  }
}

async function removeDeviceAccount(ip, charName) {
  const label = charName && charName !== ip ? `${charName} (${ip})` : (ip || charName);
  if (!confirm(`Xác nhận XÓA / REMOVE tài khoản & thiết bị [${label}] khỏi cụm và báo cáo ngày?\n\nLưu ý: Máy này sẽ không tự hiện lại trừ khi bạn wipe/đổi device mới.`)) {
    return;
  }
  try {
    const res = await fetch('/api/device/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip, charName, removeFromDaily: true, suppressRediscover: true })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      alert(data.error || 'Không thể xóa thiết bị/tài khoản!');
      return;
    }
    showToast(data.message);
    fetchClusterSummary();
    fetchDailyGroupReport();
  } catch (err) {
    alert('Lỗi kết nối khi xóa tài khoản/thiết bị: ' + err.message);
  }
}

// ==========================================
// ĐỔI TÊN CỤM
// ==========================================
async function renameClusterPrompt(clusterId, oldName) {
  const newName = prompt(`Nhập tên mới cho ${oldName}:`, oldName);
  if (!newName || newName.trim() === '' || newName.trim() === oldName) return;

  try {
    const res = await fetch('/api/cluster/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clusterId, name: newName.trim() })
    });
    const json = await res.json();
    alert(json.message || 'Đã đổi tên cụm thành công!');
    fetchClusterSummary();
  } catch (e) {
    alert('Lỗi khi đổi tên cụm: ' + e.message);
  }
}

// Proxy Modal Handlers
function openClusterProxyModal(clusterId) {
  const cluster = currentSummaryData.clusters.find(c => c.id === clusterId);
  if (!cluster) return;

  document.getElementById('proxyClusterId').value = clusterId;
  document.getElementById('proxyModalTitle').innerText = `🌐 Cài Đặt Proxy Cho ${cluster.name}`;

  const p = cluster.proxy || {};
  document.getElementById('proxyEnabled').checked = !!p.enabled;
  document.getElementById('proxyHost').value = p.host || '';
  document.getElementById('proxyPort').value = p.port || 1080;
  document.getElementById('proxyUser').value = p.user || '';
  document.getElementById('proxyPass').value = p.pass || '';

  // Tự động phân tách khi người dùng dán chuỗi host:port:user:pass
  const hostInput = document.getElementById('proxyHost');
  hostInput.oninput = () => {
    const val = hostInput.value.trim();
    if (val.includes(':')) {
      const parts = val.split(':');
      if (parts.length >= 4) {
        hostInput.value = parts[0].trim();
        document.getElementById('proxyPort').value = parseInt(parts[1].trim()) || 1080;
        document.getElementById('proxyUser').value = parts[2].trim();
        document.getElementById('proxyPass').value = parts[3].trim();
      } else if (parts.length === 2) {
        hostInput.value = parts[0].trim();
        document.getElementById('proxyPort').value = parseInt(parts[1].trim()) || 1080;
      }
    }
  };

  openModal('proxyModal');
}

async function saveAndApplyClusterProxy() {
  const clusterId = document.getElementById('proxyClusterId').value;
  let host = document.getElementById('proxyHost').value.trim();
  let port = parseInt(document.getElementById('proxyPort').value) || 1080;
  let user = document.getElementById('proxyUser').value.trim();
  let pass = document.getElementById('proxyPass').value.trim();

  if (host.includes(':')) {
    const parts = host.split(':');
    if (parts.length >= 4) {
      host = parts[0].trim();
      port = parseInt(parts[1].trim()) || 1080;
      user = parts[2].trim();
      pass = parts[3].trim();
    } else if (parts.length === 2) {
      host = parts[0].trim();
      port = parseInt(parts[1].trim()) || 1080;
    }
  }

  const proxy = {
    enabled: document.getElementById('proxyEnabled').checked,
    host,
    port,
    user,
    pass
  };

  const res = await fetch('/api/cluster/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clusterId, proxy })
  });
  const json = await res.json();
  if (!res.ok || json.success === false) {
    alert(json.error || json.message || 'Không thể áp dụng Proxy cho cụm!');
    return;
  }
  alert(json.message || 'Đã áp dụng proxy!');
  closeModal('proxyModal');
  fetchClusterSummary();
}

// Route Manager Handlers
let isRecordingActive = false;
let recordingIp = '';

function openDeviceRoutePicker(ip) {
  openRouteManagerModal();
  const select = document.getElementById('recDeviceSelect');
  if (select && ip) {
    select.value = ip;
  }
}

function openRouteManagerModal() {
  const select = document.getElementById('recDeviceSelect');
  select.innerHTML = '';
  currentSummaryData.clusters.forEach(c => {
    c.deviceDetails.filter(d => d.online).forEach(d => {
      select.innerHTML += `<option value="${d.ip}">${d.data.character_name} (${d.ip})</option>`;
    });
  });
  loadSavedRoutesList();
  openModal('routeModal');
}

async function startRouteRecord() {
  recordingIp = document.getElementById('recDeviceSelect').value;
  const routeName = document.getElementById('recRouteName').value.trim();
  if (!recordingIp) return alert('Vui lòng chọn máy để ghi!');

  await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targets: [recordingIp], action: 'record_start', params: { name: routeName } })
  });

  isRecordingActive = true;
  document.getElementById('recDot').classList.add('recording');
  document.getElementById('recStatusText').innerText = `Đang ghi lộ trình từ máy ${recordingIp}...`;
  document.getElementById('btnStartRecord').disabled = true;
  document.getElementById('btnStopRecord').disabled = false;
}

async function stopRouteRecord() {
  const routeName = document.getElementById('recRouteName').value.trim();
  const res = await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targets: [recordingIp], action: 'record_stop', params: { name: routeName } })
  });
  const json = await res.json();

  isRecordingActive = false;
  document.getElementById('recDot').classList.remove('recording');
  document.getElementById('recStatusText').innerText = `Đã hoàn tất lưu lộ trình!`;
  document.getElementById('btnStartRecord').disabled = false;
  document.getElementById('btnStopRecord').disabled = true;

  setTimeout(loadSavedRoutesList, 600);
}

async function loadSavedRoutesList() {
  const tbody = document.getElementById('routesTableBody');
  // Combine routes from active devices
  let allRoutes = [];
  currentSummaryData.clusters.forEach(c => {
    c.deviceDetails.filter(d => d.online && d.data.routes).forEach(d => {
      (d.data.routes.saved_routes || []).forEach(r => {
        if (!allRoutes.find(existing => existing.id === r.id)) {
          allRoutes.push({ ...r, sourceIp: d.ip });
        }
      });
    });
  });

  if (!allRoutes.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:18px;">Chưa có lộ trình nào được ghi nhận</td></tr>`;
    return;
  }

  let rows = '';
  allRoutes.forEach(r => {
    const s = r.start || { x: 0, y: 0 };
    const d = r.destination || { x: 0, y: 0 };
    rows += `
      <tr>
        <td><b>${r.name || 'Lộ trình'}</b></td>
        <td><span style="color:#38bdf8;">${r.map_name || 'Map'}</span></td>
        <td>(${s.x}, ${s.y}) ➔ <b>(${d.x}, ${d.y})</b></td>
        <td>${r.point_count || (r.waypoints ? r.waypoints.length : 0)} mốc</td>
        <td>
          <button class="btn btn-primary btn-sm" onclick="deployRouteToAll('${r.id}')">Nạp Cho Toàn Dàn</button>
        </td>
      </tr>
    `;
  });
  tbody.innerHTML = rows;
}

async function deployRouteToAll(routeId) {
  const allIps = [];
  currentSummaryData.clusters.forEach(c => c.devices.forEach(ip => allIps.push(ip)));
  await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targets: allIps, action: 'select_route', params: { id: routeId } })
  });
  alert('Đã đồng bộ lộ trình này tới toàn bộ các máy trong dàn farm!');
}

// Mule Consolidation Handlers
function openMuleModal() {
  const select = document.getElementById('muleTargetSelect');
  select.innerHTML = '';
  currentSummaryData.clusters.forEach(c => {
    c.deviceDetails.filter(d => d.online).forEach(d => {
      select.innerHTML += `<option value="${d.ip}">${d.data.character_name} - ${d.data.character_class} (${d.ip})</option>`;
    });
  });
  openModal('muleModal');
}

async function triggerConsolidateVaultZen() {
  const allIps = [];
  currentSummaryData.clusters.forEach(c => c.devices.forEach(ip => allIps.push(ip)));
  await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targets: allIps, action: 'deposit_zen' })
  });
  alert('Đã gửi yêu cầu tới tất cả các bot cất toàn bộ Zen vào hòm đồ Kho!');
  closeModal('muleModal');
  fetchClusterSummary();
}

async function triggerConsolidateWithdrawZen() {
  const allIps = [];
  currentSummaryData.clusters.forEach(c => c.devices.forEach(ip => allIps.push(ip)));
  if (!allIps.length) return alert('Không có máy nào trong danh sách');
  if (confirm(`Yêu cầu ${allIps.length} máy rút 1,000,000 Zen từ Kho về Túi đồ?`)) {
    await fetch('/api/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targets: allIps, action: 'withdraw_zen', params: { amount: 1000000 } })
    });
    alert('Đã gửi yêu cầu rút 1M Zen từ Kho tới toàn bộ máy!');
    closeModal('muleModal');
    fetchClusterSummary();
  }
}

async function triggerClusterMixJewels() {
  const allIps = [];
  currentSummaryData.clusters.forEach(c => c.devices.forEach(ip => allIps.push(ip)));
  if (!allIps.length) return alert('Không có máy nào trong danh sách');
  if (confirm(`Yêu cầu ${allIps.length} máy tự động nén toàn bộ Ngọc (Bless/Soul) thành Cụm 10 viên từ xa?`)) {
    await fetch('/api/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targets: allIps, action: 'mix_jewels', params: { gem: 0, bundle: 0 } })
    });
    await fetch('/api/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targets: allIps, action: 'mix_jewels', params: { gem: 1, bundle: 0 } })
    });
    alert('Đã gửi yêu cầu nén Ngọc tới toàn bộ dàn máy!');
    closeModal('muleModal');
    fetchClusterSummary();
  }
}

async function triggerMuleRally() {
  const muleIp = document.getElementById('muleTargetSelect').value;
  alert(`Đã kích hoạt chế độ tập kết đồng đội về vị trí của Mule (${muleIp})!`);
  closeModal('muleModal');
}

// Đồng bộ bãi tuần tra đa điểm tới tất cả nhân vật trong cụm
async function syncClusterPreset(clusterId) {
  const sel = document.getElementById(`clusterPreset_${clusterId}`);
  if (!sel) return;
  const presetIdx = sel.value;
  const cluster = currentSummaryData.clusters.find(c => c.id === clusterId);
  if (!cluster || !cluster.devices.length) return;
  
  const presetName = sel.options[sel.selectedIndex].text;
  if (!confirm(`Bạn có chắc muốn chuyển toàn bộ nhân vật trong "${cluster.name}" sang bãi [${presetName}] không?`)) {
    return;
  }
  
  showToast(`🌐 Đang chuyển bãi cụm sang [${presetName}]...`);
  await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targets: cluster.devices,
      action: 'apply_patrol_preset',
      params: { preset_index: presetIdx }
    })
  });
  showToast(`✅ Đã đồng bộ bãi [${presetName}] tới toàn bộ máy trong cụm!`);
  setTimeout(fetchClusterSummary, 500);
}

// Áp dụng bãi tuần tra preset từ Config Modal
async function applyPresetToTargets() {
  const targets = JSON.parse(document.getElementById('configTargetIps').value || '[]');
  const presetIdx = document.getElementById('cfgPatrolPreset').value;
  if (!targets.length) return alert('Chưa chọn thiết bị!');
  
  const sel = document.getElementById('cfgPatrolPreset');
  const presetName = sel ? sel.options[sel.selectedIndex].text : `Preset #${presetIdx}`;
  
  await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targets,
      action: 'apply_patrol_preset',
      params: { preset_index: presetIdx }
    })
  });
  
  showToast(`✅ Đã áp dụng bãi [${presetName}] cho ${targets.length} thiết bị!`);
  closeModal('configModal');
  setTimeout(fetchClusterSummary, 500);
}

// Chuyển bãi đồng loạt toàn bộ dàn máy từ thanh Bulk Controls
async function applyQuickBulkPreset() {
  const presetIdx = document.getElementById('quickBulkPreset').value;
  if (!currentSummaryData || !currentSummaryData.clusters) return;
  const allIps = [];
  currentSummaryData.clusters.forEach(c => {
    (c.devices || []).forEach(ip => {
      if (!allIps.includes(ip)) allIps.push(ip);
    });
  });
  if (!allIps.length) return alert('Không tìm thấy thiết bị nào!');
  const sel = document.getElementById('quickBulkPreset');
  const presetName = sel ? sel.options[sel.selectedIndex].text : `Preset #${presetIdx}`;
  if (!confirm(`Bạn có chắc muốn đồng loạt chuyển ${allIps.length} máy sang bãi [${presetName}] không?`)) return;

  await fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targets: allIps,
      action: 'apply_patrol_preset',
      params: { preset_index: presetIdx }
    })
  });

  showToast(`✅ Đã gửi lệnh chuyển sang bãi [${presetName}] cho ${allIps.length} máy!`);
  setTimeout(fetchClusterSummary, 500);
}

// Đồng bộ bản đồ tới tất cả nhân vật trong cụm
async function syncClusterMap(clusterId) {
  const sel = document.getElementById(`clusterMap_${clusterId}`);
  if (!sel) return;
  const mapName = sel.value;
  const cluster = currentSummaryData.clusters.find(c => c.id === clusterId);
  if (!cluster || !cluster.devices.length) return;
  
  if (!confirm(`Bạn có chắc muốn đồng bộ tất cả nhân vật trong "${cluster.name}" sang [${mapName}] không?`)) {
    return;
  }
  
  showToast(`🌐 Đang đồng bộ toàn cụm sang [${mapName}]...`);
  await sendClusterCmd(clusterId, 'sync_map', { map: mapName });
  showToast(`✅ Đã gửi lệnh chuyển sang [${mapName}] cho toàn bộ máy trong cụm!`);
}

// Tự động kiểm tra và chuyển Zen từ nhân vật giàu sang nhân vật thiếu Zen
async function autoShareZenInCluster(clusterId) {
  const cluster = currentSummaryData.clusters.find(c => c.id === clusterId);
  if (!cluster || !cluster.devices.length) return;
  
  const onlineDevs = cluster.deviceDetails.filter(d => d.online && d.data);
  if (onlineDevs.length < 2) {
    showToast('⚠️ Cần tối thiểu 2 máy online trong cụm để thực hiện giao dịch chuyển Zen!');
    return;
  }
  
  let donor = null, maxGold = -1;
  let needy = null, minGold = 999999999;
  
  for (const d of onlineDevs) {
    const g = d.data.gold || 0;
    if (g > maxGold) { maxGold = g; donor = d; }
    if (g < minGold) { minGold = g; needy = d; }
  }
  
  if (!donor || !needy || donor.ip === needy.ip) {
    showToast('⚠️ Không tìm thấy cặp nhân vật phù hợp để chia sẻ Zen!');
    return;
  }
  
  const donorName = donor.data.character_name || donor.ip;
  const needyName = needy.data.character_name || needy.ip;
  
  if (maxGold < 50000) {
    showToast(`⚠️ Nhân vật nhiều Zen nhất (${donorName}) chỉ có ${maxGold.toLocaleString()} Zen (dưới 50,000). Không đủ để chia sẻ!`);
    return;
  }
  
  const shareAmt = 100000;
  if (!confirm(`Tự động mở giao dịch chuyển ${shareAmt.toLocaleString()} Zen từ [${donorName} - ${maxGold.toLocaleString()} Zen] sang [${needyName} - ${minGold.toLocaleString()} Zen]?\n(Lưu ý: 2 nhân vật cần đứng cùng map trong cự ly 4 ô)`)) {
    return;
  }
  
  showToast(`🤝 Đang kích hoạt giao dịch: [${donorName}] ➔ [${needyName}] (${shareAmt.toLocaleString()} Zen)...`);
  try {
    const res = await fetch('/api/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targets: [donor.ip],
        action: 'trade_zen',
        params: { target: needyName, amount: shareAmt }
      })
    });
    const json = await res.json();
    showToast(`✅ Đã gửi lệnh mở giao dịch chuyển Zen từ [${donorName}] sang [${needyName}]!`);
  } catch (e) {
    showToast('❌ Lỗi gửi lệnh giao dịch: ' + e.message);
  }
}

async function syncClusterPartyRoute(clusterId = 'cluster_1') {
  showToast('🔄 Đang phát lệnh đồng bộ cung đường tuần tra của Chủ PT cho cả cụm...');
  try {
    const res = await fetch('/api/cluster/sync_party_route', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clusterId })
    });
    const json = await res.json();
    showToast('✅ ' + (json.message || 'Đã đồng bộ cung đường tuần tra!'));
    setTimeout(refreshDashboard, 600);
  } catch (err) {
    showToast('❌ Lỗi đồng bộ: ' + err.message);
  }
}

// ==============================================================================
// REMOTE CONTROL & SCREEN VIEWFINDER SUITE
// ==============================================================================
let remoteLiveTimer = null;
let currentRemoteIp = '';

function openRemoteControlModal(ip, charName) {
  currentRemoteIp = ip;
  document.getElementById('remoteTargetIp').value = ip;
  document.getElementById('remoteCharBadge').innerText = charName || 'Nhân vật';
  document.getElementById('remoteIpBadge').innerText = `IP: ${ip}`;
  
  openModal('remoteControlModal');
  refreshRemoteScreen();
}

function closeRemoteModal() {
  if (remoteLiveTimer) {
    clearInterval(remoteLiveTimer);
    remoteLiveTimer = null;
    const btn = document.getElementById('btnRemoteLive');
    if (btn) {
      btn.innerText = '🔴 Bật Live (1s)';
      btn.className = 'btn btn-sm btn-info';
    }
  }
  closeModal('remoteControlModal');
  currentRemoteIp = '';
}

function refreshRemoteScreen() {
  if (!currentRemoteIp) return;
  const img = document.getElementById('remoteScreenImg');
  if (img) {
    img.src = `/api/device/${currentRemoteIp}/screen?t=${Date.now()}`;
  }
}

function toggleRemoteLive() {
  const btn = document.getElementById('btnRemoteLive');
  if (!remoteLiveTimer) {
    btn.innerText = '⏹ Tắt Live';
    btn.className = 'btn btn-sm btn-danger';
    remoteWake(); // Tự động đánh thức khi bật Live
    remoteLiveTimer = setInterval(refreshRemoteScreen, 1000);
    showToast('🔴 Đã kích hoạt truyền hình ảnh Live (1s/lần)');
  } else {
    clearInterval(remoteLiveTimer);
    remoteLiveTimer = null;
    btn.innerText = '🔴 Bật Live (1s)';
    btn.className = 'btn btn-sm btn-info';
    showToast('⏹ Đã tắt truyền hình ảnh Live');
  }
}

function remoteWake() {
  if (!currentRemoteIp) return;
  fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targets: [currentRemoteIp],
      action: 'battery_saver',
      params: { toggle: 'exit' }
    })
  }).then(() => {
    showToast('⚡ Đã gửi lệnh đánh thức màn hình game!');
    setTimeout(refreshRemoteScreen, 350);
  });
}

function onRemoteScreenClick(e) {
  if (!currentRemoteIp) return;
  const wrap = document.getElementById('remoteScreenWrap');
  const rect = wrap.getBoundingClientRect();
  const clickX = e.clientX - rect.left;
  const clickY = e.clientY - rect.top;
  const u = clickX / rect.width;
  const v = clickY / rect.height;

  const rip = document.getElementById('remoteTapRipple');
  if (rip) {
    rip.style.left = clickX + 'px';
    rip.style.top = clickY + 'px';
    rip.style.display = 'block';
    rip.style.opacity = '1';
    setTimeout(() => { rip.style.opacity = '0'; }, 300);
    setTimeout(() => { rip.style.display = 'none'; }, 450);
  }

  fetch(`/api/device/${currentRemoteIp}/touch?action=tap&u=${u.toFixed(4)}&v=${v.toFixed(4)}`)
    .then(r => r.json())
    .then(() => setTimeout(refreshRemoteScreen, 350))
    .catch(err => console.error('Touch error:', err));
}

function remoteDpadDir(dir) {
  if (!currentRemoteIp) return;
  fetch(`/api/device/${currentRemoteIp}/touch?action=dpad&dir=${dir}`)
    .then(r => r.json())
    .then(() => setTimeout(refreshRemoteScreen, 350))
    .catch(err => console.error('Dpad error:', err));
}

function remoteTapPos(u, v, name) {
  if (!currentRemoteIp) return;
  showToast(`🎯 Phím tắt: ${name}`);
  fetch(`/api/device/${currentRemoteIp}/touch?action=tap&u=${u}&v=${v}`)
    .then(r => r.json())
    .then(() => setTimeout(refreshRemoteScreen, 350))
    .catch(err => console.error('Tap preset error:', err));
}

function remoteTownNoria() {
  if (!currentRemoteIp) return;
  showToast('🏰 Đang gửi lệnh về làng Noria an toàn...');
  fetch('/api/cmd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targets: [currentRemoteIp],
      action: 'move',
      params: { map: 'Noria', x: 175, y: 115 }
    })
  }).then(() => setTimeout(refreshRemoteScreen, 500));
}

// Bàn phím WASD & Mũi tên điều khiển khi đang mở Modal Remote
window.addEventListener('keydown', function(e) {
  const modal = document.getElementById('remoteControlModal');
  if (!modal || (!modal.classList.contains('open') && !modal.classList.contains('active'))) return;
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

  if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') { e.preventDefault(); remoteDpadDir('up'); }
  else if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') { e.preventDefault(); remoteDpadDir('down'); }
  else if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') { e.preventDefault(); remoteDpadDir('left'); }
  else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') { e.preventDefault(); remoteDpadDir('right'); }
  else if (e.key === ' ' || e.key === 'h' || e.key === 'H') { e.preventDefault(); remoteTapPos(0.93, 0.45, 'MU Helper'); }
});

function escDailyHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDailyZen(v) {
  const n = Number(v || 0);
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(n);
}

async function fetchDailyGroupReport() {
  const container = document.getElementById('dailyGroupReportContainer');
  if (!container) return;
  try {
    const dateEl = document.getElementById('dailyReportDate');
    const dateVal = dateEl && dateEl.value ? dateEl.value : '';
    const qs = dateVal ? `?date=${encodeURIComponent(dateVal)}` : '';
    const res = await fetch(`/api/reports/daily${qs}`);
    const data = await res.json();
    if (dateEl && !dateEl.value && data.date) {
      dateEl.value = data.date;
    }
    renderDailyGroupReport(data);
  } catch (err) {
    console.error('Daily report fetch error:', err);
  }
}

function renderDailyGroupReport(data) {
  const container = document.getElementById('dailyGroupReportContainer');
  if (!container) return;
  if (!data || !data.success || !Array.isArray(data.groups) || data.groups.length === 0) {
    container.innerHTML = '<div style="color:#94a3b8; font-size:0.9rem; padding:12px 0;">Chưa có dữ liệu báo cáo nhặt đồ & trade cho ngày này.</div>';
    return;
  }

  // Deduplicate nhóm (nếu có bucket trùng exitIp/hostPort từ server)
  const dedupedGroups = [];
  const seenGroupKeys = new Set();
  for (const g of data.groups) {
    const key = (g.exitIp ? `ip:${g.exitIp}` : '') || (g.hostPort ? `host:${g.hostPort.toLowerCase()}` : '') || g.ipGroupKey;
    if (seenGroupKeys.has(key)) {
      const existing = dedupedGroups.find(x =>
        (x.exitIp && g.exitIp && x.exitIp === g.exitIp) ||
        (x.hostPort && g.hostPort && x.hostPort.toLowerCase() === g.hostPort.toLowerCase()) ||
        x.ipGroupKey === g.ipGroupKey
      );
      if (existing) {
        const existMap = new Map((existing.characters || []).map(c => [c.charName || c.ip, c]));
        for (const ch of (g.characters || [])) {
          const chKey = ch.charName || ch.ip;
          if (!existMap.has(chKey)) {
            existing.characters.push(ch);
            existMap.set(chKey, ch);
          } else {
            const cur = existMap.get(chKey);
            const curZen = Number(cur.looted?.zen_picked || 0);
            const newZen = Number(ch.looted?.zen_picked || 0);
            if (newZen > curZen) cur.looted = ch.looted;
            if ((ch.level || 0) > (cur.level || 0)) cur.level = ch.level;
            if (ch.evolved) cur.evolved = true;
          }
        }
      }
      continue;
    }
    seenGroupKeys.add(key);
    dedupedGroups.push(g);
  }

  const cards = dedupedGroups.map(g => {
    const l = g.totalsLooted || {};
    const t = g.totalsTraded || {};
    const rawChars = Array.isArray(g.characters) ? g.characters : [];

    // Deduplicate nhân vật trong nhóm theo charName hoặc IP
    const charMap = new Map();
    for (const ch of rawChars) {
      const cKey = (ch.charName && ch.charName !== 'Đang cập nhật...') ? ch.charName : ch.ip;
      if (!charMap.has(cKey)) {
        charMap.set(cKey, ch);
      } else {
        const exist = charMap.get(cKey);
        const existZen = Number(exist.looted?.zen_picked || 0);
        const newZen = Number(ch.looted?.zen_picked || 0);
        if (newZen > existZen) exist.looted = ch.looted;
        if ((ch.level || 0) > (exist.level || 0)) exist.level = ch.level;
        if (ch.evolved) exist.evolved = true;
      }
    }
    const chars = Array.from(charMap.values());
    chars.sort((a, b) => (b.level || 0) - (a.level || 0));

    const rows = chars.map(ch => {
      const cl = ch.looted || {};
      const ct = ch.traded || {};
      const isBlk = !!ch.isBlocked;
      const receiver = ch.dailyTradeReceiver || ch.tradePartnerName || g.mule || '-';
      const evoBadge = (ch.evolved && Number(ch.level || 0) >= 220)
        ? '<span style="color:#4ade80; font-weight:700;">✅ NV220+Trade</span>'
        : (Number(ch.level || 0) >= 220
            ? '<span style="color:#facc15;">⏳ Chưa xong NV220</span>'
            : '<span style="color:#94a3b8;">Farm Lv220</span>');
      const outItemsText = Array.isArray(ct.out_items) && ct.out_items.length
        ? ct.out_items.slice(0, 4).map(escDailyHtml).join(', ')
        : '-';
      const inItemsText = Array.isArray(ct.in_items) && ct.in_items.length
        ? ct.in_items.slice(0, 4).map(escDailyHtml).join(', ')
        : '-';
      return `
        <tr style="border-bottom:1px solid #1e293b; ${isBlk ? 'background:rgba(127,29,29,0.22); opacity:0.86;' : ''}">
          <td style="padding:6px 8px; font-weight:700; color:${isBlk ? '#fca5a5' : '#e2e8f0'}; white-space:nowrap;">
            ${isBlk ? '⛔ ' : ''}${escDailyHtml(ch.charName || ch.ip)}
            ${isBlk ? `<span style="background:#991b1b; color:#fecaca; font-size:0.7rem; padding:1px 5px; border-radius:4px; margin-left:4px;">BLOCKED</span>` : ''}
            <div style="font-size:0.75rem; color:#64748b;">${escDailyHtml(ch.ip)} · Lv ${ch.level || 0}</div>
            <div style="display:flex; gap:4px; margin-top:4px;">
              <button class="btn btn-xs" style="padding:1px 5px; font-size:10px; background:${isBlk ? '#059669' : '#991b1b'}; color:#fff; border:none; border-radius:3px; cursor:pointer;" onclick="toggleDeviceBlock('${escDailyHtml(ch.ip || '')}', '${escDailyHtml(ch.charName || '')}', ${!isBlk})">${isBlk ? '✅ Mở' : '⛔ Block'}</button>
              <button class="btn btn-xs" style="padding:1px 5px; font-size:10px; background:#b91c1c; color:#fff; border:none; border-radius:3px; cursor:pointer;" onclick="removeDeviceAccount('${escDailyHtml(ch.ip || '')}', '${escDailyHtml(ch.charName || '')}')">🗑️ Xóa</button>
            </div>
          </td>
          <td style="padding:6px 8px; white-space:nowrap;">${evoBadge}<div style="font-size:0.75rem; color:#94a3b8;">Nhận: ${escDailyHtml(receiver)}</div></td>
          <td style="padding:6px 8px; color:#38bdf8; word-break:break-word;">Ngọc: <b>${cl.jewels || 0}</b> (B:${cl.bless || 0}/S:${cl.soul || 0}/C:${cl.chaos || 0}/L:${cl.life || 0}/Cr:${cl.creation || 0})<div style="font-size:0.75rem; color:#fbbf24;">Exc:${cl.excellent || 0} · Anc:${cl.ancient || 0} · +3Opt:${cl.plus3_opt || 0} · Lông:${cl.feather || 0} · HH:${cl.crest || 0}</div></td>
          <td style="padding:6px 8px; color:#facc15; white-space:nowrap; font-weight:600;">${fmtDailyZen(cl.zen_picked)} Zen</td>
          <td style="padding:6px 8px; color:#f87171; word-break:break-word;">Đã đưa: <b>${ct.out_count || 0}</b> món / ${fmtDailyZen(ct.out_zen)} Zen<div style="font-size:0.75rem; color:#cbd5e1;">${outItemsText}</div></td>
          <td style="padding:6px 8px; color:#4ade80; word-break:break-word;">Đã nhận: <b>${ct.in_count || 0}</b> món / ${fmtDailyZen(ct.in_zen)} Zen<div style="font-size:0.75rem; color:#cbd5e1;">${inItemsText}</div></td>
        </tr>`;
    }).join('');

    const blkC = Number(g.blockedCharCount || 0);
    const bl = g.blockedTotalsLooted || {};
    const activeCount = g.activeCharCount !== undefined ? g.activeCharCount : chars.filter(x => !x.isBlocked).length;
    return `
      <div style="background:#0f172a; border:1px solid #334155; border-radius:10px; padding:12px; margin-bottom:12px; width:100%; max-width:100%; box-sizing:border-box; min-width:0; overflow:hidden;">
        <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; margin-bottom:10px; width:100%;">
          <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px;">
            <strong style="color:#f8fafc; font-size:0.95rem;">🌐 ${escDailyHtml(g.label || g.ipGroupKey)}</strong>
            <span style="font-size:0.8rem; color:#a78bfa; background:rgba(167,139,250,0.1); padding:2px 8px; border-radius:4px; border:1px solid rgba(167,139,250,0.2);">Nhân vật gom: <b>${escDailyHtml(g.mule || 'Tự động')}</b></span>
            <span style="font-size:0.8rem; color:#4ade80; background:rgba(74,222,128,0.1); padding:2px 8px; border-radius:4px; border:1px solid rgba(74,222,128,0.2);">Xong Q150: <b>${g.evolvedCount || 0}/${activeCount}</b></span>
            ${blkC > 0 ? `<span style="font-size:0.8rem; color:#fca5a5; background:rgba(239,68,68,0.14); padding:2px 8px; border-radius:4px; border:1px solid rgba(239,68,68,0.35);">⛔ Đã loại ${blkC} acc Block (-${fmtDailyZen(bl.zen_picked)} Zen, -${bl.jewels || 0} Ngọc)</span>` : ''}
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:8px; font-size:0.82rem;">
            <span style="background:#1e293b; padding:4px 8px; border-radius:6px; color:#38bdf8;">💎 Nhặt sạch: <b>${l.jewels || 0}</b> Ngọc · Exc:<b>${l.excellent || 0}</b> · Anc:<b>${l.ancient || 0}</b> · +3Opt:<b>${l.plus3_opt || 0}</b></span>
            <span style="background:#1e293b; padding:4px 8px; border-radius:6px; color:#facc15;">🪙 Zen sạch: <b>${fmtDailyZen(l.zen_picked)}</b></span>
            <span style="background:#1e293b; padding:4px 8px; border-radius:6px; color:#4ade80;">🤝 Trade nhóm: <b>${t.out_count || 0}</b> đưa / <b>${t.in_count || 0}</b> nhận (${fmtDailyZen(t.out_zen)} Zen)</span>
          </div>
        </div>
        <div style="overflow-x:auto; width:100%; max-width:100%; -webkit-overflow-scrolling:touch; border-radius:6px; border:1px solid #1e293b;">
          <table style="width:100%; min-width:680px; border-collapse:collapse; font-size:0.82rem; text-align:left;">
            <thead>
              <tr style="color:#94a3b8; background:rgba(30,41,59,0.7); border-bottom:1px solid #334155;">
                <th style="padding:6px 8px; width:18%;">Nhân vật</th>
                <th style="padding:6px 8px; width:14%;">Q150 / Receiver</th>
                <th style="padding:6px 8px; width:26%;">Đồ quý đã nhặt</th>
                <th style="padding:6px 8px; width:12%;">Zen nhặt</th>
                <th style="padding:6px 8px; width:15%;">Đã giao nhóm IP</th>
                <th style="padding:6px 8px; width:15%;">Đã gom về nhóm IP</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;
  }).join('');

  const bds = data.blockedDailySummary || {};
  let blockedPanelHtml = '';
  if (bds.totalBlockedChars > 0) {
    const bl = bds.totalsLooted || {};
    const bt = bds.totalsTraded || {};
    const bRows = (bds.accounts || []).map(acc => {
      const al = acc.looted || {};
      return `
        <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:6px; padding:5px 8px; background:rgba(15,23,42,0.75); border:1px solid rgba(239,68,68,0.3); border-radius:6px; font-size:0.8rem;">
          <span><b style="color:#fca5a5;">⛔ ${escDailyHtml(acc.charName)}</b> <span style="color:#94a3b8;">(${escDailyHtml(acc.ip)} · ${escDailyHtml(acc.groupLabel)})</span></span>
          <span style="color:#38bdf8;">Ngọc:<b>${al.jewels || 0}</b> (B:${al.bless || 0}/S:${al.soul || 0}/C:${al.chaos || 0}/L:${al.life || 0}/Cr:${al.creation || 0}) · Exc:<b>${al.excellent || 0}</b> · Anc:<b>${al.ancient || 0}</b> · +3Opt:<b>${al.plus3_opt || 0}</b> · <b style="color:#facc15;">${fmtDailyZen(al.zen_picked)} Zen</b></span>
        </div>
      `;
    }).join('');
    blockedPanelHtml = `
      <div style="background:rgba(127,29,29,0.22); border:1px solid rgba(239,68,68,0.55); border-radius:10px; padding:10px 12px; margin-bottom:10px;">
        <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;">
          <strong style="color:#fca5a5; font-size:0.88rem;">⛔ THỐNG KÊ TÀI NGUYÊN ĐÃ LOẠI TỪ ${bds.totalBlockedChars} ACC BỊ BLOCK TRONG NGÀY</strong>
          <div style="display:flex; flex-wrap:wrap; gap:6px; font-size:0.78rem;">
            <span style="background:#1e293b; padding:3px 7px; border-radius:5px; color:#facc15;">🪙 Zen loại bỏ: <b>${fmtDailyZen(bl.zen_picked)}</b></span>
            <span style="background:#1e293b; padding:3px 7px; border-radius:5px; color:#38bdf8;">💎 Ngọc: <b>${bl.jewels || 0}</b> (B:${bl.bless || 0}/S:${bl.soul || 0}/C:${bl.chaos || 0}/L:${bl.life || 0}/Cr:${bl.creation || 0}/Har:${bl.harmony || 0}/Lông:${bl.feather || 0}/HH:${bl.crest || 0})</span>
            <span style="background:#1e293b; padding:3px 7px; border-radius:5px; color:#fbbf24;">✨ Exc:${bl.excellent || 0} · Anc:${bl.ancient || 0} · +3Opt:${bl.plus3_opt || 0} · Trade:${bt.out_count || 0}</span>
          </div>
        </div>
        <div style="display:flex; flex-direction:column; gap:4px;">${bRows}</div>
      </div>
    `;
  }

  container.innerHTML = blockedPanelHtml + cards;
}

async function syncClusterDailyTrade(clusterId) {
  const cluster = (currentSummaryData && Array.isArray(currentSummaryData.clusters))
    ? currentSummaryData.clusters.find(c => c.id === clusterId)
    : null;
  const defaultReceiver = (cluster && cluster.mule) ? cluster.mule : '';
  const receiverInput = prompt(
    `Tên nhân vật nhận đồ quý & Zen trong cùng nhóm IP/SOCKS (${clusterId})\n(Để trống để hệ thống tự chọn nhân vật giữ đồ có level cao nhất đã xong Q150):`,
    defaultReceiver
  );
  if (receiverInput === null) return;
  const triggerNow = confirm('Bạn có muốn kích hoạt gom & trade đồ quý ngay lập tức cho các nhân vật Lv >= 220 đã xong NV 220 trong cụm này không?\n(OK = Gom ngay bây giờ, Cancel = Chỉ đồng bộ cấu hình gom hàng ngày lúc 23:30)');
  try {
    const res = await fetch('/api/cluster/sync_daily_trade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clusterId,
        receiverName: receiverInput.trim(),
        hour: 23,
        minute: 30,
        triggerNow
      })
    });
    const data = await res.json();
    if (!data.success) {
      alert(`Lỗi đồng bộ gom đồ nhóm IP: ${data.error || 'Unknown error'}`);
      return;
    }
    showToast(`💎 Đã đồng bộ gom đồ nhóm IP (${data.receiverName || 'Auto'}): ${data.updatedCount || 0} máy${triggerNow ? `, kích hoạt ${data.triggeredCount || 0} máy` : ''}`);
    fetchClusterSummary();
    fetchDailyGroupReport();
  } catch (err) {
    console.error('syncClusterDailyTrade error:', err);
    alert('Lỗi kết nối khi đồng bộ gom đồ nhóm IP.');
  }
}

function getAllOnlineClusterDevices() {
  const list = [];
  if (!currentSummaryData || !Array.isArray(currentSummaryData.clusters)) return list;
  currentSummaryData.clusters.forEach(c => {
    (c.deviceDetails || []).forEach(d => {
      if (d && d.online && d.data) {
        const isQ220 = !!(d.data.quest_trade && (d.data.quest_trade.q220_completed || d.data.quest_trade.trade_eligible));
        const canTrade = isQ220 && (d.data.level || 0) >= 220;
        list.push({ ...d, clusterId: c.id, clusterName: c.name, canTrade });
      }
    });
  });
  return list;
}

function openTransferValuablesModal(preselectSenderIp = '') {
  const targetSel = document.getElementById('transferTargetSelect');
  const scopeSel = document.getElementById('transferSenderScope');
  if (!targetSel || !scopeSel) return;

  const onlineDevs = getAllOnlineClusterDevices();
  const tradeReadyDevs = onlineDevs.filter(d => d.canTrade).sort((a, b) => (b.data.level || 0) - (a.data.level || 0));

  targetSel.innerHTML = '';
  if (tradeReadyDevs.length === 0) {
    targetSel.innerHTML = '<option value="">-- Chưa có nhân vật nào xong NV 220 & Lv ≥ 220 --</option>';
  } else {
    tradeReadyDevs.forEach(d => {
      const charName = d.data.character_name || d.ip;
      const srv = d.data.server || 'Realm 1';
      targetSel.innerHTML += `<option value="${d.ip}">🏅 ${escDailyHtml(charName)} (Lv.${d.data.level || 0} • ${escDailyHtml(srv)} • ${d.ip})</option>`;
    });
  }

  // Nếu mở từ nút trên card và khác nhân vật đích đầu tiên thì chọn mặc định làm nguồn gửi
  scopeSel.innerHTML = '';
  if (preselectSenderIp) {
    const preDev = onlineDevs.find(d => d.ip === preselectSenderIp);
    const preLabel = preDev ? `${preDev.data.character_name || preDev.ip} (${preDev.ip})` : preselectSenderIp;
    scopeSel.innerHTML += `<option value="single:${preselectSenderIp}" selected>📌 Chỉ máy: ${escDailyHtml(preLabel)}</option>`;
  }
  scopeSel.innerHTML += `<option value="all">🌐 Tất cả máy đủ NV 220 & Trade OK toàn dàn (${tradeReadyDevs.length} máy trừ đích)</option>`;
  (currentSummaryData.clusters || []).forEach(c => {
    const cnt = (c.deviceDetails || []).filter(d => d.online && d.data && (d.data.level || 0) >= 220 && d.data.quest_trade && (d.data.quest_trade.q220_completed || d.data.quest_trade.trade_eligible)).length;
    scopeSel.innerHTML += `<option value="cluster:${c.id}">📁 Cụm [${escDailyHtml(c.name)}] (${cnt} máy Trade OK)</option>`;
  });
  tradeReadyDevs.forEach(d => {
    if (d.ip === preselectSenderIp) return;
    const inv = d.data.inventory || {};
    const jCnt = (inv.bless || 0) + (inv.soul || 0) + (inv.chaos || 0) + (inv.life || 0) + (inv.creation || 0) + (inv.harmony || 0) + (inv.guardian || 0);
    const eCnt = inv.excellent_items || 0;
    scopeSel.innerHTML += `<option value="single:${d.ip}">👤 Riêng [${escDailyHtml(d.data.character_name || d.ip)}] (Exc:${eCnt} • Ngọc:${jCnt})</option>`;
  });

  // Ưu tiên chọn mặc định nhân vật Q150 Target đã lưu nếu không trùng preselectSenderIp
  const savedTarget = currentSummaryData?.q150TradeTarget;
  if (savedTarget && (savedTarget.ip || savedTarget.name)) {
    const matchSaved = tradeReadyDevs.find(d =>
      (d.ip === savedTarget.ip || (d.data.character_name && savedTarget.name && d.data.character_name.toLowerCase() === savedTarget.name.toLowerCase())) &&
      d.ip !== preselectSenderIp
    );
    if (matchSaved) targetSel.value = matchSaved.ip;
  }
  // Đảm bảo targetSel mặc định không trùng preselectSenderIp nếu có máy khác
  if (preselectSenderIp && tradeReadyDevs.length > 1 && targetSel.value === preselectSenderIp) {
    const alt = tradeReadyDevs.find(d => d.ip !== preselectSenderIp);
    if (alt) targetSel.value = alt.ip;
  }

  targetSel.onchange = updateTransferValuablesPreview;
  scopeSel.onchange = updateTransferValuablesPreview;
  updateTransferValuablesPreview();
  openModal('transferValuablesModal');
}

function updateTransferValuablesPreview() {
  const box = document.getElementById('transferPreviewInfo');
  const targetIp = document.getElementById('transferTargetSelect')?.value || '';
  const scopeVal = document.getElementById('transferSenderScope')?.value || 'all';
  if (!box) return;
  const onlineDevs = getAllOnlineClusterDevices();
  const rec = onlineDevs.find(d => d.ip === targetIp);
  if (!rec) {
    box.innerHTML = '⚠️ Vui lòng chọn 1 nhân vật đích đã hoàn thành Q150 (Lv ≥ 150).';
    return;
  }
  const srv = rec.data.server || 'Realm 1';
  let scopeDesc = 'Tất cả máy đủ Q150 toàn dàn';
  if (scopeVal.startsWith('single:')) {
    const sIp = scopeVal.slice(7);
    const sDev = onlineDevs.find(d => d.ip === sIp);
    scopeDesc = sDev ? `${sDev.data.character_name || sIp} (${sIp})` : sIp;
  } else if (scopeVal.startsWith('cluster:')) {
    const cid = scopeVal.slice(8);
    const cl = (currentSummaryData.clusters || []).find(c => c.id === cid);
    scopeDesc = `Cụm ${cl ? cl.name : cid}`;
  }
  const curQ150 = currentSummaryData?.q150TradeTarget?.name ? ` • Đích Q150 hiện tại: <b style="color:#a7f3d0;">${escDailyHtml(currentSummaryData.q150TradeTarget.name)}</b>` : '';
  box.innerHTML = `🎯 Đích nhận: <b style="color:#6ee7b7;">${escDailyHtml(rec.data.character_name)}</b> tại <b style="color:#38bdf8;">${escDailyHtml(srv)} • Noria (175, 110)</b>${curQ150}<br>📤 Bên gửi: <b style="color:#fbbf24;">${escDailyHtml(scopeDesc)}</b> -> Xong cả 2 tự trở lại đúng Server &amp; trạng thái cũ.`;
}

async function saveSelectedQ150Target() {
  const targetIp = document.getElementById('transferTargetSelect')?.value || '';
  if (!targetIp) return alert('Chưa chọn nhân vật đích hợp lệ!');
  try {
    const res = await fetch('/api/cluster/set_q150_target', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetIp })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      return alert(`Lỗi lưu nhân vật nhận Q150: ${data.error || `HTTP ${res.status}`}`);
    }
    showToast(data.message || '🎯 Đã lưu nhân vật nhận tự động sau Q150!');
    fetchClusterSummary();
  } catch (err) {
    console.error('saveSelectedQ150Target error:', err);
    alert(`Lỗi kết nối khi lưu nhân vật nhận Q150: ${err?.message || err}`);
  }
}

async function executeTransferValuables() {
  const targetIp = document.getElementById('transferTargetSelect')?.value || '';
  const scopeVal = document.getElementById('transferSenderScope')?.value || 'all';
  if (!targetIp) return alert('Chưa chọn nhân vật đích hợp lệ!');

  const payload = { targetIp };
  if (scopeVal.startsWith('single:')) {
    const sIp = scopeVal.slice(7);
    if (sIp === targetIp) return alert('Nhân vật gửi và nhân vật đích không được trùng nhau!');
    payload.senderIps = [sIp];
  } else if (scopeVal.startsWith('cluster:')) {
    payload.clusterId = scopeVal.slice(8);
  }

  try {
    const res = await fetch('/api/cluster/transfer_valuables', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      return alert(`Lỗi kích hoạt chuyển đồ quý + ngọc: ${data.error || `HTTP ${res.status}`}`);
    }
    showToast(`💎 Đã lệnh ${data.dispatchedCount || 0} máy sang SV${data.receiver.server} Noria chuyển Đồ Quý + Ngọc về '${data.receiver.name}', xong cả 2 tự trở lại trạng thái cũ!`);
    closeModal('transferValuablesModal');
    fetchClusterSummary();
  } catch (err) {
    console.error('executeTransferValuables error:', err);
    alert(`Lỗi kết nối khi kích hoạt chuyển đồ quý + ngọc: ${err?.message || err}`);
  }
}

async function stopTransferReceiverStandby() {
  const targetIp = document.getElementById('transferTargetSelect')?.value || '';
  if (!targetIp) return alert('Chưa chọn nhân vật đích!');
  try {
    const res = await fetch('/api/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targets: [targetIp], action: 'stop_trade_standby' })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    showToast('⏹️ Đã cho nhân vật đích ngừng trực nhận và quay lại farm!');
    closeModal('transferValuablesModal');
    fetchClusterSummary();
  } catch (err) {
    console.error('stopTransferReceiverStandby error:', err);
    alert(`Lỗi kết nối khi dừng trực nhận: ${err?.message || err}`);
  }
}
