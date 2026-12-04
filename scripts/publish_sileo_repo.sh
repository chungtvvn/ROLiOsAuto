#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO_URL="https://chungtvvn.github.io/ROLiOsAuto"
REMOTE_URL="$(git -C "$REPO_ROOT" remote get-url origin)"

DEB_PATH="${1:-}"
if [[ -z "$DEB_PATH" ]]; then
  DEB_PATH="$(ls -t "$REPO_ROOT"/tweak/packages/*.deb 2>/dev/null | head -n1 || true)"
fi
if [[ -z "$DEB_PATH" || ! -f "$DEB_PATH" ]]; then
  echo "❌ Không tìm thấy file .deb để xuất bản lên Sileo repo."
  exit 1
fi

echo "📦 Đóng gói Sileo APT Repository từ: $DEB_PATH"

STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/rol_sileo_repo.XXXXXX")"
trap 'rm -rf "$STAGE_DIR"' EXIT

mkdir -p "$STAGE_DIR/debs" "$STAGE_DIR/depictions"
DEB_BASENAME="$(basename "$DEB_PATH")"
cp -f "$DEB_PATH" "$STAGE_DIR/debs/$DEB_BASENAME"
touch "$STAGE_DIR/.nojekyll"

python3 - "$STAGE_DIR" "$DEB_BASENAME" "$REPO_URL" <<'PY'
import bz2
import datetime
import gzip
import hashlib
import html
import io
import json
import lzma
import os
import struct
import sys
import tarfile
import zlib

stage_dir, deb_basename, repo_url = sys.argv[1], sys.argv[2], sys.argv[3].rstrip("/")
deb_path = os.path.join(stage_dir, "debs", deb_basename)

def read_deb_control(path: str) -> str:
    with open(path, "rb") as f:
        magic = f.read(8)
        if magic != b"!<arch>\n":
            raise RuntimeError(f"Invalid .deb ar header in {path}")
        while True:
            hdr = f.read(60)
            if not hdr or len(hdr) < 60:
                break
            name = hdr[0:16].decode("ascii", errors="ignore").strip()
            if name.endswith("/"):
                name = name[:-1]
            size = int(hdr[48:58].decode("ascii").strip())
            data = f.read(size)
            if size % 2 == 1:
                f.read(1)
            if name.startswith("control.tar"):
                if name.endswith(".xz") or name.endswith(".lzma"):
                    raw = lzma.decompress(data)
                    tf = tarfile.open(fileobj=io.BytesIO(raw), mode="r:")
                elif name.endswith(".bz2"):
                    raw = bz2.decompress(data)
                    tf = tarfile.open(fileobj=io.BytesIO(raw), mode="r:")
                elif name.endswith(".gz"):
                    tf = tarfile.open(fileobj=io.BytesIO(data), mode="r:gz")
                else:
                    tf = tarfile.open(fileobj=io.BytesIO(data), mode="r:*")
                for member in tf.getmembers():
                    mname = member.name.lstrip("./")
                    if mname == "control":
                        extracted = tf.extractfile(member)
                        if extracted is None:
                            break
                        return extracted.read().decode("utf-8").strip()
    raise RuntimeError(f"control member not found in {path}")

def parse_control_fields(ctrl_text: str) -> dict:
    fields = {}
    cur_key = None
    for line in ctrl_text.splitlines():
        if not line.strip():
            continue
        if line[0] in (" ", "\t") and cur_key:
            fields[cur_key] += "\n" + line
        elif ":" in line:
            k, v = line.split(":", 1)
            cur_key = k.strip()
            fields[cur_key] = v.strip()
    return fields

def file_hashes(data: bytes):
    return (
        hashlib.md5(data).hexdigest(),
        hashlib.sha1(data).hexdigest(),
        hashlib.sha256(data).hexdigest(),
    )

def write_png_rgba(out_path: str, w: int, h: int, pixel_fn):
    raw_rows = bytearray()
    for y in range(h):
        raw_rows.append(0)
        for x in range(w):
            r, g, b, a = pixel_fn(x, y, w, h)
            raw_rows.extend((r & 255, g & 255, b & 255, a & 255))

    def chunk(tag: bytes, payload: bytes) -> bytes:
        return (
            struct.pack(">I", len(payload))
            + tag
            + payload
            + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), 9)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")
    with open(out_path, "wb") as fp:
        fp.write(png)

