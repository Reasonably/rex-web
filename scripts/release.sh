#!/bin/zsh
# Builds a rex-web release for Apple Silicon Macs.
#
#   scripts/release.sh 0.1.0            build, sign, notarize, pack into dist/
#   scripts/release.sh 0.1.0 --publish  also make the GitHub release
#
# Needs:
# - a "Developer ID Application" certificate in the keychain
#   (REXWEB_RELEASE_IDENTITY picks another one).
# - notarytool credentials saved in the keychain under the profile name in
#   REXWEB_NOTARY_PROFILE (default: rexweb-notary). Save them once with:
#     xcrun notarytool store-credentials rexweb-notary
# - gh, signed in, for --publish.
#
# REXWEB_SKIP_NOTARIZE=1 skips notarization, for a local test build only.

set -euo pipefail

VERSION=${1:?사용법: scripts/release.sh <버전> [--publish]}
PUBLISH=${2:-}
ROOT=${0:A:h:h}
DIST=$ROOT/dist
STAGE=$DIST/rex-web
ASSET=rex-web-macos-arm64.tar.gz
IDENTITY=${REXWEB_RELEASE_IDENTITY:-Developer ID Application}
PROFILE=${REXWEB_NOTARY_PROFILE:-rexweb-notary}
SCREEN_ID=com.morirang.rexwebscreen

say() { print -r -- "$*"; }

[[ $(uname -m) == arm64 ]] || { say "Apple Silicon Mac에서 빌드하세요."; exit 1; }
if [[ -n $(git -C "$ROOT" status --porcelain) ]]; then
  say "커밋하지 않은 변경이 있어요. 릴리스는 커밋된 상태에서 만드세요."
  exit 1
fi

say "1. 빌드"
(cd "$ROOT/gateway" && cargo build --release --quiet)
(cd "$ROOT/screen" && cargo build --release --quiet)
(cd "$ROOT/artifacts" && bun install --silent && bun run --silent build >/dev/null 2>&1)

say "2. 파일 모으기"
rm -rf "$DIST"
mkdir -p "$STAGE/bin" "$STAGE/libexec"
cp "$ROOT/bin/rexweb" "$STAGE/bin/"
cp "$ROOT/gateway/target/release/gateway" "$STAGE/libexec/"
cp -R "$ROOT/web" "$STAGE/web"
mkdir -p "$STAGE/artifacts/web" "$STAGE/artifacts/toolbar"
cp -R "$ROOT/artifacts/web/dist" "$STAGE/artifacts/web/dist"
cp "$ROOT/artifacts/toolbar/toolbar.js" "$STAGE/artifacts/toolbar/"
cp -R "$ROOT/skills" "$STAGE/skills"
rm -f "$STAGE"/skills/*/scripts/test_*.py
cp "$ROOT/README.md" "$ROOT/LICENSE" "$ROOT/THIRD_PARTY_NOTICES.md" "$STAGE/"
print -r -- "$VERSION" > "$STAGE/VERSION"

APP=$STAGE/libexec/RexWebScreen.app
mkdir -p "$APP/Contents/MacOS"
cp "$ROOT/screen/target/release/rexweb-screen" "$APP/Contents/MacOS/"
sed -e "s|<string>0.1.0</string>|<string>$VERSION</string>|" "$ROOT/screen/Info.plist" > "$APP/Contents/Info.plist"

say "3. 서명 ($IDENTITY)"
codesign --force --options runtime --timestamp --sign "$IDENTITY" "$STAGE/libexec/gateway"
codesign --force --options runtime --timestamp --sign "$IDENTITY" --identifier "$SCREEN_ID" "$APP"
codesign --verify --strict "$APP"

if [[ ${REXWEB_SKIP_NOTARIZE:-} != 1 ]]; then
  say "4. 공증"
  (cd "$STAGE/libexec" && ditto -c -k --keepParent RexWebScreen.app "$DIST/notarize.zip" \
    && zip -q "$DIST/notarize.zip" gateway)
  xcrun notarytool submit "$DIST/notarize.zip" --keychain-profile "$PROFILE" --wait
  xcrun stapler staple "$APP"
  rm -f "$DIST/notarize.zip"
else
  say "4. 공증을 건너뜀 (시험용)"
fi

say "5. 묶기"
tar -czf "$DIST/$ASSET" -C "$DIST" rex-web
(cd "$DIST" && shasum -a 256 "$ASSET" > "$ASSET.sha256")
cp "$ROOT/install.sh" "$DIST/install.sh"
say "만든 파일:"
ls -lh "$DIST/$ASSET" "$DIST/$ASSET.sha256" "$DIST/install.sh"

if [[ $PUBLISH == --publish ]]; then
  say "6. GitHub 릴리스 v$VERSION"
  gh release create "v$VERSION" "$DIST/$ASSET" "$DIST/$ASSET.sha256" "$DIST/install.sh" \
    --repo "${REXWEB_REPO:-Reasonably/rex-web}" --title "rex-web $VERSION" --generate-notes
fi
