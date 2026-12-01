# ARCHITECTURE.md — 시스템 아키텍처

## 층 구조

```
src/shared   순수 TypeScript. DOM도 Devvit도 Three.js도 모른다. 게임 규칙의 전부.
src/server   Hono API. shared의 규칙을 저장소(포트)에 연결한다.
src/client   React UI + Three.js 렌더링 엔진. 규칙을 직접 실행하지 않고 서버 결과를 그린다.
```

의존 방향은 `client → shared ← server` 한 가지뿐이다. `shared`는 어디서도 import하지 않는다. 이 규칙 덕분에 경제·주민 시뮬레이션은 Vitest로 브라우저 없이 검증되고, 나중에 독립 웹 게임으로 옮길 수 있다.

## 폴더

```
src/shared/
  core/        rng.ts(시드 난수), noise.ts                         ✅
  world/       terrain.ts, islandGenerator.ts, islandNames.ts      ✅
               plotMatcher.ts(타일 매칭), pathfinding.ts           Phase 2/4
  assets/      blueprint.ts(스키마·정화·측정), catalog.ts(내장 21종) ✅
  model/       models.ts — 31개 데이터 모델                         ✅
  api/         contracts.ts — 클라이언트/서버 계약                   ✅
  config/      gameConfig.ts                                       ✅
  economy/     rules.ts, settlement.ts                             Phase 4
  population/  residents.ts, utility.ts, tourism.ts                Phase 4
  validation/  tools.ts(MCP 호환 도구), compiler.ts                 Phase 3
  market/      listings.ts, auctions.ts                            Phase 6
src/server/
  app.ts       플랫폼 독립 API (createApi)                          ✅
  index.ts     Devvit 진입점 (메뉴, 트리거, 스케줄러 연결)             ✅
  ports/       kv.ts — 저장소 포트                                  ✅
  adapters/    devvitKv.ts, memoryKv.ts                            ✅
               llm/(gemini, openai, mock), payment/                Phase 3/6
  services/    islandService.ts                                    ✅
src/client/
  render/      Engine.ts + shader/ terrain/ water/ vegetation/ objects/ kit/ lighting/ post/ camera/  ✅
  ui/          App, IslandCanvas, Hud, icons                       ✅
  state/       store.ts (Zustand)                                  ✅
  platform/    platform.ts — Devvit 클라이언트 API 래퍼               ✅
  i18n/        en.ts                                               ✅
e2e/           Playwright (스크린샷 리뷰 + 동작 검증)                 ✅
```

## 모듈과 인터페이스

| 모듈 | 위치 | 입력 → 출력 | 상태 |
| --- | --- | --- | --- |
| Rendering Engine | `client/render` | `IslandScene{seed, grid, objects}` → 화면. `setMood`, `setGridVisible`, `focusObject`, `onSelect` | 구현 |
| World Engine | `shared/world` | 시드 → `TerrainGrid` + `PlacedObject[]`; 부지 + 섬 → 배치 후보 점수 | 생성 구현, 매칭 예정 |
| Building Engine | `shared/world` + `client/ui/editor` | 편집 명령 → 새 `Plot` (불변 갱신, Undo 스택) | 예정 |
| Asset Generation | `shared/assets` + `server/adapters/llm` | 프롬프트 → `AssetGenerationJob` → `Blueprint` | 스키마 구현 |
| AI Validation | `shared/validation` | `Plot` + 설명 → `ValidationReport` + `BusinessLicense` | 예정 |
| Population / Economy | `shared/population`, `shared/economy` | 세계 상태 + tick → 새 상태 + `Transaction[]` + `WorldEvent[]` | 예정 |
| Marketplace | `shared/market` | 명령 → 소유권·지갑 변경 (트랜잭션) | 예정 |
| Reddit Integration | `server/index.ts`, `server/adapters`, `client/platform` | Devvit ↔ 포트 | 기본 구현 |

**순수 함수 원칙:** `shared`의 엔진은 `(state, command, rng) → { state, events }` 형태다. 저장과 시간은 서버가 주입한다.

## 요청 흐름

```
클라이언트 ── fetch /api/init ──▶ Hono(createApi)
                                    │ getContext()  ← Devvit이 주는 postId/userId (클라이언트 값 신뢰 안 함)
                                    ▼
                               islandService ──▶ KeyValueStore(포트) ──▶ Devvit Redis | 메모리
```

