#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
SDK="${IPHONEOS_SDK:-/Users/chungtv/theos/sdks/iPhoneOS16.5.sdk}"
LDID="$(command -v ldid || echo /opt/homebrew/bin/ldid)"
OUT_DIR="$DIR/../layout/Library/MobileSubstrate/DynamicLibraries"

mkdir -p "$OUT_DIR"

clang++ -arch arm64 \
    -isysroot "$SDK" \
    -miphoneos-version-min=15.0 \
    -fobjc-arc \
    -O2 \
    -Wall -Wno-deprecated-declarations \
    -dynamiclib \
    -install_name /var/jb/Library/MobileSubstrate/DynamicLibraries/ROLSafariAuth.dylib \
    -framework Foundation \
    -framework UIKit \
    -framework WebKit \
    "$DIR/ROLSafariAuth.mm" \
    -o "$OUT_DIR/ROLSafariAuth.dylib"

"$LDID" -S "$OUT_DIR/ROLSafariAuth.dylib"
cp -f "$DIR/ROLSafariAuth.plist" "$OUT_DIR/ROLSafariAuth.plist"
chmod 0755 "$OUT_DIR/ROLSafariAuth.dylib"
chmod 0644 "$OUT_DIR/ROLSafariAuth.plist"
echo "✅ Built ROLSafariAuth.dylib ($(du -h "$OUT_DIR/ROLSafariAuth.dylib" | awk '{print $1}'))"
