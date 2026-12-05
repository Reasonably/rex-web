# rex-web 설치 지침 (AI 에이전트용)

이 문서는 코딩 에이전트가 사용자의 Mac에 rex-web을 설치하는 절차입니다.
단계를 차례로 실행합니다. 단계마다 확인 결과를 보고 다음 단계로 갑니다.
사람이 해야 하는 단계에서는 멈추고 사용자에게 할 일을 알립니다.

## 지킬 것

- `sudo`를 쓰지 않습니다. 설치는 모두 사용자 권한으로 합니다.
- Tailscale Funnel을 켜지 않습니다. 페이지는 tailnet 안에서만 열려야 합니다.
- `REXWEB_ALLOW_LOGINS`에 다른 계정을 더하지 않습니다. 사용자가 요청할 때만 더합니다.
- 손쉬운 사용 권한을 터미널 앱이나 Rex에 주라고 안내하지 않습니다. 권한은 RexWeb Screen에만 줍니다.
- 사용자를 대신해 Tailscale이나 Apple 계정에 로그인하지 않습니다.

## 1. 필요한 것을 확인합니다

아래 명령을 실행합니다.

```sh
uname -sm
test -S "$HOME/Library/Application Support/rex/server.sock" && echo rex-ok
tailscale status --json 2>/dev/null | plutil -extract Self.DNSName raw -o - - \
  || /Applications/Tailscale.app/Contents/MacOS/Tailscale status --json | plutil -extract Self.DNSName raw -o - -
```

결과를 이렇게 읽습니다.

| 결과 | 뜻 | 할 일 |
| --- | --- | --- |
| `Darwin arm64` | Apple Silicon Mac | 다음으로 갑니다 |
| 다른 값 | 지원하지 않는 Mac | 멈추고 사용자에게 알립니다 |
| `rex-ok` | Rex 서버가 있음 | 다음으로 갑니다 |
| 출력 없음 | Rex가 없거나 한 번도 실행하지 않음 | 사용자에게 Rex.app을 설치하고 실행해 달라고 합니다 |
| `이름.tailXXXX.ts.net.` | Tailscale에 로그인됨 | 다음으로 갑니다 |
| 오류 | Tailscale이 없거나 로그아웃 | 사용자에게 Tailscale 설치와 로그인을 부탁합니다 |

## 2. 선택 기능을 쓸지 묻습니다

사용자에게 두 가지를 묻습니다.

1. "에이전트가 만든 문서와 시안을 폰에서 보고 댓글을 다는 아티팩트 기능도 켤까요?"
   - 쓴다고 하면 3단계에서 `--artifacts`를 씁니다. 안 쓴다고 하면 `--no-artifacts`를 씁니다.
2. "폰에서 Mac 화면을 보고 클릭하는 기능도 설치할까요? macOS 권한 두 개를 직접 켜야 합니다."
   - 쓴다고 하면 3단계에서 `--screen`을 씁니다. 안 쓴다고 하면 `--no-screen`을 씁니다.

## 3. 설치합니다

```sh
curl -fsSL https://github.com/Reasonably/rex-web/releases/latest/download/install.sh | zsh -s -- --no-artifacts --no-screen
```

2단계의 답에 따라 `--artifacts`, `--screen`으로 바꿉니다.

출력의 끝에 "다 됐어요"와 주소가 나오면 성공입니다.

자주 나는 오류:

| 오류 문구 | 할 일 |
| --- | --- |
| "Tailscale Serve를 켜지 못했어요" | tailnet의 HTTPS가 꺼져 있습니다. 사용자에게 https://tailscale.com/kb/1153/enabling-https 의 안내대로 켜 달라고 한 뒤 3단계를 다시 실행합니다 |
| "Rex 서버를 찾지 못했어요" | 1단계로 돌아갑니다 |
| "지금은 Apple Silicon Mac만 지원해요" | 멈추고 사용자에게 알립니다 |

## 4. 점검합니다

```sh
~/.local/bin/rexweb doctor
```

`[없음]`이 "선택 기능" 위에 하나라도 있으면 그 항목을 고칩니다.
아티팩트를 켰다면 `~/.local/bin/artifact status`도 실행합니다. "서버가 응답해요"가 나오면 성공입니다.
`rexweb logs`로 게이트웨이 로그를 볼 수 있습니다. 로그는 `~/Library/Logs/rex-web/gateway.log`에 있습니다.

## 5. 화면 기능의 권한 (화면 기능을 설치했을 때만)

사람이 해야 하는 단계입니다. 사용자에게 아래 절차를 그대로 전합니다.

1. 시스템 설정을 엽니다. 「개인정보 보호 및 보안」으로 갑니다.
2. 「화면 및 시스템 오디오 녹음」에서 RexWeb Screen을 켭니다.
3. 「손쉬운 사용」에서 RexWeb Screen을 켭니다.
4. 다 켰으면 알려 주세요.

사용자가 다 켰다고 하면 아래를 실행합니다.

```sh
~/.local/bin/rexweb screen restart
sleep 2
tail -n 5 ~/Library/Logs/rex-web/screen.log
```

마지막 `listening` 줄 뒤에 `no Screen Recording permission`이나 `no Accessibility permission`이 없으면 성공입니다.
있으면 그 권한이 꺼져 있습니다. 사용자에게 그 권한을 다시 확인해 달라고 합니다.

## 6. 사용자에게 알립니다

아래 내용을 전합니다.

1. 주소: `~/.local/bin/rexweb url`의 출력. 아티팩트를 켰다면 `~/.local/bin/rexweb artifacts url`의 출력도 전합니다.
2. 폰에서 Tailscale을 켜고 그 주소를 Safari로 엽니다.
3. 공유 메뉴의 「홈 화면에 추가」로 앱처럼 씁니다.
4. 관리 명령은 `rexweb help`로 봅니다. `~/.local/bin`이 PATH에 없으면 전체 경로로 씁니다.

## 지우기

사용자가 지워 달라고 하면 아래를 실행합니다.

```sh
~/.local/bin/rexweb uninstall
rm -rf "$HOME/Library/Application Support/rex-web/app"
```

설정과 올린 파일(`~/Library/Application Support/rex-web`)은 사용자에게 물은 뒤에 지웁니다.
