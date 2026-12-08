const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = 3000;
const MAX_ACCOUNTS_PER_IP = 5;
const CONFIG_FILE = path.join(__dirname, 'cluster_config.json');
const ROUTES_FILE = path.join(__dirname, 'cluster_routes.json');
const DAILY_REPORTS_FILE = path.join(__dirname, 'daily_reports.json');
const HOTSPOTS_FILE = path.join(__dirname, 'cluster_hotspots.json');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// In-memory state
let knownDevices = new Map(); // ip -> { ip, online, lastSeen, data }
let clusterConfig = {
  clusters: [
    {
      id: 'cluster_1',
      name: 'Cụm Farm 1 (5 Máy)',
      devices: ['192.168.31.231', '192.168.31.170'],
      proxy: { enabled: false, host: '', port: 1080, user: '', pass: '' },
      mule: 'SuperVip49'
    },
    {
      id: 'cluster_2',
      name: 'Cụm Farm 2 (5 Máy)',
      devices: [],
      proxy: { enabled: false, host: '', port: 1080, user: '', pass: '' },
      mule: ''
    }
  ],
  subnet: '192.168.31',
  scanRange: { start: 2, end: 254 },
  farmerFlags: {} // New mapping ip -> boolean indicating farmer status
};

// Load saved cluster configuration
if (fs.existsSync(CONFIG_FILE)) {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed.clusters) clusterConfig = parsed;
  } catch (e) {
    console.error('Error loading cluster_config.json:', e);
  }
}
if (!clusterConfig.blockedDevices || typeof clusterConfig.blockedDevices !== 'object') clusterConfig.blockedDevices = {};
if (!clusterConfig.blockedChars || typeof clusterConfig.blockedChars !== 'object') clusterConfig.blockedChars = {};
if (!clusterConfig.ignoredDevices || typeof clusterConfig.ignoredDevices !== 'object') clusterConfig.ignoredDevices = {};
if (!clusterConfig.q150TradeTarget || typeof clusterConfig.q150TradeTarget !== 'object') {
  clusterConfig.q150TradeTarget = { name: '', ip: '', server: 14 };
}
const lastQ150TargetSyncAt = new Map();
const lastAutoSummonReceiverAt = new Map();
// Theo dõi phiên Chuyển Đồ Quý + Ngọc 1 lần duy nhất (giữ nhân vật nhận đứng Noria xuyên suốt cho tới khi TẤT CẢ máy gửi xong 100%, không warp đi warp lại!)
let activeValuableTransferSession = null; // { receiverIp, receiverName, receiverServer, senderIps: Set<string>, senderNames: string[], startedAt, lastSyncAt }

function getBlockedRecord(ip, charName) {
  if (ip && clusterConfig.blockedDevices && clusterConfig.blockedDevices[ip] && clusterConfig.blockedDevices[ip].blocked) {
    return clusterConfig.blockedDevices[ip];
  }
  const cKey = (charName || '').trim().toLowerCase();
  if (cKey && cKey !== 'đang cập nhật...' && clusterConfig.blockedChars && clusterConfig.blockedChars[cKey] && clusterConfig.blockedChars[cKey].blocked) {
    return clusterConfig.blockedChars[cKey];
  }
  return null;
}

function isAccountBlocked(ip, charName) {
  return !!getBlockedRecord(ip, charName);
}

function saveClusterConfig() {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(clusterConfig, null, 2));
  } catch (e) {
    console.error('Error saving cluster_config.json:', e);
  }
}

let dailyReportsStore = {};
let lastDailyReportSave = 0;
let clusterHotspots = [];
let lastClusterHotspotsSave = 0;
const deviceHotspotSyncAt = new Map();
const deviceHotspotSyncSig = new Map();
if (fs.existsSync(DAILY_REPORTS_FILE)) {
  try {
    dailyReportsStore = JSON.parse(fs.readFileSync(DAILY_REPORTS_FILE, 'utf8')) || {};
    normalizeDailyReportKeys();
  } catch (e) {
    console.error('Error loading daily_reports.json:', e);
  }
}
if (fs.existsSync(HOTSPOTS_FILE)) {
  try {
    const rawH = JSON.parse(fs.readFileSync(HOTSPOTS_FILE, 'utf8'));
    if (Array.isArray(rawH)) clusterHotspots = rawH;
  } catch (e) {
    console.error('Error loading cluster_hotspots.json:', e);
  }
}

function saveClusterHotspots(force = false) {
  const now = Date.now();
  if (!force && (now - lastClusterHotspotsSave < 20000)) return;
  lastClusterHotspotsSave = now;
  try {
    fs.writeFileSync(HOTSPOTS_FILE, JSON.stringify(clusterHotspots, null, 2));
  } catch (e) {
    console.error('Error saving cluster_hotspots.json:', e);
  }
}

function ingestDeviceHotspots(ip, devData) {
  if (!devData || !Array.isArray(devData.hotspots) || devData.hotspots.length === 0) return false;
  const charName = (devData.character_name && devData.character_name !== 'Đang cập nhật...') ? devData.character_name : ip;
  const nowMs = Date.now();
  let changed = false;
  for (const h of devData.hotspots) {
    if (!h || typeof h !== 'object') continue;
    const mapId = Number(h.map);
    const x = Number(h.x);
    const y = Number(h.y);
    const score = Number(h.score || 0);
    const peak = Number(h.peak || score);
    const waves = Number(h.waves || 1);
    if (!Number.isFinite(mapId) || !Number.isFinite(x) || !Number.isFinite(y) || x <= 4 || x >= 252 || y <= 4 || y >= 252 || score < 1.8) {
      continue;
    }
    let found = null;
    for (const existing of clusterHotspots) {
      if (existing.map === mapId && Math.hypot(existing.x - x, existing.y - y) <= 8.0) {
        found = existing;
        break;
      }
    }
    if (found) {
      if (!Array.isArray(found.contributors)) found.contributors = [];
      if (!found.contributors.includes(charName)) {
        found.contributors.push(charName);
        if (found.contributors.length > 24) found.contributors.shift();
        changed = true;
      }
      const nextScore = Math.round((Math.max(found.score, found.score * 0.65 + score * 0.35)) * 10) / 10;
      const nextPeak = Math.max(found.peak || 0, Math.round(peak * 10) / 10);
      const nextWaves = Math.min(80, Math.max(found.waves || 1, waves));
      if (nextScore !== found.score || nextPeak !== found.peak || nextWaves !== found.waves) {
        found.score = nextScore;
        found.peak = nextPeak;
        found.waves = nextWaves;
        changed = true;
      }
      found.lastSeen = nowMs;
    } else {
      clusterHotspots.push({
        map: mapId,
        x: Math.round(x),
        y: Math.round(y),
        score: Math.round(score * 10) / 10,
        peak: Math.round(peak * 10) / 10,
        waves: Math.min(80, Math.max(1, waves)),
        contributors: [charName],
        lastSeen: nowMs
      });
      changed = true;
    }
  }
  if (clusterHotspots.length > 160) {
    clusterHotspots.sort((a, b) => ((b.waves || 1) * 0.4 + (b.score || 0) + Math.min((b.contributors || []).length, 5) * 0.3) - ((a.waves || 1) * 0.4 + (a.score || 0) + Math.min((a.contributors || []).length, 5) * 0.3));
    clusterHotspots = clusterHotspots.slice(0, 160);
  }
  if (changed) saveClusterHotspots(false);
  return changed;
}

function getTopClusterHotspotsForSync(limit = 48) {
  const ranked = [...clusterHotspots].filter(h => (h.score >= 2.2 || (h.waves || 0) >= 2));
  ranked.sort((a, b) => {
    const sb = (b.score || 0) + Math.min(b.waves || 0, 20) * 0.32 + Math.min((b.contributors || []).length, 5) * 0.25;
    const sa = (a.score || 0) + Math.min(a.waves || 0, 20) * 0.32 + Math.min((a.contributors || []).length, 5) * 0.25;
    return sb - sa;
  });
  return ranked.slice(0, limit).map(h => ({
    map: h.map,
    x: h.x,
    y: h.y,
    score: h.score,
    peak: h.peak,
    waves: h.waves
  }));
}

function getTodayDateStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function saveDailyReports(force = false) {
  const now = Date.now();
  if (!force && (now - lastDailyReportSave < 8000)) return;
  lastDailyReportSave = now;
  try {
    const keys = Object.keys(dailyReportsStore).sort();
    if (keys.length > 14) {
      for (let i = 0; i < keys.length - 14; i++) delete dailyReportsStore[keys[i]];
    }
    fs.writeFileSync(DAILY_REPORTS_FILE, JSON.stringify(dailyReportsStore, null, 2));
  } catch (e) {
    console.error('Error saving daily_reports.json:', e);
  }
}

/**
 * Gộp các bucket daily report có key cũ dạng "sock:host:port" vào key mới dạng "ip:exitIp"
 * khi đã biết exit IP, đồng thời hợp nhất các bucket trùng exit IP hoặc hostPort.
 * Ngăn chặn tuyệt đối tình trạng hiển thị 2 cụm trùng lặp hoặc trùng lặp nhân vật trong báo cáo hàng ngày.
 */
function normalizeDailyReportKeys() {
  const ctx = buildIpContextMaps();
  let changed = false;

  for (const dateKey of Object.keys(dailyReportsStore)) {
    const dayData = dailyReportsStore[dateKey];
    if (!dayData || typeof dayData !== 'object') continue;

    // 1. Chuyển đổi mọi key sock:host:port sang ip:exitIp nếu xác định được exit IP
    for (const oldKey of Object.keys(dayData)) {
      if (!oldKey.startsWith('sock:')) continue;
      const sockPart = oldKey.slice(5).trim().toLowerCase(); // "host:port"
      let exitIp = ctx.exitIpBySock.get(sockPart);
      if (!exitIp) {
        const matchC = (clusterConfig.clusters || []).find(c =>
          (c.hostPort && c.hostPort.trim().toLowerCase() === sockPart) ||
          (c.proxy && `${(c.proxy.host || '').trim().toLowerCase()}:${c.proxy.port}` === sockPart)
        );
        if (matchC && matchC.exitIp) exitIp = matchC.exitIp.trim();
      }

      if (!exitIp) continue;
      const newKey = `ip:${exitIp}`;
      const src = dayData[oldKey] || {};

      if (!dayData[newKey]) {
        dayData[newKey] = {
          ipGroupKey: newKey,
          label: `${exitIp} (${src.hostPort || sockPart})`,
          hostPort: src.hostPort || sockPart,
          exitIp: exitIp,
          isDirect: false,
          characters: {}
        };
      }

      const dst = dayData[newKey];
      if (!dst.characters) dst.characters = {};
      for (const [charName, charData] of Object.entries(src.characters || {})) {
        if (!dst.characters[charName]) {
          dst.characters[charName] = charData;
        } else {
          const prevL = dst.characters[charName].looted || {};
          const srcL = charData.looted || {};
          if ((Number(srcL.zen_picked) || 0) > (Number(prevL.zen_picked) || 0)) {
            dst.characters[charName].looted = srcL;
          }
          if ((charData.level || 0) > (dst.characters[charName].level || 0)) {
            dst.characters[charName].level = charData.level;
          }
          if (charData.evolved) dst.characters[charName].evolved = true;
        }
      }

      delete dayData[oldKey];
      changed = true;
      console.log(`[DailyReport] 🔄 Đã gộp và xóa key cũ "${oldKey}" → "${newKey}" (date=${dateKey})`);
    }

    // 2. Gộp các bucket trùng exit IP hoặc trùng hostPort
    const seenHostPorts = new Map();
    const seenExitIps = new Map();

    for (const key of Object.keys(dayData)) {
      const bucket = dayData[key];
      if (!bucket) continue;

      let canonicalKey = null;
      if (bucket.exitIp && seenExitIps.has(bucket.exitIp)) {
        canonicalKey = seenExitIps.get(bucket.exitIp);
      } else if (bucket.hostPort && seenHostPorts.has(bucket.hostPort.trim().toLowerCase())) {
        canonicalKey = seenHostPorts.get(bucket.hostPort.trim().toLowerCase());
      }

      if (canonicalKey && canonicalKey !== key && dayData[canonicalKey]) {
        const dst = dayData[canonicalKey];
        if (!dst.characters) dst.characters = {};
        for (const [charName, charData] of Object.entries(bucket.characters || {})) {
          if (!dst.characters[charName]) {
            dst.characters[charName] = charData;
          } else {
            const prevL = dst.characters[charName].looted || {};
            const srcL = charData.looted || {};
            if ((Number(srcL.zen_picked) || 0) > (Number(prevL.zen_picked) || 0)) {
              dst.characters[charName].looted = srcL;
            }
            if ((charData.level || 0) > (dst.characters[charName].level || 0)) {
              dst.characters[charName].level = charData.level;
            }
            if (charData.evolved) dst.characters[charName].evolved = true;
          }
        }
        delete dayData[key];
        changed = true;
        console.log(`[DailyReport] 🔄 Đã gộp bucket trùng "${key}" vào "${canonicalKey}" (date=${dateKey})`);
      } else {
        if (bucket.exitIp) seenExitIps.set(bucket.exitIp, key);
        if (bucket.hostPort) seenHostPorts.set(bucket.hostPort.trim().toLowerCase(), key);
      }
    }
  }

  if (changed) {
    saveDailyReports(true);
  }
}

function recordDeviceDailyReport(ip, devData, sharedCtx = null) {
  if (!devData) return;
  // Dùng chung ctx cho cả chu kỳ poll (trước đây mỗi máy tự build lại ctx + normalize toàn bộ file report => tốn CPU x14 lần / 5s).
  // Việc gộp key sock: cũ (normalizeDailyReportKeys) giờ chạy 1 lần / chu kỳ poll trong pollActiveDevices().
  const ctx = sharedCtx || buildIpContextMaps();
  const grp = getDeviceIpGroup(ip, null, ctx);
  const dr = devData.daily_report || {};
  const dateKey = getTodayDateStr();
  const knownChar = lastKnownCharacters.get(ip);
  const charName = (devData.character_name && devData.character_name !== 'Đang cập nhật...')
    ? devData.character_name
    : ((knownChar && knownChar !== 'Đang cập nhật...') ? knownChar : null);
  if (!charName) return;
  if (!dailyReportsStore[dateKey]) dailyReportsStore[dateKey] = {};
  if (!dailyReportsStore[dateKey][grp.ipGroupKey]) {
    dailyReportsStore[dateKey][grp.ipGroupKey] = {
      ipGroupKey: grp.ipGroupKey,
      label: grp.label,
      hostPort: grp.hostPort,
      exitIp: grp.exitIp,
      isDirect: grp.isDirect,
      characters: {}
    };
  }
  const bucket = dailyReportsStore[dateKey][grp.ipGroupKey];
  bucket.label = grp.label;
  bucket.hostPort = grp.hostPort;
  bucket.exitIp = grp.exitIp;
  if (bucket.characters['Đang cập nhật...']) delete bucket.characters['Đang cập nhật...'];
  if (bucket.characters[ip]) delete bucket.characters[ip];

  const prevChar = bucket.characters[charName] || {};
  const looted = dr.looted || prevChar.looted || {
    jewels: 0, bless: 0, soul: 0, chaos: 0, life: 0, creation: 0, harmony: 0, guardian: 0,
    feather: 0, crest: 0, excellent: 0, ancient: 0, plus3_opt: 0, zen_picked: 0, items: []
  };
  const traded = dr.traded || prevChar.traded || {
    out_count: 0, out_zen: 0, out_items: 0, in_count: 0, in_zen: 0, in_items: 0, history: []
  };
  const qt = devData.quest_trade || {};

  // Giữ max counts trong ngày nếu device mới reset/relog trong khi file cũ chưa đọc lại
  const mergeMaxNum = (a, b) => Math.max(Number(a) || 0, Number(b) || 0);
  const prevL = prevChar.looted || {};
  const mergedLooted = {
    jewels: mergeMaxNum(looted.jewels, prevL.jewels),
    bless: mergeMaxNum(looted.bless, prevL.bless),
    soul: mergeMaxNum(looted.soul, prevL.soul),
    chaos: mergeMaxNum(looted.chaos, prevL.chaos),
    life: mergeMaxNum(looted.life, prevL.life),
    creation: mergeMaxNum(looted.creation, prevL.creation),
    harmony: mergeMaxNum(looted.harmony, prevL.harmony),
    guardian: mergeMaxNum(looted.guardian, prevL.guardian),
    feather: mergeMaxNum(looted.feather, prevL.feather),
    crest: mergeMaxNum(looted.crest, prevL.crest),
    excellent: mergeMaxNum(looted.excellent, prevL.excellent),
    ancient: mergeMaxNum(looted.ancient, prevL.ancient),
    plus3_opt: mergeMaxNum(looted.plus3_opt, prevL.plus3_opt),
    zen_picked: mergeMaxNum(looted.zen_picked, prevL.zen_picked),
    items: (Array.isArray(looted.items) && looted.items.length >= (prevL.items ? prevL.items.length : 0))
      ? looted.items : (prevL.items || [])
  };
  const prevT = prevChar.traded || {};
  const mergedTraded = {
    out_count: mergeMaxNum(traded.out_count, prevT.out_count),
    out_zen: mergeMaxNum(traded.out_zen, prevT.out_zen),
    out_items: mergeMaxNum(traded.out_items, prevT.out_items),
    in_count: mergeMaxNum(traded.in_count, prevT.in_count),
    in_zen: mergeMaxNum(traded.in_zen, prevT.in_zen),
    in_items: mergeMaxNum(traded.in_items, prevT.in_items),
    history: (Array.isArray(traded.history) && traded.history.length >= (prevT.history ? prevT.history.length : 0))
      ? traded.history : (prevT.history || [])
  };

  bucket.characters[charName] = {
    charName,
    ip,
    level: devData.level || 1,
    evolved: !!qt.q150_evolved,
    dailyTradeReceiver: !!qt.daily_trade_is_receiver,
    tradePartnerName: qt.trade_partner_name || '',
    server: devData.server || '',
    looted: mergedLooted,
    traded: mergedTraded,
    updatedAt: Date.now()
  };
  saveDailyReports(false);
}

const lastAutoStopOverLimit = new Map(); // ip -> timestamp

function isValidIpv4(s) {
  return typeof s === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(s.trim());
}

function normalizeProxyObj(p) {
  const host = ((p && p.host) || '').trim();
  const enabled = !!(p && p.enabled && host);
  const rawScope = (p && typeof p.scope === 'string') ? p.scope.trim().toLowerCase() : '';
  const out = {
    enabled,
    host,
    port: parseInt(p && p.port, 10) || 1080,
    user: ((p && p.user) || '').trim(),
    pass: ((p && p.pass) || '').trim()
  };
  if (rawScope === 'system' || rawScope === 'game' || rawScope === 'off') {
    out.scope = rawScope;
  }
  if (p && p.return_game !== undefined) {
    out.return_game = !!p.return_game;
  }
  return out;
}

function buildProxySyncParams(proxy) {
  const norm = normalizeProxyObj(proxy || {});
  const params = {
    action: 'sync_config',
    proxy_enabled: norm.enabled ? '1' : '0',
    proxy_host: norm.host || '',
    proxy_port: String(norm.port || 1080),
    proxy_user: norm.user || '',
    proxy_pass: norm.pass || ''
  };
  if (norm.scope === 'system' || norm.scope === 'game') {
    params.proxy_scope = norm.scope;
  }
  if (norm.return_game !== undefined) {
    params.proxy_return_game = norm.return_game ? '1' : '0';
  }
  return params;
}

function buildIpContextMaps() {
  const exitIpBySock = new Map();
  const realIpCounts = new Map();

  // 1. Khởi tạo trước từ clusterConfig.clusters (cấu hình cụm tĩnh đã biết exitIp)
  for (const c of (clusterConfig.clusters || [])) {
    if (c.exitIp && isValidIpv4(c.exitIp)) {
      const exitIp = c.exitIp.trim();
      if (c.hostPort) {
        exitIpBySock.set(c.hostPort.trim().toLowerCase(), exitIp);
      }
      if (c.proxy && c.proxy.host && c.proxy.port) {
        exitIpBySock.set(`${c.proxy.host.trim().toLowerCase()}:${parseInt(c.proxy.port, 10) || 1080}`, exitIp);
      }
    }
  }

  // 2. Cập nhật từ telemetry của thiết bị online thực tế
  for (const [, dev] of knownDevices.entries()) {
    if (!dev || !dev.online || !dev.data || !dev.data.proxy) continue;
    const lp = dev.data.proxy;
    if (lp.enabled && lp.host && isValidIpv4(lp.proxy_ip)) {
      const sockKey = `${lp.host.trim().toLowerCase()}:${parseInt(lp.port, 10) || 1080}`;
      exitIpBySock.set(sockKey, lp.proxy_ip.trim());
    }
    if (isValidIpv4(lp.real_ip)) {
      const r = lp.real_ip.trim();
      realIpCounts.set(r, (realIpCounts.get(r) || 0) + 1);
    }
  }
  let defaultRealIp = null;
  let bestCount = 0;
  for (const [r, c] of realIpCounts.entries()) {
    if (c > bestCount) { bestCount = c; defaultRealIp = r; }
  }
  return { exitIpBySock, defaultRealIp };
}