독립 실행(`npm run dev`)에서는 Vite 미들웨어가 **같은 `createApi`**를 메모리 저장소로 띄운다. 서버 코드가 두 벌이 되지 않는다.

## 저장 키 (Devvit Redis, 서브레딧 단위)

Redis에 set·list·키 스캔이 없으므로 목록은 zset이나 hash로 직접 색인한다.

| 범위 | 키 | 형식 | 변경 주체 |
| --- | --- | --- | --- |
| C | `world:meta` | JSON `CommunityWorld` | 정산 tick |
| C | `world:tick` | JSON `SimulationTick` | 정산 tick (watch로 중복 방지) |
| C | `world:islandCount` | 정수 | 섬 생성 ✅ |
| C | `islands` | zset (score = 생성 시각) | 섬 생성 |
| C | `residents:{bucket}` | hash id → JSON `Resident` | 정산 tick |
| C | `asset:{assetId}` | JSON `Asset` | 생성 완료 시 1회 |
| C | `tx:{txId}` | JSON `Transaction` (1회 기록) | 모든 화폐 이동 |
| C | `listing:{id}`, `market:open`(zset) | JSON, 색인 | 마켓 액션 |
| C | `auction:{id}`, `auctions:ending`(zset, score = 종료 시각) | JSON, 색인 | 경매 액션, 정산 tick |
| C | `events` | zset | 정산 tick, 액션 |
| P | `island:{postId}:state` | JSON `IslandDTO` | 섬 생성 ✅, 부지 결합 |
| P | `island:{postId}:treasury` | JSON | 정산 tick |
| P | `plot:{plotId}` | JSON `Plot` | 소유자 편집, 결합 |
| P | `business:{id}`, `report:{id}`, `landmark:{objectId}` | JSON | Business Compiler, 정산 |
| U | `player:{userId}`, `wallet:{userId}` | JSON | 서버 액션만 |
| U | `ownership:{userId}` | hash | 구매, 생성, 정산 |
| U | `gold:{userId}` | 정수 문자열 (없으면 시작 Gold 100) | 디자인 생성, Gold 주문 지급·환불 ✅ |
| C | `goldorder:{orderId}` | JSON `{ userId, amount, state }` | Reddit Gold 주문 지급·환불 (잔액과 한 트랜잭션, 1회 지급) ✅ |
| C | `selftest:{tag}:*` | 임시 값 | 저장소 자가 점검 (끝나면 삭제) ✅ |
| U | `job:{jobId}`, `jobs:{userId}`(zset) | JSON, 색인 | 생성 큐 |
| U | `revenue:{userId}:{day}` | hash businessId → JSON | 정산 tick |
| U | `inbox:{userId}` | zset | 이벤트 발생 시 |

값 하나가 요청 한도(5MB)에 닿지 않도록 주민은 버킷으로 나눈다.

## 일관성 규칙

1. **화폐와 소유권은 서버만 바꾼다.** 클라이언트가 보내는 것은 "의도"(명령)뿐이다.
2. **모든 화폐 이동은 고유 `TxId`를 가진다.** 같은 `TxId`의 재시도는 무시된다(멱등).
3. **여러 키를 바꾸는 작업은 Redis 트랜잭션**(watch/multi/exec, 5초 제한)으로 묶는다: 구매(지갑 2개 + 소유권 + 리스팅), 입찰(지갑 hold 2개 + 경매).
4. **정산 tick은 순번으로 중복을 막는다.** `world:tick.seq + 1`인 tick만 처리한다.
5. **AI는 상태를 바꾸지 못한다.** LLM 출력은 제안이고 서버 규칙이 다시 계산한다 (AI_VALIDATION_SPEC.md).
6. **레코드마다 `v`(스키마 버전)**, 규칙에는 `rulesVersion`.

## 렌더링과 시뮬레이션의 분리

서버가 하루를 여러 조각으로 정산하고 방문·구매 기록을 남긴다. 클라이언트는 그 기록의 일부를 **재생**해 주민을 걷게 한다. 화면의 주민 움직임은 연출이지만, 누가 어디서 무엇을 샀는지는 실제 정산 결과다. 매 프레임 경제 계산은 하지 않는다.