def icon_pixel(x, y, w, h):
    cx, cy = (w - 1) * 0.5, (h - 1) * 0.5
    dx, dy = x - cx, y - cy
    dist = (dx * dx + dy * dy) ** 0.5
    # Rounded square mask
    margin = 4.0
    rx = max(0.0, abs(dx) - (w * 0.5 - 24.0))
    ry = max(0.0, abs(dy) - (h * 0.5 - 24.0))
    corner_d = (rx * rx + ry * ry) ** 0.5
    if corner_d > 20.0:
        return (0, 0, 0, 0)
    # Dark navy background + neon cyan ring + glowing diamond core
    r, g, b = 12, 20, 38
    if abs(dist - 44.0) <= 4.2:
        return (0, 228, 255, 255)
    if abs(dx) + abs(dy) <= 22.0:
        t = 1.0 - (abs(dx) + abs(dy)) / 22.0
        return (int(20 + 60 * t), int(210 + 45 * t), 255, 255)
    glow = max(0.0, 1.0 - dist / 56.0)
    return (int(r + 14 * glow), int(g + 46 * glow), int(b + 82 * glow), 255)

def banner_pixel(x, y, w, h):
    tx = x / max(1, w - 1)
    ty = y / max(1, h - 1)
    r = int(10 + 18 * (1.0 - ty) + 22 * tx)
    g = int(18 + 52 * (1.0 - ty) + 40 * tx)
    b = int(36 + 88 * (1.0 - ty) + 65 * tx)
    # Subtle diagonal neon accent bar
    diag = abs((x - w * 0.72) + (y - h * 0.5) * 0.85)
    if diag < 6.0:
        return (0, 225, 255, 255)
    if diag < 26.0 and diag > 18.0:
        return (28, 160, 230, 255)
    return (min(255, r), min(255, g), min(255, b), 255)

write_png_rgba(os.path.join(stage_dir, "CydiaIcon.png"), 128, 128, icon_pixel)
write_png_rgba(os.path.join(stage_dir, "Banner.png"), 960, 320, banner_pixel)

ctrl_raw = read_deb_control(deb_path)
ctrl_fields = parse_control_fields(ctrl_raw)
pkg_id = ctrl_fields.get("Package", "com.blue.rolautoplay")
pkg_name = ctrl_fields.get("Name", "ROLAutoPlay Pro")
pkg_ver = ctrl_fields.get("Version", "1.1.0")
pkg_desc = ctrl_fields.get("Description", "Realm of Legends Rootless AutoPlay")

with open(deb_path, "rb") as df:
    deb_bytes = df.read()
deb_md5, deb_sha1, deb_sha256 = file_hashes(deb_bytes)
deb_size = len(deb_bytes)

# Ensure Icon and SileoDepiction are present in Packages entry
extra_lines = []
if "Icon" not in ctrl_fields:
    extra_lines.append(f"Icon: {repo_url}/CydiaIcon.png")
if "SileoDepiction" not in ctrl_fields:
    extra_lines.append(f"SileoDepiction: {repo_url}/depictions/{pkg_id}.json")

packages_entry = "\n".join(
    [ctrl_raw]
    + extra_lines
    + [
        f"Filename: ./debs/{deb_basename}",
        f"Size: {deb_size}",
        f"MD5sum: {deb_md5}",
        f"SHA1: {deb_sha1}",
        f"SHA256: {deb_sha256}",
        "",
        "",
    ]
)
packages_bytes = packages_entry.encode("utf-8")
packages_gz = gzip.compress(packages_bytes, compresslevel=9, mtime=0)
packages_bz2 = bz2.compress(packages_bytes, compresslevel=9)
packages_xz = lzma.compress(packages_bytes, format=lzma.FORMAT_XZ, preset=9)

index_files = {
    "Packages": packages_bytes,
    "Packages.gz": packages_gz,
    "Packages.bz2": packages_bz2,
    "Packages.xz": packages_xz,
}
for fname, fbytes in index_files.items():
    with open(os.path.join(stage_dir, fname), "wb") as fp:
        fp.write(fbytes)

now_utc = datetime.datetime.now(datetime.timezone.utc).strftime("%a, %d %b %Y %H:%M:%S +0000")
md5_lines, sha1_lines, sha256_lines = [], [], []
for fname in ("Packages", "Packages.gz", "Packages.bz2", "Packages.xz"):
    b = index_files[fname]
    m5, s1, s256 = file_hashes(b)
    sz = len(b)
    md5_lines.append(f" {m5} {sz:8d} {fname}")
    sha1_lines.append(f" {s1} {sz:8d} {fname}")
    sha256_lines.append(f" {s256} {sz:8d} {fname}")

