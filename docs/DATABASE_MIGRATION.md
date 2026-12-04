# 데이터베이스 마이그레이션

코드: `server/persistence/PersistenceManager.ts` (`MIGRATIONS`, `migrate()`, `SCHEMA_VERSION`). 저장소: `node:sqlite`, 기본 파일 `var/survive.db` (`DB_FILE`로 변경 가능).

## 방식

- 버전은 `PRAGMA user_version`이다. 적용 기록은 `schema_migrations`(version, name, applied_at) 테이블에 남는다.
- 서버를 시작할 때 현재 버전보다 높은 마이그레이션만 순서대로 적용한다. 각 마이그레이션은 **한 트랜잭션**이다 (`BEGIN IMMEDIATE`). 실패하면 롤백되고 버전도 그대로 남는다.
- 다시 실행해도 다시 적용하지 않는다. `applied`가 빈 목록이고, 서버 로그에 `스키마 vN`만 나온다.
- 기존 테이블과 행은 지우거나 바꾸지 않는다. 새 테이블만 추가한다.

| 버전 | 이름 | 내용 |
|---|---|---|
| 1 | profiles | 게스트 계정 (Phase 1~3.5 DB는 `IF NOT EXISTS`로 그대로 통과) |
| 2 | phase4 justice | 계정 영구 악명·범죄 원장·수배·현상금 계약 (Phase 4) |
| 3 | phase5 results | 게임 결과·참가자 결과·계정 전적·업적 (Phase 5) |

## v3 (Phase 5) 추가 테이블

| 테이블 | 키 | 내용 |
|---|---|---|
| `match_results` | `session_id` | 세션 1행: 방·모드·승패·사유·test/practice·시작/종료·진행 시간·참가/생존 수·보스 처치/남은 체력·버튼 작동자·재난 수·처치 수·요약(JSON: 오염 사유·시상) |
| `match_players` | (`session_id`, `account_id`) | 생존자별: 이름·승리·생존·악명·점수·보스 피해·장치·치료·사망·버튼·기여(JSON)·시상(JSON) |
| `account_stats` | `account_id` | 누적 판수·승·패·보스 처치 참여·버튼 작동·개발 테스트 판수 |
| `achievements` | (`account_id`, `ach_id`) | 계정당 업적 1회 (최초 달성 세션·시각) |

- 같은 세션은 한 번만 저장된다: `match_results`에 INSERT OR IGNORE를 하고, 변경이 0이면 'dup'으로 끝낸다.
- 한 세션의 저장(결과·참가자·전적·업적)은 한 트랜잭션이다. 도중에 실패하면 아무것도 남지 않는다.
- 계정 정보와 영구 범죄 기록(v1·v2 테이블)은 건드리지 않는다. 결과 화면의 악명·범죄 수치는 기존 v2 테이블에서 읽기만 한다.

## 검증 (Phase 5)

`tests/phase5.test.ts` "DB 마이그레이션 v3"가 `npm test`에서 매번 다음을 확인한다:

| 대상 | 결과 |
|---|---|
| 빈 DB | v1·v2·v3 적용 → 다시 열면 적용 없음 |
| v2 DB (v1·v2만 적용한 새 파일) | v3만 적용, 버전 3 |
| 사용자 DB 복사본 (`var/backup/pre-phase5/survive.db`를 임시 파일로 복사) | v2→v3, 계정 2→2 보존 |

- 사용자 원본 DB `var/survive.db`는 테스트·점검에서 열지 않았다. 확인 시점(2026-12-04)에 user_version 2, 계정 2개였다.
- **Phase 5 서버를 처음 실행하면 이 파일이 v3로 자동 이전된다.** 새 테이블만 추가하는 이전이다.
- 모든 테스트 서버는 임시 포트와 임시 DB(`%TEMP%\sk-*.db`)를 쓰고, 끝나면 그 파일을 지운다.

## 되돌리기

- v3는 테이블 추가만 하므로 Phase 4 코드가 v3 DB를 열어도 동작한다. Phase 4 코드는 자기보다 높은 버전의 마이그레이션을 건너뛰고, 모르는 테이블은 무시한다.
- Phase 5 이전 상태로 완전히 되돌리려면 서버를 끈 뒤 백업을 복사한다:

  ```
  copy var\backup\pre-phase5\survive.db var\survive.db
  ```

  `-wal`·`-shm` 파일이 있으면 함께 지운다.