function getEffectiveProxy(ip) {
  const dev = knownDevices.get(ip);
  const saved = (clusterConfig.deviceProxies && clusterConfig.deviceProxies[ip]) || null;
  if (dev && dev.online && dev.data && dev.data.proxy) {
    const lp = dev.data.proxy;
    const normLive = normalizeProxyObj(lp);
    if (normLive.enabled && saved && saved.host &&
        saved.host.trim().toLowerCase() === normLive.host.toLowerCase() &&
        (parseInt(saved.port, 10) || 1080) === normLive.port) {
      normLive.user = (saved.user || '').trim();
      normLive.pass = (saved.pass || '').trim();
    }
    return normLive;
  }
  if (saved) return normalizeProxyObj(saved);
  for (const c of clusterConfig.clusters) {
    if (c.devices && c.devices.includes(ip) && c.proxy) {
      return normalizeProxyObj(c.proxy);
    }
  }
  return { enabled: false, host: '', port: 1080, user: '', pass: '' };
}

function getDeviceIpGroup(ip, overrideProxy = null, maps = null) {
  const ctx = maps || buildIpContextMaps();
  const eff = overrideProxy !== null ? normalizeProxyObj(overrideProxy) : getEffectiveProxy(ip);
  const dev = knownDevices.get(ip);
  const lp = (dev && dev.data && dev.data.proxy) ? dev.data.proxy : null;

  // New farmer flag: if explicitly marked as non‑farmer, force direct IP grouping
  if (clusterConfig.farmerFlags && clusterConfig.farmerFlags[ip] === false) {
    const realIp = (lp && isValidIpv4(lp.real_ip)) ? lp.real_ip.trim() : ctx.defaultRealIp;
    const ipGroupKey = realIp ? `direct:${realIp}` : 'direct:local';
    const label = realIp ? `IP Gốc (${realIp})` : 'IP Gốc (Không Proxy)';
    return { ipGroupKey, label, hostPort: 'IP Gốc (Tắt)', exitIp: realIp || null, isDirect: true, sockKey: null, proxy: eff };
  }

  if (eff.enabled && eff.host) {
    const sockKey = `${eff.host.toLowerCase()}:${eff.port}`;
    let exitIp = null;
    if (lp && lp.enabled && lp.host &&
        lp.host.trim().toLowerCase() === eff.host.toLowerCase() &&
        (parseInt(lp.port, 10) || 1080) === eff.port &&
        isValidIpv4(lp.proxy_ip)) {
      exitIp = lp.proxy_ip.trim();
    } else if (ctx.exitIpBySock.has(sockKey)) {
      exitIp = ctx.exitIpBySock.get(sockKey);
    }
    const hostPort = `${eff.host}:${eff.port}`;
    const ipGroupKey = exitIp ? `ip:${exitIp}` : `sock:${sockKey}`;
    const label = exitIp ? `${exitIp} (${hostPort})` : hostPort;
    return { ipGroupKey, label, hostPort, exitIp, isDirect: false, sockKey, proxy: eff };
  }

  const realIp = (lp && isValidIpv4(lp.real_ip)) ? lp.real_ip.trim() : ctx.defaultRealIp;
  const ipGroupKey = realIp ? `direct:${realIp}` : 'direct:local';
  const label = realIp ? `IP Gốc (${realIp})` : 'IP Gốc (Không Proxy)';
  return { ipGroupKey, label, hostPort: 'IP Gốc (Tắt)', exitIp: realIp || null, isDirect: true, sockKey: null, proxy: eff };
}

function getUniqueTrackedDevices() {
  const rawIps = [];
  const addIp = (ip) => { if (ip && !rawIps.includes(ip)) rawIps.push(ip); };
  clusterConfig.clusters.forEach(c => (c.devices || []).forEach(addIp));
  // Ưu tiên thêm các máy đang online mới quét được (hoặc máy USB mới cắm LAN)
  for (const [ip, dev] of knownDevices.entries()) {
    if (dev && dev.online) addIp(ip);
  }
  if (clusterConfig.deviceProxies) {
    Object.keys(clusterConfig.deviceProxies).forEach(ip => {
      if (knownDevices.has(ip) || clusterConfig.clusters.some(c => c.devices.includes(ip))) {
        addIp(ip);
      }
    });
  }

  // Sắp xếp online trước để các máy đang chạy giữ slot ưu tiên
  const ordered = rawIps.sort((a, b) => {
    const ao = knownDevices.get(a)?.online ? 1 : 0;
    const bo = knownDevices.get(b)?.online ? 1 : 0;
    return bo - ao;
  });

  const seenDevIds = new Set();
  const seenLanIps = new Set();
  const seenChars = new Set();
  const result = [];
  for (const ip of ordered) {
    const d = knownDevices.get(ip);
    const data = d ? d.data : null;
    const devId = data && data.device_id ? data.device_id : null;
    const lanIp = data && data.lan_ip ? data.lan_ip : null;
    const charName = (data && data.character_name && data.character_name !== 'Đang cập nhật...')
      ? data.character_name
      : (lastKnownCharacters.get(ip) || null);
    if (devId && seenDevIds.has(devId)) continue;
    if (lanIp && seenLanIps.has(lanIp)) continue;
    if (charName && seenChars.has(charName)) continue;
    if (devId) seenDevIds.add(devId);
    if (lanIp) seenLanIps.add(lanIp);
    if (charName) seenChars.add(charName);
    result.push(ip);
  }
  return result;
}

function syncLiveProxiesToConfig() {
  if (!clusterConfig.deviceProxies) clusterConfig.deviceProxies = {};
  let changed = false;
  for (const [ip, dev] of knownDevices.entries()) {
    if (!dev || !dev.online || !dev.data || !dev.data.proxy) continue;
    const lp = normalizeProxyObj(dev.data.proxy);
    const saved = clusterConfig.deviceProxies[ip] ? normalizeProxyObj(clusterConfig.deviceProxies[ip]) : null;
    if (!saved || saved.enabled !== lp.enabled || saved.host !== lp.host || saved.port !== lp.port) {
      const preserved = {};
      if (lp.scope || (saved && saved.scope)) preserved.scope = lp.scope || saved.scope;
      if (lp.return_game !== undefined) preserved.return_game = lp.return_game;
      else if (saved && saved.return_game !== undefined) preserved.return_game = saved.return_game;
      clusterConfig.deviceProxies[ip] = {
        enabled: lp.enabled,
        host: lp.host,
        port: lp.port,
        user: (saved && saved.host === lp.host && saved.port === lp.port) ? saved.user : '',
        pass: (saved && saved.host === lp.host && saved.port === lp.port) ? saved.pass : '',
        ...preserved
      };
      changed = true;
    }
  }
  return changed;
}

const IP_GROUP_COLOR_PALETTE = [
  { hex: '#10b981', name: 'Xanh Ngọc' },
  { hex: '#06b6d4', name: 'Xanh Băng' },
  { hex: '#f59e0b', name: 'Vàng Cam' },
  { hex: '#ec4899', name: 'Hồng Neon' },
  { hex: '#a855f7', name: 'Tím Sáng' },
  { hex: '#3b82f6', name: 'Xanh Dương' },
  { hex: '#84cc16', name: 'Xanh Chanh' },
  { hex: '#f97316', name: 'Cam Đậm' },
  { hex: '#14b8a6', name: 'Xanh Cổ Vịt' },
  { hex: '#eab308', name: 'Vàng Chanh' },
  { hex: '#6366f1', name: 'Chàm Sáng' },
  { hex: '#22c55e', name: 'Xanh Lá' }
];
const DIRECT_IP_COLOR_PALETTE = [
  { hex: '#ef4444', name: 'Đỏ Cảnh Báo (IP Gốc)' },
  { hex: '#dc2626', name: 'Đỏ Đậm (IP Gốc)' }
];

let activeIpBeaconState = {
  mode: 'off', // 'off' | 'group' | 'all'
  ipGroupKey: '',
  startedAt: 0,
  expiresAt: 0,
  durationSec: 120
};

function getActiveIpBeaconSnapshot(ipGroups = []) {
  const now = Date.now();
  if (activeIpBeaconState.mode !== 'off' && now >= activeIpBeaconState.expiresAt) {
    activeIpBeaconState = {
      mode: 'off',
      ipGroupKey: '',
      startedAt: 0,
      expiresAt: 0,
      durationSec: activeIpBeaconState.durationSec || 120
    };
  }
  const active = activeIpBeaconState.mode !== 'off' && now < activeIpBeaconState.expiresAt;
  const remainingSec = active ? Math.max(0, Math.ceil((activeIpBeaconState.expiresAt - now) / 1000)) : 0;
  const matchedGroup = active && activeIpBeaconState.mode === 'group'
    ? ipGroups.find(g => g.ipGroupKey === activeIpBeaconState.ipGroupKey)
    : null;
  return {
    active,
    mode: active ? activeIpBeaconState.mode : 'off',
    ipGroupKey: active ? activeIpBeaconState.ipGroupKey : '',
    remainingSec,
    durationSec: activeIpBeaconState.durationSec || 120,
    groupCode: matchedGroup ? matchedGroup.groupCode : (active && activeIpBeaconState.mode === 'all' ? 'TẤT CẢ NHÓM IP' : ''),
    groupLabel: matchedGroup ? matchedGroup.label : '',
    colorHex: matchedGroup ? matchedGroup.colorHex : '',
    colorName: matchedGroup ? matchedGroup.colorName : ''
  };
}

function computeIpLimitReport(overrideMap = null) {
  const ctx = buildIpContextMaps();
  const uniqueIps = getUniqueTrackedDevices();
  const groupBuckets = new Map();

  for (const ip of uniqueIps) {
    const override = overrideMap && overrideMap.has(ip) ? overrideMap.get(ip) : null;
    const info = getDeviceIpGroup(ip, override, ctx);
    if (!groupBuckets.has(info.ipGroupKey)) {
      groupBuckets.set(info.ipGroupKey, {
        ipGroupKey: info.ipGroupKey,
        label: info.label,
        hostPort: info.hostPort,
        exitIp: info.exitIp,
        isDirect: info.isDirect,
        sockKey: info.sockKey,
        proxy: info.proxy,
        devices: []
      });
    }
    groupBuckets.get(info.ipGroupKey).devices.push(ip);
  }

  const clusterOrderMap = new Map();
  if (clusterConfig && Array.isArray(clusterConfig.clusters)) {
    clusterConfig.clusters.forEach((c, idx) => {
      if (c && c.ipGroupKey && !clusterOrderMap.has(c.ipGroupKey)) {
        clusterOrderMap.set(c.ipGroupKey, idx);
      }
    });
  }

  const orderedBuckets = Array.from(groupBuckets.values()).sort((a, b) => {
    const ca = clusterOrderMap.has(a.ipGroupKey) ? clusterOrderMap.get(a.ipGroupKey) : 9999;
    const cb = clusterOrderMap.has(b.ipGroupKey) ? clusterOrderMap.get(b.ipGroupKey) : 9999;
    if (ca !== cb) return ca - cb;
    if (a.isDirect !== b.isDirect) return a.isDirect ? 1 : -1;
    return String(a.ipGroupKey).localeCompare(String(b.ipGroupKey));
  });

  const blockedIpSet = new Set();
  const deviceIpMeta = new Map();
  const ipGroups = [];
  const ipAlerts = [];
  let proxyColorIdx = 0;
  let directColorIdx = 0;

  orderedBuckets.forEach((bucket, groupIdxZero) => {
    const groupIndex = groupIdxZero + 1;
    const paletteItem = bucket.isDirect
      ? DIRECT_IP_COLOR_PALETTE[(directColorIdx++) % DIRECT_IP_COLOR_PALETTE.length]
      : IP_GROUP_COLOR_PALETTE[(proxyColorIdx++) % IP_GROUP_COLOR_PALETTE.length];
    const groupCode = bucket.isDirect ? `IP GỐC #${groupIndex}` : `NHÓM IP #${groupIndex}`;

    // Đảm bảo online đứng đầu, giữ slot 1..5 cho các máy đang hoạt động
    bucket.devices.sort((a, b) => {
      const ao = knownDevices.get(a)?.online ? 1 : 0;
      const bo = knownDevices.get(b)?.online ? 1 : 0;
      if (bo !== ao) return bo - ao;
      return String(a).localeCompare(String(b), undefined, { numeric: true });
    });
    const count = bucket.devices.length;
    const isOverLimit = count > MAX_ACCOUNTS_PER_IP;
    const isFull = count === MAX_ACCOUNTS_PER_IP;
    const blockedDevices = [];
    const members = [];
    let onlineInGroup = 0;

    bucket.devices.forEach((ip, idx) => {
      const slotIndex = idx + 1;
      const blocked = slotIndex > MAX_ACCOUNTS_PER_IP;
      const reason = blocked
        ? `IP/SOCKS ${bucket.label} đã vượt giới hạn ${MAX_ACCOUNTS_PER_IP} acc (${count}/${MAX_ACCOUNTS_PER_IP}). Tài khoản #${slotIndex} bị khóa!`
        : '';
      if (blocked) {
        blockedIpSet.add(ip);
        blockedDevices.push(ip);
      }
      const kd = knownDevices.get(ip);
      const isOnline = !!(kd && kd.online);
      if (isOnline) onlineInGroup++;
      const charName = (kd && kd.data && kd.data.character_name && kd.data.character_name !== 'Đang cập nhật...')
        ? kd.data.character_name
        : (lastKnownCharacters.get(ip) || '');
      members.push({
        ip,
        shortIp: ip.split('.').slice(-1)[0] || ip,
        charName,
        online: isOnline,
        level: (kd && kd.data && kd.data.level) || 0,
        server: (kd && kd.data && kd.data.server) || '',
        slotIndex,
        blocked
      });
      deviceIpMeta.set(ip, {
        ipGroupKey: bucket.ipGroupKey,
        groupIndex,
        groupCode,
        colorHex: paletteItem.hex,
        colorName: paletteItem.name,
        label: bucket.label,
        hostPort: bucket.hostPort,
        exitIp: bucket.exitIp,
        isDirect: bucket.isDirect,
        countInGroup: count,
        ipSlotIndex: slotIndex,
        overLimitBlocked: blocked,
        overLimitReason: reason
      });
    });

    const summaryGroup = {
      ipGroupKey: bucket.ipGroupKey,
      groupIndex,
      groupCode,
      colorHex: paletteItem.hex,
      colorName: paletteItem.name,
      label: bucket.label,
      hostPort: bucket.hostPort,
      exitIp: bucket.exitIp,
      isDirect: bucket.isDirect,
      count,
      onlineCount: onlineInGroup,
      max: MAX_ACCOUNTS_PER_IP,
      isFull,
      isOverLimit,
      blockedCount: blockedDevices.length,
      devices: bucket.devices,
      members,
      blockedDevices
    };
    ipGroups.push(summaryGroup);

    if (isOverLimit) {
      ipAlerts.push({
        severity: 'danger',
        ipGroupKey: bucket.ipGroupKey,
        groupCode,
        colorHex: paletteItem.hex,
        label: bucket.label,
        count,
        max: MAX_ACCOUNTS_PER_IP,
        blockedDevices,
        message: `⛔ [${groupCode}] ${bucket.label} đang có ${count}/${MAX_ACCOUNTS_PER_IP} máy! Đã chặn ${blockedDevices.length} máy/tài khoản từ thứ 6 trở đi.`
      });
    } else if (isFull) {
      ipAlerts.push({
        severity: 'full',
        ipGroupKey: bucket.ipGroupKey,
        groupCode,
        colorHex: paletteItem.hex,
        label: bucket.label,
        count,
        max: MAX_ACCOUNTS_PER_IP,
        blockedDevices: [],
        message: `⚠️ [${groupCode}] ${bucket.label} đã đạt đủ giới hạn 5/5 tài khoản (không thể thêm máy thứ 6).`
      });
    }
  });

  return { maxAccountsPerIp: MAX_ACCOUNTS_PER_IP, ipGroups, ipAlerts, blockedIpSet, deviceIpMeta };
}

function validateIpCapacityForChange(targetIps, candidateProxy) {
  const ctx = buildIpContextMaps();
  const overrideMap = new Map();
  targetIps.forEach(ip => overrideMap.set(ip, candidateProxy));
  const targetInfo = getDeviceIpGroup(targetIps[0], candidateProxy, ctx);
  const simulated = computeIpLimitReport(overrideMap);
  const targetGroup = simulated.ipGroups.find(g => g.ipGroupKey === targetInfo.ipGroupKey);
  const countAfter = targetGroup ? targetGroup.count : targetIps.length;

  if (countAfter > MAX_ACCOUNTS_PER_IP) {
    return {
      allowed: false,
      blockedByIpLimit: true,
      countAfter,
      maxAllowed: MAX_ACCOUNTS_PER_IP,
      groupLabel: targetInfo.label,
      error: `⛔ CẢNH BÁO GIỚI HẠN IP (TỐI ĐA ${MAX_ACCOUNTS_PER_IP} ACC/IP): ${targetInfo.label} sẽ có ${countAfter}/${MAX_ACCOUNTS_PER_IP} máy. Không thể dùng đến tài khoản/thiết bị thứ 6! Vui lòng chọn SOCKS5 khác.`
    };
  }
  return { allowed: true, countAfter, groupLabel: targetInfo.label, ipGroupKey: targetInfo.ipGroupKey };
}

function formatAutoClusterName(bucket) {
  if (bucket.isPerDeviceProxyCluster) {
    return 'Máy Dùng SOCKS5 Riêng (1 Máy / 1 SOCKS)';
  }
  if (bucket.isDirect) {
    return bucket.exitIp ? `Cụm IP Gốc (${bucket.exitIp})` : 'Cụm IP Gốc (Không Proxy)';
  }
  return bucket.exitIp
    ? `Cụm IP ${bucket.exitIp} (${bucket.hostPort})`
    : `Cụm SOCKS ${bucket.hostPort}`;
}

