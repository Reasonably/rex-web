# rex-web

폰 브라우저에서 Mac의 Rex 터미널을 보고 쓰는 웹 클라이언트입니다.

> rex-web은 Superlogical의 [Rex](https://superlogical.com/rex)를 위한 **비공식** 클라이언트입니다.
> Superlogical과 관계가 없고, Superlogical이 만들거나 지원하지 않습니다.
> Rex 서버가 공개한 클라이언트용 API(`llms.txt`)만 씁니다.

## 할 수 있는 것

- **터미널**: Rex의 세션과 창을 폰에서 열고 입력합니다. 한글 입력이 깨지지 않습니다.
- **바로 치기**: 터미널을 누르고 치면 글자가 바로 갑니다. Tab 자동 완성과 y/n 질문에 편합니다.
- **키 줄**: 키보드 위의 키를 고르고 순서를 바꿉니다. 자주 쓰는 명령을 버튼으로 만듭니다.
- **조작**: 끌어서 스크롤하고, 길게 누른 뒤 밀면 화살표 키가 됩니다.
- **세션 목록과 활동**: 왼쪽 서랍에서 세션을 고릅니다. 에이전트가 응답한 순서로 창을 봅니다.
- **파일 올리기**: 폰의 사진이나 파일을 Mac에 올리고, 저장된 경로를 터미널에 넣습니다.
- **링크**: 터미널의 웹 주소를 누르면 새 탭에서 엽니다.
- **Mac 화면 (선택)**: Mac 화면을 보고, 트랙패드처럼 클릭하고 키를 칩니다.
- **아티팩트 (선택)**: 에이전트가 만든 문서, 시안, 이미지, PDF를 폰에서 보고 댓글을 답니다. 에이전트가 폼으로 결정을 물으면 폰에서 답합니다.
- **자동 재연결**: 연결이 끊기면 스스로 다시 연결합니다. 끊긴 동안 친 글자는 다시 연결되면 보냅니다.

화면 문구는 한국어입니다.

## 필요한 것

- Apple Silicon Mac, macOS 14 이상
- [Rex](https://superlogical.com/rex): Mac에 설치하고 한 번 실행합니다.
- [Tailscale](https://tailscale.com/download): Mac과 폰에 설치하고 같은 계정으로 로그인합니다.
  - tailnet에서 HTTPS를 켭니다. [Tailscale 안내](https://tailscale.com/kb/1153/enabling-https)를 따릅니다.
- 폰 브라우저: iOS 17 이상의 Safari, 또는 최신 Chrome

## 설치

Mac의 터미널에서 아래 명령을 실행합니다.

```sh
curl -fsSL https://github.com/Reasonably/rex-web/releases/latest/download/install.sh | zsh
```

설치 스크립트는 아래 일을 합니다.

1. 최신 릴리스를 받고 체크섬을 확인합니다.
2. 프로그램을 `~/Library/Application Support/rex-web/app`에 둡니다.
3. 게이트웨이를 백그라운드 서비스로 등록합니다. 로그인하면 자동으로 켜집니다.
4. Tailscale Serve로 게이트웨이를 tailnet에만 엽니다. 인터넷에는 열지 않습니다.
5. 아티팩트 기능을 켤지 묻습니다.
6. Mac 화면 기능을 설치할지 묻습니다.

묻지 않고 정하려면 옵션을 붙입니다. 예를 들어 둘 다 켜려면 아래처럼 실행합니다.

```sh
curl -fsSL https://github.com/Reasonably/rex-web/releases/latest/download/install.sh | zsh -s -- --artifacts --screen
```

끄려면 `--no-artifacts`, `--no-screen`을 씁니다.

### AI에게 설치를 맡기기

Claude Code 같은 코딩 에이전트에게 이렇게 말합니다.

> https://github.com/Reasonably/rex-web/blob/main/docs/install-ai.md 를 읽고 그대로 따라서 rex-web을 설치해 줘.

에이전트는 설치와 점검을 하고, 사람이 해야 하는 단계(macOS 권한 켜기)를 알려 줍니다.

## 폰에서 열기

1. 폰에서 Tailscale을 켭니다.
2. Mac에서 `rexweb url`을 실행해 주소를 봅니다. 예: `https://my-mac.tail1234.ts.net:8445`
3. 폰의 Safari에서 그 주소를 엽니다.
4. 공유 메뉴에서 「홈 화면에 추가」를 누릅니다. 그다음부터 앱처럼 엽니다.

## Mac 화면 기능

Mac 화면 기능은 화면 도우미(RexWeb Screen)라는 작은 앱이 맡습니다.
도우미에게만 권한을 주므로, Rex 터미널의 다른 프로그램은 Mac을 조작할 수 없습니다.

1. `rexweb screen install`을 실행합니다. 설치할 때 골랐으면 건너뜁니다.
2. 시스템 설정을 엽니다. 「개인정보 보호 및 보안」으로 갑니다.
3. 「화면 및 시스템 오디오 녹음」에서 **RexWeb Screen**을 켭니다.
4. 「손쉬운 사용」에서 **RexWeb Screen**을 켭니다.
5. `rexweb screen restart`를 실행합니다.
6. 폰의 페이지에서 「Mac 화면」 버튼을 누릅니다.

화면 캡처는 누군가 Mac 화면을 보고 있을 때만 돕니다.

## 아티팩트

아티팩트는 에이전트의 결과물을 폰에서 검토하는 기능입니다. rex-web 게이트웨이가 함께 맡습니다.

- 에이전트는 `artifact` 명령으로 문서(Markdown), HTML 시안, 이미지, PDF, APK를 올립니다.
- 사용자는 폰에서 보고, 원하는 자리에 핀 댓글을 답니다. 에이전트는 댓글을 읽고 고친 뒤 새 버전을 올립니다.
- 에이전트는 폼을 올려 결정을 물을 수 있습니다. 사용자가 폰에서 고르면 에이전트가 답을 읽고 일을 이어 갑니다.
- rex-web 서랍의 「아티팩트」 탭에 새 버전, 댓글, 답을 기다리는 폼이 나옵니다.

켜기:

1. `rexweb artifacts install`을 실행합니다. 설치할 때 골랐으면 건너뜁니다.
2. 스킬 두 개(`artifact-server`, `artifact-interview`)가 Claude Code에 연결됩니다. Codex와 Antigravity CLI(agy)가 있으면 그쪽에도 연결됩니다.
3. 에이전트에게 "결과물을 아티팩트로 올려 줘"라고 말합니다.

- 주소는 `rexweb artifacts url`로 봅니다. 예: `https://my-mac.tail1234.ts.net:8443`
- 올린 파일은 따로 열리는 주소(포트 8444)에서 보여 줍니다. 올린 페이지가 아티팩트 화면에 손대지 못하게 하려는 것입니다.
- `artifact` 명령은 python3가 필요합니다. 없으면 `xcode-select --install`로 설치합니다.

## 명령

| 명령 | 하는 일 |
| --- | --- |
| `rexweb status` | 실행 중인지 보고 주소를 알려 줍니다 |
| `rexweb url` | 폰에서 열 주소만 출력합니다 |
| `rexweb doctor` | 필요한 것을 하나씩 점검합니다 |
| `rexweb start`, `stop`, `restart` | 게이트웨이를 켜고 끕니다 |
| `rexweb logs` | 게이트웨이 로그를 봅니다 |
| `rexweb update` | 최신 릴리스로 업데이트합니다 |
| `rexweb uninstall` | 서비스와 Tailscale Serve 설정을 지웁니다 |
| `rexweb screen install`, `status`, `restart`, `uninstall` | Mac 화면 도우미를 다룹니다 |
| `rexweb artifacts install`, `status`, `url`, `uninstall` | 아티팩트를 켜고 끕니다 |

`rexweb` 명령은 `~/.local/bin`에 있습니다. 이 폴더가 PATH에 없으면 셸 설정에 추가합니다.

## 보안

- **접속 범위**: 페이지는 tailnet 안에서만 열립니다. Tailscale Funnel은 쓰지 않습니다.
- **로그인 확인**: 게이트웨이는 Tailscale이 알려 주는 로그인 이름을 확인합니다. 설치한 사람의 Tailscale 계정만 들어옵니다.
- **Rex 권한**: Rex가 로컬에서만 허락하는 메서드(서버 끄기, 페어링 등)는 게이트웨이가 막습니다.
- **화면 권한**: 화면 녹화와 손쉬운 사용 권한은 화면 도우미에만 줍니다.
- **올린 파일**: `~/Library/Application Support/rex-web/uploads`에 날짜별로 저장됩니다.
- **아티팩트**: tailnet으로 들어오는 요청은 터미널과 같은 Tailscale 계정만 통과합니다. 아티팩트를 올리는 일은 Mac 안에서만 됩니다.

다른 Tailscale 계정도 들어오게 하려면, `~/Library/Application Support/rex-web/config.env`의
`REXWEB_ALLOW_LOGINS`에 로그인 이름을 쉼표로 이어 쓰고 `rexweb install`을 다시 실행합니다.
그 사람은 이 Mac의 모든 Rex 터미널을 쓸 수 있게 됩니다.

## 설정

`~/.config/rex-web/settings.env`에 `KEY=value` 줄로 씁니다. 모두 선택입니다.

| 키 | 기본값 | 뜻 |
| --- | --- | --- |
| `REXWEB_HTTPS_PORT` | `8445` | tailnet 주소의 포트 |
| `REXWEB_LOCAL_PORT` | `8802` | 게이트웨이가 Mac 안에서 듣는 포트 |
| `REXWEB_DATA` | `~/Library/Application Support/rex-web` | 설정과 올린 파일의 위치 |
| `REXWEB_LAUNCHER` | 없음 | 게이트웨이를 띄울 실행기. 프로그램이 외장 볼륨에 있을 때만 씁니다 |
| `REXWEB_ARTIFACTS_DATA` | `~/Library/Application Support/rex-web/artifacts` | 아티팩트의 위치 |
| `REXWEB_ARTIFACTS_PUBLIC_APP_PORT` | `8443` | 아티팩트 화면의 포트 |
| `REXWEB_ARTIFACTS_PUBLIC_CONTENT_PORT` | `8444` | 올린 파일을 보여 주는 포트 |
| `REXWEB_SIGN_IDENTITY` | 자동 | 소스에서 빌드한 화면 도우미를 서명할 인증서 |

설정을 바꾼 뒤 `rexweb install`을 다시 실행합니다.

## 업데이트와 지우기

- 업데이트: `rexweb update`
- 지우기: `rexweb uninstall`을 실행하고, 안내에 나온 폴더를 지웁니다.
  화면 도우미를 썼다면 시스템 설정의 권한 목록에서도 RexWeb Screen을 지웁니다.

## 소스에서 빌드

[Rust](https://rustup.rs)와 Xcode 명령줄 도구가 필요합니다. 아티팩트를 켜려면 [bun](https://bun.sh)도 필요합니다.

```sh
git clone https://github.com/Reasonably/rex-web.git
cd rex-web
bin/rexweb install          # 게이트웨이를 빌드하고 설치합니다
bin/rexweb screen install   # 화면 도우미 (선택)
bin/rexweb artifacts install  # 아티팩트 (선택)
```

웹 파일(`web/`)은 게이트웨이가 바로 읽습니다. 고친 뒤 페이지를 새로고침하면 됩니다.

구성:

- `gateway/`: Rust 게이트웨이. 페이지를 주고, Rex 서버의 Unix 소켓으로 WebSocket을 이어 줍니다.
- `screen/`: Rust 화면 도우미. ScreenCaptureKit, VideoToolbox H.264, CGEvent를 씁니다.
- `web/`: 페이지. xterm.js와 libghostty-vt(wasm)를 씁니다.
- `artifacts/`: 아티팩트 화면(React), 페이지에 붙는 댓글 도구 막대, 시험.
- `skills/`: 에이전트 스킬 `artifact-server`, `artifact-interview`와 `artifact` 명령. 서버 쪽은 `gateway/src/artifacts`에 있습니다.
- `bin/rexweb`: 설치와 관리 명령.
- `install.sh`, `scripts/release.sh`: 릴리스 설치와 릴리스 만들기.

## 라이선스

MIT. 포함한 다른 프로젝트의 파일은 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)를 봅니다.
