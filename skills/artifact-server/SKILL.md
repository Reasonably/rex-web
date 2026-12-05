---
name: artifact-server
description: 에이전트가 만든 문서, 시안, 이미지, PDF, APK를 사용자의 tailnet 전용 아티팩트 서버에 올리고, 사용자가 남긴 댓글을 읽어 반영한다. 사용자가 검토할 Markdown 문서, HTML 시안, 이미지, PDF, APK를 만들었을 때 사용한다. 사용자가 결과물을 휴대폰이나 다른 기기에서 보겠다고 할 때 사용한다. 사용자가 댓글이나 피드백을 확인하라고 할 때 사용한다. 댓글을 반영한 새 버전을 올릴 때 사용한다. 사용자의 댓글이나 답변을 기다릴 때 사용한다. 공개 웹사이트 배포, 앱 스토어 출시, claude.ai의 Artifact 도구로 올리는 일, 사용자가 검토하지 않는 중간 파일에는 사용하지 않는다. 디버그 비교 HTML과 비교 영상은 remote-debug-viewer 스킬이 맡는다. 사용자에게 폼으로 결정을 묻는 일은 artifact-interview 스킬이 맡는다.
---

# 아티팩트 서버

이 스킬은 에이전트가 만든 결과물을 사용자의 아티팩트 서버에 올린다.
사용자는 휴대폰이나 다른 기기의 브라우저로 아티팩트를 보고 댓글을 남긴다.
에이전트는 댓글을 읽고 원본을 고친다.
그다음 새 버전을 올리고 답글을 단다.
에이전트는 폼이 있는 HTML로 사용자에게 결정을 물을 수도 있다.
에이전트는 사용자가 댓글이나 답변을 남길 때까지 기다릴 수도 있다.

서버는 사용자의 Mac에서 rex-web과 함께 돈다. 주소는 `artifact status`가 알려 준다. 예: `https://my-mac.tail1234.ts.net:8443`.
이 주소는 tailnet 안에서만 열린다.
이 문서의 아티팩트는 이 서버에 올린 결과물이다. claude.ai의 Artifact와 다른 것이다.

모든 일은 `artifact` 명령으로 한다.
`artifact` 명령이 PATH에 없으면 이 스킬 폴더의 `scripts/artifact`를 실행한다.
옵션은 `artifact --help`와 `artifact publish --help`로 확인한다.
`artifact guide`는 이 문서의 내용을 명령줄에서 보여 준다. 스킬이 없는 에이전트는 그 안내만으로 일한다.

## 언제 적용할지

- 사용자가 검토할 문서, 시안, 이미지, PDF, APK를 만들었다.
- 사용자가 결과물을 휴대폰이나 다른 기기에서 보겠다고 했다.
- 사용자가 댓글이나 피드백을 확인하라고 했다.
- 댓글을 반영한 새 버전을 올린다.
- 사용자가 인터뷰를 해 달라고 했거나, 선택지를 보고 고르겠다고 했다.
- 사용자가 댓글이나 답변을 남기면 이어서 일해 달라고 했다.

아래 경우에는 적용하지 않는다.

- 공개 웹사이트 배포와 앱 스토어 출시.
- claude.ai의 Artifact 도구로 올리는 일. 이 스킬은 사용자의 tailnet 서버에만 올린다.
- 사용자가 검토하지 않는 중간 파일.
- 디버그 비교 HTML과 비교 영상. 이 일은 `remote-debug-viewer` 스킬이 맡는다.

사용자가 스킬의 설명만 물었으면 아무것도 올리지 않는다.

## 올리기

1. 올릴 파일을 정한다. 사용자가 검토할 파일만 고른다. 토큰, 비밀 값, 개인 로그는 넣지 않는다.
2. 형식에 맞게 준비한다. HTML, 여러 파일, APK는 [형식별 준비](references/formats.md)를 먼저 읽는다.
3. 제목을 정한다. 제목은 프로젝트와 내용을 구분할 수 있게 쓴다.
4. 작업하던 저장소 안에서 `artifact publish`를 실행한다.
5. 출력을 읽는다. 첫 줄은 사용자가 열 주소다. 둘째 줄은 프로젝트, slug, 버전이다.
6. 주소를 사용자에게 전한다. 주소를 답의 첫머리에 둔다.

```sh
artifact publish docs/plan.md --title "HWP 뷰어 결제 흐름 계획"
artifact publish design/onboarding/ --entry index.html --title "HWP 뷰어 온보딩 시안 A"
artifact publish app-debug.apk --title "HWP 뷰어 0.3.1 debug 빌드"
```

출력은 아래와 같다.

```text
https://my-mac.tail1234.ts.net:8443/a/2jr9vh2e
프로젝트: hwp-viewer-app, slug: onboarding, 버전: 1
```

종료 코드 0과 첫 줄의 주소가 올리기의 성공을 뜻한다.
이 성공은 휴대폰 화면의 확인이 아니다. 확인하지 않은 것을 확인했다고 말하지 않는다.

## 같은 결과물을 다시 올릴 때

같은 프로젝트에 같은 slug로 올리면 새 버전이 된다. 주소는 그대로다.
같은 결과물을 고쳤으면 새 slug를 만들지 않는다.

- 프로젝트의 기본값은 저장소 폴더 이름이다. slug의 기본값은 올리는 파일이나 폴더의 이름이다.
- 같은 저장소에서 같은 경로를 올리면 프로젝트와 slug가 같다.
- 위치나 이름이 바뀌었으면 `--project`와 `--slug`에 이전 값을 쓴다. 이전 값은 `artifact list`로 확인한다.
- `--title`을 빼면 전에 쓴 제목이 그대로 남는다. 제목을 바꿀 때만 `--title`을 쓴다.
- `--note`에 이 버전에서 바뀐 점을 쓴다.