function reconcileClustersByIp(forceSave = false) {
  const liveSynced = syncLiveProxiesToConfig();
  const ctx = buildIpContextMaps();
  const uniqueIps = getUniqueTrackedDevices();
  const directBuckets = new Map();
  const perDeviceProxyDevices = [];

  for (const ip of uniqueIps) {
    const info = getDeviceIpGroup(ip, null, ctx);
    if (info.isDirect) {
      if (!directBuckets.has(info.ipGroupKey)) {
        directBuckets.set(info.ipGroupKey, { ...info, isPerDeviceProxyCluster: false, devices: [] });
      }
      directBuckets.get(info.ipGroupKey).devices.push(ip);
    } else {
      perDeviceProxyDevices.push(ip);
    }
  }

  const prevClusters = Array.isArray(clusterConfig.clusters) ? clusterConfig.clusters : [];
  const usedIds = new Set();
  const newClusters = [];
  let nextSeq = 1;

  // 1. Giữ nguyên Nhóm IP Gốc (Direct IP)
  for (const bucket of directBuckets.values()) {
    let matched = prevClusters.find(c => !usedIds.has(c.id) && c.ipGroupKey === bucket.ipGroupKey);
    if (!matched) {
      matched = prevClusters.find(c => !usedIds.has(c.id) && c.isDirect && bucket.devices.some(ip => (c.devices || []).includes(ip)));
    }
    if (!matched) {
      matched = prevClusters.find(c => !usedIds.has(c.id) && !c.isPerDeviceProxyCluster && bucket.devices.some(ip => (c.devices || []).includes(ip)));
    }

    let id = matched ? matched.id : null;
    while (!id || usedIds.has(id)) {
      id = `cluster_${nextSeq++}`;
    }
    usedIds.add(id);

    const customName = matched && matched.customName ? true : false;
    const name = customName ? matched.name : formatAutoClusterName(bucket);
    const mule = (matched && matched.mule) || '';

    newClusters.push({
      id,
      name,
      customName,
      ipGroupKey: bucket.ipGroupKey,
      exitIp: bucket.exitIp,
      hostPort: bucket.hostPort,
      isDirect: true,
      isPerDeviceProxyCluster: false,
      devices: bucket.devices,
      proxy: { enabled: false, host: '', port: 1080, user: '', pass: '' },
      mule
    });
  }

  // 2. Tất cả máy dùng SOCKS5 riêng gom vào 1 danh sách thống nhất (không chia theo từng nhóm proxy nữa)
  if (perDeviceProxyDevices.length > 0) {
    perDeviceProxyDevices.sort((a, b) => {
      const ao = knownDevices.get(a)?.online ? 1 : 0;
      const bo = knownDevices.get(b)?.online ? 1 : 0;
      if (bo !== ao) return bo - ao;
      return String(a).localeCompare(String(b), undefined, { numeric: true });
    });
    const matched = prevClusters.find(c => !usedIds.has(c.id) && (c.id === 'cluster_socks' || c.isPerDeviceProxyCluster));
    const id = matched ? matched.id : 'cluster_socks';
    usedIds.add(id);
    const customName = matched && matched.customName ? true : false;
    const socksBucket = {
      ipGroupKey: 'per_device_socks',
      exitIp: null,
      hostPort: 'Mỗi máy 1 SOCKS5',
      isDirect: false,
      isPerDeviceProxyCluster: true,
      devices: perDeviceProxyDevices
    };
    const name = customName ? matched.name : formatAutoClusterName(socksBucket);
    const mule = (matched && matched.mule) || '';
    newClusters.push({
      id,
      name,
      customName,
      ipGroupKey: 'per_device_socks',
      exitIp: null,
      hostPort: 'Mỗi máy 1 SOCKS5',
      isDirect: false,
      isPerDeviceProxyCluster: true,
      devices: perDeviceProxyDevices,
      proxy: { enabled: true, host: '', port: 1080, user: '', pass: '' },
      mule
    });
  }

  if (newClusters.length === 0) {
    newClusters.push({
      id: 'cluster_1',
      name: 'Cụm IP Gốc (Không Proxy)',
      isDirect: true,
      isPerDeviceProxyCluster: false,
      devices: [],
      proxy: { enabled: false, host: '', port: 1080, user: '', pass: '' },
      mule: ''
    });
  }

  const prevSig = JSON.stringify(prevClusters);
  const nextSig = JSON.stringify(newClusters);
  const changed = liveSynced || (prevSig !== nextSig);

  if (changed) {
    clusterConfig.clusters = newClusters;
    saveClusterConfig();
  } else if (forceSave) {
    saveClusterConfig();
  }
  return changed;
}

// HTTP request helper with timeout (supports GET or optional JSON POST body)
function fetchDevice(ip, urlPath, timeoutMs = 1200, postPayload = null) {
  return new Promise((resolve) => {
    let host = ip;
    let port = 8888;
    if (ip.includes(':')) {
      const parts = ip.split(':');
      host = parts[0];
      port = parseInt(parts[1], 10) || 8888;
    }
    const bodyStr = postPayload ? JSON.stringify(postPayload) : null;
    const reqOpts = {
      hostname: host,
      port: port,
      path: urlPath,
      method: bodyStr ? 'POST' : 'GET',
      timeout: timeoutMs,
      headers: bodyStr ? {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr)
      } : {}
    };
    const req = http.request(reqOpts, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          resolve({ ok: true, data: json });
        } catch (e) {
          resolve({ ok: false, error: 'JSON parse error' });
        }
      });
    });
    req.on('error', (err) => resolve({ ok: false, error: err.message }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: 'Timeout' });
    });
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

// Map to track character names associated with devices/clusters
const lastKnownCharacters = new Map(); // ip -> character_name
const lastZenAssistance = new Map(); // needyCharName -> timestamp
const lastLootConsolidation = new Map(); // charName -> timestamp
const lastPartyGotoSync = new Map(); // ip -> timestamp
const followerLastSyncedRouteSig = new Map(); // ip -> lastSyncedRouteSignature

function getPhysicalBaseMap(mapName) {
  if (!mapName) return '';
  const lower = mapName.toLowerCase();
  if (lower.includes('devias')) return 'devias';
  if (lower.includes('lost')) return 'lost tower';
  if (lower.includes('dungeon')) return 'dungeon';
  if (lower.includes('atlan')) return 'atlans';
  if (lower.includes('tarkan')) return 'tarkan';
  if (lower.includes('aida')) return 'aida';
  if (lower.includes('elbeland')) return 'elbeland';
  if (lower.includes('lorencia')) return 'lorencia';
  if (lower.includes('noria')) return 'noria';
  return lower;
}

// BẢNG TOẠ ĐỘ ĐIỂM ĐÁP WARP CỦA TẤT CẢ MAP (GROUND-TRUTH CHÍNH XÁC)
const WARP_LANDING_TILES = {
  'Devias 4': { x: 105, y: 175 },
  'Devias 3': { x: 226, y: 201 },
  'Devias 2': { x: 22, y: 51 },
  'Devias 1': { x: 216, y: 45 },
  'Atlans 3': { x: 64, y: 164 },
  'Atlans 2': { x: 225, y: 51 },
  'Atlans 1': { x: 24, y: 19 },
  'Lost Tower 7': { x: 8, y: 85 },
  'Lost Tower 6': { x: 52, y: 53 },
  'Lost Tower 5': { x: 130, y: 53 },
  'Lost Tower 4': { x: 87, y: 86 },
  'Lost Tower 3': { x: 86, y: 166 },
  'Lost Tower 2': { x: 241, y: 237 },
  'Lost Tower 1': { x: 208, y: 77 },
  'Tarkan 2': { x: 98, y: 145 },
  'Tarkan 1': { x: 195, y: 62 },
  'Dungeon 3': { x: 3, y: 85 },
  'Dungeon 2': { x: 233, y: 126 },
  'Dungeon 1': { x: 108, y: 247 },
  'Elbeland 3': { x: 178, y: 244 },
  'Elbeland 2': { x: 88, y: 195 },
  'Elbeland 1': { x: 52, y: 225 },
  'Aida 2': { x: 120, y: 120 },
  'Aida 1': { x: 82, y: 12 },
  'Kanturu 1': { x: 141, y: 186 },
  'Lorencia': { x: 139, y: 130 },
  'Noria': { x: 175, y: 105 }
};

function getWarpLandingTile(mapName) {
  if (!mapName) return { x: 175, y: 105 };
  const lower = mapName.toLowerCase();
  for (const [k, v] of Object.entries(WARP_LANDING_TILES)) {
    if (lower.includes(k.toLowerCase())) return v;
  }
  return { x: 128, y: 128 };
}
let isScanning = false;
let lastAutoScanTime = 0;
let hasOfflineClusterDevice = false;

// Bộ nhớ đệm theo dõi vật phẩm rơi thời gian thực (Live Loot Feed)
const devicePreviousInvs = new Map();
const recentLootEvents = [];

// Preload known characters for default devices
lastKnownCharacters.set('192.168.31.231', 'Soul1111');
lastKnownCharacters.set('192.168.31.170', 'SuperVip49');
lastKnownCharacters.set('192.168.31.207', 'TampaElf');

// Khử trùng lặp thiết bị thông minh (theo device_id, lan_ip hoặc character_name)
function deduplicateClusterDevices() {
  let changed = false;
  const seenDeviceIds = new Map();
  const seenLanIps = new Map();
  const seenChars = new Map();

  for (const c of clusterConfig.clusters) {
    const uniqueDevices = [];
    for (const ip of c.devices) {
      if (uniqueDevices.includes(ip)) {
        console.log(`[Deduplicate] Bỏ qua IP trùng lặp tuyệt đối ${ip} trong ${c.name}`);
        changed = true;
        continue;
      }

      const dev = knownDevices.get(ip);
      const data = dev ? dev.data : null;
      const deviceId = data ? data.device_id : null;
      const lanIp = data ? data.lan_ip : null;
      const cachedChar = lastKnownCharacters.get(ip);
      const charName = (data && data.character_name && data.character_name !== 'Đang cập nhật...') 
                        ? data.character_name 
                        : ((cachedChar && cachedChar !== 'Đang cập nhật...') ? cachedChar : null);

      let conflictIp = null;
      if (deviceId && seenDeviceIds.has(deviceId)) {
        conflictIp = seenDeviceIds.get(deviceId);
      } else if (lanIp && seenLanIps.has(lanIp)) {
        conflictIp = seenLanIps.get(lanIp);
      } else if (charName && seenChars.has(charName)) {
        conflictIp = seenChars.get(charName);
      }

      if (conflictIp && conflictIp !== ip) {
        console.log(`[Deduplicate] ⚠️ Phát hiện trùng thiết bị: ${ip} xung đột với ${conflictIp} (Nhân vật: ${charName})`);
        // Nếu conflictIp là loopback USB (127.0.0.1) và current ip là LAN IP thực tế:
        if (conflictIp.startsWith('127.0.0.1') && !ip.startsWith('127.0.0.1')) {
          const idx = uniqueDevices.indexOf(conflictIp);
          if (idx !== -1) {
            uniqueDevices[idx] = ip;
          } else {
            uniqueDevices.push(ip);
          }
          if (clusterConfig.deviceProxies && clusterConfig.deviceProxies[conflictIp]) {
            if (!clusterConfig.deviceProxies[ip]) {
              clusterConfig.deviceProxies[ip] = clusterConfig.deviceProxies[conflictIp];
            }
            delete clusterConfig.deviceProxies[conflictIp];
          }
          knownDevices.delete(conflictIp);
          lastKnownCharacters.delete(conflictIp);
          if (deviceId) seenDeviceIds.set(deviceId, ip);
          if (lanIp) seenLanIps.set(lanIp, ip);
          if (charName) seenChars.set(charName, ip);
          changed = true;
        } else {
          // Current ip là loopback hoặc bản sao dư thừa: loại bỏ current ip
          if (ip.startsWith('127.0.0.1') && clusterConfig.deviceProxies && clusterConfig.deviceProxies[ip]) {
            if (!clusterConfig.deviceProxies[conflictIp]) {
              clusterConfig.deviceProxies[conflictIp] = clusterConfig.deviceProxies[ip];
            }
            delete clusterConfig.deviceProxies[ip];
          }
          knownDevices.delete(ip);
          lastKnownCharacters.delete(ip);
          changed = true;
        }
      } else {
        uniqueDevices.push(ip);
        if (deviceId) seenDeviceIds.set(deviceId, ip);
        if (lanIp) seenLanIps.set(lanIp, ip);
        if (charName) seenChars.set(charName, ip);
      }
    }

    if (uniqueDevices.length !== c.devices.length) {
      c.devices = uniqueDevices;
      changed = true;
    }
  }

  // Khử trùng lặp trong knownDevices nếu có loopback IP cùng device_id/lan_ip/character_name với LAN IP
  for (const [ip, dev] of Array.from(knownDevices.entries())) {
    if (ip.startsWith('127.0.0.1') && dev.data) {
      const devId = dev.data.device_id;
      const lanIp = dev.data.lan_ip;
      const cName = dev.data.character_name;
      for (const [otherIp, otherDev] of knownDevices.entries()) {
        if (otherIp === ip) continue;
        if (!otherIp.startsWith('127.0.0.1') && otherDev.data) {
          if ((devId && otherDev.data.device_id === devId) ||
              (lanIp && otherIp === lanIp) ||
              (cName && cName !== 'Đang cập nhật...' && otherDev.data.character_name === cName)) {
            console.log(`[Deduplicate] Xóa loopback IP thừa ${ip} khỏi knownDevices (ưu tiên LAN IP ${otherIp})`);
            knownDevices.delete(ip);
            lastKnownCharacters.delete(ip);
            break;
          }
        }
      }
    }
  }

  if (changed) {
    saveClusterConfig();
  }
}

// ==============================================================================
// AUTO-RECOVERY BACKOFF: Tránh "bão quét LAN" khi trong cụm còn IP chết vĩnh viễn
// (trước đây: 1 IP offline => quét 253 IP mỗi 30s + thêm 1 lần mỗi 60s, chạy mãi mãi)
// - Lần đầu phát hiện máy mới offline: quét ngay (sau RECOVERY_MIN_MS kể từ lần quét trước)
// - Nếu quét xong máy vẫn offline: giãn dần 30s -> 60s -> 2p -> 4p -> 8p -> tối đa 10p
// - Có máy KHÁC vừa offline => reset về nhịp nhanh để tìm IP mới ngay
// ==============================================================================
const RECOVERY_MIN_MS = 30 * 1000;
const RECOVERY_MAX_MS = 10 * 60 * 1000;
let recoveryBackoffMs = RECOVERY_MIN_MS;
let lastOfflineSet = new Set();
let isPolling = false;

function maybeAutoRecoveryScan(offlineClusterIps) {
  if (!offlineClusterIps || offlineClusterIps.length === 0) {
    recoveryBackoffMs = RECOVERY_MIN_MS;
    lastOfflineSet = new Set();
    return;
  }
  const hasNewlyOffline = offlineClusterIps.some(ip => !lastOfflineSet.has(ip));
  lastOfflineSet = new Set(offlineClusterIps);
  if (hasNewlyOffline) recoveryBackoffMs = RECOVERY_MIN_MS;

  if (isScanning || (Date.now() - lastAutoScanTime) < recoveryBackoffMs) return;

  const nextMs = Math.min(recoveryBackoffMs * 2, RECOVERY_MAX_MS);
  console.log(`[AutoRecovery] ⚠️ ${offlineClusterIps.length} máy trong cụm mất kết nối (${offlineClusterIps.join(', ')}) -> quét LAN tìm IP mới (nếu vẫn offline, lần kế tiếp sau ${Math.round(nextMs / 1000)}s)`);
  recoveryBackoffMs = nextMs;
  scanSubnet(clusterConfig.subnet, clusterConfig.scanRange.start, clusterConfig.scanRange.end, true);
}

// Background poller for known devices (parallel execution with timeout)
async function pollActiveDevices() {
  // Chống chồng chéo chu kỳ poll (setInterval 5s + các lệnh gọi poll tức thời sau /api/cmd)
  if (isPolling) return;
  isPolling = true;
  try {
    await pollActiveDevicesInner();
  } catch (e) {
    console.error('[Poll] Lỗi chu kỳ poll:', e && e.message ? e.message : e);
  } finally {
    isPolling = false;
  }
}

async function pollActiveDevicesInner() {
  const allIps = new Set();
  clusterConfig.clusters.forEach(c => c.devices.forEach(ip => allIps.add(ip)));
  knownDevices.forEach((_, ip) => allIps.add(ip));

  hasOfflineClusterDevice = false;
  const offlineClusterIps = [];
  const onlineThisPoll = [];

  await Promise.all(Array.from(allIps).map(async (ip) => {
    const res = await fetchDevice(ip, '/status', 1000);
    if (res.ok && res.data) {
      knownDevices.set(ip, {
        ip,
        online: true,
        lastSeen: Date.now(),
        data: res.data
      });
      if (res.data.character_name && res.data.character_name !== 'Đang cập nhật...') {
        lastKnownCharacters.set(ip, res.data.character_name);
      }

      // Theo dõi biến động túi đồ để ghi nhận chiến lợi phẩm rơi (Loot Event Tracker)
      const curInv = res.data.inventory || {};
      const prevInv = devicePreviousInvs.get(ip);
      if (prevInv && res.data.character_name && res.data.character_name !== 'Đang cập nhật...') {
        const checkItem = (key, name, icon) => {
          const diff = (curInv[key] || 0) - (prevInv[key] || 0);
          if (diff > 0) {
            const timeStr = new Date().toLocaleTimeString('vi-VN');
            recentLootEvents.unshift({
              id: Date.now() + Math.random(),
              time: timeStr,
              char: res.data.character_name,
              item: name,
              icon: icon,
              count: diff,
              map: res.data.map_name || 'Bản đồ'
            });
            if (recentLootEvents.length > 50) recentLootEvents.pop();
            console.log(`[LootFeed] ${icon} [${timeStr}] [${res.data.character_name}] vừa nhặt được ${diff}x ${name} tại [${res.data.map_name}]!`);
          }
        };
        checkItem('bless', 'Ngọc Ước Nguyện (Bless)', '💎');
        checkItem('soul', 'Ngọc Tâm Hồn (Soul)', '💎');
        checkItem('chaos', 'Ngọc Hỗn Nguyên (Chaos)', '💎');
        checkItem('life', 'Ngọc Sinh Mệnh (Life)', '❤️');
        checkItem('creation', 'Ngọc Sáng Tạo (Creation)', '✨');
        checkItem('harmony', 'Đá Tạo Hóa (Harmony)', '🔶');
        checkItem('guardian', 'Đá Hộ Mệnh (Guardian)', '🛡️');
        checkItem('feather', 'Lông Vũ (Feather)', '🪶');
        checkItem('crest', 'Huy Hiệu Hoàng Tộc (Crest)', '👑');
        checkItem('excellent_items', 'Trang Bị Hoàn Hảo (Exc)', '⭐');
        checkItem('ancient_items', 'Trang Bị Thần (Ancient)', '🌟');
      }
      devicePreviousInvs.set(ip, { ...curInv });
      onlineThisPoll.push(ip);
    } else {
      const prev = knownDevices.get(ip);
      if (prev) {
        prev.online = false;
        prev.lastError = res.error;
      }
      for (const c of clusterConfig.clusters) {
        if (c.devices.includes(ip)) {
          hasOfflineClusterDevice = true;
          offlineClusterIps.push(ip);
          break;
        }
      }
    }
  }));

  // Ghi báo cáo ngày & tổng hợp ổ quái đông liên tục từ mọi máy -> đồng bộ chung cho toàn cụm
  if (onlineThisPoll.length > 0) {
    normalizeDailyReportKeys();
    const sharedCtx = buildIpContextMaps();
    for (const ip of onlineThisPoll) {
      const dev = knownDevices.get(ip);
      if (dev && dev.data) {
        recordDeviceDailyReport(ip, dev.data, sharedCtx);
        ingestDeviceHotspots(ip, dev.data);
      }
    }
    const topSpots = getTopClusterHotspotsForSync(48);
    if (topSpots.length > 0) {
      const sig = topSpots.slice(0, 12).map(h => `${h.map}:${h.x},${h.y},${h.waves}`).join('|') + `#${topSpots.length}`;
      const nowMs = Date.now();
      for (const ip of onlineThisPoll) {
        const lastSync = deviceHotspotSyncAt.get(ip) || 0;
        const prevSig = deviceHotspotSyncSig.get(ip);
        if (prevSig !== sig || (nowMs - lastSync >= 90000)) {
          deviceHotspotSyncAt.set(ip, nowMs);
          deviceHotspotSyncSig.set(ip, sig);
          fetchDevice(ip, '/cmd', 2200, { action: 'sync_hotspots', hotspots: topSpots }).catch(() => {});
        }
      }
    }
  }

  // Khử trùng lặp thông minh và gom cụm tự động theo SOCKS/IP sau mỗi chu kỳ kiểm tra
  deduplicateClusterDevices();
  reconcileClustersByIp();

  // Bảo vệ giới hạn tối đa 5 account / 1 IP: tự động DỪNG bot nếu phát hiện máy/tài khoản thứ 6+ đang chạy
  const ipReport = computeIpLimitReport();
  if (ipReport.blockedIpSet.size > 0) {
    for (const ip of ipReport.blockedIpSet) {
      const dev = knownDevices.get(ip);
      const meta = ipReport.deviceIpMeta.get(ip);
      if (dev && dev.online && dev.data && dev.data.bot_running) {
        const lastStop = lastAutoStopOverLimit.get(ip) || 0;
        if (Date.now() - lastStop > 5000) {
          lastAutoStopOverLimit.set(ip, Date.now());
          const charName = dev.data.character_name || ip;
          console.log(`[IP-LIMIT] ⛔ Auto-STOP ${ip} (${charName}) - tài khoản thứ ${meta.ipSlotIndex}/${MAX_ACCOUNTS_PER_IP} trên IP ${meta.label}!`);
          fetchDevice(ip, '/cmd?action=stop', 1500);
        }
      }
    }
  }

  // BỎ HOÀN TOÀN CÁC TIẾN TRÌNH TỰ ĐỘNG SYNC NỀN LIÊN TỤC GÂY LAG MẠNG VÀ TẮC NGHẼN GCDWEBSERVER TRÊN IOS!
  // Mọi hoạt động di chuyển và tuần tra các máy tự chạy 100% độc lập dựa trên cấu hình lưu cục bộ.
  // Đồng bộ lộ trình chỉ thực hiện khi người dùng bấm nút thủ công qua API /api/cluster/sync_party_route!

  // Đồng bộ danh sách nhân vật "phe ta" xuống từng máy (chỉ gửi khi danh sách thay đổi)
  syncFriendlyRosterToDevices();

  // Tự động đồng bộ nhân vật nhận đồ Q150 + triệu hồi về Noria khi có farmer xong Q150 mang đồ quý
  await syncQ150TargetAndAutoSummons();

  // Nếu có máy trong cụm bị offline -> quét mạng tìm IP mới với cơ chế giãn nhịp (backoff)
  maybeAutoRecoveryScan(offlineClusterIps);
}

