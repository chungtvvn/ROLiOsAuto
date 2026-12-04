# ROLiOsAuto

All-in-One iOS Rootless Tweak (`ROLAutoPlay`), Companion Control App (`ROLControl.app`), System Proxy/Watchdog Daemons (`rol_sysproxy`, `rol_watchdog.sh`), and Web Cluster Manager (`cluster_manager`) for **Realm of Legends** on jailbroken iOS 15+ (`arm64` / `rootless`).

## Install via Sileo (Rootless `iphoneos-arm64`)

1. Open **Sileo** → **Sources** → tap **`+`** and add:
   ```text
   https://chungtvvn.github.io/ROLiOsAuto/
   ```
   Or open directly on your jailbroken iOS device: `sileo://source/https://chungtvvn.github.io/ROLiOsAuto/`
2. Search for **`ROLAutoPlay Pro`** (`com.blue.rolautoplay`) and tap **Get** → **Queue** → **Confirm**.

## Project Structure

- `tweak/` — Main Logos/Objective-C++ tweak (`Tweak.xm`), Theos `Makefile`, and Debian rootless packaging (`layout/DEBIAN/`). Builds `com.blue.rolautoplay_*.deb` and symlinks `../rolauto.deb`.
  - In-game Web HUD / HTTP Control API on port `:8888`
  - Auto-combat, pathfinding & quest automation (Beginner Patrol, Hunt/Farm, Q150 auto-transfer, Vault/Trade orchestration)
  - Packet guard & device-profile randomization
  - Selective farm loot filtering (Jewels & Precious items) and cluster sync
- `rol_control/` — Native iOS companion UI & daemon built automatically during `make package`:
  - `ROLControlApp.mm` — SpringBoard app (`/var/jb/Applications/ROLControl.app`) to configure SOCKS5 proxy (`host:port:user:pass`), switch proxy mode (`off` / `system` / `game`), inspect proxy IP/health, and manage device identity/watchdog.
  - `rol_sysproxy.mm` — Root daemon (`com.blue.rolsysproxy`) managing local HTTP-to-SOCKS5 relay (`127.0.0.1:10808`), automatic Wi-Fi proxy switching (for OAuth login vs. in-game SOCKS5 hook), and device smoothness optimizations.
- `scripts/` — Watchdog daemon & deployment utilities:
  - `rol_watchdog.sh` / `com.blue.rolwatchdog.plist` — Monitors app health, auto-relaunch, and scheduled maintenance/rest intervals.
  - `deploy_usb.sh` — Deploy `.deb` over USB via `idevice_id` + `iproxy`.
- `cluster_manager/` — Node.js + Express dashboard (`server.js`, `public/`) running on port `:3000` to scan LAN iOS devices, push global/per-device SOCKS5 settings, coordinate party/trade/Q150 mule handoffs, and aggregate farm telemetry.
- `deploy_all.sh` — Builds the latest `.deb` with Theos and deploys it over SSH across all active LAN devices.
- `config/settings.json` — Default map patrol, safe zone, merchant, and UI reference coordinates.

## Prerequisites (macOS Build Host)

- [Theos](https://theos.dev/) (`THEOS=~/theos`, rootless `arm64`, iOS 15+ SDK)
- Xcode Command Line Tools (`clang++`, `xcrun`), `ldid`
- `node` >= 18 (for `cluster_manager/`)
- `libimobiledevice` (`idevice_id`, `iproxy`), `sshpass` (for USB/LAN deployment)
- Jailbroken iOS device (Rootless, e.g., Dopamine / ElleKit `ellekit >= 1.2`) with OpenSSH installed

## Build & Package

```bash
cd tweak
export THEOS=~/theos
export THEOS_PACKAGE_SCHEME=rootless
make package -j4
```

`before-stage::` in `tweak/Makefile` automatically compiles `rol_control/` (`ROLControl.app` + `rol_sysproxy`) and stages `rol_watchdog.sh` and LaunchDaemons into the `.deb`.

### Publish / Update Sileo APT Repository (`gh-pages`)

```bash
./scripts/publish_sileo_repo.sh
```

## Deploy

### LAN Mass Deploy

```bash
./deploy_all.sh
```

### USB Single-Device Deploy

```bash
./scripts/deploy_usb.sh
```

## Cluster Manager Setup

```bash
cd cluster_manager
cp cluster_config.example.json cluster_config.json
npm install
node server.js
```

Open `http://localhost:3000` to manage connected devices, SOCKS5 proxies, and cluster trade targets.

> Live configuration files (`cluster_manager/cluster_config.json`, `daily_reports.json`), compiled binaries, and `.ipa`/`.deb` archives are excluded via `.gitignore`.
