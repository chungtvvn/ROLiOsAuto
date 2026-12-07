TARGET := iphone:clang:latest:15.0
ARCHS := arm64
THEOS_PACKAGE_SCHEME := rootless

include $(THEOS)/makefiles/common.mk

TWEAK_NAME := ROLAutoPlay

ROLAutoPlay_FILES := Tweak.xm
ROLAutoPlay_CFLAGS := -fobjc-arc -Wno-error -I../include
ROLAutoPlay_FRAMEWORKS := UIKit Foundation CoreGraphics QuartzCore Security AuthenticationServices SafariServices WebKit
ROLAutoPlay_LIBRARIES := substrate

include $(THEOS_MAKE_PATH)/tweak.mk

# Tự động biên dịch & gộp App ngoài game (ROLControl.app), Daemon Proxy (rol_sysproxy) và Watchdog (rol_watchdog.sh)
# thành 1 gói .deb All-in-One duy nhất mỗi khi chạy `make package`!
before-stage::
	@echo "==> Đồng bộ App ngoài game (ROLControl.app), rol_sysproxy, ROLSafariAuth và rol_watchdog.sh vào gói All-in-One..."
	@bash safari_auth/build.sh
	@if [ ! -x ../rol_control/build/ROLControl.app/ROLControl ] || [ ! -x ../rol_control/build/rol_sysproxy ] || \
	    [ ../rol_control/ROLControlApp.mm -nt ../rol_control/build/ROLControl.app/ROLControl ] || \
	    [ ../rol_control/rol_sysproxy.mm -nt ../rol_control/build/rol_sysproxy ] || \
	    [ ../rol_control/Info.plist -nt ../rol_control/build/ROLControl.app/Info.plist ]; then \
	    (cd ../rol_control && bash ./build.sh); \
	fi
	@mkdir -p layout/Applications/ROLControl.app layout/usr/bin layout/Library/LaunchDaemons layout/DEBIAN
	@rm -rf layout/Applications/ROLControl.app/*
	@cp -a ../rol_control/build/ROLControl.app/. layout/Applications/ROLControl.app/
	@cp -f ../rol_control/build/rol_sysproxy layout/usr/bin/rol_sysproxy
	@cp -f ../scripts/rol_watchdog.sh layout/usr/bin/rol_watchdog.sh
	@cp -f ../rol_control/com.blue.rolsysproxy.plist layout/Library/LaunchDaemons/com.blue.rolsysproxy.plist
	@cp -f ../scripts/com.blue.rolwatchdog.plist layout/Library/LaunchDaemons/com.blue.rolwatchdog.plist
	@find layout -name '.DS_Store' -delete
	@chmod 0755 layout/Applications/ROLControl.app/ROLControl layout/usr/bin/rol_sysproxy layout/usr/bin/rol_watchdog.sh layout/DEBIAN/postinst layout/DEBIAN/prerm layout/DEBIAN/postrm
	@chmod 0644 layout/Library/LaunchDaemons/com.blue.rolsysproxy.plist layout/Library/LaunchDaemons/com.blue.rolwatchdog.plist layout/Applications/ROLControl.app/Info.plist

after-package::
	@ln -sf "tweak/packages/$(notdir $(_THEOS_DEB_PACKAGE_FILENAME))" ../rolauto.deb
	@echo "==> Đã cập nhật symlink ../rolauto.deb -> tweak/packages/$(notdir $(_THEOS_DEB_PACKAGE_FILENAME))"

after-install::
	install.exec "killall -9 RealmofLegends 2>/dev/null || true"
