# REDDIT_CONSTRAINTS.md — 플랫폼 제약과 대응 결정

조사일: 2026-11-24. 출처는 공식 문서 저장소 `reddit/devvit-docs`(main), 공식 템플릿 `reddit/devvit-template-react` / `-threejs`, npm 레지스트리(`@devvit/web` 0.15.6)다.
2026-12-07에 대회 규칙과 주최 측 Q&A를 직접 확인해 아래 제출 요건을 갱신했다. 실제 설치와 플레이 결과는 [제출 검수](TEST_REPORT.md)에 기록했다. [공식 규칙](https://redditgameofday2026.devpost.com/rules) · [주최 측 Q&A](https://redditgameofday2026.devpost.com/updates/48086-recording-yesterday-s-build-session-tips)

## 1. 해커톤 제출 요건

| 항목 | 내용 |
| --- | --- |
| 이름 | Reddit's Game of the Day Hackathon (`redditgameofday2026.devpost.com`) |
| 제출 마감 | 2026-12-08 18:00 PT (한국 시간 12-09 11:00) |
| 주제 | **Devvit Web으로 만든 "데일리 게임"** |
| 심사 기준 | Delightful UX / Polish / Reddit-y / Daily(recurring) content — 동일 가중 |
| 제출물 | 앱 링크, 테스트 서브레딧 링크, 실행 중인 게시물 링크, 영문 설명, 루트 `README.md`. 200명 미만 공개 테스트 커뮤니티를 권장하며 관리자 접근이 가능한 비공개 테스트 커뮤니티도 허용한다. 1분 미만 영상과 공개 저장소는 선택이다. |
| 주의 | 심사 기간(12-16까지) 동안 앱이 무료로 플레이 가능해야 함. `publish`는 해커톤 종료 후를 권장 |

**설계 영향:** 심사 기준 4개 중 하나가 "매일 반복되는 콘텐츠"다. 이 게임의 오프라인 경제 정산과 세계 뉴스를 **하루 단위 루프**로 전면에 내세운다 (GAME_DESIGN.md §데일리 루프).

## 2. 요구사항별 가능 여부

| 요구사항 | 결론 | 근거 / 한도 | 대응 |
| --- | --- | --- | --- |
| 외부 AI API 호출 | **서버에서만, OpenAI·Gemini만** | "the only AI providers we allow are OpenAI and Google Gemini... any other AI provider will be denied." LLM 사용은 앱 승인 필요 | Business Compiler는 Gemini/OpenAI 어댑터 2종. 키는 `settings.global`의 secret |
| 외부 GLB 동적 로딩 | **클라이언트 직접 로딩 불가** | CSP: "You can't have any external requests other than the app's webview domain" | 아래 §3 |
| 외부 3D 생성 API (Meshy/Tripo) | **거절 가능성 높음** | AI 제공자 제한 문구. 승인 사례 미확인 | 기본 경로는 LLM → Blueprint. GLB 경로는 Provider 인터페이스로만 유지 |
| 외부 저장소 | 제한적 | 승인 후보: supabase, firebase, spacetimedb, `*.s3.amazonaws.com`, `storage.googleapis.com`. 개인 도메인 불가 | MVP는 Redis만 사용 |
| 서버 실행 | 서버리스 | 요청 30초, 요청 본문 4MB, 응답 10MB. 웹소켓·스트리밍·`fs` 불가 | 긴 작업은 Scheduler로 쪼갠다 |
| Scheduler | 가능 | cron 최소 1분, 설치당 반복 작업 10개, `runJob` 분당 60회 | 정산 tick 1개 + 생성 작업 폴링 1개 |
| Redis 범위 | **서브레딧(설치) 단위 격리**, 포스트 간 공유 | 5GB(게시 앱)/100MB(미게시), 요청 5MB, 초당 4만 명령. **set·list·키 스캔 없음**. 트랜잭션(watch/multi/exec) 있음 | "커뮤니티 = 세계"와 정확히 일치. 인덱스는 zset/hash로 직접 관리 |
| 서브레딧 간 공유 | 불가 | 글로벌 Redis 없음 | 세계는 서브레딧 하나로 한정 |
| Realtime | 가능 | 메시지 1MB, 설치당 초당 100건. 클라이언트는 수신 전용. 채널명에 `:` 불가 | 부지 결합·낙찰 같은 이벤트만 방송 |
| Reddit Gold 결제 | 가능(심사 필요), 샌드박스 있음 | 가격 단계 5~2500 gold. 본인 인증 + 상품별 심사. 금지: 도박, 현금 환전 가능한 디지털 자산, 기능 페이월 | **MVP 제외.** `PaymentProvider` 인터페이스만 둔다 |
| 유저 간 거래 | 전용 조항 없음 | 단, 현금 가치로 교환 가능한 자산 금지 | 인게임 Coins 전용, 환전 기능 없음. 유료 생성물의 유저 간 거래는 **심사 문의 전까지 비활성** |
| UGC 의무 | 있음 | 신고 수단 제공, 본인 콘텐츠 삭제 가능, 포스트/계정 삭제 시 관련 데이터 삭제 | 에셋 `status: hidden`, 신고 액션, 삭제 트리거 처리 필요 (TASKS) |
| fetch 사용 조건 | ToS + 개인정보처리방침 필요 | README에 "Fetch Domains" 섹션, 도메인 심사 1~2 영업일 | **일정 위험.** §5 |
| 인라인 뷰 | 제약 있음 | 높이 320/512px, 1초 내 첫 콘텐츠, 스크롤 트랩 금지, 자동 확장 금지 | 인라인은 입력을 잡지 않고, 3D 엔진은 지연 로딩 청크 |
| 모바일 WebGL | **문서에 명시 없음(미확인)** | 공식 Three.js·Unity WebGL 템플릿이 존재 | 품질 티어 + 적응형 해상도. 실기기 검증 필요 |

## 3. "외부 GLB를 못 불러온다"에 대한 대안

1. **채택: Blueprint 경로.** LLM(Gemini/OpenAI)이 자연어를 `Blueprint` JSON(`src/shared/assets/blueprint.ts`)으로 변환하고, 클라이언트의 절차적 건축 키트가 렌더링한다.
   - 정책 준수(허용된 AI 제공자, 외부 로딩 없음).
   - 저장 크기가 수 KB라 Redis에 그대로 들어간다.
   - 모든 건물이 같은 키트와 셰이더로 그려지므로 **스타일 통일이 자동**이다.
   - 물리 수치(면적, 층수, 문·창문 수)를 서버가 직접 계산할 수 있어 검증이 결정론적이다.
   - 한계: 표현 범위가 키트의 부품으로 제한된다. "황금 용 조형물" 같은 자유 형상은 부품(곡선 튜브, 날개 등)을 늘려야 한다.
2. **보류: GLB 경로.** 서버가 외부 API에서 GLB를 받아 압축 후 Redis에 청크로 저장하고 `/api/asset/:id`로 서빙한다. 응답 10MB·요청 5MB 한도 안에서 가능하지만 도메인 승인이 전제다. `GenerationProvider` 인터페이스 뒤에 두고, 승인되면 켠다.
3. **번들 에셋.** 직접 만든 GLB는 클라이언트 번들에 넣을 수 있다(업로드 100MB 한도).

## 4. 프로젝트에 반영된 사실

- 스택: Devvit Web 0.15.6, Hono 서버, Vite 8, React 19, Three.js 0.187, Node 24 이상.
- `@devvit/start/vite` 플러그인은 `vite build`만 지원한다. 그래서 브라우저 개발용 `vite.standalone.config.ts`를 따로 둔다.
- 서버 번들은 단일 CJS(`dist/server/index.cjs`).
- 클라이언트 → 서버는 `/api/*`, 플랫폼 → 서버는 `/internal/*`. **`/api/*`는 누구나 호출 가능**하므로 신원은 항상 서버 컨텍스트에서 얻는다.
- `postData`는 2KB 한도이므로 섬 상태는 Redis에 둔다.
- Media 업로드는 이미지(PNG/JPEG/WEBP/GIF)만 된다.

## 5. 사람이 해야 하는 일 (일정에 직접 영향)

1. `npx devvit login` 후 테스트 서브레딧(회원 200명 미만, 공개) 생성, `npm run dev:reddit`으로 실기기 확인.
2. (완료, 2026-11-28) 앱 이름은 `lands-game`, 화면 이름은 Lands. `lands`와 `postland`는 이미 쓰이고 있었다.
3. **LLM 도메인 요청을 빨리 넣기.** `permissions.http.domains`에 `generativelanguage.googleapis.com` 또는 `api.openai.com`을 넣고 playtest하면 심사가 시작된다(1~2 영업일). ToS·개인정보처리방침 문서가 필요하다.
4. API 키 발급 후 `npx devvit settings set <key>`.
5. 해커톤 규칙 원문 확인(특히 생성형 AI·유료 기능 조항).
