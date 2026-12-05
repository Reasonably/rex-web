# 문제 해결

이 문서는 `artifact` 명령이 실패하거나 사용자가 주소를 열지 못할 때 읽는다.
먼저 원인을 좁힌다. 그다음에 고장 난 부분만 고친다.

## 구성

아티팩트 서버는 rex-web 게이트웨이 안에서 돈다. 게이트웨이가 터미널과 아티팩트를 함께 맡는다.
현재 값은 `rexweb artifacts status`로 확인한다.

| 항목 | 값 |
| --- | --- |
| 앱 주소. 사용자가 여는 주소다. | `https://<이 Mac의 tailnet 이름>:8443` |
| 콘텐츠 주소. 올린 파일을 내보내는 주소다. | `https://<이 Mac의 tailnet 이름>:8444` |
| 서버의 로컬 주소 | `http://127.0.0.1:8800`, `http://127.0.0.1:8801` |
| LaunchAgent | `com.morirang.rexweb` (rex-web 게이트웨이) |
| 로그 | `~/Library/Logs/rex-web/gateway.log` |
| 데이터 폴더 | 기본값 `~/Library/Application Support/rex-web/artifacts` |

- 서버는 `127.0.0.1`에만 열린다. Tailscale Serve가 두 주소를 tailnet 안으로 내보낸다.
- 두 주소는 tailnet 안에서만 열린다. 공개 인터넷에서는 열리지 않는다.
- tailnet으로 온 요청은 rex-web에 허락한 Tailscale 계정만 통과한다.
- LaunchAgent가 로그인할 때 게이트웨이를 띄운다. 게이트웨이가 죽으면 launchd가 다시 띄운다.
- Mac이 켜져 있고 사용자가 로그인해 있어야 한다.

## 확인 순서

1. `artifact status`를 실행한다.
2. 실패하면 `rexweb artifacts status`로 rex-web의 상태를 확인한다.
3. 로그의 마지막 줄들을 읽는다.
4. 포트를 누가 쓰는지 확인한다.
5. 서버는 응답하는데 휴대폰에서 열리지 않으면 Tailscale Serve를 확인한다.

```sh
artifact status
rexweb artifacts status
tail -n 50 ~/Library/Logs/rex-web/gateway.log
lsof -nP -iTCP:8800 -sTCP:LISTEN
tailscale serve status
```

### 정상일 때의 출력

`artifact status`는 아래처럼 답한다.

```text
서버가 응답해요: http://127.0.0.1:8800
데이터 폴더: /Users/me/Library/Application Support/rex-web/artifacts
공개 주소: https://my-mac.tail1234.ts.net:8443
아티팩트 4개, 버전 5개, 1.2 MB
```

로그에는 시작할 때 아래와 같은 줄이 남는다.

```text
2026-11-28T03:29:49.644Z startup app=http://127.0.0.1:8800 content=http://127.0.0.1:8801 public=https://my-mac.tail1234.ts.net:8443 data=/Users/me/Library/Application Support/rex-web/artifacts
```

`tailscale serve status`에는 아래 두 항목이 있다. 두 항목 모두 `tailnet only`여야 한다.

```text
https://my-mac.tail1234.ts.net:8443 (tailnet only)
|-- / proxy http://127.0.0.1:8800

https://my-mac.tail1234.ts.net:8444 (tailnet only)
|-- / proxy http://127.0.0.1:8801
```

## 증상별 대응

### "서버가 응답하지 않아요"

명령줄 도구가 `http://127.0.0.1:8800`에서 답을 받지 못했다.

1. `echo "$ARTIFACT_SERVER_URL"`을 실행한다. 값이 있으면 그 주소로 요청한 것이다. 시험이 아니면 이 변수를 지운다.
2. `rexweb artifacts status`를 실행한다.
3. 아티팩트가 꺼져 있거나 rex-web이 없으면 아래 "아티팩트가 꺼져 있을 때"를 따른다.
4. 켜져 있으면 로그의 마지막 줄들을 읽는다.
5. 원인이 아래 표에 있으면 그 대응을 따른다.
6. 원인이 없고 서버만 멈췄으면 서버를 한 번 다시 띄운다.
7. `artifact status`로 다시 확인한다.

| 로그나 출력 | 원인 | 대응 |
| --- | --- | --- |
| `startup waiting for data folder` | 데이터 폴더의 볼륨이 연결되지 않았다. | 데이터 폴더가 외장 디스크에 있으면 사용자에게 연결을 요청한다. |
| `error startup:` | 서버가 시작에 실패했다. | 그 줄의 이유를 읽는다. 이유를 사용자에게 알린다. |
| `lsof`에 `gateway`가 아닌 프로세스 | 다른 프로그램이 포트를 쓴다. | 그 프로그램을 끄지 않는다. 사용자에게 알린다. |
| 로그가 비어 있고 서버가 뜨지 않는다 | macOS가 외장 볼륨 접근을 막았을 수 있다. | 사용자에게 화면의 허용 창에서 허용을 눌러 달라고 요청한다. |

서버를 다시 띄우는 명령은 아래와 같다. 한 번만 실행한다.

```sh
rexweb restart
```

### 아티팩트가 꺼져 있을 때

rex-web이 없거나, rex-web을 설치할 때 아티팩트를 고르지 않았다.

1. 사용자에게 상태를 알리고 아티팩트를 켤지 묻는다.
2. 사용자가 동의하면 `rexweb artifacts install`을 한 번 실행한다.
3. `artifact status`로 확인한다.