release_text = "\n".join(
    [
        "Origin: ROLAutoPlay Official Repo",
        "Label: ROLAutoPlay",
        "Suite: stable",
        "Version: 1.0",
        "Codename: ios",
        "Architectures: iphoneos-arm64 iphoneos-arm",
        "Components: main",
        "Description: Official Rootless Sileo/Zebra APT Repository for ROLAutoPlay Pro (Realm of Legends iOS 15+)",
        f"Date: {now_utc}",
        "MD5Sum:",
        *md5_lines,
        "SHA1:",
        *sha1_lines,
        "SHA256:",
        *sha256_lines,
        "",
    ]
)
with open(os.path.join(stage_dir, "Release"), "w", encoding="utf-8") as fp:
    fp.write(release_text)

featured = {
    "class": "FeaturedBannersView",
    "itemSize": "{296, 148}",
    "itemCornerRadius": 12,
    "banners": [
        {
            "url": f"{repo_url}/Banner.png",
            "title": pkg_name,
            "package": pkg_id,
            "hideShadow": False,
        }
    ],
}
with open(os.path.join(stage_dir, "sileo-featured.json"), "w", encoding="utf-8") as fp:
    json.dump(featured, fp, indent=2, ensure_ascii=False)

depiction = {
    "minVersion": "0.4",
    "headerImage": f"{repo_url}/Banner.png",
    "tintColor": "#00D8FF",
    "class": "DepictionTabView",
    "tabs": [
        {
            "tabname": "Chi tiết",
            "class": "DepictionStackView",
            "views": [
                {
                    "class": "DepictionSubheaderView",
                    "title": f"{pkg_name} v{pkg_ver} (Rootless arm64)",
                    "useBoldText": True,
                },
                {
                    "class": "DepictionMarkdownView",
                    "markdown": (
                        "**ROLAutoPlay Pro** là bộ Tweak All-in-One dành cho **Realm of Legends** trên iOS Jailbreak Rootless (`iOS 15.0+`, Dopamine / ElleKit / Palera1n):\n\n"
                        "- **Auto Farm & Tuần tra đa bãi thông minh**: Devias 3/4, Lost Tower, Atlans 1/2/3, tự né bãi đông và đánh quái xuyên cung đường.\n"
                        "- **Tối ưu ELF Chuẩn Xác & KS Tốc Độ Cao**: Mở khóa xác nhận sát thương đa mục tiêu (`SendMultiAttack`), chuẩn hoá tầm bắn `<= 5.8` ô, ưu tiên góc quạt xuyên nhiều quái.\n"
                        "- **Giao diện Siêu Mượt & Ổn Định**: Chống chồng chéo HUD/IMGUI khi đổi server, cuộn mượt trên mọi kích cỡ màn hình.\n"
                        "- **Kèm sẵn App `ROL Proxy` (`ROLControl.app`) & Watchdog Daemon**: Quản lý SOCKS5 Proxy theo thiết bị và tự động khôi phục kết nối."
                    ),
                },
                {"class": "DepictionSeparatorView"},
                {"class": "DepictionHeaderView", "title": "Thông tin gói"},
                {"class": "DepictionTableTextView", "title": "Phiên bản", "text": pkg_ver},
                {"class": "DepictionTableTextView", "title": "Kiến trúc", "text": "iphoneos-arm64 (Rootless /var/jb)"},
                {"class": "DepictionTableTextView", "title": "Hỗ trợ iOS", "text": "iOS 15.0 – 17.x"},
                {"class": "DepictionTableTextView", "title": "Tác giả", "text": "chungtvvn"},
            ],
        },
        {
            "tabname": "Nhật ký",
            "class": "DepictionStackView",
            "views": [
                {
                    "class": "DepictionSubheaderView",
                    "title": f"Phiên bản {pkg_ver}",
                    "useBoldText": True,
                },
                {
                    "class": "DepictionMarkdownView",
                    "markdown": (
                        "- Khắc phục triệt để hiện tượng chồng chéo giao diện HUD/IMGUI & bảng điều khiển gây crash game.\n"
                        "- Sửa lỗi ELF bắn trượt (`SendMultiAttack` + `RightButtonCast` + khóa tầm cung chuẩn server) và tăng tốc độ xoay bắn KS.\n"
                        "- Hỗ trợ cài đặt và cập nhật trực tiếp qua kho Sileo chính thức."
                    ),
                }
            ],
        },
    ],
}
with open(os.path.join(stage_dir, "depictions", f"{pkg_id}.json"), "w", encoding="utf-8") as fp:
    json.dump(depiction, fp, indent=2, ensure_ascii=False)

