#!/bin/bash
# ==============================================================================
# Script tự động nhận diện và cài đặt gói All-in-One (Tweak trong game + App
# ROL Proxy ngoài game + rol_sysproxy + rol_watchdog) lên máy kết nối qua USB
# Sử dụng: ./scripts/deploy_usb.sh [duong_dan_file.deb]
# ==============================================================================

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEB_FILE="${1:-$REPO_ROOT/rolauto.deb}"
LOCAL_PORT=22222
SSH_OPTS="-o ConnectTimeout=6 -o ServerAliveInterval=3 -o ServerAliveCountMax=2 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o PreferredAuthentications=password -o PubkeyAuthentication=no"

if [ ! -f "$DEB_FILE" ]; then
    echo "❌ Không tìm thấy file $DEB_FILE! Vui lòng build trước (cd tweak && make package FINALPACKAGE=1)."
    exit 1
fi

echo "🔍 Đang kiểm tra thiết bị cắm qua cổng USB..."

# 1. Lấy danh sách UDID từ idevice_id
UDID=$(/opt/homebrew/bin/idevice_id -l 2>/dev/null | head -n 1)

if [ -z "$UDID" ]; then
    echo "⚠️  Chưa phát hiện thiết bị nào qua usbmux/cổng USB!"
    echo "👉 Vui lòng kiểm tra:"
    echo "   1. Bấm 'Allow' (Cho phép) trên thông báo 'Allow accessory to connect?' của Mac."
    echo "   2. Mở khóa màn hình iPhone và bấm 'Tin cậy máy tính này' (Trust This Computer)."
    echo "   3. Đảm bảo cáp Lightning/Type-C có truyền dữ liệu (data sync)."
    echo ""
    echo "⏳ Đang lắng nghe cổng USB, cắm hoặc mở khóa máy để tự động cài đặt (Ctrl+C để thoát)..."
    
    while [ -z "$UDID" ]; do
        sleep 2
        UDID=$(/opt/homebrew/bin/idevice_id -l 2>/dev/null | head -n 1)
    done
fi

echo "✅ Phát hiện iPhone cắm qua USB! UDID: $UDID"
DEVICE_NAME=$(/opt/homebrew/bin/ideviceinfo -u "$UDID" -k DeviceName 2>/dev/null || echo "iPhone")
echo "📱 Tên thiết bị: $DEVICE_NAME"

# 2. Khởi tạo iproxy chuyển tiếp cổng 22 qua USB
pkill -f "iproxy ${LOCAL_PORT}:22" 2>/dev/null || true
/opt/homebrew/bin/iproxy "$LOCAL_PORT:22" -u "$UDID" >/dev/null 2>&1 &
IPROXY_PID=$!
trap 'kill -9 "$IPROXY_PID" 2>/dev/null || true' EXIT
sleep 2

# 3. Truyền file .deb qua SSH stdin stream (ổn định hơn scp trên OpenSSH iOS)
echo "📦 Đang nạp gói All-in-One ($(basename "$(readlink "$DEB_FILE" 2>/dev/null || echo "$DEB_FILE")")) vào máy..."
sshpass -p '1' ssh $SSH_OPTS -p "$LOCAL_PORT" mobile@localhost 'cat > /tmp/rolauto.deb' < "$DEB_FILE"
if [ $? -ne 0 ]; then
    echo "❌ Lỗi kết nối SSH qua USB. Hãy đảm bảo máy đã Jailbreak (Dopamine), OpenSSH đang bật (port 22) và mật khẩu là '1'."
    exit 1
fi

echo "⚙️  Đang cài đặt gói All-in-One (Tweak + ROLControl.app + rol_sysproxy + rol_watchdog) qua dpkg..."
sshpass -p '1' ssh $SSH_OPTS -p "$LOCAL_PORT" mobile@localhost "
    export PATH=/var/jb/usr/bin:/var/jb/bin:/usr/bin:/bin:/usr/sbin:/sbin
    echo '1' | sudo -S dpkg -i /tmp/rolauto.deb
    rm -f /tmp/rolauto.deb
    dpkg -s com.blue.rolautoplay | grep -E '^(Package|Version|Status):'
    ls -lh /var/jb/Applications/ROLControl.app/ROLControl /var/jb/usr/bin/rol_sysproxy /var/jb/usr/bin/rol_watchdog.sh
    ps aux | grep -E 'rol_sysproxy|rol_watchdog' | grep -v grep || true
    killall -9 RealmofLegends 2>/dev/null || true
    sleep 2
    /var/jb/usr/bin/uiopen --bundleid app.realmoflegends.game 2>/dev/null || true
"

echo "🎉 Cài đặt gói All-in-One lên máy USB ($DEVICE_NAME) thành công!"