async function syncQ150TargetAndAutoSummons() {
  const now = Date.now();
  let target = clusterConfig.q150TradeTarget;
  if (!target || !target.name) {
    // Tự nhận diện nếu đang có 1 máy đặt daily_trade_is_receiver = true (và đã xong Q150)
    let detected = null;
    for (const [ip, dev] of knownDevices) {
      if (!dev || !dev.online || !dev.data) continue;
      const qt = dev.data.quest_trade || {};
      if (qt.daily_trade_is_receiver && (dev.data.level || 0) >= 150 && qt.q150_evolved && dev.data.character_name && dev.data.character_name !== 'Đang cập nhật...') {
        if (!detected || (dev.data.level || 0) > (detected.data.level || 0)) detected = dev;
      }
    }
    if (detected) {
      const mS = String(detected.data.server || 'Realm 1').match(/(\d+)/);
      const srv = mS ? parseInt(mS[1], 10) : 1;
      clusterConfig.q150TradeTarget = { name: detected.data.character_name, ip: detected.ip, server: srv };
      saveClusterConfig();
      target = clusterConfig.q150TradeTarget;
    }
  }

  // 1) Cập nhật server hiện tại của nhân vật đích & đồng bộ partner xuống các máy farmer còn thiếu/lệch
  if (target && target.name) {
    let recDev = null;
    for (const [ip, dev] of knownDevices) {
      if (!dev || !dev.online || !dev.data) continue;
      if ((target.ip && ip === target.ip) ||
          (dev.data.character_name && dev.data.character_name.toLowerCase() === target.name.toLowerCase())) {
        recDev = dev;
        break;
      }
    }
    if (recDev && recDev.data) {
      const mS = String(recDev.data.server || 'Realm 1').match(/(\d+)/);
      const liveSrv = mS ? parseInt(mS[1], 10) : (target.server || 1);
      const liveName = recDev.data.character_name || target.name;
      if (liveName !== 'Đang cập nhật...' && (target.server !== liveSrv || target.ip !== recDev.ip || target.name !== liveName)) {
        target.name = liveName;
        target.ip = recDev.ip;
        target.server = liveSrv;
        saveClusterConfig();
      }
    }

    for (const [ip, dev] of knownDevices) {
      if (!dev || !dev.online || !dev.data) continue;
      if (target.ip && ip === target.ip) continue;
      const charName = dev.data.character_name || '';
      if (!charName || charName === 'Đang cập nhật...' || charName.toLowerCase() === target.name.toLowerCase()) continue;
      const qt = dev.data.quest_trade || {};
      const needSync = (qt.trade_partner_name !== target.name) ||
                       (Number(qt.trade_partner_server) !== Number(target.server)) ||
                       !qt.auto_trade_after_q150;
      if (needSync) {
        const lastS = lastQ150TargetSyncAt.get(ip) || 0;
        if (now - lastS >= 30000) {
          lastQ150TargetSyncAt.set(ip, now);
          const qs = new URLSearchParams({
            action: 'sync_config',
            auto_quest_150: '1',
            auto_trade_after_q150: '1',
            trade_partner_name: target.name,
            trade_partner_server: String(target.server || 1)
          }).toString();
          fetchDevice(ip, `/cmd?${qs}`, 2000).catch(() => {});
        }
      }
    }
  }

  // 2) Điều phối phiên gom Đồ Quý + Ngọc 1 chuyến duy nhất (tránh tuyệt đối tình trạng Nhân vật nhận warp đi warp lại nhiều lần!):
  //    - Gom toàn bộ máy đang có post_trade_pending = true (hoặc vừa nhận lệnh đổi server trong 22s đầu của phiên activeValuableTransferSession)
  //    - Đồng bộ liên tục active_senders cho Nhân vật nhận để đứng nguyên tại Noria nhận hết 100%, sau đó tự cất Ngọc + Đồ vào Thùng đồ rồi mới về bãi!
  const pendingSendersByReceiver = new Map(); // lowerReceiverName -> { wantedName, senderNames: Set<string>, senderIps: Set<string> }
  for (const [ip, dev] of knownDevices) {
    if (!dev || !dev.online || !dev.data) continue;
    const qt = dev.data.quest_trade || {};
    if (!qt.post_trade_pending) continue;
    const senderName = dev.data.character_name || ip;
    const wantedName = (qt.trade_partner_name || (target && target.name) || '').trim();
    if (!wantedName) continue;
    const rKey = wantedName.toLowerCase();
    if (!pendingSendersByReceiver.has(rKey)) {
      pendingSendersByReceiver.set(rKey, { wantedName, senderNames: new Set(), senderIps: new Set() });
    }
    const grp = pendingSendersByReceiver.get(rKey);
    grp.senderNames.add(senderName);
    grp.senderIps.add(ip);
  }

  // Nếu vừa bấm lệnh Chuyển Đồ Quý + Ngọc trong vòng 22s (các máy gửi đang thoát ra đổi sang Server nhận nên tạm thời offline 3-8s), vẫn tính vào phiên!
  if (activeValuableTransferSession && (now - activeValuableTransferSession.startedAt < 360000)) {
    const sess = activeValuableTransferSession;
    const rKey = sess.receiverName.toLowerCase();
    if (!pendingSendersByReceiver.has(rKey)) {
      pendingSendersByReceiver.set(rKey, { wantedName: sess.receiverName, senderNames: new Set(), senderIps: new Set() });
    }
    const grp = pendingSendersByReceiver.get(rKey);
    for (const sIp of sess.senderIps) {
      const sDev = knownDevices.get(sIp);
      const sQt = (sDev && sDev.data && sDev.data.quest_trade) || {};
      const inSwitchGrace = (now - sess.startedAt < 22000);
      if ((sDev && sDev.online && sQt.post_trade_pending) || inSwitchGrace) {
        grp.senderIps.add(sIp);
        if (sDev && sDev.data && sDev.data.character_name) grp.senderNames.add(sDev.data.character_name);
      } else {
        // Máy gửi này đã chuyển xong 100% và thoát khỏi post_trade_pending
        sess.senderIps.delete(sIp);
      }
    }
  } else if (activeValuableTransferSession) {
    activeValuableTransferSession = null;
  }

  for (const [rKey, grp] of pendingSendersByReceiver.entries()) {
    const activeCount = grp.senderIps.size;
    let recDev = null;
    for (const [, cand] of knownDevices) {
      if (!cand || !cand.online || !cand.data) continue;
      if (cand.data.character_name && cand.data.character_name.toLowerCase() === rKey) {
        recDev = cand;
        break;
      }
    }
    if (!recDev || !recDev.data) continue;
    const recQt = recDev.data.quest_trade || {};
    if ((recDev.data.level || 0) < 150 || !recQt.q150_evolved) continue;

    const mS = String(recDev.data.server || 'Realm 1').match(/(\d+)/);
    const liveRecSrv = mS ? parseInt(mS[1], 10) : 1;
    for (const sIp of grp.senderIps) {
      if (sIp === recDev.ip) continue;
      const sDev = knownDevices.get(sIp);
      const sQt = (sDev && sDev.data && sDev.data.quest_trade) || {};
      if (sDev && sDev.online && Number(sQt.trade_partner_server) !== liveRecSrv) {
        const fixQs = new URLSearchParams({
          action: 'sync_config',
          trade_partner_name: grp.wantedName,
          trade_partner_server: String(liveRecSrv)
        }).toString();
        fetchDevice(sIp, `/cmd?${fixQs}`, 2000).catch(() => {});
      }
    }

    const recAct = (recDev.data.activity && recDev.data.activity.state) || '';
    const recInTradeState = (recAct === 'Đang gom đồ, Ngọc & Zen');

    if (activeCount > 0) {
      if (!recInTradeState) {
        const lastSum = lastAutoSummonReceiverAt.get(recDev.ip) || 0;
        if (now - lastSum >= 20000) {
          lastAutoSummonReceiverAt.set(recDev.ip, now);
          const recQs = new URLSearchParams({
            action: 'standby_receive_trade',
            sender: Array.from(grp.senderNames).join(','),
            valuables_only: '1',
            expected_senders: String(activeCount),
            active_senders: String(activeCount)
          }).toString();
          console.log(`[ValuablesOneShot] 🏦 Triệu hồi 1 chuyến [${grp.wantedName}] (${recDev.ip}) trực Noria nhận hết từ ${activeCount} máy!`);
          fetchDevice(recDev.ip, `/cmd?${recQs}`, 2500).catch(() => {});
        }
      } else {
        const lastKeep = (activeValuableTransferSession && activeValuableTransferSession.lastSyncAt) || 0;
        if (!activeValuableTransferSession || (now - lastKeep >= 5000)) {
          if (activeValuableTransferSession) activeValuableTransferSession.lastSyncAt = now;
          const keepQs = new URLSearchParams({
            action: 'keep_receive_standby',
            active_senders: String(activeCount),
            sender: Array.from(grp.senderNames).join(',')
          }).toString();
          fetchDevice(recDev.ip, `/cmd?${keepQs}`, 2000).catch(() => {});
        }
      }
    } else if (activeValuableTransferSession && activeValuableTransferSession.receiverName.toLowerCase() === rKey) {
      // Toàn bộ máy gửi đã chuyển sạch 100% -> Báo active_senders=0 để Nhân vật nhận tự cất Ngọc + Đồ vào Thùng đồ Noria rồi về bãi!
      const doneQs = new URLSearchParams({
        action: 'keep_receive_standby',
        active_senders: '0'
      }).toString();
      console.log(`[ValuablesOneShot] ✅ Tất cả máy gửi đã chuyển sạch cho [${grp.wantedName}] -> Báo Bank tự cất Ngọc + Đồ vào Thùng đồ!`);
      fetchDevice(recDev.ip, `/cmd?${doneQs}`, 2500).catch(() => {});
      activeValuableTransferSession = null;
    }
  }
}

// Subnet scanner with intelligent IP migration and auto-replacement
// Bọc try/finally: nếu 1 lần quét lỗi giữa chừng, cờ isScanning không bị kẹt = true vĩnh viễn (mất luôn auto-recovery)
async function scanSubnet(subnet = clusterConfig.subnet, start = 2, end = 254, isAutoRecovery = false) {
  if (isScanning) return;
  isScanning = true;
  lastAutoScanTime = Date.now();
  try {
    await scanSubnetInner(subnet, start, end, isAutoRecovery);
  } catch (e) {
    console.error('[Scanner] Lỗi khi quét mạng:', e && e.message ? e.message : e);
  } finally {
    isScanning = false;
    lastAutoScanTime = Date.now();
  }
}

async function scanSubnetInner(subnet, start, end, isAutoRecovery) {
  console.log(`[Scanner] ${isAutoRecovery ? '🔄 Auto-Recovery' : '🔍 Manual'} scanning ${subnet}.${start}-${end} on port 8888...`);

  const batchSize = 40;
  const ips = [];
  for (let i = start; i <= end; i++) {
    ips.push(`${subnet}.${i}`);
  }

  for (let b = 0; b < ips.length; b += batchSize) {
    const slice = ips.slice(b, b + batchSize);
    await Promise.all(slice.map(async (ip) => {
      const res = await fetchDevice(ip, '/status', 700);
      if (res.ok && res.data) {
        const charName = res.data.character_name || '';
        const newDeviceId = res.data.device_id || '';
        const ign = clusterConfig.ignoredDevices && clusterConfig.ignoredDevices[ip];
        if (ign) {
          const sameIdentity = (!newDeviceId || !ign.deviceId || newDeviceId === ign.deviceId) &&
                               (!charName || charName === 'Đang cập nhật...' || !ign.charName || charName === ign.charName);
          if (sameIdentity) {
            return;
          }
          // Thiết bị đã đổi nhân vật / device_id mới (ví dụ sau wipe + change device) -> cho phép nhận diện lại
          delete clusterConfig.ignoredDevices[ip];
          saveClusterConfig();
        }
        console.log(`[Scanner] Discovered ROL Auto Bot at ${ip} (${charName})`);
        
        knownDevices.set(ip, {
          ip,
          online: true,
          lastSeen: Date.now(),
          data: res.data
        });
        if (charName && charName !== 'Đang cập nhật...') {
          lastKnownCharacters.set(ip, charName);
        }

        // 1. KIỂM TRA ĐỔI IP / KHỬ TRÙNG LẶP (IP MIGRATION / REPLACEMENT / DE-DUPLICATION):
        let replaced = false;
        const newLanIp = res.data.lan_ip || ip;

        for (const c of clusterConfig.clusters) {
          if (c.devices.includes(ip)) {
            replaced = true;
            break;
          }
          for (let i = 0; i < c.devices.length; i++) {
            const oldIp = c.devices[i];
            if (oldIp === ip) continue;
            const oldDev = knownDevices.get(oldIp);
            const oldChar = lastKnownCharacters.get(oldIp) || (oldDev && oldDev.data ? oldDev.data.character_name : null);
            const oldDeviceId = oldDev && oldDev.data ? oldDev.data.device_id : null;
            const oldLanIp = oldDev && oldDev.data ? oldDev.data.lan_ip : null;

            // Kiểm tra trùng lặp thiết bị:
            // - Trùng device_id
            // - Hoặc oldIp là loopback USB (127.0.0.1) và có cùng lan_ip hoặc cùng nhân vật
            // - Hoặc oldIp offline và trùng nhân vật
            const isSameDevice = (newDeviceId && oldDeviceId && newDeviceId === oldDeviceId) ||
                                 (oldIp.startsWith('127.0.0.1') && (oldLanIp === ip || (charName && oldChar === charName))) ||
                                 ((!oldDev || !oldDev.online) && charName && oldChar === charName && charName !== 'Đang cập nhật...');

            if (isSameDevice) {
              console.log(`[AutoRecovery] 🚀 PHÁT HIỆN THIẾT BỊ [${charName}] ĐÃ ĐỔI IP / TRÙNG LẶP: ${oldIp} -> ${ip}! TỰ ĐỘNG THAY THẾ!`);
              c.devices[i] = ip;
              if (clusterConfig.deviceProxies && clusterConfig.deviceProxies[oldIp]) {
                if (!clusterConfig.deviceProxies[ip]) {
                  clusterConfig.deviceProxies[ip] = clusterConfig.deviceProxies[oldIp];
                }
                delete clusterConfig.deviceProxies[oldIp];
              }
              knownDevices.delete(oldIp);
              lastKnownCharacters.delete(oldIp);
              if (charName) lastKnownCharacters.set(ip, charName);
              saveClusterConfig();
              replaced = true;
              break;
            }
          }
          if (replaced) break;
        }

        // 2. NẾU LÀ MÁY MỚI HOÀN TOÀN CHƯA THUỘC CỤM NÀO
        if (!replaced) {
          let assigned = false;
          for (const c of clusterConfig.clusters) {
            if (c.devices.includes(ip)) {
              assigned = true;
              break;
            }
          }
          if (!assigned) {
            const devP = knownDevices.get(ip)?.data?.proxy;
            const wantsProxy = !!(devP && devP.enabled && devP.host);
            const targetC = clusterConfig.clusters.find(c => wantsProxy ? !!c.isPerDeviceProxyCluster : (!!c.isDirect && c.devices.length < MAX_ACCOUNTS_PER_IP));
            if (targetC) {
              targetC.devices.push(ip);
              assigned = true;
              console.log(`[Scanner] ➕ Tự động thêm máy mới ${ip} (${charName}) vào ${targetC.name}`);
            } else {
              const directId = wantsProxy ? 'cluster_socks' : `cluster_${clusterConfig.clusters.length + 1}`;
              clusterConfig.clusters.push({
                id: directId,
                name: wantsProxy ? 'Máy Dùng SOCKS5 Riêng (1 Máy / 1 SOCKS)' : 'Cụm IP Gốc (Không Proxy)',
                isDirect: !wantsProxy,
                isPerDeviceProxyCluster: wantsProxy,
                devices: [ip],
                proxy: { enabled: wantsProxy, host: '', port: 1080, user: '', pass: '' },
                mule: ''
              });
              console.log(`[Scanner] ➕ Tạo nhóm ${directId} cho máy mới ${ip}`);
            }
            saveClusterConfig();
          }
        }
      }
    }));
  }
  deduplicateClusterDevices();
  console.log(`[Scanner] Scan complete. Total active devices: ${knownDevices.size}`);
}

// Initial scan on startup & periodic poll (5.0s để giảm tải tối đa cho GCDWebServer trên iOS)
pollActiveDevices();
setInterval(pollActiveDevices, 5000);

// (Đã bỏ timer quét LAN 60s riêng: việc quét tìm máy offline giờ do maybeAutoRecoveryScan() điều phối có backoff)

// ==============================================================================
// FRIENDLY ROSTER SYNC: Gửi danh sách TẤT CẢ nhân vật trong farm xuống từng máy
// để bot không coi đồng đội cùng farm là "người lạ tranh bãi" và liên tục bỏ chạy đổi bãi.
// Chỉ gửi khi danh sách thay đổi (hoặc máy vừa khởi động lại / chưa báo đúng chữ ký).
// ==============================================================================
const lastRosterPushSig = new Map(); // ip -> sig đã gửi thành công
const lastRosterPushAt = new Map();  // ip -> timestamp lần thử gần nhất
const ROSTER_RETRY_MS = 60 * 1000;

function collectFriendlyRoster() {
  const names = new Set();
  const addName = (n) => {
    if (!n || typeof n !== 'string') return;
    const t = n.trim();
    if (!t || t === 'Đang cập nhật...' || t.length > 32 || /[,|]/.test(t)) return;
    names.add(t);
  };
  for (const [, dev] of knownDevices.entries()) {
    if (dev && dev.data) addName(dev.data.character_name);
  }
  for (const [, n] of lastKnownCharacters.entries()) addName(n);
  // Nhân vật trong báo cáo ngày (bao gồm máy đang tạm offline / đổi IP)
  const today = dailyReportsStore[getTodayDateStr()] || {};
  for (const bucket of Object.values(today)) {
    for (const n of Object.keys((bucket && bucket.characters) || {})) addName(n);
  }
  return Array.from(names).sort((a, b) => a.localeCompare(b));
}

function syncFriendlyRosterToDevices() {
  const roster = collectFriendlyRoster();
  if (roster.length === 0) return;
  // Bộ đệm request của tweak chỉ 2048 byte -> giữ query an toàn dưới ~1500 byte
  while (roster.length > 1 && encodeURIComponent(roster.join(',')).length > 1500) roster.pop();
  const csv = roster.join(',');
  const now = Date.now();
  for (const [ip, dev] of knownDevices.entries()) {
    if (!dev || !dev.online || !dev.data) continue;
    // Máy đã báo đúng chữ ký roster hiện tại -> không cần gửi
    const reportedSig = dev.data.friendly_roster_sig;
    if (reportedSig !== undefined && reportedSig === friendlyRosterSig(csv)) {
      lastRosterPushSig.set(ip, csv);
      continue;
    }
    if (reportedSig === undefined && lastRosterPushSig.get(ip) === csv) continue; // Bản tweak cũ chưa hỗ trợ báo sig
    if (now - (lastRosterPushAt.get(ip) || 0) < ROSTER_RETRY_MS) continue;
    lastRosterPushAt.set(ip, now);
    fetchDevice(ip, `/cmd?action=set_friendly_roster&names=${encodeURIComponent(csv)}`, 1500).then((r) => {
      if (r.ok && r.data && r.data.success) {
        lastRosterPushSig.set(ip, csv);
      } else if (r.ok && r.data && r.data.success === false) {
        // Tweak cũ không có lệnh này: đánh dấu đã gửi để không spam lại mỗi phút
        lastRosterPushSig.set(ip, csv);
      }
    });
  }
}

