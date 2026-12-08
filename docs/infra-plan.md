# 인프라 계획

작성일 2026-12-09 · 상태: 컨테이너 구성은 구현됨. 서버와 DB는 아직 만들지 않았다 · 이슈 #88 · 관련: `backend-plan.md` 11절 C, `m4-prisma-plan.md` D9·D10, `infra-notes.md`

표시: **[확인함]** 직접 확인, **[추정]** 자료로 짐작함, **[미검증]** 아직 확인할 방법이 없음.

## 1. 한눈에 보기

서버 한 대에서 Docker Compose로 nginx, api, redis를 돌리고, DB는 서버 밖의 관리형 MySQL을 쓴다.

```
인터넷 → nginx(80) → api(3000) → redis
                       └─ 암호화 ─→ MySQL HeatWave (사설망)
```

프론트 비유: 이미지는 "빌드 결과물과 실행 환경을 한 덩어리로 묶은 것"이고, Compose는 그 덩어리 여러 개를 한 번에 띄우는 설정이다. 밖에서 들어오는 요청은 nginx만 받는다.

## 2. 결정한 것

### I1. 배포처는 OCI(오사카), DB는 MySQL HeatWave Always Free (사용자 결정, 2026-12-08)

`m4-prisma-plan.md`의 D9(EC2와 RDS)와 D10(MySQL 8.4 고정)을 대신한다. 무료 한도로 계속 켜 둘 수 있고, 옛 서비스의 RDS처럼 DB 관리를 맡긴다. D10에서 8.4를 고른 근거는 모두 RDS의 지원 기간과 요금이었다.

공식 문서로 확인한 것(2026-12-08):

