#!/bin/zsh
# Installs or updates rex-web from its GitHub release.
#
#   curl -fsSL https://github.com/Reasonably/rex-web/releases/latest/download/install.sh | zsh
#
# Options (after "zsh -s --"):
#   --screen     also install the Mac screen helper (asks for macOS permissions)
#   --no-screen  do not ask about the screen helper
#   --artifacts     also turn on artifacts (agents publish documents and designs
#                   for you to review and comment on from the phone)
#   --no-artifacts  do not ask about artifacts
#   --update     update an installed copy; keeps the optional parts that are on
#
# Settings (environment):
#   REXWEB_PREFIX    where the programs go
#                    (default: ~/Library/Application Support/rex-web/app)
#   REXWEB_RELEASES  where to download from (default: the latest GitHub release)

set -euo pipefail

RELEASES=${REXWEB_RELEASES:-https://github.com/Reasonably/rex-web/releases/latest/download}
PREFIX=${REXWEB_PREFIX:-$HOME/Library/Application Support/rex-web/app}
ASSET=rex-web-macos-arm64.tar.gz

screen=ask
artifacts=ask
update=0
for arg in "$@"; do
  case $arg in
    --screen) screen=yes ;;
    --no-screen) screen=no ;;
    --artifacts) artifacts=yes ;;
    --no-artifacts) artifacts=no ;;
    --update) update=1 ;;
    *) print -r -- "모르는 옵션이에요: $arg" >&2; exit 2 ;;
  esac
done

say() { print -r -- "$*"; }
fail() { print -r -- "오류: $*" >&2; exit 1; }

[[ $(uname -s) == Darwin ]] || fail "rex-web은 macOS에서만 돌아요."
[[ $(uname -m) == arm64 ]] || fail "지금은 Apple Silicon Mac만 지원해요."

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

say "rex-web을 받는 중"
curl -fsSL -o "$work/$ASSET" "$RELEASES/$ASSET" || fail "받지 못했어요: $RELEASES/$ASSET"
curl -fsSL -o "$work/$ASSET.sha256" "$RELEASES/$ASSET.sha256" || fail "체크섬 파일을 받지 못했어요."
(cd "$work" && shasum -a 256 -c "$ASSET.sha256" >/dev/null) || fail "받은 파일의 체크섬이 맞지 않아요."
tar -xzf "$work/$ASSET" -C "$work"
[[ -x $work/rex-web/bin/rexweb ]] || fail "받은 파일이 rex-web 릴리스가 아니에요."

# Put the new copy in place. Keep the old one until the new one is in.
mkdir -p "${PREFIX:h}"
if [[ -d $PREFIX ]]; then
  rm -rf "$PREFIX.old"
  mv "$PREFIX" "$PREFIX.old"
fi
if ! mv "$work/rex-web" "$PREFIX"; then
  [[ -d $PREFIX.old ]] && mv "$PREFIX.old" "$PREFIX"
  fail "프로그램을 옮기지 못했어요."
fi
rm -rf "$PREFIX.old"
say "설치한 버전: $(cat "$PREFIX/VERSION" 2>/dev/null || echo 알 수 없음)"

"$PREFIX/bin/rexweb" install

# ask <question>: yes or no from the person at the terminal. No terminal: no.
ask() {
  local reply
  [[ -r /dev/tty ]] && [[ -t 1 ]] || { print no; return; }
  print -n "$1 [y/N] " > /dev/tty
  read -r reply < /dev/tty || reply=
  [[ $reply == [yY]* ]] && print yes || print no
}

# Artifacts are optional. An update keeps what was chosen before
# ("rexweb install" reads it from the config).
if [[ $artifacts == ask && $update == 0 ]]; then
  artifacts=$(ask "에이전트가 만든 문서와 시안을 폰에서 보고 댓글을 다는 아티팩트 기능도 켤까요?")
fi
if [[ $artifacts == yes ]]; then
  "$PREFIX/bin/rexweb" artifacts install
elif [[ $artifacts == no ]] && [[ $update == 1 ]]; then
  "$PREFIX/bin/rexweb" artifacts uninstall
fi

# The screen helper is optional: it needs Screen Recording and
# Accessibility, which only a person at the Mac can turn on.
if [[ $screen == ask ]]; then
  if [[ $update == 1 ]]; then
    [[ -f $HOME/Library/LaunchAgents/com.morirang.rexwebscreen.plist ]] && screen=yes || screen=no
  else
    screen=$(ask "Mac 화면 보기와 조작 기능도 설치할까요? macOS 권한 두 개를 켜야 해요.")
  fi
fi
if [[ $screen == yes ]]; then
  "$PREFIX/bin/rexweb" screen install
fi

say ""
say "다 됐어요. 폰에서 Tailscale을 켜고 아래 주소를 여세요:"
say "  $("$PREFIX/bin/rexweb" url)"
say "Safari의 공유 메뉴에서 「홈 화면에 추가」를 누르면 앱처럼 써요."
[[ $screen == no ]] && say "Mac 화면 기능은 나중에 rexweb screen install 로 더할 수 있어요."
[[ $artifacts == no ]] && say "아티팩트 기능은 나중에 rexweb artifacts install 로 켤 수 있어요."
exit 0
