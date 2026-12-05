# 4DD 하네스

에이전트(Claude, Codex)가 4DD 절차대로 개발하게 하는 지휘 프로그램과 검사 도구입니다. 무엇을 왜 만드는지는 [하네스 설계](../docs/harness-design.md)에, 지금 만드는 범위와 순서는 [첫 구현 조각 명세](../docs/harness-slice1.md)에 있습니다.

## 진행

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 시험 프로젝트 원본과 추적 ID 검사 | 끝 |
| 2 | 뼈대: `nodes.yaml`, 원장, `state.json` | 끝 |
| 3 | `4dd check`와 훅 (Claude, Codex, git), `4dd init` | 끝 |
| 4 | 관문 (N22~N26, N28) | 끝 |
| 5 | 도구 어댑터 (Claude, Codex) | Claude 끝. Codex는 훅 신뢰 뒤 확인 |
| 6 | 지휘 루프 `4dd run`, N27 리뷰 세션, `4dd human` | 끝 |
| 7 | 실패 원인 분류(에이전트가 고름) | 끝 |
| 8 | `4dd report` | 끝 |
| 9 | 완료 기준 전체를 Claude와 Codex로 | 끝: 두 도구 모두 T1~T3을 사람 개입 없이 |

### 조각 2 ([명세](../docs/harness-slice2.md))