- 서버(A1, ARM)의 무료 한도는 합계 2 OCPU, 메모리 12GB다.
- 무료 HeatWave는 저장 공간 50GB(늘릴 수 없음), 자동 백업 1일치이고 사설 서브넷에만 만들 수 있다. 최신 버전으로 만들어지고 자동으로 올라간다.
- HeatWave는 할당량(compartment quota)을 지원하지 않는다. 유료 사양을 실수로 만드는 것을 할당량으로 막을 수 없다.
- 참고: [Always Free 자원](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm), [무료 DB 만들기](https://docs.oracle.com/en-us/iaas/mysql-database/doc/creating-always-free-db-system.html), [알려진 문제](https://docs.oracle.com/en-us/iaas/mysql-database/doc/known-issues.html)

용량: 2026-12-08 개발 DB의 `gamza` 폴더는 11MB라서 50GB에는 여유가 크다. 이미지 파일은 DB에 들어가지 않는다.

### I2. 바탕 이미지는 `node:24.22.2-slim` (사용자 선택, 2026-12-08)

`.nvmrc`와 같은 Node 버전이고, 컨테이너 안에 들어가 문제를 볼 수 있다. `alpine`은 더 작지만 C 라이브러리가 달라 호환 문제가 생길 수 있고, `distroless`는 셸이 없어 문제를 확인하기 어렵다.

### I3. DB 구조 변경(마이그레이션)은 별도 `migrate` 단계에서 직접 실행 (사용자 선택, 2026-12-08)

같은 Dockerfile에 도구용 단계를 두고, 새 서버를 올리기 전에 서버에서 명령으로 한 번 실행한다. 실행 이미지에는 개발 도구가 남지 않는다. 실행 이미지에 도구를 넣는 안과, 개인 컴퓨터에서 SSH 터널로 실행하는 안은 고르지 않았다. Prisma 문서는 `migrate deploy`를 자동 배포 과정에 넣으라고 안내하므로, CI/CD를 만들 때 이 명령을 배포 순서에 넣는다([문서](https://www.prisma.io/docs/orm/prisma-client/deployment/deploy-database-changes-with-prisma-migrate)).

### I4. DB 접속은 암호화하고, 인증서는 확인하지 않는다 (사용자 결정, 2026-12-09)

**문제 [확인함]**: 암호화하지 않고 접속하면 DB가 재시작한 직후의 첫 로그인이 실패한다. MySQL의 기본 인증(`caching_sha2_password`)이 성공한 로그인을 기억해 두는데, 재시작하면 그 기억이 비고, 암호화 없는 접속은 비밀번호를 보낼 방법이 없다. `mysql:26.10.0` 컨테이너에서 API가 약 20초 뒤 500을 냈다. HeatWave는 버전을 자동으로 올리므로 재시작은 일어난다.

비교한 안:

1. **암호화, 인증서 확인 없음 (선택).** 로그인 문제가 없고 오가는 내용이 암호화된다. 상대가 진짜 DB인지는 확인하지 않는다. DB가 사설망에만 있어 받아들인다.
2. 주소에 `allowPublicKeyRetrieval=true`만 추가. 코드는 그대로지만 로그인 뒤의 내용이 암호화되지 않고, 비밀번호를 잠그는 공개 키를 확인 없이 받는다.
3. 암호화와 인증서 확인. 가장 안전하지만 HeatWave를 만들기 전에는 끝낼 수 없고, 기본 인증서의 CA 파일을 받는 방법을 문서에서 찾지 못했다. **후속 작업으로 둔다(5절 1번).**

옛 서버의 접속 주소는 암호화되어 있어 옵션을 알 수 없다. 옵션이 없었다면 Java 드라이버의 기본값은 "서버가 지원하면 암호화, 인증서 확인 없음"이다 **[추정]**.

**구현**: 접속하는 길이 두 개라서 둘 다 고쳤다.

- 서버: `prisma.service.ts`의 `toDatabaseConfig`가 주소를 설정 객체로 바꾼다. 드라이버는 주소 문자열로 "암호화하되 확인 안 함"을 받지 못한다(`ssl={...}`를 적으면 암호화가 꺼진다). 주소의 `?옵션`은 거절하고, 해석에 실패한 오류에는 주소를 담지 않는다.
- Prisma 명령줄 도구(마이그레이션): 기본이 암호화 없음이었다. `prisma.config.ts`가 `sslaccept=accept_invalid_certs`를 붙인다.

## 3. 만든 것

- 루트 `.dockerignore`: 허용 목록 방식. `.env`와 덤프가 이미지에 들어가지 않게 한다.
- `apps/server/Dockerfile`: `build`(설치와 컴파일), `migrate`(Prisma 도구), `runtime`(실행에 필요한 것만, 기본).
- `apps/server/docker-compose.prod.yml`: nginx, api, redis, 그리고 부를 때만 만드는 migrate. 밖에 여는 포트는 nginx뿐이다.
- `apps/server/nginx.conf`: api로 넘겨준다. 요청 크기 안전선은 10MB다(파일 하나 3MB 규칙은 서버 코드가 지킨다).

설정값은 `apps/server/.env`에 둔다(이름은 `.env.example`). 명령은 저장소 루트에서 실행한다.

```bash
# 1) 새 코드에 마이그레이션이 있으면 먼저 적용한다
docker compose -f apps/server/docker-compose.prod.yml run --rm --build migrate
# 2) 서버를 올리거나 바꾼다
docker compose -f apps/server/docker-compose.prod.yml up -d --build --wait
```

덤프를 새 DB에 복원했는데 `_prisma_migrations` 표가 없으면, 처음 한 번은 기준선을 먼저 표시한다 **[미검증: 컨테이너에서 실행해 보지 않았다]**.

```bash
docker compose -f apps/server/docker-compose.prod.yml run --rm --build migrate migrate resolve --applied 0_init
```

## 4. 확인한 것 [확인함: 개인 컴퓨터(arm64)의 Docker, 시험용 `mysql:26.10.0`]

- 실행 이미지 594MB, `node` 계정으로 실행, `.env`·덤프·키 파일과 개발 도구 없음. 마이그레이션 이미지 1.22GB.
- DB가 암호화 접속만 허용하는 상태(`require_secure_transport=ON`)에서 빈 DB에 마이그레이션 2개 적용, `/v3/api-docs/all`·`/api/v1/tags`·`/api/v1/posts`가 nginx를 거쳐 200, DB에 보이는 api의 연결은 모두 `SSL/TLS`.
- DB를 재시작한 직후에도 마이그레이션과 API가 성공한다.
- 5MB 업로드는 서버 코드까지 도달하고(로그인 없이 403 `J004`), 11MB는 nginx가 413으로 막는다.
- api 컨테이너만 새로 만들어도 nginx가 새 주소를 찾아 200이다.

## 5. 남은 일

1. **DB 인증서 확인(I4의 3번)**: HeatWave의 CA 인증서를 구할 방법을 찾는다. 구하면 `toDatabaseConfig`의 `ssl`에 `ca`를 넣고 `rejectUnauthorized`를 켜고, `prisma.config.ts`도 같은 인증서를 확인하게 바꾼다. 인증서가 바뀔 때 접속이 끊기지 않게 하는 방법도 함께 정한다.
2. 이미지 저장소를 정한다(OCI Object Storage 또는 새 S3). 옛 버킷은 없어질 예정이라 복사해 둔 이미지를 옮기고, DB의 이미지 주소와 프론트 설정을 바꾼다.
3. HTTPS. 로그인 쿠키가 `Secure`라서 HTTPS 없이는 브라우저 로그인이 되지 않는다.
4. CI/CD. 지금 CI는 이미지를 빌드하지 않고, 이미지는 서버에서 직접 빌드한다.
5. 서버 밖 백업(DB 자동 백업은 1일치뿐이다).
6. 데이터를 HeatWave로 옮긴다.
7. HeatWave 버전을 확인한 뒤 CI와 로컬 Compose의 MySQL 버전을 맞춘다. 로컬 볼륨은 한 번 올리면 되돌릴 수 없으므로 먼저 저장소 밖에 덤프를 만든다.
8. DB 연결 풀 설정(대기 시간, 최대 연결 수)을 정한다.

## 6. 알고 있는 한계 [미검증 포함]

- HeatWave 실물에는 아직 접속해 보지 않았다.
- 서버가 종료 신호를 받으면 처리 중인 요청과 응답 뒤의 작업(GitHub 커밋 등)이 끊길 수 있다(`enableShutdownHooks` 없음).
- 10MB를 넘는 업로드는 서버의 JSON 오류가 아니라 nginx의 HTML 413이 나간다.
- api의 생존 확인은 DB와 Redis를 보지 않는다.
- Redis 데이터(로그인 토큰)가 재시작 뒤에 남는지는 확인하지 않았다.

## 7. 사용자가 할 일 (OCI)

계정 업그레이드가 끝난 뒤에 이 순서로 한다. 결제 버튼과 자원 생성은 사용자가 직접 한다.

1. 예산 알림을 만든다(알림일 뿐 지출을 막지 않는다).
2. 서버(A1) 할당량을 설정한다.
3. A1 서버를 만든다.
4. HeatWave를 만든다. **만들기 버튼을 누르기 전에** Always Free가 보이는지, 버전을 고를 수 있는지 확인한다. 사설 서브넷에 만든다.
5. DB 포트(3306)는 공개 서브넷에서만 허용한다.
6. 다음 날 비용 분석(Cost Analysis)에서 청구가 없는지 본다.
