#!/bin/bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_NAME="Lucid"
APP_BUNDLE="${PROJECT_DIR}/${APP_NAME}.app"
CONTENTS_DIR="${APP_BUNDLE}/Contents"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"
BUILD_TMP="${PROJECT_DIR}/mac-app/.build"
MODULE_CACHE="/tmp/lucid-swift-cache"

echo "🔨 Lucid macOS uygulaması derleniyor..."
rm -rf "${BUILD_TMP}" "${APP_BUNDLE}"
mkdir -p "${MACOS_DIR}" "${RESOURCES_DIR}" "${BUILD_TMP}/AppIcon.iconset" "${MODULE_CACHE}"
export CLANG_MODULE_CACHE_PATH="${MODULE_CACHE}"

# 1. Generate Retina App Icon (.icns)
echo "🎨 Uygulama ikonu oluşturuluyor..."
swiftc -O -swift-version 5 \
  -module-cache-path "${MODULE_CACHE}" \
  -framework Cocoa -framework CoreGraphics \
  "${PROJECT_DIR}/mac-app/generate_icon.swift" \
  -o "${BUILD_TMP}/generate_icon"

BASE_PNG="${BUILD_TMP}/icon_1024.png"
"${BUILD_TMP}/generate_icon" "${BASE_PNG}"

ICONSET="${BUILD_TMP}/AppIcon.iconset"
sips -z 16 16     "${BASE_PNG}" --out "${ICONSET}/icon_16x16.png"      >/dev/null
sips -z 32 32     "${BASE_PNG}" --out "${ICONSET}/icon_16x16@2x.png"   >/dev/null
sips -z 32 32     "${BASE_PNG}" --out "${ICONSET}/icon_32x32.png"      >/dev/null
sips -z 64 64     "${BASE_PNG}" --out "${ICONSET}/icon_32x32@2x.png"   >/dev/null
sips -z 128 128   "${BASE_PNG}" --out "${ICONSET}/icon_128x128.png"    >/dev/null
sips -z 256 256   "${BASE_PNG}" --out "${ICONSET}/icon_128x128@2x.png" >/dev/null
sips -z 256 256   "${BASE_PNG}" --out "${ICONSET}/icon_256x256.png"    >/dev/null
sips -z 512 512   "${BASE_PNG}" --out "${ICONSET}/icon_256x256@2x.png" >/dev/null
sips -z 512 512   "${BASE_PNG}" --out "${ICONSET}/icon_512x512.png"    >/dev/null
cp "${BASE_PNG}"                       "${ICONSET}/icon_512x512@2x.png"

if ! iconutil -c icns "${ICONSET}" -o "${RESOURCES_DIR}/AppIcon.icns" 2>/dev/null; then
  /usr/bin/python3 - "${ICONSET}" "${RESOURCES_DIR}/AppIcon.icns" <<'PYEOF'
import os, struct, sys
iconset, out_path = sys.argv[1], sys.argv[2]
mapping = [
    (b"icp4", "icon_16x16.png"),
    (b"icp5", "icon_32x32.png"),
    (b"icp6", "icon_32x32@2x.png"),
    (b"ic07", "icon_128x128.png"),
    (b"ic08", "icon_256x256.png"),
    (b"ic09", "icon_512x512.png"),
    (b"ic10", "icon_512x512@2x.png"),
    (b"ic11", "icon_16x16@2x.png"),
    (b"ic12", "icon_32x32@2x.png"),
    (b"ic13", "icon_128x128@2x.png"),
    (b"ic14", "icon_256x256@2x.png"),
]
chunks = []
for code, fname in mapping:
    with open(os.path.join(iconset, fname), "rb") as f:
        data = f.read()
    chunks.append(code + struct.pack(">I", len(data) + 8) + data)
body = b"".join(chunks)
with open(out_path, "wb") as f:
    f.write(b"icns" + struct.pack(">I", len(body) + 8) + body)
PYEOF
fi

# 2. Compile Native Swift + Cocoa + WebKit Binary
echo "⚡ Native Swift macOS ikilisi derleniyor..."
swiftc -O -swift-version 5 \
  -module-cache-path "${MODULE_CACHE}" \
  -framework Cocoa -framework WebKit \
  "${PROJECT_DIR}/mac-app/LucidApp.swift" \
  -o "${MACOS_DIR}/${APP_NAME}"

# 3. Write Info.plist
cat > "${CONTENTS_DIR}/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleDevelopmentRegion</key>
    <string>tr</string>
    <key>CFBundleExecutable</key>
    <string>${APP_NAME}</string>
    <key>CFBundleIconFile</key>
    <string>AppIcon</string>
    <key>CFBundleIdentifier</key>
    <string>com.lucid.desktop</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleName</key>
    <string>${APP_NAME}</string>
    <key>CFBundleDisplayName</key>
    <string>${APP_NAME}</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>1.0.0</string>
    <key>CFBundleVersion</key>
    <string>1</string>
    <key>LSMinimumSystemVersion</key>
    <string>13.0</string>
    <key>NSHighResolutionCapable</key>
    <true/>
    <key>NSAppTransportSecurity</key>
    <dict>
        <key>NSAllowsArbitraryLoads</key>
        <true/>
        <key>NSAllowsLocalNetworking</key>
        <true/>
    </dict>
    <key>LucidProjectPath</key>
    <string>${PROJECT_DIR}</string>
</dict>
</plist>
EOF

# 4. Ad-hoc sign so macOS permissions & Gatekeeper behave cleanly
echo "🔏 Uygulama imzalanıyor..."
codesign --force --deep --sign - "${APP_BUNDLE}" >/dev/null 2>&1 || true

rm -rf "${BUILD_TMP}"

echo "✅ Hazır: ${APP_BUNDLE}"
echo "   • Çift tıklayarak açabilir veya /Applications klasörüne kopyalayabilirsin:"
echo "     cp -R \"${APP_BUNDLE}\" /Applications/"
