#!/bin/bash

SSH_USER="${SSH_USER:-mobile}"
SSH_PASS="${SSH_PASS:-1}"
SSHPASS_CMD="sshpass -p $SSH_PASS"
SSH_OPTS="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=10 -o NumberOfPasswordPrompts=1 -o PreferredAuthentications=password -o PubkeyAuthentication=no"
SSH_OPTS_KBD="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=10 -o NumberOfPasswordPrompts=1 -o PreferredAuthentications=keyboard-interactive,password -o PubkeyAuthentication=no"

export THEOS="${THEOS:-/Users/chungtv/theos}"

if [[ "${SKIP_BUILD:-0}" != "1" ]]; then
  echo "🏗️ Building latest tweak package..."
  cd /Users/chungtv/Desktop/ROLiOsAuto/tweak
  make package FINALPACKAGE=1 -j4 || { echo "❌ Build thất bại!"; exit 1; }
fi

# Locate the NEWEST .deb by modification time
DEB=$(ls -t /Users/chungtv/Desktop/ROLiOsAuto/tweak/packages/*.deb 2>/dev/null | head -n1)
if [[ -z "$DEB" ]]; then
  echo "❌ Không tìm thấy file .deb. Build thất bại?"
  exit 1
fi
echo "📦 Using package: $DEB"

cd /Users/chungtv/Desktop/ROLiOsAuto

if [[ -n "${TARGET_IPS:-}" ]]; then
  IPS="$TARGET_IPS"
else
  # Trigger a LAN scan via the cluster manager API (POST /api/scan)
  echo "🔍 Scanning LAN for ROL devices..."
  curl -s -X POST http://localhost:3000/api/scan > /dev/null 2>&1 || true

  # Scan active LAN subnet (port 22 & 8888) and merge with cluster_config.json
  IPS=$(python3 - <<'PY'
import socket, concurrent.futures, json, subprocess, re

my_ip = ""
try:
    out = subprocess.check_output(["ifconfig", "en0"], stderr=subprocess.DEVNULL).decode()
    m = re.search(r"inet (\d+\.\d+\.\d+\.\d+)", out)
    if m:
        my_ip = m.group(1)
except Exception:
    pass

subnet = ".".join(my_ip.split(".")[:3]) if my_ip else "192.168.31"
try:
    with open("cluster_manager/cluster_config.json") as f:
        cfg = json.load(f)
    if cfg.get("subnet"):
        subnet = cfg["subnet"]
except Exception:
    cfg = {}

candidates = set()
for i in range(2, 255):
    ip = f"{subnet}.{i}"
    if ip != my_ip:
        candidates.add(ip)
for c in cfg.get("clusters", []):
    for d in c.get("devices", []):
        candidates.add(d)

def probe(ip):
    ssh_ok = False
    rol_ok = False
    for port, to in [(22, 0.7), (8888, 0.5)]:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(to)
        try:
            if s.connect_ex((ip, port)) == 0:
                if port == 22:
                    ssh_ok = True
                else:
                    rol_ok = True
        except Exception:
            pass
        finally:
            s.close()
    return ip if ssh_ok else None

live = []
with concurrent.futures.ThreadPoolExecutor(max_workers=64) as ex:
    for r in ex.map(probe, sorted(candidates)):
        if r:
            live.append(r)

for ip in sorted(live, key=lambda x: tuple(int(p) for p in x.split("."))):
    print(ip)
PY
  )
fi

if [[ -z "$IPS" ]]; then
  echo "❌ Không tìm thấy thiết bị nào mở SSH trong mạng LAN."
  exit 1
fi

echo ""
echo "📱 Danh sách thiết bị tìm thấy trong LAN sẽ deploy:"
echo "$IPS" | while read ip; do echo "   • $ip"; done
echo ""

SUCCESS=0
FAIL=0
FAIL_IPS=""

for ip in $IPS; do
  echo "🔧 Deploying to $ip ..."
  if ($SSHPASS_CMD scp $SSH_OPTS "$DEB" $SSH_USER@"$ip":/tmp/rolauto.deb 2>&1 && \
      $SSHPASS_CMD ssh $SSH_OPTS $SSH_USER@"$ip" \
        "export PATH=/var/jb/usr/bin:/var/jb/bin:\$PATH; echo '$SSH_PASS' | sudo -S dpkg -i /tmp/rolauto.deb && echo '$SSH_PASS' | sudo -S rm -f /tmp/rolauto.deb && (echo '$SSH_PASS' | sudo -S killall -9 RealmofLegends 2>/dev/null || true)" 2>&1) || \
     ($SSHPASS_CMD scp $SSH_OPTS_KBD "$DEB" $SSH_USER@"$ip":/tmp/rolauto.deb 2>&1 && \
      $SSHPASS_CMD ssh $SSH_OPTS_KBD $SSH_USER@"$ip" \
        "export PATH=/var/jb/usr/bin:/var/jb/bin:\$PATH; echo '$SSH_PASS' | sudo -S dpkg -i /tmp/rolauto.deb && echo '$SSH_PASS' | sudo -S rm -f /tmp/rolauto.deb && (echo '$SSH_PASS' | sudo -S killall -9 RealmofLegends 2>/dev/null || true)" 2>&1); then
    echo "   ✅ $ip — Thành công"
    SUCCESS=$((SUCCESS+1))
  elif sshpass -p alpine scp $SSH_OPTS "$DEB" root@"$ip":/tmp/rolauto.deb 2>&1 && \
       sshpass -p alpine ssh $SSH_OPTS root@"$ip" \
       "export PATH=/var/jb/usr/bin:/var/jb/bin:\$PATH; dpkg -i /tmp/rolauto.deb && rm -f /tmp/rolauto.deb && (killall -9 RealmofLegends 2>/dev/null || true)" 2>&1; then
    echo "   ✅ $ip — Thành công (root/alpine)"
    SUCCESS=$((SUCCESS+1))
  elif sshpass -p 1 scp $SSH_OPTS "$DEB" root@"$ip":/tmp/rolauto.deb 2>&1 && \
       sshpass -p 1 ssh $SSH_OPTS root@"$ip" \
       "export PATH=/var/jb/usr/bin:/var/jb/bin:\$PATH; dpkg -i /tmp/rolauto.deb && rm -f /tmp/rolauto.deb && (killall -9 RealmofLegends 2>/dev/null || true)" 2>&1; then
    echo "   ✅ $ip — Thành công (root/1)"
    SUCCESS=$((SUCCESS+1))
  else
    echo "   ❌ $ip — Thất bại"
    FAIL=$((FAIL+1))
    FAIL_IPS="$FAIL_IPS $ip"
  fi
done

echo ""
echo "============================================"
echo "✅ Deploy thành công: $SUCCESS thiết bị"
if [[ $FAIL -gt 0 ]]; then
  echo "❌ Deploy thất bại:  $FAIL thiết bị:$FAIL_IPS"
fi
echo "============================================"
