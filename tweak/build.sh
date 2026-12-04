#!/bin/zsh
# Script bien dich ROLAutoPlay Tweak cho iOS 15 Rootless

cd "$(dirname "$0")"

export THEOS=~/theos
export THEOS_PACKAGE_SCHEME=rootless

echo "=== DANG BIEN DICH ROLAUTOPLAY TWEAK ==="
make clean
make package

if [ $? -eq 0 ]; then
    echo "--------------------------------------------------------"
    echo "=== BIEN DICH THANH CONG! File .deb nam trong thu muc packages/ ==="
    ls -la packages/*.deb
else
    echo "--------------------------------------------------------"
    echo "Loi bien dich. Vui long kiem tra log o tren."
fi