```sh
artifact publish design/onboarding/ --entry index.html --title "HWP 뷰어 온보딩 시안 A" \
  --note "시작하기 버튼의 높이를 48로 키웠어요"
```

## 댓글 반영

1. `artifact comments --project <프로젝트>`를 실행한다. 이 명령은 열린 댓글을 보여 준다.
2. 댓글마다 원본 파일을 찾아 고친다. [댓글 읽기와 반영](references/comments.md)을 읽는다.
3. 같은 slug로 새 버전을 올린다.
4. 댓글마다 `artifact reply <댓글 id> "<내용>"`으로 답글을 단다. 답글에는 고친 내용과 버전 번호를 쓴다.
5. 주소를 답의 첫머리에 두고 사용자에게 반영한 댓글을 알린다.

`artifact resolve`는 쓰지 않는다. 해결은 사용자의 몫이다.
사용자가 해결로 바꾸라고 말했을 때만 `artifact resolve <댓글 id>`를 실행한다.

`--project`를 빼면 모든 프로젝트의 댓글이 나온다. 지금 작업하는 프로젝트의 댓글만 반영한다.

## 사용자를 기다리기

사용자가 댓글이나 답변을 남기면 바로 이어서 일하려고 할 때 쓴다.

1. 주소를 사용자에게 전한다. 기다린다고 말한다.
2. `artifact wait --artifact <아티팩트 id>`를 실행한다.
3. 종료 코드를 본다. 0이면 출력에 새 소식이 있다. 2면 시간 안에 새 소식이 없었다. 2는 오류가 아니다.
4. 새 소식대로 일한다. 댓글은 위의 댓글 반영 절차를 따른다.
5. 출력의 끝에 있는 `artifact wait ... --after N` 명령으로 이어서 기다린다.

```sh
artifact wait --artifact onboarding
artifact wait --artifact 2jr9vh2e --after 41 --timeout 1800
```

- 새 소식은 사용자의 댓글, 답글, 다시 연 댓글, 폼의 답변이다.
- 기본은 90초를 기다린다. 사용자는 바로 답하지 않을 수 있다. 오래 기다리려면 `--timeout`을 늘리고 명령을 백그라운드로 실행한다.
- 기다리는 동안 할 수 있는 다른 일이 있으면 그 일을 먼저 한다.
- `--after`를 쓰면 일하는 동안 생긴 새 소식도 놓치지 않는다.
- `--artifact`만 쓰면 최신 버전을 올린 뒤의 새 소식부터 나온다. 이미 읽은 댓글을 건너뛰려면 `--now`를 쓴다.
- 자기가 올린 아티팩트는 `--artifact`로 기다린다. 범위를 빼면 다른 프로젝트의 새 소식에도 깨어난다.
- 짧은 간격으로 `artifact comments`를 되풀이해서 실행하지 않는다.
- 끝나지 않고 계속 구독하려면 `artifact watch`를 쓴다. 새 소식마다 한 줄을 출력한다.

자세한 것은 [사용자를 기다리기](references/waiting.md)에 있다.

## 폼으로 사용자에게 묻기

사용자가 결정할 것이 여러 개면 질문을 폼으로 올린다.
이 일의 절차는 `artifact-interview` 스킬에 있다. 그 스킬이 없으면 아래대로 한다.

1. `artifact ask --example > questions.json`으로 질문 파일의 예시를 받아서 고친다.
2. `artifact ask questions.json`을 실행하고 첫 줄의 주소를 사용자에게 전한다.
3. `artifact answers <아티팩트 id> --wait`로 답변을 기다린다. 종료 코드 2는 아직 답변이 없다는 뜻이다.
4. 답변대로 일을 이어 간다.

그림을 넣은 폼을 직접 쓰려면 [폼으로 사용자에게 묻기](references/forms.md)를 읽는다.

## 규칙

- 올리기는 서버가 도는 Mac 안에서만 된다. 다른 기기나 원격 세션에서는 올리지 못한다고 사용자에게 알린다.
- 공개 접속을 열지 않는다. Tailscale Funnel, 터널, 임시 서버를 대안으로 쓰지 않는다.
- 데이터 폴더(`artifact status`가 알려 준다)는 읽기만 한다. 파일을 직접 고치거나 지우지 않는다.
- 아티팩트의 삭제와 보관은 사용자가 화면에서 한다.
- 시험용 아티팩트를 실제 서버에 올리지 않는다.
- 명령이 실패하면 stderr의 안내를 먼저 읽는다. 서버가 응답하지 않으면 [문제 해결](references/troubleshooting.md)을 읽는다.

## 참고 문서

- [형식별 준비](references/formats.md): HTML, Markdown, 이미지, PDF, APK를 휴대폰에서 잘 보이게 만드는 방법.
- [댓글 읽기와 반영](references/comments.md): `artifact comments`의 출력 형식, 위치를 원본에서 찾는 방법, 반영 절차.
- [폼으로 사용자에게 묻기](references/forms.md): 폼의 규칙, 컨트롤과 답변의 값, `artifact answers`의 출력 형식.
- [사용자를 기다리기](references/waiting.md): `artifact wait`와 `artifact watch`의 출력 형식, 이어서 기다리는 방법, 오래 기다리는 방법.
- [문제 해결](references/troubleshooting.md): 서버가 응답하지 않거나 휴대폰에서 주소가 열리지 않을 때 확인할 것.