// Chữ ký FNV-1a 32-bit của roster (khớp với hàm rolRosterSig trong Tweak.xm)
function friendlyRosterSig(csv) {
  const lower = csv.toLowerCase();
  const bytes = Buffer.from(lower, 'utf8');
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ('00000000' + h.toString(16)).slice(-8);
}

// API Endpoints
app.get('/api/cluster/summary', (req, res) => {
  let totalGold = 0;
  let totalVaultGold = 0;
  let totalBless = 0;
  let totalSoul = 0;
  let totalChaos = 0;
  let totalLife = 0;
  let totalCreation = 0;
  let totalHarmony = 0;
  let totalGuardian = 0;
  let totalFeather = 0;
  let totalCrest = 0;
  let totalExc = 0;
  let totalAncient = 0;
  let totalEmptySlots = 0;
  let totalSlots = 0;
  let onlineCount = 0;
  let totalCount = 0;

  // Thống kê riêng tài nguyên của các tài khoản / thiết bị đã bị Block để loại trừ khỏi tổng sạch
  const blockedStats = {
    blockedCount: 0,
    totalGold: 0,
    totalVaultGold: 0,
    totalZenCombined: 0,
    jewels: { bless: 0, soul: 0, chaos: 0, life: 0, creation: 0, harmony: 0, guardian: 0, feather: 0, crest: 0 },
    items: { excellent: 0, ancient: 0 },
    accounts: []
  };

  const devicesList = [];
  knownDevices.forEach((dev) => {
    const d = dev.data || {};
    const inv = d.inventory || {};
    const charName = d.character_name || lastKnownCharacters.get(dev.ip) || '';
    const blockRec = getBlockedRecord(dev.ip, charName);

    if (blockRec) {
      blockedStats.blockedCount++;
      const g = (d.gold || 0);
      const vg = (d.vault_gold || 0);
      blockedStats.totalGold += g;
      blockedStats.totalVaultGold += vg;
      blockedStats.totalZenCombined += (g + vg);
      blockedStats.jewels.bless += (inv.bless || 0);
      blockedStats.jewels.soul += (inv.soul || 0);
      blockedStats.jewels.chaos += (inv.chaos || 0);
      blockedStats.jewels.life += (inv.life || 0);
      blockedStats.jewels.creation += (inv.creation || 0);
      blockedStats.jewels.harmony += (inv.harmony || 0);
      blockedStats.jewels.guardian += (inv.guardian || 0);
      blockedStats.jewels.feather += (inv.feather || 0);
      blockedStats.jewels.crest += (inv.crest || 0);
      blockedStats.items.excellent += (inv.excellent_items || 0);
      blockedStats.items.ancient += (inv.ancient_items || 0);
      blockedStats.accounts.push({
        ip: dev.ip,
        charName: charName || dev.ip,
        level: d.level || 0,
        online: !!dev.online,
        reason: blockRec.reason || 'Blocked',
        blockedAt: blockRec.blockedAt || 0,
        gold: g,
        vaultGold: vg,
        totalZen: g + vg,
        jewelsTotal: (inv.bless || 0) + (inv.soul || 0) + (inv.chaos || 0) + (inv.life || 0) + (inv.creation || 0) + (inv.harmony || 0) + (inv.guardian || 0) + (inv.feather || 0) + (inv.crest || 0),
        jewels: {
          bless: inv.bless || 0, soul: inv.soul || 0, chaos: inv.chaos || 0, life: inv.life || 0,
          creation: inv.creation || 0, harmony: inv.harmony || 0, guardian: inv.guardian || 0,
          feather: inv.feather || 0, crest: inv.crest || 0
        },
        excellent: inv.excellent_items || 0,
        ancient: inv.ancient_items || 0
      });
      devicesList.push(dev);
      return;
    }

    totalCount++;
    if (dev.online) onlineCount++;
    totalGold += (d.gold || 0);
    totalVaultGold += (d.vault_gold || 0);
    totalBless += (inv.bless || 0);
    totalSoul += (inv.soul || 0);
    totalChaos += (inv.chaos || 0);
    totalLife += (inv.life || 0);
    totalCreation += (inv.creation || 0);
    totalHarmony += (inv.harmony || 0);
    totalGuardian += (inv.guardian || 0);
    totalFeather += (inv.feather || 0);
    totalCrest += (inv.crest || 0);
    totalExc += (inv.excellent_items || 0);
    totalAncient += (inv.ancient_items || 0);
    totalEmptySlots += (inv.empty_slots || 0);
    totalSlots += (inv.total_slots || 0);

    devicesList.push(dev);
  });

  deduplicateClusterDevices();
  reconcileClustersByIp();
  const ipLimitReport = computeIpLimitReport();

  res.json({
    totals: {
      onlineCount,
      totalCount,
      blockedCount: blockedStats.blockedCount,
      totalGold,
      totalVaultGold,
      totalZenCombined: totalGold + totalVaultGold,
      jewels: {
        bless: totalBless,
        soul: totalSoul,
        chaos: totalChaos,
        life: totalLife,
        creation: totalCreation,
        harmony: totalHarmony,
        guardian: totalGuardian,
        feather: totalFeather,
        crest: totalCrest
      },
      items: {
        excellent: totalExc,
        ancient: totalAncient
      },
      slots: {
        empty: totalEmptySlots,
        total: totalSlots
      }
    },
    blockedStats,
    maxAccountsPerIp: MAX_ACCOUNTS_PER_IP,
    ipGroups: ipLimitReport.ipGroups,
    ipAlerts: ipLimitReport.ipAlerts,
    ipBeacon: getActiveIpBeaconSnapshot(ipLimitReport.ipGroups),
    clusters: clusterConfig.clusters.map(c => {
      const uniqueIps = Array.from(new Set(c.devices));
      const seenDevIds = new Set();
      const seenCharNames = new Set();
      const cDevs = [];

      for (const ip of uniqueIps) {
        const d = knownDevices.get(ip) || { ip, online: false, data: null };
        const devId = d.data ? d.data.device_id : null;
        const charName = (d.data && d.data.character_name) || lastKnownCharacters.get(ip) || null;

        // Bỏ qua hiển thị trùng lặp nếu trùng device_id hoặc trùng tên nhân vật
        if (devId && seenDevIds.has(devId)) continue;
        if (charName && charName !== 'Đang cập nhật...' && seenCharNames.has(charName)) continue;

        if (devId) seenDevIds.add(devId);
        if (charName && charName !== 'Đang cập nhật...') seenCharNames.add(charName);

        const savedProxy = (clusterConfig.deviceProxies && clusterConfig.deviceProxies[ip]) || null;
        const ipMeta = ipLimitReport.deviceIpMeta.get(ip) || {};
        const blk = getBlockedRecord(ip, charName);
        cDevs.push({
          ...d,
          lastCharName: charName || '',
          isBlocked: !!blk,
          blockedReason: blk ? (blk.reason || 'Bị block') : '',
          blockedAt: blk ? (blk.blockedAt || 0) : 0,
          clusterId: c.id,
          clusterName: c.name,
          savedProxy: savedProxy,
          ipGroupKey: ipMeta.ipGroupKey || c.ipGroupKey || '',
          ipGroupIndex: ipMeta.groupIndex || 0,
          ipGroupCode: ipMeta.groupCode || '',
          ipGroupColor: ipMeta.colorHex || '#64748b',
          ipGroupColorName: ipMeta.colorName || '',
          ipGroupLabel: ipMeta.label || '',
          ipExitIp: ipMeta.exitIp || '',
          ipHostPort: ipMeta.hostPort || '',
          ipCountInGroup: ipMeta.countInGroup || 0,
          ipSlotIndex: ipMeta.ipSlotIndex || 0,
          overLimitBlocked: !!ipMeta.overLimitBlocked,
          overLimitReason: ipMeta.overLimitReason || ''
        });
      }
      let cGold = 0;
      let cBless = 0, cSoul = 0, cChaos = 0, cLife = 0;
      let cBlockedCount = 0;
      cDevs.forEach(d => {
        if (d.isBlocked) {
          cBlockedCount++;
          return;
        }
        if (d.data) {
          cGold += (d.data.gold || 0) + (d.data.vault_gold || 0);
          if (d.data.inventory) {
            cBless += (d.data.inventory.bless || 0);
            cSoul += (d.data.inventory.soul || 0);
            cChaos += (d.data.inventory.chaos || 0);
            cLife += (d.data.inventory.life || 0);
          }
        }
      });
      const isPerDevProxy = !!c.isPerDeviceProxyCluster;
      const grp = isPerDevProxy ? null : ipLimitReport.ipGroups.find(g => g.ipGroupKey === c.ipGroupKey);
      const devCount = grp ? grp.count : cDevs.length;
      return {
        ...c,
        isPerDeviceProxyCluster: isPerDevProxy,
        ipGroupColor: isPerDevProxy ? '#38bdf8' : (grp ? grp.colorHex : '#38bdf8'),
        ipGroupColorName: isPerDevProxy ? 'SOCKS5 Riêng' : (grp ? grp.colorName : ''),
        ipGroupCode: isPerDevProxy ? '1 MÁY / 1 SOCKS' : (grp ? grp.groupCode : ''),
        ipGroupLabel: isPerDevProxy ? 'Mỗi máy 1 SOCKS5 riêng' : (grp ? grp.label : ''),
        ipExitIp: isPerDevProxy ? '' : (grp ? grp.exitIp : ''),
        ipCapacity: isPerDevProxy
          ? { count: cDevs.length, max: Math.max(cDevs.length, 1), isFull: false, isOverLimit: false }
          : {
              count: devCount,
              max: MAX_ACCOUNTS_PER_IP,
              isFull: devCount === MAX_ACCOUNTS_PER_IP,
              isOverLimit: devCount > MAX_ACCOUNTS_PER_IP
            },
        blockedCount: cBlockedCount,
        aggregate: { gold: cGold, bless: cBless, soul: cSoul, chaos: cChaos, life: cLife },
        deviceDetails: cDevs
      };
    }),
    allClusters: clusterConfig.clusters.map(c => ({ id: c.id, name: c.name, count: c.devices.length, ipGroupKey: c.ipGroupKey || '' })),
    deviceProxies: clusterConfig.deviceProxies || {},
    farmerFlags: clusterConfig.farmerFlags || {},
    q150TradeTarget: clusterConfig.q150TradeTarget || { name: '', ip: '', server: 14 }
  });
});

app.post('/api/cluster/regroup_by_ip', (req, res) => {
  reconcileClustersByIp(true);
  const report = computeIpLimitReport();
  res.json({
    success: true,
    message: `Đã đồng bộ ${clusterConfig.clusters.length} nhóm (giữ nguyên Nhóm IP Gốc và gom các máy dùng SOCKS5 riêng)!`,
    clusterCount: clusterConfig.clusters.length,
    ipAlerts: report.ipAlerts
  });
});

