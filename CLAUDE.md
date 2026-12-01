# CLAUDE.md

Reddit 해커톤 출품작: 게시물 하나가 섬 하나인 AI 공동 문명·경제 시뮬레이션. Devvit Web + Three.js + TypeScript.
**Players build. AI lives. Civilization emerges.**

새 세션은 이 순서로 읽는다: 이 파일 → `TASKS.md`(지금 할 일) → 필요한 설계 문서.

| 문서 | 내용 |
| --- | --- |
| `GAME_DESIGN.md` | 비전, 데일리 루프, MVP 범위 |
| `ARCHITECTURE.md` | 층 구조, 폴더, 저장 키, 일관성 규칙 |
| `ART_DIRECTION.md` | 스타일, 구현된 렌더링 기법, 성능 예산, 스크린샷 검수 항목 |
| `ECONOMY_RULES.md` | 경제 규칙과 주민 행동 알고리즘 (수식) |
| `AI_VALIDATION_SPEC.md` | AI Business Compiler, 도구 19종, 재검증, 인젝션 방어 |
| `REDDIT_CONSTRAINTS.md` | 플랫폼 제약, 해커톤 규칙, 사람이 해야 할 일 |
| `DEVELOPMENT_PLAN.md` | 일정과 위험 |
| `TASKS.md` | 작업 체크리스트 (계속 갱신) |
| `TEST_REPORT.md` | 실제 테스트 결과 (계속 갱신) |

## 현재 상태 (2026-12-02)

독립 실행(브라우저)에서 한 바퀴가 돈다: 땅 받기 -> 건물 배치 또는 자연어 생성 -> 한 문장으로 개업 -> 주민 방문·정산 -> 장부·일일 선물 -> 개조·직원·재고·대출로 키우기.
그 위의 목표: 섬 성장 단계(Hamlet→Capital)와 창립 보조금, 오늘의 주문 3개, 팁 통(지붕 위 동전을 눌러 걷기), 가게 등급(게이지를 채워야 별을 올림), 게시물의 섬 게시판 댓글. 규칙은 `src/shared/economy/progress.ts`, `grades.ts`.
구현·검증된 것과 남은 것의 목록은 `TASKS.md`의 "현재 상태 요약" 절과 그 아래(맨 아래가 최신)다. 경제 수치는 `ECONOMY_RULES.md`의 "경제 균형"과 "타이쿤 요소" 절이 최신이고 `src/server/balance.test.ts`가 그 목표를 검사한다.
Reddit에는 앱 `lands-game`으로 올라가 비공개 `r/lands_game_dev`에 설치돼 있다(0.0.46, 2026-12-02). 업로드할 때마다 `devvit logs`에서 storage check 10/10, play check 11/11을 확인하고, 실패하면 `devvit install lands_game_dev lands-game@<직전 버전>`으로 되돌린다. 번들은 ASCII로만 내보낸다(`vite.config.ts`, 이유는 TEST_REPORT 0.0.41–0.0.43 절). 실제 Devvit Redis의 트랜잭션·잠금은 자가 점검으로 확인했다. **Reddit 화면에서의 플레이, 두 계정 실시간 동기화, Gold 구매 흐름은 아직 사람이 확인하지 않았다.** 최신 상태는 `TEST_REPORT.md` 맨 위 절.
마감은 2026-12-08 18:00 PT. 해커톤 주제는 "daily game"이다.

개발 서버 창은 하나만 띄운다: `Start-Process cmd -ArgumentList '/c','title Islands dev server && npm run dev' -WindowStyle Minimized` (`/k`를 쓰면 서버가 끝나도 창이 남는다).

## 명령

```bash
npm run dev          # 브라우저 독립 실행 http://127.0.0.1:5173/game.html (Reddit 불필요)
                     # 서버 코드(src/server, src/shared)를 바꾸면 이 서버를 재시작해야 API에 반영된다
npm run dev:reddit   # devvit playtest (로그인 필요)
npm run typecheck    # tsc --build
npm test             # Vitest (src/**/*.test.ts)
npm run test:e2e     # Playwright (독립 실행 서버를 자동으로 띄움)
npm run shots        # 리뷰용 스크린샷 → e2e/shots/
npm run build        # Reddit용 빌드
npx devvit upload && npx devvit install lands_game_dev   # Reddit에 새 버전 올리고 테스트 서브레딧 갱신
npx devvit logs lands_game_dev --since 10m               # Reddit 서버 로그(업그레이드 때 storage check 결과가 찍힌다)
```

유용한 쿼리: `?quality=low|medium|high`, `?adaptive=0`(적응형 해상도 끔), `?post=<id>`(다른 섬). 인라인 뷰는 `/splash.html`.

## 반드시 지킬 규칙

1. **`src/shared`는 순수 TypeScript.** DOM, Three.js, Devvit을 import하지 않는다. 게임 규칙은 전부 여기에 두고 Vitest로 검증한다.
2. **서버 권한.** 화폐와 소유권은 서버 액션만 바꾼다. `/api/*`는 누구나 호출할 수 있으므로 신원은 `getContext()`에서만 얻고 입력은 전부 검증한다.
3. **AI는 결정하지 않는다.** LLM 출력은 제안이고, 경제 수치는 결정론 규칙이 계산한다. 유료 여부는 계산에 넣지 않는다.
4. **가짜 금지.** 화면의 값은 실제 상태에서 온다. 외부 연동이 불가능하면 이름에 `Mock`이 붙은 Provider를 쓰고 UI에도 표시한다.
5. **Devvit 제약.** 클라이언트는 외부 요청 불가(외부 GLB·이미지·스크립트 안 됨). AI 제공자는 OpenAI·Gemini만. Redis에는 set·list·스캔이 없다. 서버 요청은 30초. 자세한 내용은 REDDIT_CONSTRAINTS.md.
6. **건물은 Blueprint로.** 새 건물은 `shared/assets/catalog.ts`에 블루프린트로 추가한다. 외부에서 온 블루프린트는 반드시 `sanitizeBlueprint()`를 거친다.
7. **그래픽을 바꾸면 스크린샷을 본다.** `npm run shots` 후 `e2e/shots/*.png`를 직접 열어 ART_DIRECTION.md의 검수 항목으로 확인한다.
8. **이름을 하드코딩하지 않는다.** 표시 이름은 `gameConfig.displayName`뿐이다.
9. **UI 문자열은 `client/i18n`을 거친다.** UI 언어는 영어.
10. **완료하지 않은 것을 완료로 적지 않는다.** TASKS와 TEST_REPORT는 검증한 것만 갱신한다.

## 코드 관례

- 타입은 `type` 별칭, export는 named export. 캐스트는 경계(JSON 파싱 등)에서만.
- 상대 경로 import, 확장자 없이.
- 셰이더는 `patchMaterial()`(`client/render/shader/common.ts`)로 Three 내장 재질에 주입한다. 조명·그림자 경로를 유지하기 위해서다.
- 모델은 `GeoBuilder`로 부품을 합쳐 에셋당 지오메트리 하나를 만들고 InstancedMesh로 그린다. `uv.y`는 바람 가중치다.
- 좌표: 1타일 = 1유닛, 월드 원점은 그리드 중심, +x 동쪽, +z 남쪽, 해수면 y = 0.
- Windows 환경: bash heredoc 대신 Write 도구로 파일을 만든다.

## 사람에게 물어야 하는 것

Devvit 로그인, 앱 이름, 테스트 서브레딧, API 키, 도메인 승인 신청, 유료 생성 도구 사용 예산. 이런 것은 임의로 진행하지 않는다.