`rexweb artifacts install`은 스킬과 `artifact` 명령을 연결하고, 게이트웨이를 다시 띄우고, Tailscale Serve의 두 항목을 연다.

### `artifact` 명령이 없을 때

1. `ls -l ~/.local/bin/artifact`로 링크를 확인한다.
2. 링크가 없으면 스킬 폴더의 명령줄 도구를 바로 실행한다.

```sh
~/.claude/skills/artifact-server/scripts/artifact status
```

### "서버가 이 요청을 로컬 요청으로 보지 않아요"

올리기는 서버가 도는 Mac 안에서 `127.0.0.1`로 요청할 때만 된다.

- 다른 기기나 원격 세션에서는 올리지 못한다. 사용자에게 알린다.
- `ARTIFACT_SERVER_URL`이 tailnet 주소를 가리키면 이 오류가 난다. 변수를 지운다.

### 그 밖의 오류 메시지

| 메시지 | 대응 |
| --- | --- |
| `파일이나 폴더가 없어요` | 경로를 확인한다. |
| `올릴 파일이 없어요` | 폴더가 비었다. `.git`, `node_modules`, 심볼릭 링크는 올리지 않는다. |
| `--entry 파일이 올리는 내용 안에 없어요` | `--entry`를 폴더 안의 상대 경로로 쓴다. |
| `파일을 복사하지 못했어요` | 데이터 폴더의 디스크 공간과 권한을 확인한다. |
| `아티팩트를 찾지 못했어요` | `artifact list`로 id와 slug를 확인한다. |
| `같은 slug의 아티팩트가 여러 개예요` | `--project`를 주거나 아티팩트 id를 쓴다. |
| `댓글 N번을 찾지 못했어요` | `artifact comments --all`로 댓글 id를 확인한다. |

### `artifact wait`가 기다리지 못할 때

- "서버가 이 명령을 몰라요"는 서버가 옛 코드로 돌고 있다는 뜻이다. `rexweb update`로 rex-web을 업데이트하라고 사용자에게 알린다.
- "서버가 응답하지 않아요. 다시 연결해 볼게요."는 기다리는 중에 서버가 끊겼다는 뜻이다. 명령은 2분 동안 다시 연결한다. 그대로 둔다.
- 종료 코드 2는 오류가 아니다. 시간 안에 새 소식이 없었다. stderr에 나온 명령으로 다시 기다린다.

### Mac에서는 되는데 휴대폰에서 열리지 않을 때

`artifact status`는 성공하는데 사용자가 주소를 열지 못한다.

1. `tailscale status`로 이 Mac의 Tailscale이 켜져 있는지 확인한다.
2. `tailscale serve status`로 8443과 8444 항목을 확인한다.
3. 두 항목이 있으면 사용자의 기기를 확인해 달라고 요청한다. 그 기기의 Tailscale이 켜져 있어야 한다.
4. 항목이 없으면 사용자에게 알린다. 사용자가 동의하면 `rexweb artifacts install`을 한 번 실행한다.

- HTML 아티팩트는 콘텐츠 주소(8444)에서 열린다. 8443 항목만 있으면 HTML 아티팩트가 뜨지 않는다.
- `tailscale serve status`에는 이 서버가 아닌 항목도 있다. 그 항목은 건드리지 않는다.
- 보고에는 이 Mac의 상태만 쓴다. 다른 기기의 정보는 옮겨 적지 않는다.

### 올렸는데 화면이 이상할 때

- HTML의 그림이나 CSS가 빠지면 자산의 경로를 확인한다. [형식별 준비](formats.md)의 HTML 절을 읽는다.
- 댓글 버튼 없이 원본을 보려면 페이지 주소에 `?raw=1`을 붙인다.
- 제목을 바꾸려면 `--title`을 써서 다시 올린다. `--title`을 빼면 전에 쓴 제목이 그대로 남는다.
- 새 아티팩트가 따로 생겼으면 slug가 달랐던 것이다. 다음부터 `--project`와 `--slug`에 이전 값을 쓴다. 잘못 생긴 아티팩트는 사용자에게 알린다.

## 하지 않는 것

- 재설치를 반복하지 않는다. `rexweb artifacts install`과 다시 띄우기는 한 번씩만 시도한다. 그래도 실패하면 멈추고 원인을 알린다.
- 정상인 서버를 다시 띄우지 않는다.
- 공개 접속을 열지 않는다. `tailscale funnel`, 다른 터널 서비스, `0.0.0.0`으로 여는 임시 서버를 쓰지 않는다.
- Tailscale의 ACL과 다른 Serve 항목을 바꾸지 않는다.
- 다른 서비스를 끄지 않는다.
- 데이터 폴더를 지우지 않는다. `db.sqlite`와 `artifacts/` 폴더를 직접 고치지 않는다.
- 시험용 아티팩트를 실제 서버에 올리지 않는다. 시험은 임시 포트와 임시 데이터 폴더로 띄운 게이트웨이로 한다.

## 고치지 못했을 때

1. 확인한 명령과 그 결과를 사용자에게 알린다.
2. 원인과 남은 단계를 구체적으로 쓴다. 사용자의 손이 필요한 단계를 구분한다.
3. 결과물의 로컬 경로를 함께 알린다. 사용자는 서버가 돌아오면 다시 올리라고 요청할 수 있다.