// Phát tín hiệu Báo Màu & Địa Chỉ IP đồng loạt tới toàn bộ máy cùng cụm IP (hoặc tất cả nhóm IP / tắt)
app.post('/api/cluster/ip_beacon', async (req, res) => {
  const body = req.body || {};
  const rawMode = String(body.mode || (body.ipGroupKey ? 'group' : 'off')).toLowerCase();
  const mode = (rawMode === 'all' || rawMode === 'group' || rawMode === 'off') ? rawMode : 'off';
  const targetGroupKey = String(body.ipGroupKey || '').trim();
  const durationSec = Math.max(10, Math.min(900, parseInt(body.duration, 10) || 120));

  const report = computeIpLimitReport();
  if (mode === 'group' && !targetGroupKey) {
    return res.status(400).json({ success: false, error: 'Thiếu ipGroupKey để báo nhóm IP!' });
  }
  const targetGroup = mode === 'group'
    ? report.ipGroups.find(g => g.ipGroupKey === targetGroupKey)
    : null;
  if (mode === 'group' && !targetGroup) {
    return res.status(404).json({ success: false, error: `Không tìm thấy cụm IP (${targetGroupKey})!` });
  }

  const now = Date.now();
  if (mode === 'off') {
    activeIpBeaconState = { mode: 'off', ipGroupKey: '', startedAt: 0, expiresAt: 0, durationSec };
  } else {
    activeIpBeaconState = {
      mode,
      ipGroupKey: mode === 'group' ? targetGroupKey : '',
      startedAt: now,
      expiresAt: now + durationSec * 1000,
      durationSec
    };
  }

  const encodeQs = (obj) => Object.entries(obj)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v ?? ''))}`)
    .join('&');

  const uniqueIps = getUniqueTrackedDevices();
  let litCount = 0;
  let hiddenCount = 0;
  let offlineCount = 0;
  const results = [];

  await Promise.all(uniqueIps.map(async (ip) => {
    const kd = knownDevices.get(ip);
    const meta = report.deviceIpMeta.get(ip);
    const shouldShow = (mode === 'all') || (mode === 'group' && meta && meta.ipGroupKey === targetGroupKey);
    if (!kd || !kd.online) {
      if (shouldShow) offlineCount++;
      results.push({ ip, online: false, action: shouldShow ? 'skipped_offline' : 'idle' });
      return;
    }

    if (shouldShow && meta) {
      const qs = encodeQs({
        action: 'ip_beacon',
        mode: 'show',
        color: meta.colorHex || '#10b981',
        group_name: meta.groupCode || 'NHÓM IP',
        color_name: meta.colorName || '',
        exit_ip: meta.exitIp || '',
        proxy_label: meta.isDirect ? 'IP Gốc (Không Proxy)' : (meta.hostPort || meta.label || ''),
        slot: `${meta.ipSlotIndex || 1}/${meta.countInGroup || 1}`,
        lan_ip: ip,
        duration: String(durationSec)
      });
      const resp = await fetchDevice(ip, `/cmd?${qs}`, 3000);
      litCount++;
      results.push({
        ip,
        online: true,
        action: 'show',
        groupCode: meta.groupCode,
        colorHex: meta.colorHex,
        ok: !!(resp && resp.status === 'ok')
      });
    } else {
      const qs = encodeQs({ action: 'ip_beacon', mode: 'hide' });
      const resp = await fetchDevice(ip, `/cmd?${qs}`, 2500);
      hiddenCount++;
      results.push({
        ip,
        online: true,
        action: 'hide',
        ok: !!(resp && resp.status === 'ok')
      });
    }
  }));

  let message = '';
  if (mode === 'off') {
    message = `✖ Đã tắt hiển thị Báo Nhóm IP trên toàn bộ ${hiddenCount} máy online.`;
  } else if (mode === 'all') {
    message = `🌈 Đã đồng loạt bật Báo Màu + Địa Chỉ IP trên ${litCount} máy thuộc ${report.ipGroups.length} nhóm IP (${durationSec}s)!`;
  } else if (targetGroup) {
    message = `🔦 Đã báo màu [${targetGroup.colorName}] + IP [${targetGroup.exitIp || targetGroup.label}] đồng loạt trên ${litCount}/${targetGroup.count} máy thuộc ${targetGroup.groupCode} (đã ẩn báo trên ${hiddenCount} máy khác nhóm)!`;
  }

  console.log(`[IPBeacon] ${message}`);
  res.json({
    success: true,
    message,
    litCount,
    hiddenCount,
    offlineCount,
    ipBeacon: getActiveIpBeaconSnapshot(report.ipGroups),
    targetGroup,
    results
  });
});

app.post('/api/scan', async (req, res) => {
  const subnet = req.body.subnet || clusterConfig.subnet;
  scanSubnet(subnet);
  res.json({ success: true, message: `Bắt đầu quét mạng con ${subnet}.0/24...` });
});

// Single device or cluster command execution
app.post('/api/cmd', async (req, res) => {
  let { targets, ip, action, params = {} } = req.body;
  if (!targets && ip) targets = [ip];
  // Flatten extra root keys into params if not already present
  for (const [k, v] of Object.entries(req.body)) {
    if (k !== 'targets' && k !== 'ip' && k !== 'action' && k !== 'params' && params[k] === undefined) {
      params[k] = v;
    }
  }
  if (!targets || !targets.length) {
    return res.status(400).json({ error: 'targets or ip is required' });
  }

  let blockedResults = [];
  let allowedTargets = targets;
  if (action === 'start') {
    const ipReport = computeIpLimitReport();
    allowedTargets = [];
    for (const targetIp of targets) {
      if (ipReport.blockedIpSet.has(targetIp)) {
        const meta = ipReport.deviceIpMeta.get(targetIp);
        blockedResults.push({
          ip: targetIp,
          ok: false,
          blockedByIpLimit: true,
          error: (meta && meta.overLimitReason) || `Vượt giới hạn ${MAX_ACCOUNTS_PER_IP} acc/IP!`
        });
      } else {
        allowedTargets.push(targetIp);
      }
    }
    if (allowedTargets.length === 0) {
      return res.status(400).json({
        success: false,
        blockedByIpLimit: true,
        error: blockedResults[0].error,
        results: blockedResults
      });
    }
  }

  const queryParams = new URLSearchParams({ action, ...params }).toString();
  const executedResults = await Promise.all(allowedTargets.map(async (ip) => {
    const r = await fetchDevice(ip, `/cmd?${queryParams}`, 2500);
    return { ip, ...r };
  }));
  const results = [...executedResults, ...blockedResults];

  // Re-poll immediately to update state
  setTimeout(pollActiveDevices, 400);

  res.json({
    success: true,
    blockedWarning: blockedResults.length ? blockedResults.map(b => `${b.ip}: ${b.error}`).join(' | ') : undefined,
    results
  });
});

// Push configuration to devices / cluster
app.post('/api/sync_config', async (req, res) => {
  const { targets, config } = req.body;
  if (!targets || !targets.length) {
    return res.status(400).json({ error: 'targets is required' });
  }

  const queryParams = new URLSearchParams({ action: 'sync_config', ...config }).toString();
  const results = await Promise.all(targets.map(async (ip) => {
    const r = await fetchDevice(ip, `/cmd?${queryParams}`, 2500);
    return { ip, ...r };
  }));

  setTimeout(pollActiveDevices, 400);
  res.json({ success: true, results });
});

// Proxy setting per cluster
app.post('/api/cluster/proxy', async (req, res) => {
  const { clusterId, proxy } = req.body;
  const cluster = clusterConfig.clusters.find(c => c.id === clusterId);
  if (!cluster) {
    return res.status(404).json({ error: 'Cluster not found' });
  }
  if (cluster.isPerDeviceProxyCluster) {
    return res.status(400).json({
      success: false,
      error: 'Nhóm này đang dùng chế độ 1 Máy / 1 SOCKS riêng! Vui lòng bấm nút "Sửa" trên từng máy để cài SOCKS5 riêng cho máy đó.'
    });
  }

  const capCheck = validateIpCapacityForChange(cluster.devices || [], proxy);
  if (!capCheck.allowed) {
    return res.status(400).json({
      success: false,
      blockedByIpLimit: true,
      error: capCheck.error,
      message: capCheck.error
    });
  }

  cluster.proxy = proxy;
  if (!clusterConfig.deviceProxies) clusterConfig.deviceProxies = {};
  (cluster.devices || []).forEach(ip => {
    clusterConfig.deviceProxies[ip] = proxy;
    const dev = knownDevices.get(ip);
    if (dev && dev.data && dev.data.proxy) {
      dev.data.proxy = {
        ...dev.data.proxy,
        enabled: !!proxy.enabled,
        host: proxy.host || '',
        port: parseInt(proxy.port, 10) || 1080,
        proxy_ip: ''
      };
    }
  });
  saveClusterConfig();

  // Push proxy config to all devices in cluster
  const syncParams = buildProxySyncParams(proxy);
  const qs = new URLSearchParams(syncParams).toString();

  const results = await Promise.all(cluster.devices.map(ip => fetchDevice(ip, `/cmd?${qs}`, 2500)));
  reconcileClustersByIp(true);

  res.json({ success: true, message: `Đã đồng bộ cấu hình Proxy tới ${cluster.devices.length} máy trong cụm!`, results });
});

// Cấu hình Proxy riêng cho từng máy
app.post('/api/device/proxy', async (req, res) => {
  const { ip, proxy } = req.body;
  if (!ip || !proxy) {
    return res.status(400).json({ success: false, error: 'Thiếu thông tin IP hoặc Proxy' });
  }

  const capCheck = validateIpCapacityForChange([ip], proxy);
  if (!capCheck.allowed) {
    return res.status(400).json({
      success: false,
      blockedByIpLimit: true,
      error: capCheck.error,
      message: capCheck.error
    });
  }

  if (!clusterConfig.deviceProxies) {
    clusterConfig.deviceProxies = {};
  }
  clusterConfig.deviceProxies[ip] = proxy;
  saveClusterConfig();

  // Đẩy cấu hình Proxy trực tiếp tới thiết bị iOS
  const normP = normalizeProxyObj(proxy);
  if (normP.enabled) {
    if (!normP.scope) normP.scope = 'system';
    if (normP.return_game === undefined) normP.return_game = true;
  }
  clusterConfig.deviceProxies[ip] = normP;
  saveClusterConfig();
  const syncParams = buildProxySyncParams(normP);
  const qs = new URLSearchParams(syncParams).toString();
  const result = await fetchDevice(ip, `/cmd?${qs}`, 2500);

  // Cập nhật lại cache knownDevices nếu có
  const dev = knownDevices.get(ip);
  if (dev && dev.data) {
    dev.data.proxy = {
      ...(dev.data.proxy || {}),
      enabled: !!proxy.enabled,
      host: proxy.host || '',
      port: parseInt(proxy.port) || 1080,
      proxy_ip: ''
    };
  }
  reconcileClustersByIp(true);

  res.json({ success: true, message: `Đã lưu Proxy (${capCheck.groupLabel} — ${capCheck.countAfter}/${MAX_ACCOUNTS_PER_IP} máy) cho ${ip}!`, result });
});

// Sinh Device ID ngẫu nhiên mới & xóa toàn bộ dữ liệu game cũ (giữ Proxy, chuyển SOCKS toàn máy khi login lại)
app.post('/api/device/randomize_device_id', async (req, res) => {
  const { ip, proxy_scope, return_game, restart } = req.body || {};
  if (!ip) return res.status(400).json({ success: false, error: 'Thiếu IP thiết bị' });

  console.log(`[DeviceAction] Requesting full clean wipe & randomize Device ID on ${ip}...`);
  const cmdParams = { action: 'randomize_device_id' };
  if (proxy_scope === 'system' || proxy_scope === 'game') cmdParams.proxy_scope = proxy_scope;
  if (return_game !== undefined) cmdParams.return_game = return_game ? '1' : '0';
  if (restart !== undefined) cmdParams.restart = restart ? '1' : '0';
  const result = await fetchDevice(ip, `/cmd?${new URLSearchParams(cmdParams).toString()}`, 4500);
  if (result.ok && result.data) {
    const dev = knownDevices.get(ip);
    if (dev && dev.data) {
      dev.data.device_id = result.data.device_id || '';
      dev.data.character_name = 'Đang cập nhật...';
      dev.data.character_class = 'Đang cập nhật...';
    }
    return res.json({
      success: true,
      message: result.data.message || 'Đã xóa sạch dữ liệu game & đổi thiết bị mới thành công!',
      device_id: result.data.device_id,
      data: result.data
    });
  } else {
    return res.status(500).json({ success: false, error: 'Không thể kết nối tới thiết bị để reset & đổi Device ID' });
  }
});

// Kiểm tra IP Thật và IP Proxy của máy
app.post('/api/device/check_ip', async (req, res) => {
  const { ip } = req.body;
  if (!ip) return res.status(400).json({ success: false, error: 'Thiếu IP thiết bị' });

  const result = await fetchDevice(ip, '/cmd?action=check_ip', 4500);
  if (result.ok && result.data) {
    const dev = knownDevices.get(ip);
    if (dev && dev.data) {
      if (!dev.data.proxy) dev.data.proxy = {};
      dev.data.proxy.real_ip = result.data.real_ip || '';
      dev.data.proxy.proxy_ip = result.data.proxy_ip || '';
      dev.data.proxy.lan_ip = result.data.lan_ip || '';
      dev.data.proxy.ip_match = result.data.ip_match;
      dev.data.device_id = result.data.device_id || dev.data.device_id;
    }
    return res.json({
      success: true,
      real_ip: result.data.real_ip,
      proxy_ip: result.data.proxy_ip,
      lan_ip: result.data.lan_ip,
      device_id: result.data.device_id,
      ip_match: result.data.ip_match
    });
  } else {
    return res.status(500).json({ success: false, error: 'Không thể kiểm tra IP trên thiết bị' });
  }
});

// Chuyển máy sang cụm khác (tự động kiểm tra giới hạn 5 máy/IP và đồng bộ SOCKS của cụm đích)
app.post('/api/cluster/move_device', async (req, res) => {
  const { ip, targetClusterId } = req.body;
  if (!ip || !targetClusterId) {
    return res.status(400).json({ success: false, error: 'Thiếu thông tin IP hoặc Cụm đích' });
  }

  if (targetClusterId === 'new') {
    return res.status(400).json({
      success: false,
      error: 'Các cụm đang được tự động gom theo SOCKS5 / IP. Để tách cụm riêng, hãy bấm nút "Sửa" Proxy trên máy và nhập SOCKS5 mới!'
    });
  }

  const targetCluster = clusterConfig.clusters.find(c => c.id === targetClusterId);
  if (!targetCluster) {
    return res.status(404).json({ success: false, error: 'Không tìm thấy Cụm đích' });
  }

  if (targetCluster.isPerDeviceProxyCluster) {
    return res.status(400).json({
      success: false,
      error: 'Mỗi máy SOCKS5 dùng 1 proxy riêng! Hãy bấm nút "Sửa" trên card của máy và nhập SOCKS5 riêng cho máy đó.'
    });
  }

  const candidateProxy = targetCluster.proxy || { enabled: false, host: '', port: 1080, user: '', pass: '' };
  const capCheck = validateIpCapacityForChange([ip], candidateProxy);
  if (!capCheck.allowed) {
    return res.status(400).json({
      success: false,
      blockedByIpLimit: true,
      error: capCheck.error,
      message: capCheck.error
    });
  }

  if (!clusterConfig.deviceProxies) clusterConfig.deviceProxies = {};
  clusterConfig.deviceProxies[ip] = normalizeProxyObj(candidateProxy);

  const syncParams = buildProxySyncParams(candidateProxy);
  await fetchDevice(ip, `/cmd?${new URLSearchParams(syncParams).toString()}`, 2500);
  const dev = knownDevices.get(ip);
  if (dev && dev.data) {
    dev.data.proxy = { ...(dev.data.proxy || {}), enabled: !!candidateProxy.enabled, host: candidateProxy.host || '', port: parseInt(candidateProxy.port, 10) || 1080, proxy_ip: '' };
  }
  reconcileClustersByIp(true);
  res.json({ success: true, message: `Đã chuyển máy ${ip} sang ${targetCluster.name} (${capCheck.countAfter}/${MAX_ACCOUNTS_PER_IP} máy)!`, clusterId: targetCluster.id });
});

// Bật/tắt chế độ Farmer cho 1 thiết bị (Farmer: auto chọn server free & nghỉ định kỳ; Non-Farmer: chỉ 1 server & không tự nghỉ)
app.post('/api/cluster/set_farm', async (req, res) => {
  const { ip, isFarmer } = req.body;
  if (!ip) {
    return res.status(400).json({ success: false, error: 'Thiếu IP thiết bị' });
  }
  const flag = !!isFarmer;
  if (!clusterConfig.farmerFlags) clusterConfig.farmerFlags = {};
  clusterConfig.farmerFlags[ip] = flag;
  saveClusterConfig();

  const dev = knownDevices.get(ip);
  if (dev && dev.data) {
    dev.data.is_farmer = flag;
  }

  const cmdRes = await fetchDevice(ip, `/cmd?action=set_farm&enabled=${flag ? '1' : '0'}`, 2500);
  reconcileClustersByIp(true);
  res.json({
    success: true,
    ip,
    isFarmer: flag,
    deviceAck: !!(cmdRes && cmdRes.ok),
    message: flag
      ? `🌾 Đã BẬT chế độ Farmer cho ${ip} (tự chọn server free & nghỉ định kỳ)`
      : `👑 Đã TẮT chế độ Farmer cho ${ip} (chỉ dùng 1 server cố định & không tự nghỉ)`
  });
});

// Đổi tên cụm
app.post('/api/cluster/rename', (req, res) => {
  const { clusterId, name } = req.body;
  const cluster = clusterConfig.clusters.find(c => c.id === clusterId);
  if (!cluster || !name) {
    return res.status(400).json({ success: false, error: 'Không tìm thấy cụm hoặc tên không hợp lệ' });
  }
  cluster.name = name.trim();
  cluster.customName = true;
  saveClusterConfig();
  res.json({ success: true, message: 'Đã đổi tên cụm thành công!' });
});

// Đánh dấu / bỏ đánh dấu tài khoản hoặc thiết bị bị Block (tài nguyên sẽ được thống kê chi tiết & loại trừ khỏi tổng sạch)
app.post('/api/device/toggle_block', (req, res) => {
  const { ip = '', charName = '', blocked = true, reason = 'Account bị Block' } = req.body || {};
  const cleanIp = String(ip).trim();
  const cleanChar = String(charName).trim();
  if (!cleanIp && !cleanChar) {
    return res.status(400).json({ success: false, error: 'Thiếu IP hoặc tên nhân vật!' });
  }

  if (!clusterConfig.blockedDevices) clusterConfig.blockedDevices = {};
  if (!clusterConfig.blockedChars) clusterConfig.blockedChars = {};

  if (blocked) {
    const rec = {
      blocked: true,
      ip: cleanIp,
      charName: cleanChar,
      reason: String(reason || 'Account bị Block').trim(),
      blockedAt: Date.now()
    };
    if (cleanIp) clusterConfig.blockedDevices[cleanIp] = rec;
    if (cleanChar && cleanChar !== 'Đang cập nhật...') {
      clusterConfig.blockedChars[cleanChar.toLowerCase()] = rec;
    }
  } else {
    if (cleanIp) delete clusterConfig.blockedDevices[cleanIp];
    if (cleanChar && cleanChar !== 'Đang cập nhật...') {
      delete clusterConfig.blockedChars[cleanChar.toLowerCase()];
    }
    // Dọn chéo nếu IP/char cũ vẫn dính ở map còn lại
    for (const [k, v] of Object.entries(clusterConfig.blockedChars)) {
      if (cleanIp && v && v.ip === cleanIp) delete clusterConfig.blockedChars[k];
    }
    for (const [k, v] of Object.entries(clusterConfig.blockedDevices)) {
      if (cleanChar && v && v.charName && v.charName.toLowerCase() === cleanChar.toLowerCase()) delete clusterConfig.blockedDevices[k];
    }
  }

  saveClusterConfig();
  res.json({
    success: true,
    blocked: !!blocked,
    ip: cleanIp,
    charName: cleanChar,
    message: blocked
      ? `⛔ Đã đánh dấu Block [${cleanChar || cleanIp}] — Tài nguyên của acc này đã được tách & loại khỏi tổng sạch!`
      : `✅ Đã bỏ đánh dấu Block [${cleanChar || cleanIp}]!`
  });
});

// Xóa / Remove thiết bị hoặc nhân vật bị block khỏi cụm & báo cáo
app.post('/api/device/remove', (req, res) => {
  const { ip = '', charName = '', removeFromDaily = true, suppressRediscover = true } = req.body || {};
  const cleanIp = String(ip).trim();
  let cleanChar = String(charName).trim();
  if (!cleanIp && !cleanChar) {
    return res.status(400).json({ success: false, error: 'Thiếu thông tin IP hoặc tên nhân vật cần xóa!' });
  }

  const knownDev = cleanIp ? knownDevices.get(cleanIp) : null;
  if (!cleanChar && knownDev && knownDev.data && knownDev.data.character_name) {
    cleanChar = knownDev.data.character_name;
  }
  if (!cleanChar && cleanIp && lastKnownCharacters.has(cleanIp)) {
    cleanChar = lastKnownCharacters.get(cleanIp);
  }
  const knownDeviceId = (knownDev && knownDev.data && knownDev.data.device_id) || '';

  if (cleanIp) {
    for (const c of (clusterConfig.clusters || [])) {
      if (Array.isArray(c.devices)) {
        c.devices = c.devices.filter(dIp => dIp !== cleanIp);
      }
      if (c.mule && cleanChar && c.mule.toLowerCase() === cleanChar.toLowerCase()) {
        c.mule = '';
      }
      if (c.leader && cleanChar && c.leader.toLowerCase() === cleanChar.toLowerCase()) {
        c.leader = '';
      }
    }
    // Xóa cụm rỗng hoàn toàn (trừ trường hợp chỉ còn 1 cụm)
    if (clusterConfig.clusters.length > 1) {
      clusterConfig.clusters = clusterConfig.clusters.filter(c => (c.devices && c.devices.length > 0) || c.customName);
    }
    knownDevices.delete(cleanIp);
    lastKnownCharacters.delete(cleanIp);
    devicePreviousInvs.delete(cleanIp);
    if (clusterConfig.deviceProxies) delete clusterConfig.deviceProxies[cleanIp];
    if (clusterConfig.blockedDevices) delete clusterConfig.blockedDevices[cleanIp];

    if (suppressRediscover) {
      if (!clusterConfig.ignoredDevices) clusterConfig.ignoredDevices = {};
      clusterConfig.ignoredDevices[cleanIp] = {
        removedAt: Date.now(),
        charName: cleanChar || '',
        deviceId: knownDeviceId
      };
    }
  }

  if (cleanChar && cleanChar !== 'Đang cập nhật...' && clusterConfig.blockedChars) {
    delete clusterConfig.blockedChars[cleanChar.toLowerCase()];
  }

  let dailyRemovedCount = 0;
  if (removeFromDaily) {
    for (const dateKey of Object.keys(dailyReportsStore)) {
      const dayData = dailyReportsStore[dateKey];
      if (!dayData || typeof dayData !== 'object') continue;
      for (const bucket of Object.values(dayData)) {
        if (!bucket || !bucket.characters) continue;
        for (const [kChar, chObj] of Object.entries(bucket.characters)) {
          const matchByIp = cleanIp && chObj && chObj.ip === cleanIp;
          const matchByChar = cleanChar && cleanChar !== 'Đang cập nhật...' &&
            (kChar.toLowerCase() === cleanChar.toLowerCase() ||
             (chObj && chObj.charName && chObj.charName.toLowerCase() === cleanChar.toLowerCase()));
          if (matchByIp || matchByChar) {
            delete bucket.characters[kChar];
            dailyRemovedCount++;
          }
        }
      }
    }
    saveDailyReports(true);
  }

  saveClusterConfig();
  res.json({
    success: true,
    ip: cleanIp,
    charName: cleanChar,
    dailyRemovedCount,
    message: `🗑️ Đã xóa hoàn toàn [${cleanChar || cleanIp}] khỏi cụm và dọn ${dailyRemovedCount} bản ghi báo cáo ngày!`
  });
});

// Save / manage custom routes in cluster library
app.get('/api/routes', (req, res) => {
  if (fs.existsSync(ROUTES_FILE)) {
    try {
      const routes = JSON.parse(fs.readFileSync(ROUTES_FILE, 'utf8'));
      return res.json({ routes });
    } catch (e) {}
  }
  res.json({ routes: [] });
});

app.post('/api/routes/save', (req, res) => {
  const { route } = req.body;
  let routes = [];
  if (fs.existsSync(ROUTES_FILE)) {
    try {
      routes = JSON.parse(fs.readFileSync(ROUTES_FILE, 'utf8'));
    } catch (e) {}
  }
  routes.push(route);
  fs.writeFileSync(ROUTES_FILE, JSON.stringify(routes, null, 2));
  res.json({ success: true, message: 'Đã lưu lộ trình vào thư viện cụm!' });
});

// Endpoint gom toàn bộ đồ Ex, Ngọc & Zen (trong Balo + Thùng đồ) về nhân vật Bank/Mule (yêu cầu xong Q150 & đủ Lv150)
app.post('/api/cluster/consolidate_loot', async (req, res) => {
  const { clusterId } = req.body;
  const cluster = clusterConfig.clusters.find(c => c.id === clusterId) || clusterConfig.clusters[0];
  if (!cluster) {
    return res.status(404).json({ error: 'Cluster not found' });
  }

  const muleName = cluster.mule || 'SuperVip49';
  let muleDev = null;
  for (const [_, dev] of knownDevices) {
    if (dev.online && dev.data && dev.data.character_name &&
        dev.data.character_name.toLowerCase() === muleName.toLowerCase()) {
      muleDev = dev;
      break;
    }
  }

  if (!muleDev) {
    return res.status(400).json({ error: `Nhân vật Mule [${muleName}] hiện đang offline!` });
  }

  const results = [];
  const skipped = [];
  const muleMap = muleDev.data.map_name || 'Noria';
  const serverStr = muleDev.data.server || 'Realm 1';
  const mSrv = serverStr.match(/(\d+)/);
  const receiverServer = mSrv ? parseInt(mSrv[1], 10) : 1;

  const eligibleSenders = [];
  for (const ip of cluster.devices) {
    if (ip === muleDev.ip) continue;
    const dev = knownDevices.get(ip);
    if (!dev || !dev.online || !dev.data) continue;

    const charName = dev.data.character_name || ip;
    if (isAccountBlocked(ip, charName)) continue;

    const lvl = dev.data.level || 0;
    const qt = dev.data.quest_trade || {};
    const inv = dev.data.inventory || {};
    const jewelCount = (inv.bless || 0) + (inv.soul || 0) + (inv.chaos || 0) + (inv.life || 0) + (inv.creation || 0) + (inv.harmony || 0) + (inv.guardian || 0);
    const excCount = inv.excellent_items || 0;
    const ancCount = inv.ancient_items || 0;

    if (lvl < 150 || !qt.q150_evolved) {
      skipped.push({ ip, charName, level: lvl, reason: 'Chưa xong Q150 / chưa đủ Lv150' });
      continue;
    }
    eligibleSenders.push({ ip, dev, charName, jewelCount, excCount, ancCount });
  }

  // Đưa nhân vật Bank/Mule về Noria (175, 110) trực nhận trọn 1 chuyến (xong tự cất sạch Ngọc + Đồ vào Thùng đồ rồi trở lại trạng thái cũ)
  if (eligibleSenders.length > 0 && (muleDev.data.level || 0) >= 150 && muleDev.data.quest_trade && muleDev.data.quest_trade.q150_evolved) {
    activeValuableTransferSession = {
      receiverIp: muleDev.ip,
      receiverName: muleDev.data.character_name,
      receiverServer,
      senderIps: new Set(eligibleSenders.map(s => s.ip)),
      senderNames: eligibleSenders.map(s => s.charName),
      startedAt: Date.now(),
      lastSyncAt: Date.now()
    };
    lastAutoSummonReceiverAt.set(muleDev.ip, Date.now());
    const bankQs = new URLSearchParams({
      action: 'standby_receive_trade',
      sender: eligibleSenders.map(s => s.charName).join(','),
      valuables_only: '0',
      expected_senders: String(eligibleSenders.length),
      active_senders: String(eligibleSenders.length)
    }).toString();
    fetchDevice(muleDev.ip, `/cmd?${bankQs}`, 2000).catch(() => {});
  }

  for (const item of eligibleSenders) {
    const { ip, dev, charName, jewelCount, excCount, ancCount } = item;
    // Kích hoạt Tweak rút đồ Ex, Ngọc & Zen từ Thùng đồ (Vault) + Balo rồi trade sang Bank/Mule (xong quay lại server/trạng thái cũ)
    const qs = new URLSearchParams({
      action: 'trigger_daily_trade',
      receiver: '0',
      partner: muleDev.data.character_name,
      server: String(receiverServer),
      valuables_only: '0',
      relogin_random_free: '0'
    }).toString();
    console.log(`[Consolidate] 📦 Kích hoạt gom Đồ Ex, Ngọc & Zen (Thùng + Túi) từ [${charName}] (${ip}) sang Bank [${muleDev.data.character_name}] SV ${receiverServer}...`);
    fetchDevice(ip, `/cmd?${qs}`, 2500).catch(() => {});
    results.push({ ip, charName, jewelCount, excellent: excCount, ancient: ancCount, zen: dev.data.zen || 0, status: 'dispatched' });
  }

  res.json({
    success: true,
    mule: { name: muleDev.data.character_name, ip: muleDev.ip, map: muleMap, server: receiverServer },
    transfersDispatched: results.length,
    details: results,
    skipped
  });
});

// Endpoint chọn & đồng bộ nhân vật đích tự động nhận Đồ Quý sau khi hoàn thành Q150
app.post('/api/cluster/set_q150_target', async (req, res) => {
  const { targetIp, targetName } = req.body || {};
  let receiverDev = null;
  for (const [ip, dev] of knownDevices) {
    if (!dev || !dev.online || !dev.data) continue;
    if (targetIp && ip === targetIp) {
      receiverDev = dev;
      break;
    }
    if (!targetIp && targetName && dev.data.character_name &&
        dev.data.character_name.toLowerCase() === String(targetName).toLowerCase()) {
      receiverDev = dev;
      break;
    }
  }
  if (!receiverDev || !receiverDev.data || !receiverDev.data.character_name) {
    return res.status(400).json({ success: false, error: 'Nhân vật được chọn hiện đang offline hoặc không hợp lệ!' });
  }
  const recLvl = receiverDev.data.level || 0;
  const recQt = receiverDev.data.quest_trade || {};
  if (recLvl < 150 || !recQt.q150_evolved) {
    return res.status(400).json({
      success: false,
      error: `Nhân vật [${receiverDev.data.character_name}] (Lv.${recLvl}) chưa hoàn thành Q150 / chưa đủ Lv150 để nhận đồ Trade!`
    });
  }
  const receiverName = receiverDev.data.character_name;
  const serverStr = receiverDev.data.server || 'Realm 1';
  const mSrv = serverStr.match(/(\d+)/);
  const receiverServer = mSrv ? parseInt(mSrv[1], 10) : 1;

  clusterConfig.q150TradeTarget = { name: receiverName, ip: receiverDev.ip, server: receiverServer };
  saveClusterConfig();

  const synced = [];
  await Promise.all(Array.from(knownDevices.keys()).map(async (ip) => {
    const d = knownDevices.get(ip);
    if (!d || !d.online) return;
    const isTarget = (ip === receiverDev.ip);
    const qs = new URLSearchParams({
      action: 'sync_config',
      auto_quest_150: '1',
      auto_trade_after_q150: '1',
      daily_trade_is_receiver: isTarget ? '1' : '0',
      trade_partner_name: receiverName,
      trade_partner_server: String(receiverServer)
    }).toString();
    const r = await fetchDevice(ip, `/cmd?${qs}`, 2500);
    synced.push({ ip, ok: !!r.ok });
  }));

  res.json({
    success: true,
    target: clusterConfig.q150TradeTarget,
    syncedCount: synced.filter(s => s.ok).length,
    message: `🎯 Đã chọn [${receiverName}] (SV ${receiverServer}) làm nhân vật nhận Đồ Quý tự động sau Q150 cho toàn bộ ${synced.filter(s => s.ok).length} máy!`
  });
});

// Endpoint chuyển toàn bộ Đồ Quý + Ngọc cho 1 nhân vật đích bất kỳ:
// Sender chuyển sang server nhân vật đích -> cả 2 về Noria rút hết đồ quý + ngọc & trade -> cả 2 tự trở lại trạng thái & server cũ!
app.post('/api/cluster/transfer_valuables', async (req, res) => {
  const { targetIp, targetName, senderIps, clusterId, reloginRandomFree = false, saveAsQ150Target = true } = req.body || {};

  let receiverDev = null;
  for (const [ip, dev] of knownDevices) {
    if (!dev || !dev.online || !dev.data) continue;
    if (targetIp && ip === targetIp) {
      receiverDev = dev;
      break;
    }
    if (!targetIp && targetName && dev.data.character_name &&
        dev.data.character_name.toLowerCase() === String(targetName).toLowerCase()) {
      receiverDev = dev;
      break;
    }
  }

  if (!receiverDev || !receiverDev.data || !receiverDev.data.character_name) {
    return res.status(400).json({ success: false, error: 'Nhân vật đích hiện đang offline hoặc không hợp lệ!' });
  }
  const recLvl = receiverDev.data.level || 0;
  const recQt = receiverDev.data.quest_trade || {};
  if (recLvl < 150 || !recQt.q150_evolved) {
    return res.status(400).json({
      success: false,
      error: `Nhân vật đích [${receiverDev.data.character_name}] (Lv.${recLvl}) chưa hoàn thành Q150 / chưa đủ Lv150 nên không thể giao dịch!`
    });
  }

  const receiverName = receiverDev.data.character_name;
  const serverStr = receiverDev.data.server || 'Realm 1';
  const mSrv = serverStr.match(/(\d+)/);
  const receiverServer = mSrv ? parseInt(mSrv[1], 10) : 1;

  if (saveAsQ150Target !== false) {
    clusterConfig.q150TradeTarget = { name: receiverName, ip: receiverDev.ip, server: receiverServer };
    saveClusterConfig();
  }

  // Xác định danh sách máy gửi
  let candidateIps = [];
  if (Array.isArray(senderIps) && senderIps.length > 0) {
    candidateIps = senderIps;
  } else if (clusterId) {
    const cluster = clusterConfig.clusters.find(c => c.id === clusterId);
    if (cluster && Array.isArray(cluster.devices)) candidateIps = cluster.devices;
  } else {
    candidateIps = Array.from(knownDevices.keys());
  }

  const eligibleSenders = [];
  const skipped = [];
  for (const ip of candidateIps) {
    if (ip === receiverDev.ip) continue;
    const dev = knownDevices.get(ip);
    if (!dev || !dev.online || !dev.data) {
      skipped.push({ ip, charName: ip, reason: 'Offline' });
      continue;
    }
    const charName = dev.data.character_name || ip;
    if (isAccountBlocked(ip, charName)) {
      skipped.push({ ip, charName, reason: 'Tài khoản bị Block' });
      continue;
    }
    const lvl = dev.data.level || 0;
    const qt = dev.data.quest_trade || {};
    if (lvl < 150 || !qt.q150_evolved) {
      skipped.push({ ip, charName, level: lvl, reason: 'Chưa xong Q150 / chưa đủ Lv150' });
      continue;
    }
    const inv = dev.data.inventory || {};
    const bagCount = (inv.bless || 0) + (inv.soul || 0) + (inv.chaos || 0) + (inv.life || 0) +
                     (inv.creation || 0) + (inv.harmony || 0) + (inv.guardian || 0) +
                     (inv.feather || 0) + (inv.crest || 0) + (inv.excellent_items || 0) +
                     (inv.ancient_items || 0) + (inv.max_opt_accessories || 0);
    const excessZen = Math.max(0, (dev.data.gold || 0) - 2150000) + (dev.data.vault_gold || 0);
    if (qt.has_valuables_to_trade === false && bagCount === 0 && excessZen < 100000) {
      skipped.push({ ip, charName, level: lvl, reason: 'Balo & Thùng đồ đều trống (0 Ngọc/Đồ quý & Zen <= 2M)' });
      continue;
    }
    eligibleSenders.push({ ip, dev, charName });
  }

  if (eligibleSenders.length === 0) {
    return res.json({
      success: true,
      receiver: { ip: receiverDev.ip, name: receiverName, server: receiverServer, level: recLvl, ok: false },
      dispatchedCount: 0,
      dispatched: [],
      skipped
    });
  }

  // Ghi nhận phiên gom 1 lần duy nhất để giữ nhân vật nhận ở Noria cho tới khi TẤT CẢ máy gửi quét & chuyển xong 100%!
  activeValuableTransferSession = {
    receiverIp: receiverDev.ip,
    receiverName,
    receiverServer,
    senderIps: new Set(eligibleSenders.map(s => s.ip)),
    senderNames: eligibleSenders.map(s => s.charName),
    startedAt: Date.now(),
    lastSyncAt: Date.now()
  };
  lastAutoSummonReceiverAt.set(receiverDev.ip, Date.now());

  // Đưa nhân vật đích về Noria (175, 110) trực nhận trọn 1 chuyến -> nhận xong tự cất Ngọc + Đồ vào Thùng đồ rồi mới trở lại trạng thái cũ
  const recQs = new URLSearchParams({
    action: 'standby_receive_trade',
    sender: eligibleSenders.map(s => s.charName).join(','),
    valuables_only: '1',
    expected_senders: String(eligibleSenders.length),
    active_senders: String(eligibleSenders.length)
  }).toString();
  const recRes = await fetchDevice(receiverDev.ip, `/cmd?${recQs}`, 2500);

  const dispatched = [];
  for (const item of eligibleSenders) {
    const { ip, dev, charName } = item;
    const qs = new URLSearchParams({
      action: 'transfer_valuables',
      receiver: '0',
      partner: receiverName,
      server: String(receiverServer),
      valuables_only: '1',
      relogin_random_free: reloginRandomFree ? '1' : '0'
    }).toString();
    console.log(`[TransferValuables] 💎 [${charName}] (${ip}) -> SV ${receiverServer} Noria trade Đồ Quý + Ngọc cho [${receiverName}], xong trở lại trạng thái cũ!`);
    const r = await fetchDevice(ip, `/cmd?${qs}`, 2500);
    const inv = dev.data.inventory || {};
    dispatched.push({
      ip,
      charName,
      ok: !!r.ok,
      jewels: (inv.bless || 0) + (inv.soul || 0) + (inv.chaos || 0) + (inv.life || 0) + (inv.creation || 0) + (inv.harmony || 0) + (inv.guardian || 0),
      excellent: inv.excellent_items || 0,
      ancient: inv.ancient_items || 0,
      maxOptAccessories: inv.max_opt_accessories || 0,
      excessZen: Math.max(0, (dev.data.gold || 0) - 2000000) + (dev.data.vault_gold || 0)
    });
  }

  res.json({
    success: true,
    receiver: {
      ip: receiverDev.ip,
      name: receiverName,
      server: receiverServer,
      level: recLvl,
      ok: !!recRes.ok
    },
    dispatchedCount: dispatched.length,
    dispatched,
    skipped
  });
});

// Endpoint thủ công đồng bộ cung đường tuần tra cho cả cụm (chỉ chạy khi người dùng bấm nút)
app.post('/api/cluster/sync_party_route', async (req, res) => {
  const { clusterId } = req.body;
  const cluster = clusterConfig.clusters.find(c => c.id === clusterId) || clusterConfig.clusters[0];
  if (!cluster) {
    return res.status(400).json({ success: false, error: 'Cluster not found' });
  }

  // 1. Tìm thông tin Chủ PT trong cụm
  let leaderDev = null;
  if (cluster.leader) {
    leaderDev = cluster.devices.map(ip => knownDevices.get(ip)).find(d => d && d.data && d.data.character_name === cluster.leader);
  }
  if (!leaderDev) {
    leaderDev = cluster.devices.map(ip => knownDevices.get(ip)).find(d => d && d.data && d.data.patrol && d.data.patrol.waypoints && d.data.patrol.waypoints.length > 0) || knownDevices.get(cluster.devices[0]);
  }

  if (!leaderDev || !leaderDev.data) {
    return res.status(400).json({ success: false, error: 'Chưa có dữ liệu từ Chủ Party!' });
  }

  const p = leaderDev.data.patrol || {};
  const wps = p.waypoints || [];
  if (wps.length === 0) {
    return res.status(400).json({ success: false, error: 'Chủ PT chưa thiết lập danh sách trạm tuần tra!' });
  }

  const leaderMap = (leaderDev.data.target_map || leaderDev.data.map_name || 'Devias 4').replace(/\+/g, ' ');
  const leaderCombatMode = (p.combat_mode !== undefined) ? p.combat_mode : (leaderDev.data.combat_mode || 2);
  const wpsStr = wps.map(w => `${w.x},${w.y}`).join(';');
  const leaderSpot = wps[0];

  const syncParams = {
    action: 'sync_patrol_route',
    map: leaderMap,
    combat_mode: String(leaderCombatMode),
    waypoints: wpsStr,
    ping_pong: p.ping_pong ? '1' : '0',
    micro_radius: String(p.micro_radius || 1),
    farm_radius: String(p.farm_radius || 6),
    spot_x: String(leaderSpot.x),
    spot_y: String(leaderSpot.y)
  };
  const qStr = new URLSearchParams(syncParams).toString();

  // Phát lệnh đồng bộ thủ công tới toàn bộ các máy trong cụm (mỗi máy nhận xong tự lưu và chạy độc lập)
  const syncResults = await Promise.all(cluster.devices.map(async (ip) => {
    const dev = knownDevices.get(ip);
    const charName = (dev && dev.data && dev.data.character_name) || ip;
    try {
      const resp = await fetchDevice(ip, `/cmd?${qStr}`, 2500);
      return { ip, charName, success: resp.ok, error: resp.error };
    } catch (e) {
      return { ip, charName, success: false, error: e.message };
    }
  }));

  console.log(`[ManualRouteSync] 🗺️ Đã đồng bộ thủ công cung đường (${wps.length} trạm tại [${leaderMap}]) cho ${cluster.devices.length} máy trong cụm!`);
  await pollActiveDevices();
  res.json({
    success: true,
    message: `Đã phát lệnh đồng bộ thủ công cung đường tuần tra (${wps.length} trạm) cho ${syncResults.length} máy!`,
    details: syncResults
  });
});

// Endpoint trả về danh sách chiến lợi phẩm nhặt được gần nhất (Live Loot Feed)
app.get('/api/cluster/loot_feed', (req, res) => {
  res.json({
    success: true,
    count: recentLootEvents.length,
    events: recentLootEvents
  });
});

// Báo cáo thống kê hàng ngày (nhặt được gì, đã trade trao cho nhân vật nào cùng nhóm IP/SOCKS)
app.get('/api/reports/daily', (req, res) => {
  normalizeDailyReportKeys();
  const requestedDate = (req.query.date || getTodayDateStr()).trim();
  const dayData = dailyReportsStore[requestedDate] || {};
  const availableDates = Object.keys(dailyReportsStore).sort().reverse();
  const ctx = buildIpContextMaps();

  // 1. Chuẩn hóa & gom cụm canonical trước để không bị trùng lặp giữa key sock: và ip:
  const canonicalGroups = new Map();

  for (const g of Object.values(dayData)) {
    const clusterMatch = (clusterConfig.clusters || []).find(c =>
      c.ipGroupKey === g.ipGroupKey ||
      (c.exitIp && g.exitIp && c.exitIp.trim() === g.exitIp.trim()) ||
      (c.hostPort && g.hostPort && c.hostPort.trim().toLowerCase() === g.hostPort.trim().toLowerCase())
    );

    const canonicalKey = (clusterMatch && clusterMatch.ipGroupKey)
      || (g.exitIp ? `ip:${g.exitIp.trim()}` : null)
      || (g.hostPort ? `sock:${g.hostPort.trim().toLowerCase()}` : g.ipGroupKey);

    if (!canonicalGroups.has(canonicalKey)) {
      canonicalGroups.set(canonicalKey, {
        ipGroupKey: canonicalKey,
        clusterId: clusterMatch ? clusterMatch.id : '',
        label: (clusterMatch && clusterMatch.name) || g.label,
        hostPort: (clusterMatch && clusterMatch.hostPort) || g.hostPort,
        exitIp: (clusterMatch && clusterMatch.exitIp) || g.exitIp,
        isDirect: clusterMatch ? !!clusterMatch.isDirect : !!g.isDirect,
        mule: (clusterMatch && clusterMatch.mule) || '',
        charactersMap: new Map()
      });
    }

    const targetGroup = canonicalGroups.get(canonicalKey);
    for (const [charName, ch] of Object.entries(g.characters || {})) {
      if (!targetGroup.charactersMap.has(charName)) {
        targetGroup.charactersMap.set(charName, { ...ch });
      } else {
        const exist = targetGroup.charactersMap.get(charName);
        const existZen = Number(exist.looted?.zen_picked || 0);
        const newZen = Number(ch.looted?.zen_picked || 0);
        if (newZen > existZen) exist.looted = ch.looted;
        if ((ch.level || 0) > (exist.level || 0)) exist.level = ch.level;
        if (ch.evolved) exist.evolved = true;
      }
    }
  }

  const emptyLootObj = () => ({
    jewels: 0, bless: 0, soul: 0, chaos: 0, life: 0, creation: 0,
    harmony: 0, guardian: 0, feather: 0, crest: 0, excellent: 0, ancient: 0, plus3_opt: 0, zen_picked: 0
  });
  const blockedDailySummary = {
    totalBlockedChars: 0,
    totalsLooted: emptyLootObj(),
    totalsTraded: { out_count: 0, out_zen: 0, in_count: 0, in_zen: 0 },
    accounts: []
  };

  const groups = Array.from(canonicalGroups.values()).map((g) => {
    const chars = Array.from(g.charactersMap.values()).map(ch => {
      const blk = getBlockedRecord(ch.ip, ch.charName);
      return {
        ...ch,
        isBlocked: !!blk,
        blockedReason: blk ? (blk.reason || 'Bị block') : ''
      };
    });
    const totalsLooted = emptyLootObj();
    const totalsTraded = { out_count: 0, out_zen: 0, out_items: 0, in_count: 0, in_zen: 0, in_items: 0 };
    const blockedTotalsLooted = emptyLootObj();
    let activeCharCount = 0;
    let blockedCharCount = 0;

    chars.forEach((ch) => {
      const l = ch.looted || {};
      const t = ch.traded || {};
      if (ch.isBlocked) {
        blockedCharCount++;
        blockedDailySummary.totalBlockedChars++;
        Object.keys(blockedTotalsLooted).forEach((k) => {
          const v = Number(l[k]) || 0;
          blockedTotalsLooted[k] += v;
          blockedDailySummary.totalsLooted[k] += v;
        });
        blockedDailySummary.totalsTraded.out_count += (Number(t.out_count) || 0);
        blockedDailySummary.totalsTraded.out_zen += (Number(t.out_zen) || 0);
        blockedDailySummary.totalsTraded.in_count += (Number(t.in_count) || 0);
        blockedDailySummary.totalsTraded.in_zen += (Number(t.in_zen) || 0);
        blockedDailySummary.accounts.push({
          groupLabel: g.label || g.ipGroupKey,
          charName: ch.charName || ch.ip,
          ip: ch.ip,
          level: ch.level || 0,
          reason: ch.blockedReason || 'Bị block',
          looted: l,
          traded: t
        });
        return;
      }
      activeCharCount++;
      Object.keys(totalsLooted).forEach((k) => { totalsLooted[k] += (Number(l[k]) || 0); });
      Object.keys(totalsTraded).forEach((k) => { totalsTraded[k] += (Number(t[k]) || 0); });
    });

    chars.sort((a, b) => (Number(!!a.isBlocked) - Number(!!b.isBlocked)) || ((b.level || 0) - (a.level || 0)));
    return {
      ipGroupKey: g.ipGroupKey,
      clusterId: g.clusterId,
      label: g.label,
      hostPort: g.hostPort,
      exitIp: g.exitIp,
      isDirect: g.isDirect,
      mule: g.mule,
      totalsLooted,
      totalsTraded,
      blockedTotalsLooted,
      blockedCharCount,
      activeCharCount,
      evolvedCount: chars.filter(c => !c.isBlocked && c.evolved).length,
      charCount: chars.length,
      characters: chars
    };
  });

  // 2. Đảm bảo nhóm IP hiện đang hoạt động luôn xuất hiện dù chưa có item rơi (chỉ add nếu chưa từng xuất hiện)
  for (const c of (clusterConfig.clusters || [])) {
    const isAlreadyPresent = groups.some(g =>
      g.ipGroupKey === c.ipGroupKey ||
      (g.clusterId && g.clusterId === c.id) ||
      (g.exitIp && c.exitIp && g.exitIp.trim() === c.exitIp.trim()) ||
      (g.hostPort && c.hostPort && g.hostPort.trim().toLowerCase() === c.hostPort.trim().toLowerCase())
    );

    if (!isAlreadyPresent && requestedDate === getTodayDateStr()) {
      const chars = (c.devices || []).map(ip => {
        const dev = knownDevices.get(ip);
        const dt = (dev && dev.data) || {};
        const qt = dt.quest_trade || {};
        const charName = dt.character_name || lastKnownCharacters.get(ip) || ip;
        const blk = getBlockedRecord(ip, charName);
        if (blk) {
          blockedDailySummary.totalBlockedChars++;
          blockedDailySummary.accounts.push({
            groupLabel: c.name,
            charName,
            ip,
            level: dt.level || 1,
            reason: blk.reason || 'Bị block',
            looted: emptyLootObj(),
            traded: { out_count: 0, out_zen: 0, in_count: 0, in_zen: 0 }
          });
        }
        return {
          charName,
          ip,
          level: dt.level || 1,
          evolved: !!qt.q150_evolved,
          isBlocked: !!blk,
          blockedReason: blk ? (blk.reason || 'Bị block') : '',
          dailyTradeReceiver: !!qt.daily_trade_is_receiver,
          tradePartnerName: qt.trade_partner_name || '',
          server: dt.server || '',
          looted: { jewels: 0, bless: 0, soul: 0, chaos: 0, life: 0, creation: 0, harmony: 0, guardian: 0, feather: 0, crest: 0, excellent: 0, ancient: 0, plus3_opt: 0, zen_picked: 0, items: [] },
          traded: { out_count: 0, out_zen: 0, out_items: 0, in_count: 0, in_zen: 0, in_items: 0, history: [] }
        };
      });
      groups.push({
        ipGroupKey: c.ipGroupKey || c.id,
        clusterId: c.id,
        label: c.name,
        hostPort: c.hostPort || '',
        exitIp: c.exitIp || '',
        isDirect: !!c.isDirect,
        mule: c.mule || '',
        totalsLooted: emptyLootObj(),
        totalsTraded: { out_count: 0, out_zen: 0, out_items: 0, in_count: 0, in_zen: 0, in_items: 0 },
        blockedTotalsLooted: emptyLootObj(),
        blockedCharCount: chars.filter(x => x.isBlocked).length,
        activeCharCount: chars.filter(x => !x.isBlocked).length,
        evolvedCount: chars.filter(x => !x.isBlocked && x.evolved).length,
        charCount: chars.length,
        characters: chars
      });
    }
  }

  res.json({
    success: true,
    date: requestedDate,
    availableDates: availableDates.length ? availableDates : [requestedDate],
    blockedDailySummary,
    groups
  });
});

// Đồng bộ chế độ gom đồ quý hàng ngày cho toàn bộ máy CÙNG NHÓM IP/SOCKS (Lv >= 150 đã xong Q150 mới trade được)
app.post('/api/cluster/sync_daily_trade', async (req, res) => {
  const { clusterId, receiverName, hour = 23, minute = 0, triggerNow = false } = req.body || {};
  const cluster = clusterConfig.clusters.find(c => c.id === clusterId);
  if (!cluster) {
    return res.status(404).json({ success: false, error: 'Không tìm thấy cụm IP!' });
  }

  const groupDevs = (cluster.devices || []).map(ip => knownDevices.get(ip)).filter(d => d && d.data);
  let chosenReceiver = (receiverName || cluster.mule || '').trim();
  let receiverDev = chosenReceiver
    ? groupDevs.find(d => d.data.character_name && d.data.character_name.toLowerCase() === chosenReceiver.toLowerCase())
    : null;

  // Tự động chọn nhân vật Lv >= 150 đã xong Q150 cấp cao nhất TRONG CÙNG NHÓM IP nếu chưa chỉ định
  if (!receiverDev) {
    const evolvedDevs = groupDevs
      .filter(d => (d.data.level || 0) >= 150 && d.data.quest_trade && d.data.quest_trade.q150_evolved)
      .sort((a, b) => (b.data.level || 0) - (a.data.level || 0));
    receiverDev = evolvedDevs[0] || groupDevs.slice().sort((a, b) => (b.data.level || 0) - (a.data.level || 0))[0] || null;
  }

  if (!receiverDev || !receiverDev.data.character_name || receiverDev.data.character_name === 'Đang cập nhật...') {
    return res.status(400).json({ success: false, error: 'Chưa có nhân vật hợp lệ trong nhóm IP này để làm Bank nhận đồ!' });
  }

  chosenReceiver = receiverDev.data.character_name;
  const serverStr = receiverDev.data.server || 'Realm 1';
  const mSrv = serverStr.match(/(\d+)/);
  const receiverServer = mSrv ? parseInt(mSrv[1], 10) : 1;

  cluster.mule = chosenReceiver;
  clusterConfig.q150TradeTarget = { name: chosenReceiver, ip: receiverDev.ip, server: receiverServer };
  saveClusterConfig();

  const hInt = Math.max(0, Math.min(23, parseInt(hour, 10) || 23));
  const mInt = Math.max(0, Math.min(59, parseInt(minute, 10) || 0));

  const eligibleTrigIps = (cluster.devices || []).filter(ip => {
    if (ip === receiverDev.ip) return false;
    const d = knownDevices.get(ip);
    return d && d.online && d.data && (d.data.level || 0) >= 150 && d.data.quest_trade && d.data.quest_trade.q150_evolved;
  });
  const eligibleTrigCount = eligibleTrigIps.length;
  if (triggerNow && eligibleTrigCount > 0) {
    activeValuableTransferSession = {
      receiverIp: receiverDev.ip,
      receiverName: chosenReceiver,
      receiverServer,
      senderIps: new Set(eligibleTrigIps),
      senderNames: eligibleTrigIps.map(ip => {
        const d = knownDevices.get(ip);
        return (d && d.data && d.data.character_name) || ip;
      }),
      startedAt: Date.now(),
      lastSyncAt: Date.now()
    };
    lastAutoSummonReceiverAt.set(receiverDev.ip, Date.now());
  }

  const results = await Promise.all((cluster.devices || []).map(async (ip) => {
    const dev = knownDevices.get(ip);
    const charName = (dev && dev.data && dev.data.character_name) || ip;
    const isBank = (ip === receiverDev.ip);
    const syncQs = new URLSearchParams({
      action: 'sync_config',
      auto_quest_150: '1',
      auto_trade_after_q150: '1',
      daily_trade_enabled: '1',
      daily_trade_hour: String(hInt),
      daily_trade_minute: String(mInt),
      daily_trade_is_receiver: isBank ? '1' : '0',
      trade_partner_name: chosenReceiver,
      trade_partner_server: String(receiverServer)
    }).toString();
    const rSync = await fetchDevice(ip, `/cmd?${syncQs}`, 2500);
    let rTrig = null;
    if (triggerNow && dev && dev.data && (dev.data.level || 0) >= 150 && dev.data.quest_trade && dev.data.quest_trade.q150_evolved && (isBank ? eligibleTrigCount > 0 : true)) {
      const trigPath = isBank
        ? `/cmd?action=trigger_daily_trade&expected_senders=${eligibleTrigCount}&active_senders=${eligibleTrigCount}`
        : `/cmd?action=trigger_daily_trade&relogin_random_free=0`;
      rTrig = await fetchDevice(ip, trigPath, 2500);
    }
    return { ip, charName, isBank, syncOk: rSync.ok, triggered: !!(rTrig && rTrig.ok) };
  }));

  await pollActiveDevices();
  res.json({
    success: true,
    receiver: { name: chosenReceiver, ip: receiverDev.ip, server: receiverServer, level: receiverDev.data.level, evolved: !!(receiverDev.data.quest_trade && receiverDev.data.quest_trade.q150_evolved) },
    message: `Đã cấu hình gom đồ hàng ngày lúc ${String(hInt).padStart(2,'0')}:${String(mInt).padStart(2,'0')} về '${chosenReceiver}' (SV${receiverServer}) cho ${results.length} máy cùng nhóm IP!`,
    results
  });
});

// Endpoint điều khiển hàng loạt 1-chạm toàn cụm (One-Click Bulk Commands)
app.post('/api/cluster/bulk_cmd', async (req, res) => {
  const { action, params = {}, clusterId } = req.body;
  const cluster = clusterConfig.clusters.find(c => c.id === clusterId) || clusterConfig.clusters[0];
  if (!cluster) {
    return res.status(400).json({ success: false, error: 'Cluster not found' });
  }

  const queryParams = { action, ...params };
  const qStr = new URLSearchParams(queryParams).toString();
  const ipReport = action === 'start' ? computeIpLimitReport() : null;
  let allowedDevs = cluster.devices;
  const blockedResults = [];

  if (ipReport) {
    allowedDevs = [];
    for (const ip of cluster.devices) {
      if (ipReport.blockedIpSet.has(ip)) {
        const dev = knownDevices.get(ip);
        const charName = (dev && dev.data && dev.data.character_name) || ip;
        const meta = ipReport.deviceIpMeta.get(ip);
        blockedResults.push({
          ip,
          charName,
          success: false,
          blockedByIpLimit: true,
          error: (meta && meta.overLimitReason) || `Vượt giới hạn ${MAX_ACCOUNTS_PER_IP} acc/IP!`
        });
      } else {
        allowedDevs.push(ip);
      }
    }
    if (allowedDevs.length === 0) {
      return res.status(400).json({
        success: false,
        blockedByIpLimit: true,
        error: blockedResults[0]?.error || `Tất cả máy đều vượt giới hạn ${MAX_ACCOUNTS_PER_IP} acc/IP`,
        results: blockedResults
      });
    }
  }

  const execResults = await Promise.all(allowedDevs.map(async (ip) => {
    const dev = knownDevices.get(ip);
    const charName = (dev && dev.data && dev.data.character_name) || ip;
    try {
      const resp = await fetchDevice(ip, `/cmd?${qStr}`, 2500);
      return { ip, charName, success: resp.ok, error: resp.error };
    } catch (e) {
      return { ip, charName, success: false, error: e.message };
    }
  }));
  const results = [...execResults, ...blockedResults];

  console.log(`[BulkCmd] ⚡ Thực thi lệnh [${action}] đồng loạt cho ${results.length} máy trong cụm.`);
  res.json({
    success: true,
    blockedWarning: blockedResults.length ? blockedResults.map(b => `${b.charName}: ${b.error}`).join(' | ') : undefined,
    message: blockedResults.length
      ? `Đã chạy ${execResults.length} máy; CHẶN ${blockedResults.length} máy vượt quá 5 acc/IP!`
      : `Đã phát lệnh [${action}] cho ${results.length} thiết bị trong cụm!`,
    results
  });
});

// Proxy screen image directly from device
app.get('/api/device/:ip/screen', (req, res) => {
  const ip = req.params.ip;
  let host = ip;
  let port = 8888;
  if (ip.includes(':')) {
    const parts = ip.split(':');
    host = parts[0];
    port = parseInt(parts[1], 10) || 8888;
  }
  const clientReq = http.get({
    hostname: host,
    port: port,
    path: '/screen',
    timeout: 2500
  }, (remoteRes) => {
    res.writeHead(remoteRes.statusCode, remoteRes.headers);
    remoteRes.pipe(res);
  });
  clientReq.on('error', (err) => {
    res.status(502).json({ error: 'Device unreachable', message: err.message });
  });
});

// Proxy remote touch / action to device
app.all('/api/device/:ip/touch', (req, res) => {
  const ip = req.params.ip;
  let host = ip;
  let port = 8888;
  if (ip.includes(':')) {
    const parts = ip.split(':');
    host = parts[0];
    port = parseInt(parts[1], 10) || 8888;
  }
  const qs = new URLSearchParams(req.query).toString();
  const urlPath = qs ? `/touch?${qs}` : '/touch';
  
  const options = {
    hostname: host,
    port: port,
    path: urlPath,
    method: req.method,
    headers: req.headers,
    timeout: 3000
  };
  delete options.headers.host;
  
  const proxyReq = http.request(options, (remoteRes) => {
    res.writeHead(remoteRes.statusCode, remoteRes.headers);
    remoteRes.pipe(res);
  });
  proxyReq.on('error', (err) => {
    res.status(502).json({ error: 'Device touch failed', message: err.message });
  });
  if (req.method === 'POST') {
    req.pipe(proxyReq);
  } else {
    proxyReq.end();
  }
});

// ==============================================================================
// PHÂN BỔ SERVER FREE & PHÂN KHU DEVIAS 3/4 TRÁNH TRÙNG LẶP / KS LẪN NHAU
// ==============================================================================
const FREE_SERVERS = [1, 4, 6, 8, 10, 12, 14, 16];
const lastServerHopAt = new Map(); // ip -> timestamp ms
const lastZonePushAt = new Map();  // ip -> timestamp ms
const lastBusyZonesCsv = new Map(); // ip -> last busy zones string

async function rebalanceFreeServersAndZones({ forceServerHop = false, reason = 'auto' } = {}) {
  const now = Date.now();
  const onlineFarmers = [];
  for (const [ip, dev] of knownDevices.entries()) {
    if (!dev || !dev.online || !dev.data) continue;
    const d = dev.data;
    const charName = (d.character_name || '').trim();
    if (!charName || charName === 'Đang cập nhật...') continue;
    const isSupVip = charName.toLowerCase().includes('supervip');
    const isFarmer = d.is_farmer !== false && !isSupVip;
    if (!isFarmer) continue;
    if (d.smart_free_server === false && !forceServerHop) continue;
    const stText = (d.status_text || '').toLowerCase();
    const isBusy = stText.includes('giao dịch') || stText.includes('trade') || stText.includes('q150') ||
                   stText.includes('shop') || stText.includes('nghỉ');
    const svNum = Number(d.selected_server_num || 0);
    const isDk = (d.character_class || '').toLowerCase().includes('knight') || (d.character_class || '').toLowerCase().includes('dk');
    onlineFarmers.push({
      ip,
      charName,
      isDk,
      svNum: FREE_SERVERS.includes(svNum) ? svNum : 0,
      presetIdx: Number(d.patrol_preset?.selected_index ?? -1),
      combatMode: Number(d.combat_mode ?? 0),
      zoneIdx: Number(d.active_devias_zone ?? -1),
      nearbyCompetitors: Number(d.nearby_competitors ?? 0),
      sessionMin: Number(d.farm_stats?.session_min ?? 0),
      botRunning: !!d.bot_running,
      isBusy
    });
  }
  if (onlineFarmers.length === 0) return { serverMoves: [], zoneMoves: [] };

  // 1. Phân bổ đều sang 8 Server Free (ưu tiên tách riêng DK trùng server; hạn chế hop server gây login lại nhiều lần!)
  const serverLoads = new Map(FREE_SERVERS.map(s => [s, []]));
  onlineFarmers.forEach(f => {
    if (f.svNum && serverLoads.has(f.svNum)) serverLoads.get(f.svNum).push(f);
  });

  const maxPerServer = Math.max(2, Math.ceil(onlineFarmers.length / FREE_SERVERS.length));
  const serverMoves = [];
  const HOP_COOLDOWN_MS = forceServerHop ? (60 * 1000) : (90 * 60 * 1000);

  // Tách DK trùng server trước, chỉ tách server khác khi quá đông (>= maxPerServer + 1 và session đủ ổn định)
  const candidates = [...onlineFarmers].sort((a, b) => (b.isDk ? 1 : 0) - (a.isDk ? 1 : 0));
  for (const f of candidates) {
    if (f.isBusy || !f.botRunning) continue;
    if (!forceServerHop && f.sessionMin < 10) continue;
    if (now - (lastServerHopAt.get(f.ip) || 0) < HOP_COOLDOWN_MS) continue;

    const curList = f.svNum ? (serverLoads.get(f.svNum) || []) : [];
    const dkConflict = f.isDk && f.svNum && curList.filter(x => x.isDk).length > 1;
    const overCap = !f.svNum || curList.length >= (forceServerHop ? (maxPerServer + 1) : Math.max(3, maxPerServer + 1));
    if (!dkConflict && !overCap) continue;

    // Chọn server free có ít máy nhất (và 0 DK nếu f là DK)
    const sortedTargets = [...FREE_SERVERS].sort((sa, sb) => {
      const la = serverLoads.get(sa) || [];
      const lb = serverLoads.get(sb) || [];
      const dkA = f.isDk ? la.filter(x => x.isDk).length * 10 : 0;
      const dkB = f.isDk ? lb.filter(x => x.isDk).length * 10 : 0;
      return (dkA + la.length) - (dkB + lb.length);
    });
    const bestSv = sortedTargets[0];
    const bestList = serverLoads.get(bestSv) || [];
    if (bestSv && bestSv !== f.svNum && (bestList.length + 1 < curList.length || (dkConflict && !bestList.some(x => x.isDk)) || !f.svNum)) {
      if (f.svNum && serverLoads.has(f.svNum)) {
        const idx = curList.indexOf(f);
        if (idx >= 0) curList.splice(idx, 1);
      }
      bestList.push(f);
      f.svNum = bestSv;
      lastServerHopAt.set(f.ip, now);
      serverMoves.push({ ip: f.ip, charName: f.charName, toServer: bestSv });
      console.log(`[ClusterSpread] 🌐 Điều phối ${f.charName} (${f.ip}, ${f.isDk ? 'DK' : 'ELF'}) -> Server Free ${bestSv} (${reason})`);
      fetchDevice(f.ip, `/cmd?action=switch_free_server&server=${bestSv}`, 2500).catch(() => {});
    }
  }

  // 2. Trên cùng 1 Server Free: đồng bộ danh sách Phân Khu đang bận/đông người và chủ động tách farmer sang Phân Khu vắng (0..15)!
  const zoneMoves = [];
  const ZONE_COOLDOWN_MS = 90 * 1000;
  const groupsBySvClass = new Map();
  for (const f of onlineFarmers) {
    if (!f.svNum || f.isBusy || !f.botRunning || f.combatMode !== 2) continue;
    if (f.presetIdx !== 2 && f.presetIdx !== 3 && f.presetIdx !== 16) continue;
    if (f.zoneIdx < 0 || f.zoneIdx >= 16) continue;
    const gk = `${f.svNum}_${f.isDk ? 'DK' : 'ELF'}`;
    if (!groupsBySvClass.has(gk)) groupsBySvClass.set(gk, []);
    groupsBySvClass.get(gk).push(f);
  }
  for (const [gk, grp] of groupsBySvClass.entries()) {
    const usedZones = new Set();
    const crowdedZones = new Set();
    for (const f of grp) {
      if (f.nearbyCompetitors >= 2) crowdedZones.add(f.zoneIdx);
    }

    // Gửi danh sách phân khu bận (có farmer khác hoặc đang đông >= 2 người) xuống từng máy để tự né khi đổi bãi
    for (const f of grp) {
      const otherBusy = [];
      for (const peer of grp) {
        if (peer.ip === f.ip) continue;
        if (peer.zoneIdx >= 0 && peer.zoneIdx < 16) otherBusy.push(peer.zoneIdx);
      }
      for (const cz of crowdedZones) {
        if (cz !== f.zoneIdx && !otherBusy.includes(cz)) otherBusy.push(cz);
      }
      otherBusy.sort((a, b) => a - b);
      const csv = otherBusy.join(',');
      if (lastBusyZonesCsv.get(f.ip) !== csv) {
        lastBusyZonesCsv.set(f.ip, csv);
        fetchDevice(f.ip, `/cmd?action=set_devias_busy_zones&zones=${encodeURIComponent(csv)}`, 2000).catch(() => {});
      }
    }

    if (grp.length <= 1 && crowdedZones.size === 0) continue;
    for (const f of grp) {
      const hasOverlap = usedZones.has(f.zoneIdx);
      const isCrowded = f.nearbyCompetitors >= 2;
      if (!hasOverlap && !isCrowded) {
        usedZones.add(f.zoneIdx);
        continue;
      }
      if (!hasOverlap && isCrowded) usedZones.add(f.zoneIdx);
      if (now - (lastZonePushAt.get(f.ip) || 0) < ZONE_COOLDOWN_MS) continue;
      const freeZ = [];
      for (let z = 0; z < 16; z++) {
        if (!usedZones.has(z) && !crowdedZones.has(z)) freeZ.push(z);
      }
      if (freeZ.length === 0) continue;
      const pickZ = freeZ[Math.floor(Math.random() * freeZ.length)];
      usedZones.add(pickZ);
      lastZonePushAt.set(f.ip, now);
      zoneMoves.push({ ip: f.ip, charName: f.charName, sv: f.svNum, group: gk, toZone: pickZ + 1, crowded: isCrowded });
      console.log(`[ClusterSpread] 🧭 ${isCrowded ? 'Tránh chỗ đông' : 'Tách trùng bãi'} [${gk}] ${f.charName} (${f.ip}, comp=${f.nearbyCompetitors}) -> Phân khu vắng [${pickZ + 1}/16] (${reason})`);
      fetchDevice(f.ip, `/cmd?action=set_devias_zone&zone=${pickZ}`, 2500).catch(() => {});
    }
  }
  return { serverMoves, zoneMoves };
}

setInterval(() => {
  rebalanceFreeServersAndZones({ forceServerHop: false, reason: 'periodic' }).catch(() => {});
}, 120 * 1000);

app.post('/api/cluster/rebalance_free_servers', async (req, res) => {
  try {
    await pollActiveDevices();
    const force = req.body?.force !== false;
    const result = await rebalanceFreeServersAndZones({ forceServerHop: force, reason: 'manual' });
    res.json({ success: true, ...result });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.get('/api/hotspots', (req, res) => {
  res.json({
    success: true,
    total: clusterHotspots.length,
    hotspots: getTopClusterHotspotsForSync(100)
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`====================================================`);
  console.log(`🚀 ROL Farm Cluster Management Server running at:`);
  console.log(`   http://localhost:${PORT}`);
  console.log(`   http://192.168.31.197:${PORT}`);
  console.log(`====================================================`);
});