끝 (2026-11-26, PR #7로 머지).

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 프로젝트 전체 ID(`4dd ids`, 겹침 검사, `--stage 0`)와 시험 프로젝트 `login-reset` | 끝 |
| 2 | `nodes.yaml` 넓히기: N01~N15, 사람 노드, 스테이지 세션, 리뷰 관문, 승인과 패킷 | 끝 (Stage 0·1 관문 검사, 지시문 포함) |
| 3 | 원장과 상태: `review`, `packet`, 넓힌 `human` | 끝 (다음 할 일 정하기의 Stage 0·1 경로 포함) |
| 4 | 사람 명령: `4dd story`, `4dd review`, `4dd human approve·reject --review` | 끝 (검토 페이지, 검토 해시, 셸에서 사람 명령 막기) |
| 5 | 노드 지시문과 `4dd context`의 새 읽을거리 | 끝 (「이번 기능」, PO의 말, Stage 2에서 돌아옴) |
| 6 | 지휘 루프: Stage 0 → 1 → 2 | 끝 (각본 PO로 스토리부터 Stage 2 끝까지, 스테이지 세션, 리뷰 세션 관문) |
| 7 | PO 창구 스킬 `4dd-po`와 검토 페이지 게시 | 끝 (`4dd init`이 스킬을 넣음, 검토 페이지 휴대폰 폭 확인) |
| 8 | `4dd report`에 더하는 질의 | 끝 (기능별 사람 개입·대기·되돌림·스테이지별 토큰) |
| 9 | 완료 기준 전체 | 끝 (두 도구로 각본 PO 실행, 고친 하네스로 Codex 사람 개입 0번. 오너가 PO인 실행 「회원 가입」으로 작업 5개, 거기서 찾은 하네스 문제 다섯 가지 고침) |

### 조각 3 ([명세](../docs/harness-slice3.md))

끝 (2026-11-30, PR #8로 머지).

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 시험 프로젝트 `login-app`(서버 + Expo 앱 뼈대), 로컬 빌드, `4dd device`, Maestro·Playwright 연기 시험 | 끝 (기기 30초, Android 빌드 3분 20초, Maestro 7초, 웹 1.2초) |
| 2 | 기능마다 작업 유형, `platforms`, 플랫폼별 인수 테스트 파일 규칙, `applies_to` | 끝 (디자인 노드 정의와 관문 넷, 픽스처 스크립트로 Android 130초·웹 12초) |
| 3 | 작업 세션에 Figma 열기, 노드별 허용 도구, `4dd figma check` | 끝 (오너가 로그인한 서버 하나만 엶, 한 번에 $0.08, 개인 토큰 없이 프레임 이미지) |
| 4 | N00F 디자인 시스템 | 끝 (실제 실행 4.4분, Figma 변수와 토큰 파일이 같음을 리뷰 세션이 확인, Code Connect는 저장소 짝 파일) |
| 5 | N03W·N03F, 검토 페이지의 화면 | 끝 (물을 것이 남으면 디자인 노드를 미룸, 검토 페이지에 프레임·상태 칩·디자인 시스템) |
| 6 | 프레임 이미지 고정 | 끝 (`4dd figma pin`은 없앰: 개인 토큰 없이 N03F가 이미지를 받고 N04 승인 패킷이 고정) |
| 7 | N26F 화면 비교 | 끝 (위 96·아래 72를 빼고 허용 5%, 지휘 루프가 가상 기기를 띄우고 끔) |
| 8 | Claude 실제 실행 | 끝 (「로그인 화면」 작업 7개, 시나리오 17개가 Android·웹에서 통과, 하네스·환경 문제 여러 개를 고침, 약 $35) |
| 9 | 완료 기준 전체 | 끝: Claude 다시(개발자 개입 1번), Codex(4번), 오너 PO 「회원 가입 화면」(4번), 다 고친 하네스로 Codex 화면 기능(0번)과 Claude 백엔드 스토리(0번). 하네스 문제 열세 가지 고침 |

### 조각 4 ([명세](../docs/harness-slice4.md))

명세 승인 (2026-11-30). 9단계까지 마쳤습니다.

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 스프린트 일감: 여러 스토리의 Stage 0 차례, 스프린트로 묶기, Stage 1을 스프린트 단위로 | 끝 (스토리 줄, `sprint` 이벤트, 기능마다 패킷 1 → 2, N15 `--feature`, `4dd status`에 스프린트, 각본 시험으로 스토리 둘이 한 스프린트를 끝까지) |
| 2 | N00 제품 목표와 완성 조건, N02의 완성 조건 ID | 끝 (`4dd product`, N00 지시문과 관문 `product_sections`·`product_links`, 제품 목표 검토 페이지와 패킷 `product`, N02의 `(P1)`·`(P-)`, N04 페이지의 완성 조건 칩, 각본 시험으로 N00 되돌림·승인 뒤 N02까지) |
| 3 | N2D 진행 요약 | 끝 (반복 노드 `repeat`, `.4dd/progress.md`와 `4dd progress`, 실행이 멈출 때마다와 그날 처음 끝난 작업 뒤, 맨 위 「PO에게 전할 말」 세 줄, 창구 스킬) |
| 4 | Stage 3: N31 시연, N31F, N32 리뷰 세션과 진행도 | 끝 (스프린트 백로그를 끝내면 Stage 3, N31 시연과 마지막 N28 재사용, N31F 나란히 비교 이미지, N32 리뷰 세션 판정과 관문 `verify_complete`, 원장 `progress`, `.4dd/sprint/<SP>/`) |
| 5 | N33 스프린트 리뷰 페이지, `4dd feedback`, 피드백 분류, 다음 스프린트의 스토리 | 끝 (`answer: feedback`, 스프린트 리뷰 페이지, `4dd feedback`과 `--fill`, 원장 `feedback`과 넓힌 `classify`, 분류 세션과 관문 `feedback_classified`, 새 요구는 새 기능·화면 수정과 버그는 다시 연 기능, `specs/backlog.md`, 관문 `bug_scenario`와 다시 연 기능의 `requirements_kept`, N33 뒤 진행도) |
| 6 | Stage 4: 회고 패킷, 회고 세션, 학습 후보, 서비스 완성 | 끝 (N41~N44 회고 세션 `session: stage`, 회고 패킷 `.4dd/sprint/<SP>/retro-packet.md`, 관문 `retro_evidence`·`learnings_append_only`, 학습 후보는 하네스가 더함, 서비스 완성 검토 페이지와 패킷 `done`·원장 `project_done`, `4dd report --sprint`·`4dd sprint`, 보류한 버그는 `4dd story`로 다시 받음) |
| 7 | 검토 페이지의 승인 버튼과 댓글, `po` 설정 | 끝 (버튼 칸과 카드 「댓글」, 버튼 글 `승인 RV7 · 해시 8자`·`고칠 점`·`피드백`, `--channel page --who --comment`, 설정 `po: {name}`, PO가 아닌 사람의 글은 의견 `kind: opinion`이나 이해관계자 피드백, `4dd human opinion`, 창구 스킬. 오너 휴대폰 확인은 10단계) |
| 8 | 시험 세트와 `4dd replay` | 끝 (N29가 `.4dd/replay/<T>.yaml`에 쌓음, 작은·큰 세트, 하네스 커밋을 `git archive`로 꺼내고 시험 프로젝트를 시작 커밋으로 꺼내 그 버전의 `4dd run --max-tasks 1`, 원장 `replay`와 비교표 `.4dd/replay/runs/`, 흔들림 재기와 판정, `--reuse-base`, `4dd replay list`, 보고서 칸. 실제 에이전트의 첫 비교는 9단계) |
| 9 | Claude 실제 실행 (스프린트 두 바퀴) | 끝 (각본 PO로 SP1·SP2, 작업 12개, 완성 조건 4/4로 「서비스 완성」, $41.90, 각본 PO 밖 사람 개입 0번, 하네스 문제 네 가지 고침, 실제 에이전트의 시험 세트 첫 비교) |
| 10 | 완료 기준 전체: Codex, 오너가 PO인 스프린트 리뷰 | 끝 (Codex로 SP1이 Stage 0~4, 작업 7개, 오너가 휴대폰 버튼·카드 댓글로 N15 승인과 N33 답(`channel: page`), 개발자 개입 4번과 그 원인 고침: 가상 기기 밀도 480, 픽스처가 Maestro에 시험 포트를 넘김) |

### 조각 5 ([명세](../docs/harness-slice5.md))

명세 승인 (2026-12-03). 10단계 모두 마쳤습니다 (조각 5 끝, 2026-12-03).

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 하네스 버전 관리, 원장 `learning` 이벤트, 보고서의 하네스 버전별·규칙 전후, `test_wrong` | 끝 (`4dd check version --staged`(pre-commit)·`--range`(CI), 버전 0.3.0, N24가 남긴 `test_wrong`을 확인 리뷰 세션(`N24.review.md`)이 맞다고 하면 N23으로) |
| 2 | N44 후보 거르기 | 끝 (회고 패킷의 「거를 학습 후보」, `## 거르기` 칸과 관문 `triage_complete`, 규칙인 지시문 후보는 시험 중·하네스 변경·퇴역, `[instruction]` 개선 항목은 「<노드> 지시문: <한 줄>」, `4dd learn list`, 버전 0.4.0) |
| 3 | 후보 시험과 `4dd learn trial` | 끝 (주의점 목록 `FOURDD_NOTES`와 맥락의 「승격된 주의점」 칸, 같은 하네스 커밋에 줄 하나를 더한 후보, 근거 작업을 더한 세트, 한 번 재는 흔들림, 비용 상한, N44 뒤 자동 차례, 버전 0.5.0) |
| 4 | 승격과 적용 | 끝 (승격 차례: 나아진 줄을 예산 안일 때 승격 리뷰 L1에, `node_end` `part: promote`. 스프린트를 열 때 넣을 주의점 목록 `notes`, 넣기 직전 근거·지시문 해시·예산 확인, 퇴역·다시 시험 제안과 승격 검토 페이지 `4dd review --learn`, `4dd learn retire|keep`, 시험 임시 폴더 정리, 버전 0.6.0) |
| 5 | 공통 층 | 끝 (`harness/learnings.yaml`과 `LC` ID, `from`(폴더 이름·첫 커밋), 쓰인 승격된 줄을 공통 층으로 제안, `4dd learn common`, 다른 프로젝트가 처음부터 넣음, 사본으로 그 줄을 뺀 것과 다시 견주고 판정을 뒤집음, 확정·빼기는 승격 검토 페이지, 공통 층을 바꾸면 버전 끝자리 올림, 버전 0.7.0) |
| 6 | 사람 표본 | 끝 (`nodes.yaml` `sample: {page}`, N12 통과·N29 작업 완료를 해시로 뽑음, 원장 `sample`, 비율은 자리마다 최근 10개 답의 고친 비율로 반·두 배(10~100%), 기준이 바뀐 작업은 늘 뽑음, N15·N33 페이지의 표본 카드(개발자 칸), `4dd feedback --sample`·버튼 글 `표본 SM RV · <글>`, 고칠 점은 하네스가 버그로 분류해 N33 때 다시 연 스토리에, 보고서 「표본」, 버전 0.8.0) |
| 7 | 프로필 `lite`·`spike` | 끝 (`4dd story --profile`, 원장 `human` `profile`, `nodes.yaml` `profiles`(없으면 full·lite), lite는 N03W·N03F·N26F·N31F와 모두 lite인 스프린트의 N41~N43을 건너뛰고 다음 노드의 `node_start` `skipped`에 남김, lite 화면 기능은 디자인 시스템이 있어야, 맥락·N04 페이지의 lite 안내, spike는 다음 `4dd run`이 임시 폴더에서 N21~N25만(`stopAfter`) 돌리고 `specs/spikes/<이름>.md`와 원장 `spike`만 남김, 보고서 「프로필과 입력 통로」, 버전 0.9.0) |
| 8 | 이슈 입력 통로 | 끝 (`4dd intake`, 설정 `po.github`·`issues`(repo, label), `4dd run`이 시작할 때와 멈추기 전에 읽음, PO의 이슈는 스토리(원장 `channel: issue`·`issue`·`who` 해시), 다른 사람은 의견, 라벨로 유형·프로필, 답글(받음·의견·검토 페이지 주소·닫기), 「4dd 다시」, 하네스 답글은 「4DD 하네스」 머리로 가림, 비공개 시험 저장소 r0feynman/4dd-trials-issues로 실제 확인, 버전 0.10.0) |
| 9 | Claude 실제 실행 | 끝 (첫 프로젝트에서 `4dd retro again`으로 N44를 다시: 거르기 → 시험(L4 나빠짐, L5 나아짐) → L5 승격 → SP2의 N22 `loaded`. 오너가 휴대폰 버튼으로 RV11 승인해 공통 층 LC1. 두 번째 프로젝트 한 스프린트(작업 13개): 이슈 #3이 스토리, lite·spike, 표본 카드, LC1을 처음부터 쓰고 다시 견줌(나아짐). `4dd report --compare`. 표시 가격 약 $80, 하네스 고침 여섯 가지, 0.15.0) |
| 10 | 완료 기준 전체: Codex | 끝 (복사본 둘: 첫 프로젝트에서 거르기·시험(L4·L5·L6·L8·L10 모두 나빠짐, 승격 없음), 두 번째 프로젝트에서 LC1이 Codex 세션의 N22에 들어감. Codex는 같은 버전 두 번에 되돌림 0 → 8로 흔들림이 큼) |

### 조각 6 ([명세](../docs/harness-slice6.md))

디자인 레퍼런스 보충. 명세 승인 (2026-12-04), 같은 날 오너가 방향을 바꿈(화면 패턴, 브랜드 초안, 색 계산). 1~7단계가 첫 MVP입니다.

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 레퍼런스 자리와 맥락 | 끝 (`design/principles.md`, 제품 목표의 `## 브랜드 방향`과 관문 `product_sections`, `design/references/`, 맥락 항목 `design_principles`·`brand`·`design_refs`·`rationale`, PNG를 긴 변 720으로 줄여 `.4dd/shots/refs/`에, Codex `--image`, 원장 `loaded`의 `file`, 버전 0.16.0) |
| 2 | 오너 입력 길 (PO 창구가 말·링크·사진을 받음) | 코드 끝, 실제 확인 기다림 (`4dd product --chat-photos <n>`이 PO 창구 세션의 대화 기록에서 사람이 붙인 사진을 꺼내 `design/references/`에, 공유 폴더 `--photos`, `--replace-photos`, 공개 원격이면 거부, 원장 `human`의 `photos`, 버전 0.17.0) |
| 3 | 디자인 노드와 리뷰의 등급·점수, 관문 셋 | 끝 (N00F 근거 기록·Material 3 토큰·부품 여덟·견본 `design/sample.png`, 관문 `design_contrast`·`design_scale`·`rationale_complete`, `design/critique-rubric.md`, 디자인 리뷰 출력 `severity`·`heuristics`·`generic`과 P0·P1이면 실패, 원장 `review_scores`, 보고서 「디자인 리뷰 점수」, N04 `alt: N00F`(「디자인 시스템부터」), `4dd critique`, 버전 0.18.0) |
| 4 | 검토 페이지의 레퍼런스 칸, 가린 전후 비교 페이지 | 끝 (N00 페이지의 브랜드 방향 카드와 좋은 화면 예·사진도 승인 해시에, N04 페이지의 화면 리뷰 등급·점수·프레임마다 등급 칩·견본·근거 기록·「디자인 시스템부터 다시」 안내, `4dd blind`(가린 A·B 페이지와 열쇠, `--decode`), 버전 0.19.0) |
| 5 | 디자인 하네스가 알아서 (2026-12-04 오너 결정) | 끝 (화면 패턴 `design/patterns/login.md`·`form.md`와 맥락 항목 `screen_patterns`, 색 계산 `@material/material-color-utilities` 0.3.0과 `4dd color`, `design_contrast`가 근거 기록의 seed로 다시 계산, N00 브랜드 방향 초안, 사진 길은 선택, 버전 0.20.0) |
| 6 | 시안 3개 (2026-12-04 오너 결정) | 끝 (N00F 부분 차례 research(웹)·drafts(시안마다 한 차례), 원장 `part`·`round`, `design/drafts/r<차례>/`, 관문 `drafts_complete`, 시안 리뷰와 추천 `review.json`, 제품 목표 검토 페이지의 시안 카드·무드보드·차례 비용, `4dd drafts again|refine`, `4dd human approve --draft`, 고른 시안을 브랜드 방향·`design/references/`로, 맥락 항목 `draft`, 버전 0.21.0) |
| 7 | 실제 실행 Claude: 「로그인 화면」 전후와 오너 평가 | 끝 (2026-12-05, 가린 비교 6/6 새 하네스·「완성 선언해도 됨」; 뒤이어 번호 목록 물을 것·worktree 버전 검사·replay 남은 서버·PO 창구 커밋 범위와 원장 되돌림·`4dd blind --decode --root`, 버전 0.32.0~0.35.0). 실행 중 오너 의견으로 고침: 시안 페이지 버튼(카드마다 의견, 어느 버튼이든 모두 보냄, 보낸 글·잠긴 까닭, 차례 중에 더한 말로 차례 다시, 버전 0.22.0), 레퍼런스를 제대로 파악하기(레퍼런스 먼저·같은 종류의 실제 앱 화면 3~5장·분석 카드 `analysis/<ID>.json`과 `4dd measure`·분석 값을 시안의 `values`로·글꼴 목록 `design/fonts.json`·닮음 대조 `resemblance`와 새 P1·모방 규칙 좁힘·시안 페이지의 레퍼런스 → 뽑은 값 → 적용한 곳, 버전 0.23.0; 어두운 바탕 시안의 팔레트·색 계열 규칙·고친 뒤 지나는 시안은 다시 그리지 않음, 버전 0.24.0; 시안 차례마다 새 아티팩트·제목 「시안 N차」·앞뒤 차례 링크·`4dd review --round <n>`(지난 차례 잠금), 버전 0.25.0; JPEG 레퍼런스(`jpeg-js` 0.4.4, 재기·관문·줄이기, 원장 `loaded[].skipped`), 버전 0.26.0; 리뷰에서 걸린 시안은 관문을 지나도 다시 그림, 버전 0.27.0; 시작 화면의 뜻·PO가 정한 두 장·지어낸 기능 금지·PO가 정한 서비스·사람이 넣은 후보, 버전 0.27.1; 묶음 모자람 보고·둥글기 어림값 비워 둠, 버전 0.28.0; 잰 팔레트에 작은 강조색, 버전 0.29.0; 시안 값은 다시 잰 레퍼런스와 견줌, 버전 0.30.0; 고른 차례 잠금·`4dd font fetch`(해시 확인)·고른 시안 색 덮어쓰기와 `design_contrast`, 버전 0.31.0) |
| 8 | 실제 실행 Codex: 같은 전후와 오너 평가 | 진행 중 (2026-12-05 시작. Figma 하루 상한을 하네스가 지킴: 원장의 호출을 UTC·미국 서부 날짜로 세어 많은 쪽, 닿았거나 지난번만큼 쓰면 넘을 때 Figma 노드를 시작하지 않음, Claude 세션 안은 훅이 막음, 설정 `figma.daily_limit`(기본 200)·`figma.count_with`, `4dd figma usage`; Codex 시안 차례의 Figma 호출 수 빠짐 고침, 버전 0.36.0) |
| 9 | Stage 2: 새 디자인으로 Claude 한 번 | 끝 (2026-12-05, 오너 승인으로 8단계보다 먼저: N26F 첫 통과 Android 6/6·웹 6/6(조각 3 6/8·8/8), 작업 7개 판단 노드 첫 통과 100%, 사람 개입은 각본 승인 둘뿐, Stage 2 64분 $17.25; 가린 비교의 답이 N04 대기를 풀던 것 고침, 상태 형식 10, 버전 0.37.0) |
| 10 | 오너 선택에서 배우기 | 끝 (2026-12-05, 각본: 시안 승인에 리뷰 추천 `draft_pick`, PO가 추천과 다르게 고르면 N00F 학습 후보(출처 `draft_pick`), N04에서 디자인을 「아직」으로 되돌린 말은 그 디자인 노드의 후보(출처 `design_reject`), 회고 패킷 「스펙과 화면 품질」에 시안 고르기와 다시 요청 횟수, N42·N44 지시문, 버전 0.38.0) |

#### 하네스 버전 올리는 법 (조각 5)

하네스 파일(`nodes/`, `src/`, `skills/`, `design/`, `learnings.yaml`)을 바꾸는 커밋은 `nodes/nodes.yaml`의 `version`을 함께 올려야 합니다. 저장소의 pre-commit(`git config core.hooksPath .githooks`)과 CI가 `4dd check version`으로 막습니다. 시험(`test/`), 픽스처(`fixtures/`), README만 바꾸면 올리지 않습니다.

| 바뀐 것 | 올릴 자리 | 예 |
|---|---|---|
| 지시문이나 주의점(공통 층)만 | 끝자리 | 0.3.0 → 0.3.1 |
| 관문·노드·검사·코드, 원장 이벤트나 필드를 더함 | 가운데 자리 | 0.3.0 → 0.4.0 |
| 원장 형식(`ledger.ts`의 `SCHEMA_VERSION`)이 바뀌어 이미 있는 이벤트를 다르게 읽어야 함 | 앞자리 | 0.4.0 → 1.0.0 |

전체 조각과 순서는 [하네스 설계의 「구현 조각」](../docs/harness-design.md#구현-조각)에 있습니다.

## 폴더

```
src/cli.ts                  4dd 명령의 입구
src/trace.ts                추적 ID 검사 (R, @S, T)
src/nodes.ts                노드 정의 읽기와 형식 검사, 다음 노드, 실패 원인별 경로
src/config.ts               프로젝트 설정(4dd.config.yaml) 읽기
src/ledger.ts               원장(.4dd/events.jsonl) 쓰기·읽기
src/state.ts                원장에서 state.json 만들기
src/glob.ts                 경로 패턴 (writes, locked)
src/lock.ts                 쓰기 잠금 규칙, 기준 해시, 차례 뒤 변경 검사, 원장 지키기
src/hooks.ts                Claude·Codex 훅 입구
src/guard.ts                git pre-commit과 차례 뒤 변경 검사 (원장 기록 포함)
src/git.ts                  git 부르기
src/init.ts                 4dd init
src/gate.ts                 관문: 명령 실행, 추가 검사, test_flaky·env 판정
src/testscan.ts             소스에서 테스트 수와 건너뛰기 표시 세기
src/context.ts              세션에 보낼 지시문과 「이번 작업」 모으기
src/adapters.ts             도구 어댑터: Claude(claude -p), Codex(codex exec)
src/turn.ts                 작업 세션 노드 한 차례
src/setup.ts                4dd setup codex (사용자 설정에 Codex 훅)
src/route.ts                원장만 보고 다음 할 일 정하기
src/run.ts                  4dd run: 지휘 루프 (작업 선택, 노드 실행, 커밋, 횟수 제한, 사람 대기)
src/human.ts                4dd human: 승인, 힌트(학습 후보), 분류 바로잡기, 보류
src/classify.ts             실패 원인 분류 (기계 → 세션이 고름 → 기본 원인)
src/report.ts               4dd report: 개선 지표와 반복 실수·비효율 질의
src/plan.ts                 Stage 0·1의 산출물 읽기: 칸, 물을 것, 스프린트, 검토·패킷 해시 (조각 2)
src/po.ts                   PO 창구의 사람 명령: 4dd story, 4dd review, 검토 승인·되돌림 (조각 2)
src/device.ts               가상 기기 띄우기·끄기 (4dd device, 조각 3)
src/design.ts               디자인 산출물 형식과 관문 검사: 토큰, Code Connect, 화면 상태, 프레임 (조각 3)
src/figma.ts                Figma 연결 확인 (4dd figma check --agent, 조각 3)
src/figmalimit.ts           Figma 하루 상한: 원장의 호출을 UTC·미국 서부 날짜로 세어 많은 쪽, 닿으면 Figma 노드를 시작하지 않음 (4dd figma usage, 조각 6)
src/visual.ts               화면 비교: 찍은 화면과 고정한 프레임 이미지 (N26F, 조각 3)
src/review.ts               검토 페이지 HTML (N04 스펙·시나리오, N15 목표·백로그·설계, N00 제품 목표, N33 스프린트 리뷰)
src/feedback.ts             스프린트 리뷰 피드백: 분류 형식과 관문, 다음 스프린트의 스토리, 다시 연 기능 (N33, 조각 4)
src/replay.ts               시험 세트: 쌓기(N29), 세트 고르기, 하네스 버전·프로젝트 꺼내기, 다시 돌리기, 흔들림과 비교 (4dd replay, 조각 4)
src/retro.ts                회고: 스프린트의 기록과 지표, 회고 패킷, 회고·개선 항목 관문, 학습 후보, 서비스 완성까지 남은 것 (N41~N44, 조각 4)
src/version.ts              하네스 버전 검사: 하네스 파일이 바뀌면 nodes.yaml의 version이 올랐나 (4dd check version, 조각 5)
src/learn.ts                학습 승격: 하네스 버전별 지표와 규칙 전후, N44 거르기와 학습 항목 적기, 후보 시험(4dd learn trial), 4dd learn list (조각 5)
src/notes.ts                승격된 주의점: 넣을 목록(FOURDD_NOTES), 맥락의 「승격된 주의점」 칸 (조각 5)
src/sample.ts               사람 표본: 표본 자리(N12, N29)의 뽑기와 비율, 표본 카드, 보고서 칸 (조각 5)
src/profile.ts              프로필: 기능의 프로필, 프로필로 건너뛰는 노드, 보고서 칸 (조각 5)
src/spike.ts                스파이크: 임시 폴더에서 N21~N25만 돌리고 결과 보고 (조각 5)
src/intake.ts               이슈 입력 통로: 라벨 이슈를 gh로 읽어 스토리·의견, 답글과 닫기 (4dd intake, 조각 5)
src/designref.ts            디자인 레퍼런스: 브랜드 방향 칸 읽기, 좋은 화면 예 목록, 세션에 넘길 이미지 줄이기, 채팅 사진 꺼내기 (조각 6)
src/blind.ts                가린 전후 비교 페이지와 열쇠, 오너의 답 풀기 (4dd blind, 조각 6)
src/draftplan.ts            시안 차례 정하기: 원장만 보고 차례 번호·종류·다음 부분, 고른 시안 (조각 6)
src/drafts.ts               시안: 레퍼런스·시안 차례 돌리기, 관문, 시안 리뷰, 페이지용 시안, 고른 시안을 제품 목표로 (조각 6)
src/color.ts                색 계산: 주 색에서 Material 3 색 역할과 대비 (4dd color, 관문의 seed 견주기, 조각 6)
src/proc.ts                 하네스가 띄운 프로세스 뒷정리: 환경 변수 표식으로 남은 프로세스를 찾아 끔 (replay, 조각 6)
src/fonts.ts                글꼴 넣기: 글꼴 목록의 굵기별 파일을 받아 sha256 확인 뒤 앱 폴더에 (4dd font fetch, 조각 6)
src/measure.ts              레퍼런스 화면 이미지(PNG·JPEG)에서 잴 수 있는 값: 바탕색, 색 코드와 면적, 주 색(면·강조점), 좌우 여백, 내용 띠 (4dd measure, 분석 카드, 조각 6)
design/patterns/            화면 패턴: 화면 종류마다 잘 만든 앱들이 공통으로 하는 것과 피할 흔한 기본값 (글만, 조각 6)
design/principles.md        디자인 원칙과 Material 3 규칙 (하네스 공통, 디자인 노드와 리뷰가 받음, 조각 6)
design/critique-rubric.md   디자인 리뷰 루브릭: 등급 P0~P3, 닐슨 휴리스틱 0~4점, 4DD의 P1 목록 (Impeccable 옮김, 조각 6)
design/fonts.json           글꼴 목록: 성격이 다른 OFL 한글 글꼴 다섯과 google/fonts 원본 파일의 커밋·git 해시 (시안과 디자인 시스템이 고름, 조각 6)
nodes/nodes.yaml            노드 정의의 원본 (Stage 2)
nodes/instructions/         작업 세션과 리뷰 세션이 받는 노드 지시문
skills/4dd-po/              PO 창구 스킬 원본 (4dd init이 프로젝트의 .claude/skills/로 넣음)
test/                       하네스 테스트
fixtures/login-backend/     시험 프로젝트 원본 (4dd init이 복사해서 돌림)
fixtures/login-reset/       로그인이 끝난 시험 프로젝트 (조각 2, 두 번째 기능을 더함)
fixtures/login-app/         로그인·회원 가입이 끝난 서버와 Expo 앱 뼈대 (조각 3, 화면 기능을 더함)
fixtures/login-reset.story.md  조각 2 시험 스토리 (PO 창구가 4dd story로 넣음)
```

## 쓰는 법

Node 24 이상이 필요합니다. TypeScript 파일을 Node가 바로 실행하므로 빌드 단계가 없습니다.

```bash
npm install
npm test
npm run typecheck
node src/cli.ts check trace fixtures/login-backend
node src/cli.ts check version --staged          # 하네스 파일을 바꿨으면 버전을 올렸나 (pre-commit이 부름, CI는 --range)
node src/cli.ts status <프로젝트 폴더>
node src/cli.ts init <새 폴더>          # 시험 프로젝트를 새 git 저장소로
node src/cli.ts check path specs/login/spec.md --node N22 --root <프로젝트 폴더>
node src/cli.ts gate N24 --task T1 --run NR1 --root <프로젝트 폴더>
node src/cli.ts context N22 --task T1 --root <프로젝트 폴더>
node src/cli.ts turn N22 --task T1 --agent claude --root <프로젝트 폴더>   # 실제 에이전트를 돌림 (사용량이 듦)
node src/cli.ts setup codex                                              # 한 번만. 그다음 codex에서 /hooks로 신뢰
node src/cli.ts run --agent claude --max-tasks 1 --root <프로젝트 폴더>   # 지휘 루프 (실제 에이전트, 사용량이 듦)
node src/cli.ts human hint "<힌트>" --root <프로젝트 폴더>                 # 사람을 기다릴 때
node src/cli.ts replay list --root <프로젝트 폴더>                         # 쌓인 시험 세트와 작은 세트
node src/cli.ts learn list --root <프로젝트 폴더>                          # 학습 항목: 후보·시험 중·승격·퇴역, 거르기
node src/cli.ts learn trial L5 --root <프로젝트 폴더>                       # 시험 중인 줄을 시험 세트로 견줌 (실제 에이전트, 사용량이 듦)
node src/cli.ts replay --set small --base <커밋> --candidate <커밋> --root <프로젝트 폴더>   # 하네스 두 버전 비교 (실제 에이전트, 사용량이 듦. 같은 커밋 둘이면 흔들림 재기)
```

`4dd check`의 종료 코드는 0 통과, 2 막음, 1 잘못된 사용이나 오류입니다. 추적 검사의 주의는 통과로 칩니다. 전체 명령은 `node src/cli.ts`를 인자 없이 돌리면 나옵니다.