index_html = f"""<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{html.escape(pkg_name)} — Official Sileo Repo</title>
  <style>
    :root {{ color-scheme: dark; }}
    body {{
      margin: 0; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
      background: radial-gradient(circle at top, #102444 0%, #070d19 65%);
      color: #e9f4ff; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px;
    }}
    .card {{
      max-width: 540px; width: 100%; background: rgba(13, 23, 42, 0.92);
      border: 1px solid rgba(0, 216, 255, 0.35); border-radius: 18px; padding: 28px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
    }}
    .hdr {{ display: flex; align-items: center; gap: 16px; margin-bottom: 18px; }}
    .hdr img {{ width: 64px; height: 64px; border-radius: 16px; }}
    h1 {{ font-size: 22px; margin: 0 0 4px 0; color: #ffffff; }}
    .sub {{ font-size: 13px; color: #7dd8ff; }}
    p {{ font-size: 14px; line-height: 1.55; color: #bfd4ea; }}
    .url-box {{
      background: #060b14; border: 1px solid rgba(255,255,255,0.14); border-radius: 10px;
      padding: 11px 14px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 13px; color: #00e4ff; word-break: break-all; margin: 14px 0 20px;
    }}
    .btns {{ display: flex; flex-wrap: wrap; gap: 10px; }}
    .btn {{
      flex: 1 1 160px; text-align: center; text-decoration: none; font-weight: 600;
      font-size: 14px; padding: 12px 16px; border-radius: 11px; transition: opacity .15s;
    }}
    .btn:hover {{ opacity: 0.88; }}
    .sileo {{ background: linear-gradient(135deg, #00c6ff, #0072ff); color: #fff; }}
    .zebra {{ background: rgba(255,255,255,0.1); color: #e9f4ff; border: 1px solid rgba(255,255,255,0.18); }}
    .deb {{ background: rgba(0, 228, 255, 0.12); color: #5ce6ff; border: 1px solid rgba(0, 228, 255, 0.35); }}
    .meta {{ margin-top: 18px; font-size: 12px; color: #7e97b3; }}
  </style>
</head>
<body>
  <div class="card">
    <div class="hdr">
      <img src="CydiaIcon.png" alt="Icon" />
      <div>
        <h1>{html.escape(pkg_name)}</h1>
        <div class="sub">Kho Sileo Rootless chính thức (iphoneos-arm64) • v{html.escape(pkg_ver)}</div>
      </div>
    </div>
    <p>{html.escape(pkg_desc)}</p>
    <div class="url-box">{html.escape(repo_url)}/</div>
    <div class="btns">
      <a class="btn sileo" href="sileo://source/{html.escape(repo_url)}/">➕ Thêm vào Sileo</a>
      <a class="btn zebra" href="zbra://sources/add/{html.escape(repo_url)}/">➕ Thêm vào Zebra</a>
      <a class="btn deb" href="debs/{html.escape(deb_basename)}">⬇️ Tải trực tiếp .deb</a>
    </div>
    <div class="meta">Package ID: <code>{html.escape(pkg_id)}</code> • Size: {deb_size // 1024} KB • SHA256: <code>{deb_sha256[:16]}…</code></div>
  </div>
</body>
</html>
"""
with open(os.path.join(stage_dir, "index.html"), "w", encoding="utf-8") as fp:
    fp.write(index_html)

print(f"✅ Đã tạo metadata APT chuẩn Sileo cho {pkg_id} ({pkg_ver}) — {deb_size} bytes")
PY

echo "🚀 Đang đẩy nhánh gh-pages lên $REMOTE_URL ..."
(
  cd "$STAGE_DIR"
  git init -q
  git checkout --orphan gh-pages
  git add -A
  git -c user.name="chungtvvn" -c user.email="chungtvvn@users.noreply.github.com" \
    commit -q -m "Publish Sileo rootless repo (${DEB_BASENAME})"
  git push -f "$REMOTE_URL" HEAD:refs/heads/gh-pages
)

echo "✅ Đã xuất bản kho Sileo thành công tại: ${REPO_URL}/"
