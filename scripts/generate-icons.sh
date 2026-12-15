#!/usr/bin/env sh
# Regenerates the native launcher icons and splash screens from
# src/assets/logo.svg. Requires rsvg-convert (librsvg) and python3 with Pillow
# (to drop the alpha channel of the iOS icon, which App Store refuses, and to
# write the desktop .icns and .ico files).
#
#   sh scripts/generate-icons.sh
#
# Commit the regenerated files under android/, ios/ and desktop/icons/.

set -eu

LOGO=src/assets/logo.svg
RES=android/app/src/main/res
IOS=ios/App/App/Assets.xcassets
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# Logo content without its outer <svg> element, to nest it in other SVGs.
sed '1d;$d' "$LOGO" > "$TMP/logo-inner.svg"

# wrap <name> <canvas size> <background shape> <logo x> <logo size>
wrap() {
  {
    echo "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 $2 $2\">"
    echo "$3"
    echo "<svg x=\"$4\" y=\"$4\" width=\"$5\" height=\"$5\" viewBox=\"0 0 40 40\" fill=\"none\">"
    cat "$TMP/logo-inner.svg"
    echo "</svg></svg>"
  } > "$TMP/$1.svg"
}

wrap square 100 '<rect width="100" height="100" rx="22" fill="#FFFFFF"/>' 12 76
wrap round 100 '<circle cx="50" cy="50" r="50" fill="#FFFFFF"/>' 16 68
# Adaptive icon foreground: 108 unit canvas, 66 unit safe zone in the middle.
wrap foreground 108 '' 28 52
wrap ios 100 '<rect width="100" height="100" fill="#FFFFFF"/>' 14 72

for density in mdpi:48 hdpi:72 xhdpi:96 xxhdpi:144 xxxhdpi:192; do
  name=${density%%:*}
  size=${density##*:}
  rsvg-convert -w "$size" -h "$size" "$TMP/square.svg" -o "$RES/mipmap-$name/ic_launcher.png"
  rsvg-convert -w "$size" -h "$size" "$TMP/round.svg" -o "$RES/mipmap-$name/ic_launcher_round.png"
  fg=$((size * 108 / 48))
  rsvg-convert -w "$fg" -h "$fg" "$TMP/foreground.svg" -o "$RES/mipmap-$name/ic_launcher_foreground.png"
done

rsvg-convert -w 1024 -h 1024 "$TMP/ios.svg" -o "$TMP/ios.png"
python3 -I -c "
import sys
from PIL import Image
Image.open(sys.argv[1]).convert('RGB').save(sys.argv[2])
" "$TMP/ios.png" "$IOS/AppIcon.appiconset/AppIcon-512@2x.png"

# Desktop: rounded square with transparent corners. macOS .icns, Windows .ico,
# and the PNG Linux shows for the window.
DESKTOP=desktop/icons
rsvg-convert -w 1024 -h 1024 "$TMP/square.svg" -o "$TMP/desktop.png"
cp "$TMP/desktop.png" "$DESKTOP/icon.png"
python3 -I -c "
import sys
from PIL import Image
image = Image.open(sys.argv[1]).convert('RGBA')
image.save(sys.argv[2], format='ICNS')
image.save(sys.argv[3], format='ICO', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
" "$TMP/desktop.png" "$DESKTOP/icon.icns" "$DESKTOP/icon.ico"

# Splash screens: logo centered on white, a quarter of the short side.
splash() {
  w=$1; h=$2; out=$3
  short=$(( w < h ? w : h ))
  logo=$(( short / 4 ))
  {
    echo "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 $w $h\">"
    echo "<rect width=\"$w\" height=\"$h\" fill=\"#FFFFFF\"/>"
    echo "<svg x=\"$(( (w - logo) / 2 ))\" y=\"$(( (h - logo) / 2 ))\" width=\"$logo\" height=\"$logo\" viewBox=\"0 0 40 40\" fill=\"none\">"
    cat "$TMP/logo-inner.svg"
    echo "</svg></svg>"
  } > "$TMP/splash.svg"
  rsvg-convert -w "$w" -h "$h" "$TMP/splash.svg" -o "$out"
}

splash 480 320 "$RES/drawable/splash.png"
for entry in mdpi:320:480 hdpi:480:800 xhdpi:720:1280 xxhdpi:960:1600 xxxhdpi:1280:1920; do
  name=${entry%%:*}; rest=${entry#*:}; w=${rest%%:*}; h=${rest##*:}
  splash "$w" "$h" "$RES/drawable-port-$name/splash.png"
  splash "$h" "$w" "$RES/drawable-land-$name/splash.png"
done
for suffix in "" "-1" "-2"; do
  splash 2732 2732 "$IOS/Splash.imageset/splash-2732x2732$suffix.png"
done

echo "Icons and splash screens regenerated."
