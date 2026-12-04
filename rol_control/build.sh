#!/bin/bash
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
SDK="$(xcrun --sdk iphoneos --show-sdk-path 2>/dev/null || ls -d /Users/chungtv/theos/sdks/iPhoneOS*.sdk | sort -V | tail -n 1)"
LDID="$(which ldid 2>/dev/null || echo /Users/chungtv/theos/toolchain/linux/iphone/bin/ldid)"
if [ ! -x "$LDID" ]; then LDID="/opt/homebrew/bin/ldid"; fi

echo "Using SDK: $SDK"
echo "Using LDID: $LDID"

mkdir -p "$DIR/build/ROLControl.app"

# 1. Generate clean shield/proxy App Icons (120x120 & 180x180)
python3 - <<'PY'
import zlib, struct, math, os

def make_png(path, size):
    rows = []
    cx, cy = size / 2.0, size / 2.0
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            # Gradient dark navy background
            t = (x + y) / (2.0 * size)
            r = int(15 + 15 * t)
            g = int(23 + 35 * t)
            b = int(42 + 60 * t)
            # Shield / circle ring in cyan + emerald
            dx = (x - cx) / (size * 0.40)
            dy = (y - cy) / (size * 0.40)
            d = math.hypot(dx, dy)
            if 0.72 <= d <= 0.92:
                r, g, b = 56, 189, 248  # cyan ring
            elif d < 0.72:
                # Inner emerald glow / letter R shape
                nx, ny = (x - cx) / (size * 0.28), (y - cy) / (size * 0.28)
                in_r = (
                    (-0.55 <= nx <= -0.25 and -0.65 <= ny <= 0.65) or
                    (-0.55 <= nx <= 0.35 and -0.65 <= ny <= -0.35) or
                    (-0.55 <= nx <= 0.35 and -0.10 <= ny <= 0.15) or
                    (0.10 <= nx <= 0.45 and -0.65 <= ny <= 0.15 and math.hypot(nx-0.10, (ny+0.25)*1.1) <= 0.42) or
                    (ny >= 0.05 and ny <= 0.65 and abs((nx - 0.0) - (ny - 0.05) * 0.85) <= 0.18)
                )
                if in_r:
                    r, g, b = 34, 197, 94  # emerald R
                else:
                    r, g, b = 18, 28, 52
            row.extend([r, g, b, 255])
        rows.append(bytes(row))
    raw = b"".join(rows)
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)

base = os.path.abspath("build/ROLControl.app")
make_png(os.path.join(base, "AppIcon60x60@2x.png"), 120)
make_png(os.path.join(base, "AppIcon60x60@3x.png"), 180)
PY

# 2. Build rol_sysproxy (root daemon)
clang++ -arch arm64 -isysroot "$SDK" -miphoneos-version-min=15.0 \
  -fobjc-arc -O2 -Wall -Wno-deprecated-declarations \
  -framework Foundation -framework SystemConfiguration \
  "$DIR/rol_sysproxy.mm" -o "$DIR/build/rol_sysproxy"

"$LDID" -S"$DIR/entitlements_daemon.plist" "$DIR/build/rol_sysproxy"

# 3. Build ROLControl.app (external GUI app)
clang++ -arch arm64 -isysroot "$SDK" -miphoneos-version-min=15.0 \
  -fobjc-arc -O2 -Wall -Wno-deprecated-declarations \
  -framework UIKit -framework Foundation -framework QuartzCore \
  "$DIR/ROLControlApp.mm" -o "$DIR/build/ROLControl.app/ROLControl"

cp "$DIR/Info.plist" "$DIR/build/ROLControl.app/Info.plist"
"$LDID" -S"$DIR/entitlements_app.plist" "$DIR/build/ROLControl.app/ROLControl"

echo "✅ Built rol_sysproxy and ROLControl.app successfully!"
ls -lh "$DIR/build/rol_sysproxy" "$DIR/build/ROLControl.app/ROLControl"
