# 인프라 계획

작성일 2026-12-09 · 갱신 2026-12-11 · 상태: OCI(서버 A1, DB HeatWave)로 옮기는 중, AWS 자원은 지우는 중 · 이슈 #88, #90, #92, #94 · 관련: `backend-plan.md` 11절 C, `m4-prisma-plan.md` D9·D10, `infra-notes.md`

표시: **[확인함]** 직접 확인, **[추정]** 자료로 짐작함, **[미검증]** 아직 확인할 방법이 없음.

## 1. 한눈에 보기

서버 한 대(OCI A1, 오사카)에서 Docker Compose로 nginx, api, redis, certbot을 돌리고, DB는 서버 밖의 관리형 MySQL(OCI HeatWave)을 쓴다(I8, 2026-12-11). 2026-12-10~11에는 AWS(EC2 + RDS)에서 돌렸고 지금은 지우는 중이다(I5, I6).

```
인터넷 → nginx(80, 443) → api(3000) → redis
          certbot(인증서)     ├─ 암호화 ─→ OCI HeatWave 26.10 (사설 서브넷)
                              └─ 이미지 ─→ OCI Object Storage (S3 호환, 읽기 공개)
매일 04시 백업 타이머 → HeatWave 덤프 → age 암호화 → OCI Object Storage (비공개 버킷, 30일)
```

프론트 비유: 이미지는 "빌드 결과물과 실행 환경을 한 덩어리로 묶은 것"이고, Compose는 그 덩어리 여러 개를 한 번에 띄우는 설정이다. 밖에서 들어오는 요청은 nginx만 받는다.

## 2. 결정한 것

### I1. 배포처는 OCI(오사카), DB는 MySQL HeatWave Always Free (사용자 결정, 2026-12-08)

2026-12-10에 서버를 AWS에서 먼저 띄우기로 하면서(I5) 보류했다가, 2026-12-11에 A1이 만들어져 다시 이 결정으로 돌아왔다(I8).

`m4-prisma-plan.md`의 D9(EC2와 RDS)와 D10(MySQL 8.4 고정)을 대신하려던 결정이었다. 무료 한도로 계속 켜 둘 수 있고, 옛 서비스의 RDS처럼 DB 관리를 맡긴다.

공식 문서로 확인한 것(2026-12-08):

- 서버(A1, ARM)의 무료 한도는 합계 2 OCPU, 메모리 12GB다.
- 무료 HeatWave는 저장 공간 50GB(늘릴 수 없음), 자동 백업 1일치이고 사설 서브넷에만 만들 수 있다. 최신 버전으로 만들어지고 자동으로 올라간다.
- HeatWave는 할당량(compartment quota)을 지원하지 않는다. 유료 사양을 실수로 만드는 것을 할당량으로 막을 수 없다.
- 참고: [Always Free 자원](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm), [무료 DB 만들기](https://docs.oracle.com/en-us/iaas/mysql-database/doc/creating-always-free-db-system.html), [알려진 문제](https://docs.oracle.com/en-us/iaas/mysql-database/doc/known-issues.html)

### I2. 바탕 이미지는 `node:24.22.2-slim` (사용자 선택, 2026-12-08)

`.nvmrc`와 같은 Node 버전이고, 컨테이너 안에 들어가 문제를 볼 수 있다. `alpine`은 더 작지만 C 라이브러리가 달라 호환 문제가 생길 수 있고, `distroless`는 셸이 없어 문제를 확인하기 어렵다.

<a id="i3"></a>

### I3. DB 구조 변경(마이그레이션)은 별도 `migrate` 단계에서 직접 실행 (사용자 선택, 2026-12-08)

같은 Dockerfile에 도구용 단계를 두고, 새 서버를 올리기 전에 서버에서 명령으로 한 번 실행한다. 실행 이미지에는 개발 도구가 남지 않는다. 실행 이미지에 도구를 넣는 안과, 개인 컴퓨터에서 SSH 터널로 실행하는 안은 고르지 않았다. Prisma 문서는 `migrate deploy`를 자동 배포 과정에 넣으라고 안내하므로, CI/CD를 만들 때 이 명령을 배포 순서에 넣는다([문서](https://www.prisma.io/docs/orm/prisma-client/deployment/deploy-database-changes-with-prisma-migrate)).

### I4. DB 접속은 암호화하고, 인증서는 확인하지 않는다 (사용자 결정, 2026-12-09, RDS 때 보완 2026-12-10, HeatWave로 되돌림 2026-12-11)

**문제 [확인함]**: 암호화하지 않고 접속하면 DB가 재시작한 직후의 첫 로그인이 실패한다. MySQL의 기본 인증(`caching_sha2_password`)이 성공한 로그인을 기억해 두는데, 재시작하면 그 기억이 비고, 암호화 없는 접속은 비밀번호를 보낼 방법이 없다. `mysql:26.10.0` 컨테이너에서 API가 약 20초 뒤 500을 냈다. 관리형 DB(RDS, HeatWave)는 점검과 버전 업그레이드로 재시작이 일어난다.

비교한 안:

1. **암호화, 인증서 확인 없음 (2026-12-09 선택).** 로그인 문제가 없고 오가는 내용이 암호화된다. 상대가 진짜 DB인지는 확인하지 않는다. DB가 사설망에만 있어 받아들였다. 인증기관 파일을 주지 않으면 지금도 이 방식이다(자체 서명 인증서를 쓰는 로컬 개발 DB).
2. 주소에 `allowPublicKeyRetrieval=true`만 추가. 코드는 그대로지만 로그인 뒤의 내용이 암호화되지 않고, 비밀번호를 잠그는 공개 키를 확인 없이 받는다.
3. **암호화와 인증서 확인 (2026-12-10 운영에 적용, 이슈 #92).** 가장 안전하다. RDS는 `global-bundle.pem`을 공개한다([문서](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_ConnectToInstanceSSL.CLI.html)). HeatWave는 CA 파일을 받는 방법을 문서에서 찾지 못했다(OCI로 옮길 때 다시 본다).

옛 서버의 접속 주소는 암호화되어 있어 옵션을 알 수 없다. 옵션이 없었다면 Java 드라이버의 기본값은 "서버가 지원하면 암호화, 인증서 확인 없음"이다 **[추정]**.

**구현**: 접속하는 길이 두 개라서 둘 다 고쳤다.

- 서버: `prisma.service.ts`의 `toDatabaseConfig`가 주소를 설정 객체로 바꾼다. 드라이버는 주소 문자열로 "암호화하되 확인 안 함"을 받지 못한다(`ssl={...}`를 적으면 암호화가 꺼진다). 주소의 `?옵션`은 거절하고, 해석에 실패한 오류에는 주소를 담지 않는다.
- Prisma 명령줄 도구(마이그레이션): 기본이 암호화 없음이었다. `prisma.config.ts`가 `sslaccept=accept_invalid_certs`를 붙인다.

**HeatWave에서는 확인하지 않는다 (사용자 결정, 2026-12-11, 이슈 #94)**: HeatWave의 서버 인증서는 DB를 만들 때 생긴 자체 인증기관(`MySQL_Endpoint_CA`)이 서명했고, 인증서에 접속 주소(IP·호스트 이름)가 없다(`subjectAltName` 없음, 이름은 `MySQL_Endpoint_Server`, 유효기간 2026-12-10~2029-12-09) **[확인함: 서버에서 `openssl s_client -starttls mysql`]**. 호스트 이름 확인을 켜면 무조건 거부된다. 비교한 안:

1. **암호화만, 확인 안 함 (선택).** DB는 사설 서브넷에 있고 3306은 서버가 있는 공개 서브넷에서만 열려 있다.
2. 이 DB의 인증기관만 고정하고 호스트 이름 확인은 끔. 서버 코드에 특수 처리가 필요하고, Prisma 명령줄 도구는 "인증기관만 확인" 옵션이 없다. 자동 점검이나 업그레이드 때 인증기관이 새로 만들어지면 서비스가 멈춘다(바뀌는지는 확인하지 못했다 **[미검증]**).
3. 직접 만든 인증서를 HeatWave에 넣기(BYOC, OCI Certificates). 완전한 확인이 되지만 설정이 가장 많고 무료인지 확인하지 못했다.

그래서 `DATABASE_SSL_CA_FILE`은 운영에서도 선택으로 되돌렸고, RDS 인증기관 묶음(`apps/server/certs/`)과 Compose 연결은 지웠다. 확인 기능(아래)은 남겨서 3번을 하면 다시 켤 수 있다. 첫 자동 점검 뒤 인증기관이 그대로인지 보고 2번을 다시 검토한다(5절).

**인증서 확인 기능 (2026-12-10, RDS 때 운영에 썼다)**: 환경변수 `DATABASE_SSL_CA_FILE`에 인증기관 묶음(PEM) 파일의 경로를 주면 두 길이 모두 서버 인증서와 호스트 이름까지 확인한다.

- RDS 때는 AWS가 공개하는 묶음을 저장소(`apps/server/certs/`)에 커밋하고 Compose가 api와 마이그레이션 서비스에 연결했다(2026-12-11에 지움).
- 서버는 `ssl: { ca, rejectUnauthorized: true }`, 명령줄 도구는 `sslcert`와 `sslaccept=strict`를 쓴다.
- 파일이 없거나 폴더이거나 인증서가 아니면 서버가 시작할 때 멈춘다(Compose는 없는 파일을 연결하면 같은 이름의 폴더를 만든다). RDS 때는 운영 필수였다.
- `DATABASE_URL`의 호스트가 서버 인증서에 적혀 있어야 한다. RDS는 엔드포인트의 호스트 이름이 들어 있었다.
- **함정 [확인함]**: 명령줄 도구에 줄 경로를 `%`로 인코딩하면 Prisma가 파일을 읽지 못하고 확인이 조용히 꺼져서, 다른 CA가 서명한 서버에도 접속된다(에러 없음). 그래서 인코딩하지 않고, 인코딩이 필요한 글자(영문, 숫자, `_ . / -` 밖의 글자)는 시작할 때 막는다.

### I5. 서버는 AWS에서 먼저 띄우고, OCI 이전은 후속으로 둔다 (사용자 결정, 2026-12-10) — 2026-12-11에 I8로 대체

- **이유**: OCI A1 서버는 자리가 없어서 만들지 못하고 있다(자동 재시도가 약 12시간째 실패, `Out of capacity`). 서버를 미루지 않으려고 AWS를 먼저 쓴다. AWS 크레딧(2027-02-11까지, `infra-notes.md`)은 쓰지 않으면 사라진다.
- **DB는 RDS MySQL 8.4**: HeatWave는 사설 서브넷에만 만들 수 있어서 AWS 서버가 접속할 수 없다. 비교한 안은 RDS(선택, 지금 Compose 구성 그대로), 같은 서버에 MySQL 컨테이너(백업을 직접 챙겨야 하고 데이터가 서버 디스크 한 곳에 있다), AWS 서버에서 OCI HeatWave에 접속(VPN이나 중계 서버가 필요하고 가장 무겁다)이었다. D9(EC2 + RDS), D10(8.4)과 같은 결론이다.
- **이미지 저장소는 S3 새 버킷(서울)**: 서버 코드에 S3 어댑터가 이미 있고, 서버의 역할로 접근하면 키를 파일에 두지 않아도 된다. 비교한 안은 OCI Object Storage(AWS 서버에서 다른 클라우드의 키가 필요), 서버 디스크(코드가 없고 백업이 필요)였다. 이미지 주소가 DB와 글 본문, 사용자 GitHub 저장소(자동 커밋)에 퍼져 있어서 주소 형태는 옛 방식(S3 직접 주소, 공개 읽기)을 유지한다. 나중에 CloudFront를 앞에 붙여도 옛 주소는 버킷을 공개로 두면 계속 동작한다 **[추정]**.
- **이 AWS 계정은 무료 플랜이다 [확인함]**: RDS 자동 백업 7일이 "free tier 상한 초과"로 거부되어 알게 됐다. 무료 플랜은 최대 6개월 또는 크레딧을 다 쓸 때까지이고, 그 뒤에 업그레이드하지 않으면 계정과 내용이 삭제된다고 한다 **[미검증: 검색 결과이고 공식 문서를 직접 확인하지 못했다]**. S3의 이미지가 그때 사라질 수 있어서 5절 8번에서 정한다.

### I6. AWS 구성 (사용자 결정, 2026-12-10) — 2026-12-11부터 지우는 중

- **리전은 서울(`ap-northeast-2`)**: 사용자와 가장 가깝다.
- **서버**: EC2 `t4g.small`(ARM, 2 vCPU, 2GiB, 서울 시간당 $0.0208 [확인함: 콘솔 표시], 무료 플랜에서 선택 가능 표시가 있었다), Ubuntu 24.04, 디스크 30GiB(`gp3`), 스왑 2GB. ARM이라 나중에 OCI A1(ARM)로 옮길 때 이미지를 그대로 쓴다. 2GB에서 이미지 빌드가 끝나는 것을 확인했다(4절).
- **DB**: RDS MySQL 8.4 `db.t4g.micro`, 단일 AZ, `gp3` 20GiB(자동 확장 끔), 저장 공간 암호화(만들 때만 켤 수 있다), 삭제 보호, 세부 버전 자동 업그레이드, 자동 백업 **1일**(무료 플랜이 7일을 거부했다). 파라미터 그룹으로 암호화 접속을 강제한다(`require_secure_transport=1`). 마스터 비밀번호는 AWS Secrets Manager가 관리하고 7일마다 바뀐다 **[추정]**. 서버는 마스터 계정이 아니라 `gamza_app` 계정(DB `gamza`에만 모든 권한)을 쓰므로 `.env`의 `DATABASE_URL`은 비밀번호가 바뀔 일이 없다.
- **네트워크**: 새 VPC. 공개 서브넷 1개(서버)와 비공개 서브넷 2개(RDS의 서브넷 그룹은 서로 다른 가용 영역 2곳이 필요하다). **NAT 게이트웨이는 만들지 않는다**(시간당 요금이 붙고 이 구성에는 필요 없다). VPC·서브넷·보안 그룹은 무료이고 공개 IPv4 주소는 개당 시간당 $0.005다([가격표](https://aws.amazon.com/vpc/pricing/)). 보안 그룹은 `gamza-web`(22번은 내 IP만, 80·443은 모두에게)과 `gamza-db`(3306은 `gamza-web`에서만)다.
- **접속**: SSH 키(ED25519)와 탄력적 IP 1개.
- **S3**: 새 버킷(서울), 객체 소유권은 "ACL 비활성화"(서버가 ACL을 보내지 않는다), 읽기 공개는 버킷 정책으로 `GetObject`만 허용(목록 조회는 막힘). 이 버킷에는 이미지만 두고 DB 백업은 별도 비공개 버킷에 둔다.
- **서버 권한**: IAM 역할로 S3 올리기·읽기·지우기만 허용한다. 서버 코드가 쓰는 S3 명령은 올리기, 지우기, 복사(복사에는 읽기가 필요하다)뿐이다. 인스턴스 메타데이터는 V2만 허용하고 **응답 홉 제한을 2로** 둔다. 컨테이너 안의 SDK가 역할 열쇠를 받으려면 필요하다([문서](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-new-instances.html)).
- **비밀값**: 서버의 `apps/server/.env`(권한 600). 값은 채팅이나 저장소에 두지 않고, 무작위 값은 서버에서 `openssl rand`로 만든다. JWT 비밀과 DB 비밀번호는 옛 값을 쓰지 않는다. 서버가 망가지면 `.env`도 사라지므로 사본은 비밀번호 관리자에 따로 둔다(특히 DB에 저장되는 GitHub 토큰을 푸는 `GITHUB_TOKEN_ENCRYPTION_KEY`).

### I7. HTTPS는 nginx + Let's Encrypt, 도메인은 `api.gamza.xyz` (사용자 결정, 2026-12-10)

로그인 쿠키가 `Secure`라서 HTTPS 없이는 브라우저 로그인이 되지 않는다. 프론트(`blog.gamza.xyz`)와 같은 `gamza.xyz` 아래라서 쿠키가 같은 사이트로 취급된다.

비교한 안:

1. **certbot 컨테이너를 Compose에 추가 (선택).** 설정이 모두 저장소에 있어서 OCI로 옮길 때도 같은 구성이다. 처음 한 번만 직접 받는 절차가 필요하다.
2. 서버에 certbot을 직접 설치. 코드는 적지만 서버 설정이 저장소 밖에 남아 서버를 옮길 때 다시 손으로 해야 한다.
3. nginx와 certbot을 합친 외부 이미지. 설정이 가장 짧지만 개인이 만든 이미지를 서버에서 돌리게 된다.
- 제외한 안: AWS ALB + ACM(로드 밸런서가 시간당 요금이고 OCI로 옮기면 쓰지 못한다), Caddy(리버스 프록시는 nginx로 정했다).

구조와 이유:

- certbot 컨테이너가 12시간마다 `certbot renew`를 돌려, 만료가 30일 안으로 들어온 인증서만 새로 받는다. nginx 컨테이너는 6시간마다 `nginx -s reload`를 해서 갈아 끼운 인증서를 읽는다(certbot이 nginx에 신호를 보낼 수 없고, Docker 소켓은 컨테이너에 주지 않는다).
- **첫 발급을 두 단계로 나눈다.** `nginx.conf`(HTTPS)는 인증서 파일이 없으면 시작하지 못한다 [확인함: 로컬 시험]. 그래서 처음에는 80번만 쓰는 `nginx.bootstrap.conf`로 켜고, 인증서를 받은 뒤 `nginx.conf`로 바꾼다. 임시 인증서를 같은 경로에 만들어 두는 방식은 certbot이 그 경로를 자기 것으로 받아들이지 않아서 지우는 단계가 따로 필요해 쓰지 않았다.
- 도메인 주인 확인은 HTTP-01 방식이라 80번이 인터넷에 열려 있어야 한다. 80번의 확인 경로(`/.well-known/acme-challenge/`)는 https로 보내지 않고 그대로 답한다.
- 인증서를 받을 때 이메일을 넣지 않는다(`--register-unsafely-without-email`). 사용자의 이메일을 저장소와 외부 서비스에 쓰지 않으려는 것이고, 그래서 갱신 실패 알림 메일은 오지 않는다(6절).
- 하지 않은 것: HSTS와 OCSP 스테이플링 같은 추가 설정. 옛 서비스에 없었고 HSTS는 잘못되면 되돌리기 어렵다.

### I8. 지금 OCI로 옮기고, 데이터·이미지·CD를 OCI 기준으로 한 번에 한다 (사용자 결정, 2026-12-11)

- **이유**: A1 서버가 만들어져서 I5의 이유(자리 없음)가 사라졌다. 데이터 이전, 이미지 올리기, CD를 아직 시작하지 않아서, 지금 옮기면 같은 일을 두 번 하지 않는다. 비교한 안은 크레딧 끝(2027-02-11)까지 AWS에 두기(데이터 이전과 CD를 두 번), AWS에 계속 두기(크레딧 뒤 매달 비용)였다.
- **서버**: `VM.Standard.A1.Flex`, 오사카(홈 리전) AD-1, Ubuntu 24.04.5, 호스트 이름 `gamza-server`. 1 OCPU·6GB로 만들었고, 2026-12-11에 2 OCPU·12GB(무료 허용량 전부)로 올렸다. 더 올리면 요금이 나온다. 사양을 바꾸면 서버가 꺼졌다 켜지는데, 다시 켠 뒤에도 컨테이너·방화벽·HTTPS가 그대로 올라왔다(밖에서 `/api/v1/tags` 200). 공인 IP는 예약 IP라 바뀌지 않는다. 1 OCPU·6GB 때 AWS `t4g.small`(2 vCPU, 코어당 기본 성능 20%의 크레딧 방식, 2GiB)과 비교해 꾸준한 처리는 OCI가 낫고 순간 처리는 AWS가 빨랐다. 무료 허용량은 모든 계정에 월 1,500 OCPU시간·9,000 GB시간(2 OCPU·12GB 상당), 블록·부트 볼륨 합계 200GB, 아웃바운드 월 10TB다([문서](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm), 2026-12-11).
- **DB**: HeatWave `MySQL.Free`(Always Free), 26.10.0-cloud, 1 ECPU·8GiB·50GiB, HeatWave 클러스터·HA 끔, 삭제 보호 켬, 사설 서브넷. 무료 DB는 최신 버전으로 만들어지고 점검 때 자동으로 올라가며 내릴 수 없다([문서](https://docs.oracle.com/en-us/iaas/mysql-database/doc/mysql-server-versions.html)). 앱은 2026-12-09에 `mysql:26.10.0`으로 마이그레이션과 API를 확인했다(I4). 비교한 안은 RDS를 외부에 열기(오사카-서울 왕복, 크레딧 뒤 비용), 서버에 MySQL 컨테이너(회수되면 데이터도 사라짐)였다. 앱 계정 `gamza_app`은 DB `gamza`에만 모든 권한이다. HeatWave의 비밀번호 규칙이 대문자와 특수문자를 요구해서 `openssl rand -hex`만으로는 거부된다. 주소에 그대로 쓸 수 있게 `-`를 붙인다(3절).
- **네트워크**: VCN `gamza-vcn`(`10.0.0.0/16`). 공개 서브넷 `10.0.0.0/24`의 보안 목록은 22번을 사용자 IP에만, 80·443을 모두에게 연다(마법사의 "22번 모두에게" 규칙은 고쳤다). 사설 서브넷의 보안 목록은 3306을 공개 서브넷에서만 받는다. 서버 안 방화벽(iptables)은 OCI Ubuntu 이미지가 22번만 허용해서 80·443을 거부 줄 앞에 넣고 Docker 설치 전에 저장했다 **[확인함]**.
- **유휴 회수 [미검증]**: 7일 동안 CPU(95번째 백분위)·네트워크·메모리(A1만) 사용률이 모두 20% 미만이면 Oracle이 무료 인스턴스를 회수할 수 있다(위 문서). 유료(Pay As You Go) 계정이 빠지는지는 공식 문서에 없고(FAQ는 자동으로 읽지 못함), 블로그들은 빠진다고 한다. 사용률을 일부러 올리는 도구는 쓰지 않고, 서버를 다시 세울 수 있게 데이터(DB)와 비밀값 사본을 서버 밖에 둔다.
- **이미지 저장소: OCI Object Storage, S3 호환 접속 (사용자 결정, 2026-12-11, 이슈 #96)**: 버킷 `gamza-bucket`(오사카, Standard, 공개 읽기·목록 조회 막음), 이 버킷만 다루는 전용 사용자 `gamza-storage-bot`과 그룹 `gamza-storage`, 정책 두 줄(버킷 읽기, 객체 관리), 그 사용자의 Customer Secret Key를 서버 `.env`의 `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`에 넣는다. 비교한 안은 Cloudflare R2(새 외부 서비스, 우리 도메인을 쓰려면 DNS를 옮겨야 함), 서버 디스크(회수되면 이미지도 사라짐)였다. 무료 허용량은 저장 20GB, API 요청 월 5만 건이다(공개 조회가 요청 수에 들어가는지는 문서에 없다)([문서](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)). **[확인함: 서버에서 AWS CLI]** S3 호환 접속으로 올리기, 복사(문서의 지원 목록에는 없지만 된다), 지우기가 되고, 공개 주소로 읽기 200, 목록 조회 404다. CLI는 체크섬 계산을 "필요할 때만"으로 두고 시험했고, 서버 코드도 S3 호환 서버에서는 같은 설정을 쓴다.
- **이미지 주소는 저장소의 공개 주소 그대로 (사용자 결정, 2026-12-11)**: `https://objectstorage.ap-osaka-1.oraclecloud.com/n/<네임스페이스>/b/gamza-bucket/o/<키>`. OCI는 S3 호환 접속 주소로는 공개 읽기가 안 되어 `S3_PUBLIC_URL`로 따로 정한다. 옛 방식(S3 주소 그대로)과 같게 가고, 우리 도메인으로 감싸는 방식은 `improvement-candidates.md` 62번으로 미뤘다.
- **AWS 정리 (2026-12-11, 사용자 승인)**: EC2, 탄력적 IP, RDS(빈 표만 있어 마지막 스냅샷 없이), 파라미터 그룹, DB 서브넷 그룹, 보안 그룹, VPC, IAM 역할, 키 페어 2개, 빈 S3 버킷을 CloudShell 명령으로 지우는 중이다(사용자 실행, 최종 목록 확인 전). 기본 VPC와 예산 알림만 남긴다.

### I9. 개발 DB와 CI의 MySQL을 운영과 같은 26.10.0으로 맞춘다 (사용자 결정, 2026-12-11, 이슈 #98)

- **이유**: 운영(HeatWave 26.10.0)에서만 나는 차이를 시험에서 먼저 잡는다. 비교한 안은 CI만 맞추기(로컬에서 통과하고 CI에서 깨질 수 있음), 둘 다 8.4.13에 두기(운영과 두 세대 차이)였다.
- **로컬 볼륨 올리기 [확인함]**: 26.10.0은 8.4 데이터를 바로 받지 않는다(`Cannot upgrade from 80413 to 261000 ... unless the source is the immediately preceding LTS`). 데이터는 건드리지 않고 시작 단계에서 멈춘다. 그래서 같은 볼륨을 `mysql:9.7.4`(LTS) 임시 컨테이너로 한 번 열어 올리고 정상 종료한 뒤, Compose를 26.10.0으로 다시 띄웠다(`90704` → `261000`). 올리기 전에 저장소 밖(사용자의 이전 데이터 폴더)에 덤프를 만들었다. 올린 뒤 행 수와 마이그레이션 기록이 그대로이고, `prisma migrate status`가 최신, 전체 시험 1854개가 건너뛴 것 없이 통과한다(실제 MySQL 시험 포함).
- 운영 HeatWave가 점검 때 자동으로 올라가면 Compose와 CI의 번호도 따라 올린다. 같은 LTS 규칙 때문에 로컬은 LTS를 거쳐야 할 수 있다.

<a id="i10"></a>

### I10. 자동 배포는 GHCR 이미지 + 서버가 가져오기 (사용자 결정, 2026-12-11, 이슈 #100)

- **흐름**: main에 머지 → CI 통과 → `deploy.yml`이 arm64 러너(`ubuntu-24.04-arm`)에서 migrate·runtime 이미지를 빌드해 GHCR에 올린다(`latest`와 커밋 해시 두 이름표) → 서버의 systemd 타이머가 2분마다 `pull-deploy.sh`를 부른다 → 저장소(`git pull`)와 두 이미지를 받아, 마지막으로 성공한 배포와 다르면 마이그레이션 → `up -d --wait`.
- **이유**: 서버 SSH(22번)가 사용자 IP에만 열려 있어 GitHub가 들어올 수 없고, 열면 공격 면이 넓어진다. 서버가 나가서 가져오는 방식은 열 포트가 없고 클라우드에 묶이지 않는다. 비교한 안은 GitHub가 SSH로 들어와 배포(22번을 GitHub 주소 전체에 열어야 함), 서버에서 지금처럼 직접 빌드(A1에서 빌드가 느리고 빌드 중 메모리를 씀)였다.
- **정한 것**: CI가 시험한 커밋(`workflow_run`의 `head_sha`)으로 빌드한다. migrate 이미지를 먼저 올려, 서버가 그 사이에 받아 가도 새 DB 구조가 새 서버보다 먼저 준비된다. 배포에 실패하면 상태 파일(`~/.gamza-deployed`)을 쓰지 않아 다음 회차에 다시 시도한다. 실행 중인 스크립트를 `git pull`이 바꿔도 깨지지 않게 본문을 함수에 넣었다. 받은 뒤 이름표가 떨어진 옛 이미지는 지운다.
- **되돌리기**: 문제가 있는 커밋을 main에서 되돌리는(revert) PR을 머지한다. 급하면 서버에서 `docker pull ghcr.io/tnemnorivnelee/gamza-server:<예전 커밋 해시>` 뒤 `docker tag`로 `latest`에 붙이고 `up -d --no-build --wait`(다음 회차가 GHCR의 `latest`로 다시 바꾸므로 그 전에 타이머를 멈춘다: `sudo systemctl stop gamza-deploy.timer`).
- **이미지 공개 (사용자 결정, 2026-12-11)**: GHCR 패키지 두 개(`gamza-server`, `gamza-server-migrate`)는 공개 저장소에 연결되어 처음부터 공개로 만들어졌다 **[확인함: 로그인 없이 받기 200]**(처음엔 비공개일 것이라던 추정은 틀렸다). 저장소가 공개라 이미지로 새로 드러나는 것이 없고, 비공개면 서버에 토큰을 두어야 하고 무료 저장 한도에 걸릴 수 있어 공개로 둔다. 비밀값은 이미지에 넣지 않고 서버 `.env`에서 실행할 때만 읽는다(`.dockerignore` 허용 목록).

### I11. DB 백업은 매일 덤프 → age 암호화 → OCI 비공개 버킷 (사용자 결정, 2026-12-15, 이슈 #129)

- **흐름**: 서버의 systemd 타이머가 매일 04시(서울)에 `db-backup.sh`를 부른다 → `mysql:26.10.0` 컨테이너의 `mysqldump`가 HeatWave를 덤프 → gzip → `age`로 암호화 → 버킷의 쓰기 전용 사전 인증 요청(PAR) 주소로 PUT. 버킷의 수명 규칙이 30일 지난 파일을 지운다.
- **이유**: HeatWave 무료 자동 백업은 1일치라, 하루 넘게 지나 알게 된 실수는 되돌릴 수 없다. 비교한 안은 HeatWave 수동 백업(OCI 안에서만 복원되고 파일로 못 꺼낸다, 무료 사양의 허용 범위 미확인), 개인 컴퓨터로 가져오기(노트북과 SSH가 열려 있어야 해서 빠지는 날이 생긴다), 이 안 + 한 달에 한 번 내려받기였다. 클라우드 밖 사본은 두지 않기로 했다.
- **정한 것**:
  - 업로드는 쓰기 전용 PAR로 한다. 서버에 OCI 키를 두지 않고, PAR로는 목록 보기와 읽기, 지우기가 안 된다([문서](https://docs.oracle.com/en-us/iaas/Content/Object/Tasks/usingpreauthenticatedrequests.htm)). 이름을 알면 덮어쓸 수는 있어서, 파일 이름에 UTC 시각을 넣는다.
  - 서버에는 age 공개키만 둔다. 서버를 털려도 백업을 풀 수 없고, 개인키는 사용자만 갖는다. 개인키를 잃으면 백업도 쓸 수 없다.
  - DB 접속은 서버의 `DATABASE_URL`(앱 계정)을 그대로 읽는다. 비밀번호를 두 곳에 두지 않으려고 백업 전용 계정을 만들지 않았다. 비밀번호는 명령줄이 아니라 읽기 전용으로 붙인 설정 파일로 넘긴다.
  - 평문 덤프는 디스크에 쓰지 않는다. 마지막 줄이 `-- Dump completed`가 아니면(중간에 끊기면) 올리지 않고 실패한다.
  - `mysqldump` 옵션: 일관된 한 시점(`--single-transaction`), 앱 계정에 없는 권한을 피하는 `--no-tablespaces`와 `--skip-masking-policies`(26.x가 새로 덤프하려는 마스킹 정책), 다른 DB에 복원할 수 있게 `--set-gtid-purged=OFF`(HeatWave는 GTID가 켜져 있다), 암호화 접속(`--ssl-mode=REQUIRED`, I4).
  - 백업 크기는 개발 DB 기준 180KB(암호화 후)다. 무료 저장 한도(20GB)와 비교할 필요가 없는 크기다.

## 3. 만든 것

- 루트 `.dockerignore`: 허용 목록 방식. `.env`와 덤프가 이미지에 들어가지 않게 한다.
- `apps/server/Dockerfile`: `build`(설치와 컴파일), `migrate`(Prisma 도구), `runtime`(실행에 필요한 것만, 기본).
- `apps/server/docker-compose.prod.yml`: nginx, api, redis, certbot, 그리고 부를 때만 만드는 migrate. 밖에 여는 포트는 nginx의 80과 443뿐이다.
- `apps/server/nginx.conf`: HTTPS 설정. 80번은 확인 경로와 https 이동만 하고, 443번이 api로 넘겨준다. 요청 크기 안전선은 10MB다(파일 하나 3MB 규칙은 서버 코드가 지킨다).
- `apps/server/nginx.bootstrap.conf`: 인증서를 처음 받을 때만 쓰는 설정(80번만).
- `.github/workflows/deploy.yml`: CI를 통과한 main 커밋으로 이미지를 빌드해 GHCR에 올린다(I10).
- `apps/server/deploy/`: 서버가 새 버전을 가져와 배포하는 `pull-deploy.sh`와 이를 2분마다 부르는 systemd 서비스·타이머(I10). DB를 백업하는 `db-backup.sh`와 이를 매일 부르는 서비스·타이머(I11).

설정값은 `apps/server/.env`에 둔다(이름은 `.env.example`). 서버는 운영 모드(`NODE_ENV=production`)로 켜지므로 아래 값이 모두 올바른 모양으로 채워져 있어야 시작한다(비어 있으면 시작할 때 검증에서 멈춘다): `DATABASE_URL`, `JWT_SECRET`, `GITHUB_TOKEN_ENCRYPTION_KEY`, `REDIS_PASSWORD`, `COOKIE_DOMAIN`, `GITHUB_REDIRECT_URI`, `S3_BUCKET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GEMINI_API_KEY`. 명령은 저장소 루트에서 실행한다.

평소에는 자동 배포가 아래 두 단계를 대신한다(I10). 자동 배포를 켜기 전이나 서버에서 직접 빌드할 때만 손으로 한다.

```bash
# 1) 새 코드에 마이그레이션이 있으면 먼저 적용한다
docker compose -f apps/server/docker-compose.prod.yml run --rm --build migrate
# 2) 서버를 올리거나 바꾼다
docker compose -f apps/server/docker-compose.prod.yml up -d --build --wait
```

### 자동 배포 켜기 (서버에서 처음 한 번)

`deploy.yml`이 main에서 한 번 성공해 GHCR에 이미지가 있어야 한다. 패키지가 공개라서 서버는 로그인 없이 받는다(I10).

```bash
cd ~/gamza-tech-blog && git pull --ff-only
# systemd에는 SSH 키가 없어서 저장소 주소가 https://여야 타이머의 git pull이 된다
git remote get-url origin
sudo cp apps/server/deploy/gamza-deploy.service apps/server/deploy/gamza-deploy.timer /etc/systemd/system/
sudo systemctl daemon-reload
# 첫 회차를 직접 돌려 본다. 서버에서 빌드한 이미지가 GHCR 이미지로 바뀌며 한 번 배포된다
sudo systemctl start gamza-deploy.service && journalctl -u gamza-deploy -n 30 --no-pager
# 성공했으면 타이머를 켠다(재부팅 뒤에도 켜진다)
sudo systemctl enable --now gamza-deploy.timer && systemctl list-timers gamza-deploy.timer
```

기록은 `journalctl -u gamza-deploy -f`로 본다. 바뀐 것이 없는 회차는 아무것도 적지 않는다.

덤프를 새 DB에 복원했는데 `_prisma_migrations` 표가 없으면, 처음 한 번은 기준선을 먼저 표시한다 **[미검증: 컨테이너에서 실행해 보지 않았다]**.

```bash
docker compose -f apps/server/docker-compose.prod.yml run --rm --build migrate migrate resolve --applied 0_init
```

### DB 백업 켜기 (사용자가 처음 한 번, I11)

**1. 개인 컴퓨터: age 키 만들기**

```bash
brew install age
age-keygen -o gamza-backup.key   # 화면에 나오는 age1...이 공개키다
```

개인키 파일은 저장소와 서버 밖(비밀번호 관리자 등)에 보관한다. 잃으면 백업을 풀 수 없다.

**2. OCI 콘솔 (오사카)**

1. 스토리지 → 버킷 → 버킷 만들기: 이름 `gamza-db-backup`, 기본 스토리지 계층 표준, 공개로 바꾸지 않는다(기본값 비공개).
2. ID 및 보안 → 정책 → 루트 컴파트먼트에 정책 만들기. 이것이 없으면 수명 규칙이 아무 일도 하지 않는다.
   `Allow service objectstorage-ap-osaka-1 to manage object-family in compartment <버킷이 있는 컴파트먼트 이름>`
3. 버킷 → 수명 주기 정책 규칙 만들기: 작업 "삭제", 30일. 규칙은 하루 한 번 돌고, 새 규칙은 적용까지 최대 24시간 걸린다.
4. 버킷 → 사전 인증된 요청 만들기: 대상 "버킷", 접근 유형 "객체 쓰기 허용", 객체 목록 허용 끔, 만료는 1년 뒤. **URL은 이때 한 번만 보이니 바로 복사한다.** 만료일을 달력에 적어 두고 그 전에 새로 만든다. 만든 사람의 권한이 바뀌거나 계정이 지워져도 PAR이 멈춘다.

**3. 서버**

```bash
sudo apt install -y age
cd ~/gamza-tech-blog && git pull --ff-only
# apps/server/.env에 두 줄을 더한다(이름은 .env.example). PAR 주소는 /o/로 끝난다
#   BACKUP_PAR_URL=https://objectstorage.ap-osaka-1.oraclecloud.com/p/.../o/
#   BACKUP_AGE_RECIPIENT=age1...
sudo cp apps/server/deploy/gamza-backup.service apps/server/deploy/gamza-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
# 첫 회차를 직접 돌린다. "백업 끝: gamza-...sql.gz.age"가 나오고 콘솔의 버킷에 파일이 보여야 한다
sudo systemctl start gamza-backup.service && journalctl -u gamza-backup -n 20 --no-pager
sudo systemctl enable --now gamza-backup.timer && systemctl list-timers gamza-backup.timer
```

**4. 복원 확인 (개인 컴퓨터, 처음 한 번은 꼭)**

콘솔에서 백업 파일을 내려받아 임시 DB에 복원해 본다. 복원하지 않은 백업은 확인된 백업이 아니다. 끝나면 내려받은 파일과 임시 DB를 지운다(회원 개인정보가 들어 있다).

```bash
docker run -d --name gamza-restore -e MYSQL_ROOT_PASSWORD=restore -e MYSQL_DATABASE=restored mysql:26.10.0
# 30초쯤 기다린 뒤. 평문은 파일로 남기지 않고 바로 흘려 넣는다
age -d -i <개인키 파일> <백업 파일> | gunzip | docker exec -i gamza-restore mysql -uroot -prestore restored
docker exec gamza-restore mysql -uroot -prestore restored -e "SELECT COUNT(*) FROM posts; SELECT COUNT(*) FROM users;"
docker rm -f gamza-restore
```

운영 DB를 되돌려야 할 때는 같은 방식으로 서버에서 `mysql` 컨테이너를 거쳐 HeatWave에 넣는다. 그 전에 지금 DB를 한 번 더 백업한다 **[미검증: 운영에서 해 보지 않았다]**.

### HTTPS 인증서 첫 발급 (서버에서 처음 한 번)

먼저 `api.gamza.xyz`의 DNS A 레코드가 서버의 탄력적 IP를 가리키고, 보안 그룹 `gamza-web`에 80과 443이 열려 있어야 한다. 아래는 모두 고칠 곳 없이 그대로 붙여 넣는다. 도메인 주인 확인 횟수에 제한이 있어서, 진짜 인증서를 받기 전에 시험용 서버(staging)로 먼저 확인한다.

```bash
cd ~/gamza-tech-blog
DC="docker compose -f apps/server/docker-compose.prod.yml"

# 1) 인증서 없이 켠다(80번만, API는 계속 HTTP로 응답한다)
NGINX_CONF=nginx.bootstrap.conf $DC up -d

# 2) 시험용 인증서를 받는다. "Successfully received certificate."가 나오면 성공이다
$DC run --rm --entrypoint certbot certbot certonly --webroot -w /var/www/certbot -d api.gamza.xyz \
  --staging --register-unsafely-without-email --agree-tos --non-interactive

# 3) 시험용 인증서를 지우고 진짜 인증서를 받는다(같은 이름이라 먼저 지워야 한다)
$DC run --rm --entrypoint certbot certbot delete --cert-name api.gamza.xyz --non-interactive
$DC run --rm --entrypoint certbot certbot certonly --webroot -w /var/www/certbot -d api.gamza.xyz \
  --register-unsafely-without-email --agree-tos --non-interactive

# 4) HTTPS 설정으로 바꾼다(NGINX_CONF를 붙이지 않는다)
$DC up -d
```

확인은 내 컴퓨터에서 한다. 첫 줄은 `HTTP/1.1 200 OK`, 둘째 줄은 `301`과 `https://api.gamza.xyz/...` 주소가 나와야 한다.

```bash
curl -sI https://api.gamza.xyz/v3/api-docs/all | head -1
curl -sI http://api.gamza.xyz/v3/api-docs/all | grep -i -E "^HTTP|^location"
```

갱신이 되는지는 서버에서 시험한다(`Congratulations, all simulated renewals succeeded`가 나와야 한다).

```bash
$DC run --rm --entrypoint certbot certbot renew --dry-run
```

## 4. 확인한 것

**DB 백업 스크립트 (2026-12-15, 개인 컴퓨터, 개발 DB `mysql:26.10.0`, 이슈 #129)**

- 덤프 → 암호화 → 업로드(버킷 대신 로컬 폴더, `file://` 주소)가 끝나고 임시 폴더가 지워진다. 결과 180KB.
- 비밀번호가 틀리면 종료 코드 1이고 아무것도 올리지 않는다.
- 결과 파일을 시험용 키로 풀어 새 `mysql:26.10.0`에 복원하면 15개 표의 행 수가 개발 DB와 모두 같다.
- `--skip-masking-policies`가 없으면 26.x의 `mysqldump`가 마스킹 정책 표 권한 오류를 출력한다(이때는 종료 코드 0으로 계속 진행했다).
- 확인하지 못한 것: HeatWave에서의 권한·GTID 동작, 실제 PAR 업로드. 서버 첫 실행(위 "DB 백업 켜기" 3~4단계)에서 확인한다.

**개인 컴퓨터(arm64)의 Docker, 시험용 `mysql:26.10.0` (2026-12-09)**

- 실행 이미지 594MB, `node` 계정으로 실행, `.env`·덤프·키 파일과 개발 도구 없음. 마이그레이션 이미지 1.22GB.
- DB가 암호화 접속만 허용하는 상태(`require_secure_transport=ON`)에서 빈 DB에 마이그레이션 2개 적용, `/v3/api-docs/all`·`/api/v1/tags`·`/api/v1/posts`가 nginx를 거쳐 200, DB에 보이는 api의 연결은 모두 `SSL/TLS`.
- DB를 재시작한 직후에도 마이그레이션과 API가 성공한다.
- 5MB 업로드는 서버 코드까지 도달하고(로그인 없이 403 `J004`), 11MB는 nginx가 413으로 막는다.
- api 컨테이너만 새로 만들어도 nginx가 새 주소를 찾아 200이다.

**AWS 서버 첫 배포 (2026-12-10, 사용자가 서버에서 실행한 결과)**

- nginx, api, redis 컨테이너가 모두 `Healthy`다. 서버 안에서 `/api/v1/tags`가 200이어서(DB 표를 읽어야 나오는 응답) RDS 접속과 마이그레이션이 된 것을 알 수 있다.
- 밖에서 `http://탄력적IP/v3/api-docs/all`이 JSON으로 열린다.
- 메모리 2GB 서버에서 이미지 빌드가 끝난다(api 이미지 36.5초). 빌드 중 스왑 사용량은 보지 않았다.

**OCI 서버 첫 배포와 HTTPS (2026-12-11, 사용자가 서버에서 실행한 결과, 이슈 #96 브랜치)**

- `.env`의 운영 값을 채우고(비밀값은 새로 만들고, GitHub 로그인과 Gemini 값은 임시 값 `todo`), `migrate deploy`로 HeatWave에 마이그레이션 2개를 적용했다.
- `nginx.bootstrap.conf`로 켜서 nginx, api, redis, certbot이 모두 `Healthy`, 서버 안과 밖에서 `/api/v1/tags`와 캐시를 타지 않는 `/api/v1/posts/search`가 200이다. 클라우드 보안 목록, 서버 안 iptables, Docker 규칙을 모두 통과한다.
- 서버 공인 IP를 예약 IP로 두고 가비아의 `api` A 레코드를 옮겼다. 3절의 첫 발급 절차(시험용 → 진짜 → HTTPS 전환)가 성공했고, 밖에서 https 200, http는 https로 301, 인증서는 Let's Encrypt(만료 2027-03-10), `renew --dry-run` 성공이다.
- 운영용 GitHub OAuth 앱과 Gemini 키를 `.env`에 넣고, 브라우저로 로그인이 되고 `me/role`이 응답한다.
- 이미지 올리기: 빈 DB라 승인할 관리자가 없어서, 첫 로그인으로 생긴 내 계정(`PRE_REGISTER`)을 SQL로 `ADMIN`으로 바꿨다(사용자 승인, 사용자가 1명일 때만 바꾸는 조건). 브라우저에서 프로필 이미지 바꾸기가 200이고, 저장된 주소(`https://objectstorage.ap-osaka-1.oraclecloud.com/n/<네임스페이스>/b/gamza-bucket/o/profile-images/...`)가 `<img>`로 열린다. **데이터 이전 전에 이 시험용 사용자 행과 시험 이미지를 지운다(5절 4번).**

**자동 배포 첫 실행 (2026-12-11, 이슈 #100)**

- PR #101 머지 뒤 main의 CI가 통과하고 `deploy.yml`이 arm64 러너에서 두 이미지를 올렸다(약 1분 50초).
- 서버에서 3절의 "자동 배포 켜기"를 실행했다. 저장소 주소는 `https://`다. 첫 회차에 마이그레이션(적용할 것 없음) 뒤 api가 GHCR 이미지로 바뀌어 `Healthy`, 바로 다시 돌린 회차는 아무것도 하지 않았다(배포 기록 1회). 타이머를 켰고 밖에서 `/api/v1/tags` 200, 글 58개다.
- 머지 전 검토에서 `docker compose run`에 `--no-build` 옵션이 없다는 것을 찾아 고쳤다(그대로였으면 매 회차가 마이그레이션 단계에서 실패했다. 가짜 명령으로 한 판단 로직 시험은 이것을 잡지 못한다).

**프론트 전환 (2026-12-11, 프론트 이슈 #174·PR #175)**

- Vercel 환경 변수를 새 API로 바꾸고 프론트 PR을 머지했다. `blog.gamza.xyz` 홈과 글 상세가 새 API의 데이터를 보여 주고, 이미지가 OCI 주소로 `next/image`를 거쳐 200이다. 사용자가 브라우저에서 GitHub 로그인, 글쓰기와 삭제를 확인했다. 운영 챗봇을 한 번 불러 200(약 0.6초)이다(`backend-plan.md` 15절).

**데이터와 이미지 이전 (2026-12-11, 사용자 승인, 개인 컴퓨터에서 SSH 터널로 HeatWave에 접속)**

- DB: HeatWave의 데이터 표 13개를 비우고(시험용 사용자 행과 로그인 토큰이 함께 지워졌다. 표 구조와 `_prisma_migrations`는 그대로), 개발 DB의 데이터만 파일 없이 바로 흘려 넣었다(`mysqldump --no-create-info`). 옛 `github_tokens`와 비어 있는 `github_oauth_tokens`는 옮기지 않았다. 두 DB의 마이그레이션 기록이 같아서 기준선 표시는 필요 없었다. 13개 표의 행 수가 모두 같고(users 15, posts 58, comments 35, likes 83, post_images 129 등), 가장 오래된 글의 한글 제목과 작성 시각(마이크로초까지)이 같다.
- 이미지: 시험 이미지를 지우고, 백업 183장을 옛 키 그대로 `gamza-bucket`에 올렸다(버킷 객체 183개). 확장자가 없는 프로필 사진 15장은 파일 내용으로 형식(JPEG 8, PNG 7)을 읽어 Content-Type을 붙였다.
- 주소 바꾸기: 옛 S3 주소의 앞부분을 공개 주소의 앞부분으로 바꿨다(`post_images` 129, `profile_images` 14, `projects` 8, 글 본문 56행). 같은 변경을 먼저 ROLLBACK으로 연습해 행 수를 확인한 뒤 COMMIT했고, 옛 주소는 0개 남았다. `updated_at`은 DB가 자동으로 바꾸지 않아 그대로다.
- 확인: DB가 가리키는 이미지 151개 중 150개가 공개 주소에서 200(Content-Type도 맞음)이고, 1개는 백업에도 없는 파일이라 404다(옛 버킷에서 이미 없던 것). 서버 Redis를 비운 뒤 밖에서 글 목록 58개, 태그 45개, 글 본문과 프로필 이미지가 새 주소로 나온다. 주간 인기 글은 최근 1주일 활동이 없어 0개다. 내 계정은 옛 데이터에서도 `ADMIN`이다.
- 처음 시도는 SSH 터널이 끊겨 접속 단계에서 실패했고(바뀐 것 없음), 터널을 다시 열고 성공했다.

**AWS 서버에서 HTTPS 첫 발급 절차 (2026-12-10, 사용자가 서버에서 실행한 결과)**

- 3절의 절차대로 시험용(staging) 인증서 발급, 진짜 인증서 발급, HTTPS 설정으로 전환까지 성공했다.
- 밖에서 `https://api.gamza.xyz/v3/api-docs/all`이 200이고, `http://`로 부르면 `https://`로 301 이동한다.
- `certbot renew --dry-run`(갱신 흉내)이 성공했다. 진짜 갱신은 만료 30일 전쯤에 처음 일어난다.

**AWS 서버에서 DB 인증서 확인 (2026-12-11, 사용자가 서버에서 실행한 결과)**

- 인증서 확인을 켠 마이그레이션 도구로 RDS에 접속해 `migrate status`가 성공했다.
- 서버를 다시 켠 뒤 밖에서 `/api/v1/posts/search`(처음 쓰는 키워드라 캐시를 타지 않고 DB까지 가는 요청)가 200이다. RDS 인스턴스의 인증서가 저장소 묶음의 CA로 확인된다.

**DB 인증서 확인 시험 (2026-12-10, 개인 컴퓨터, 자체 CA로 만든 `mysql:8.4.13`, 암호화 접속만 허용)**

- 서버(Node)와 마이그레이션 도구(Linux 컨테이너의 Prisma) 모두 같은 결과다: 올바른 CA는 접속, 다른 CA는 `certificate verify failed`로 거부, 서버 인증서의 호스트 이름이 다르면 거부(`hostname mismatch`), 인증기관 파일을 주지 않으면 암호화만 하고 확인하지 않는다.
- 실제 RDS 묶음(인증서 114개) 뒤에 시험용 CA를 붙인 115개짜리 묶음도 끝까지 읽는다(첫 인증서만 읽지 않는다).
- 실제 이미지로 확인: `migrate deploy`가 올바른 CA로 마이그레이션 2개를 적용하고, api는 올바른 CA에서 DB를 읽는 요청이 200, 다른 CA에서 500이다(Redis 읽기 캐시를 비운 뒤, 캐시가 남아 있으면 DB까지 가지 않아 200이 나온다), 파일이 없으면 시작할 때 멈춘다.
- 이 시험은 macOS의 `prisma`로는 맞지 않았다(macOS는 서버 인증서에 `serverAuth` 용도 표시가 없으면 CA와 무관하게 거부한다). 운영과 같은 Linux 이미지로 확인했다.
- 자동 시험: 설정 변환의 분기(파일이 있을 때, 없을 때, 없는 파일, 폴더, 인증서가 아닌 파일), 운영 필수 검사, 저장소 인증기관 묶음의 해시와 형식(개인 키 없음, 인증서 114개가 모두 읽힘). 실제 TLS 접속 시험은 자동화하지 않았다.

**HTTPS 구성 로컬 시험 (2026-12-10, 개인 컴퓨터, api 자리에 가짜 서버를 둠)**

- 인증서 없음 + `nginx.bootstrap.conf`: 80번이 api로 넘겨 200, 확인 경로의 파일이 그대로 나오고, certbot 서비스는 조용히 대기한다. `run --entrypoint certbot`이 동작한다(`certbot/certbot:v5.11.0`, arm64·amd64 이미지가 있다).
- 인증서 없음 + `nginx.conf`: nginx가 `cannot load certificate`로 시작하지 못한다(예상한 동작이라 첫 발급을 두 단계로 나눴다).
- 자체 서명 인증서(certbot과 같은 `archive`·`live` 링크 구조): `nginx -t` 통과, 80번 일반 경로는 301, 확인 경로는 그대로, 443번에서 api 200, 5MB 업로드는 api까지 도달하고 11MB는 nginx가 413이다.
- 인증서를 갈아 끼운 뒤: 수동 reload 없이 새 인증서가 나온다(반복 간격만 2초로 줄인 같은 명령으로 시험).

## 5. 남은 일

1. **DB 인증서 확인(I4)**: RDS에서는 켰고(이슈 #92), HeatWave에서는 인증서에 접속 주소가 없어 끄고 암호화만 한다(이슈 #94). 첫 자동 점검 뒤 HeatWave 인증기관(`MySQL_Endpoint_CA`)이 바뀌지 않았으면 인증기관 고정(I4의 2번)을 다시 검토한다.
2. ~~이미지~~ 올리기, DB 주소 바꾸기, 프론트 이미지 허용 주소까지 끝났다(4절).
3. ~~공개 전에 임시 값 교체~~ 운영용 GitHub OAuth 앱과 Gemini 키를 넣었다(4절). 운영 Gemini도 한 번 불러 확인했다(4절).
4. ~~데이터 이전~~ 끝났다(4절). 개발 DB 덤프(MySQL 올리기 전, I9)는 사용자의 이전 데이터 폴더에 있고 회원 개인정보가 들어 있으니, 필요 없어지면 지운다.
5. ~~CD~~ 켰다(I10, 4절). 배포 실패 알림은 없다(6절).
6. **서버 밖 백업**: 스크립트와 타이머를 만들었다(I11, 이슈 #129). 사용자가 OCI 설정과 서버 설치를 하고(3절 "DB 백업 켜기"), 첫 실행과 복원 확인이 남았다.
7. ~~서버를 OCI로 옮기기~~ 서버, DB, DNS, HTTPS, 로그인, 데이터와 이미지까지 옮겼다(4절).
8. ~~무료 플랜과 크레딧이 끝나는 때(2027-02-11) 처리~~ OCI로 옮기고 AWS 자원을 지우기로 해서 끝났다(I8). 다음 날 AWS 결제 화면에서 남은 요금이 없는지 본다.
9. **DB 연결 풀**: 옛 서버는 최대 30개(Hikari 기본값, 환경변수로 바뀔 수 있다)였고 지금은 드라이버 기본값 10개다. HeatWave 무료 DB의 최대 연결 수는 확인하지 못했다.
10. **모니터링**: 옛 서비스에는 같은 서버에 Prometheus와 Grafana가 있었다(8절). `backend-plan.md` 12절에서 "로그·모니터링 스택은 하지 않는다"고 정했고, 서버가 뜬 뒤 메모리 여유를 보고 다시 정한다.
11. ~~MySQL 버전~~ 개발 DB와 CI를 26.10.0으로 맞췄다(I9).

## 6. 알고 있는 한계 [미검증 포함]

- DB 서버의 인증서를 확인하지 않는다(I4). 사설 서브넷 안에서 DB를 흉내 내는 상대는 막지 못한다.
- HeatWave가 암호화 없는 접속을 거부하도록 설정되어 있는지(`require_secure_transport`) 확인하지 못했다. 서버와 마이그레이션 도구는 항상 암호화해서 접속한다 [미검증].
- 무료 인스턴스가 유휴 회수될 수 있다(I8) [미검증].
- 인증서 갱신이 실패해도 알려 주는 곳이 없다. 만료 전(약 60일마다)에 `certbot renew --dry-run`이나 인증서 만료일을 직접 본다.
- 서버가 종료 신호를 받으면 처리 중인 요청과 응답 뒤의 작업(GitHub 커밋 등)이 끊길 수 있다(`enableShutdownHooks` 없음).
- 10MB를 넘는 업로드는 서버의 JSON 오류가 아니라 nginx의 HTML 413이 나간다.
- api의 생존 확인은 DB와 Redis를 보지 않는다.
- Redis 데이터(로그인 토큰)가 재시작 뒤에 남는지는 확인하지 않았다.
- 서버 `.env`의 값은 서버에만 있다.
- 자동 배포가 실패해도 알려 주는 곳이 없다(`journalctl -u gamza-deploy`에만 남고 2분마다 다시 시도한다). CI가 실패한 main 커밋도 `git pull`로 Compose·nginx 설정은 서버에 들어온다(이미지는 바뀌지 않는다).
- 배포하는 동안 api 컨테이너를 새로 만드는 몇 초 사이 요청이 실패할 수 있다(서버 한 대).
- DB 백업이 실패해도 알려 주는 곳이 없다(`journalctl -u gamza-backup`에만 남는다). 가끔 버킷에 최근 파일이 있는지 본다.
- 백업용 PAR은 만료일이 있고, 만든 사람의 권한이 바뀌면 멈춘다(I11). 멈추면 업로드가 실패하고 위처럼 알림은 없다.
- 백업과 DB가 같은 OCI 계정에 있다. 계정이 정지되면 둘 다 잃는다(클라우드 밖 사본은 두지 않기로 했다, I11).
- 백업은 앱 계정(DB `gamza`의 모든 권한)으로 덤프한다. 읽기 전용 계정보다 넓다.

## 7. 서버 만드는 순서 (AWS, 사용자가 직접) — 2026-12-11부터 지우는 중이다. 기록으로 남긴다

결제와 자원 생성은 사용자가 직접 한다. 비밀번호와 키는 채팅에 보내지 않는다. 콘솔 글자는 바뀔 수 있다. 아래 순서로 만들었고, 겪은 문제는 해결책과 함께 적었다.

1. **시작**: 리전을 서울로 맞추고 예산 알림(AWS Budgets)을 만든다.
2. **VPC**: "VPC 등"으로 만든다. 이름 접두사 `gamza`, `10.0.0.0/16`, 가용 영역 2개, 공개 서브넷 1개, 비공개 서브넷 2개, **NAT 게이트웨이 없음**, VPC 엔드포인트 없음, DNS 호스트 이름과 확인 켬. 비공개 서브넷의 라우팅 테이블에는 `local`뿐이어야 한다.
3. **보안 그룹 2개**: `gamza-web`(인바운드 22 내 IP, 80·443 `0.0.0.0/0`)과 `gamza-db`(인바운드 3306, 소스는 IP가 아니라 보안 그룹 `gamza-web`). 새 보안 그룹은 인바운드가 비어 있어서 직접 넣어야 한다. 아웃바운드는 `모든 트래픽 0.0.0.0/0`이 있어야 한다. 없으면 서버가 밖으로 나가지 못해 `apt`와 `docker pull`이 시간 초과된다 **[확인함: 겪음]**.
4. **S3 버킷**: 새 이름(옛 버킷 이름은 쓰지 않는다), 서울, 객체 소유권 "ACL 비활성화", "모든 퍼블릭 액세스 차단"을 먼저 해제한 뒤 버킷 정책으로 `GetObject`만 공개한다. 정책 편집기에 "invalid Json"이 나오면 편집기를 `Cmd+A`로 비우고 한 줄 JSON을 붙여 넣는다(끝에 쉼표나 괄호가 더 붙지 않게).

   ```json
   {"Version":"2012-10-17","Statement":[{"Sid":"PublicReadImages","Effect":"Allow","Principal":"*","Action":"s3:GetObject","Resource":"arn:aws:s3:::<버킷이름>/*"}]}
   ```

5. **IAM 역할**: EC2용, 이름 `gamza-ec2-role`. 인라인 정책으로 같은 버킷의 `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject`만 허용한다. 서버에서 403이 나면 `s3:ListBucket` 필요 여부를 본다 [미검증].
6. **RDS**
   - 먼저 **파라미터 그룹**: 엔진 종류 MySQL Community, 패밀리 **`mysql8.4`**(`aurora-`로 시작하는 것은 다른 종류의 DB라서 이 파라미터가 없다 **[확인함: 겪음]**), 이름 `gamza-mysql84`. 상세 화면에서 `require_secure_transport`를 검색해 `1`로 저장한다(재부팅 없이 적용). 화면에서 못 찾으면 CloudShell에서 `aws rds modify-db-parameter-group`으로 바꾼다.
   - **DB 서브넷 그룹**을 만들고 비공개 서브넷 2개를 넣는다. 만들기 화면에서 VPC가 안 보이면 이것이 없어서일 수 있다.
   - **데이터베이스 만들기**: MySQL(Aurora가 아님) 8.4의 가장 새 세부 버전, 식별자 `gamza-db`, 마스터 사용자 `gamza_admin`, 자격 증명은 AWS Secrets Manager에서 관리, `db.t4g.micro`, `gp3` 20GiB(자동 확장 끔), 퍼블릭 액세스 **아니요**, 보안 그룹은 `gamza-db`만(미리 체크된 `default`는 푼다), 초기 DB 이름 `gamza`, 파라미터 그룹 `gamza-mysql84`, 자동 백업 **1일**, 암호화 켬, 삭제 방지 켬. 만들기 전에 월 예상 요금과 프리 티어 표시를 본다.
7. **EC2**: Ubuntu Server 24.04 LTS, **아키텍처를 Arm으로 바꾼다**(기본값이 x86이라 `t4g`가 선택되지 않는다), `t4g.small`, 키 페어 새로 만들기(ED25519, `.pem`을 `~/.ssh`로 옮기고 `chmod 400`), 공개 서브넷, 퍼블릭 IP 자동 할당 비활성화, 보안 그룹은 `gamza-web`만(`default`는 푼다), 디스크 30GiB `gp3`, IAM 인스턴스 프로파일 `gamza-ec2-role`, 메타데이터 V2만, **응답 홉 제한 2**. 만든 뒤 탄력적 IP를 할당해 이 서버에 연결한다. SSH가 응답 없이 멈추면 보안 그룹과 22번 규칙의 IP가 지금 내 IP와 같은지 먼저 본다.
8. **서버 안에서**(SSH 접속 후)
   - 업데이트와 스왑 2GB: `sudo apt update && sudo apt -y upgrade`, `sudo fallocate -l 2G /swapfile`, `chmod 600`, `mkswap`, `swapon`, `/etc/fstab`에 한 줄 추가.
   - Docker 설치: [공식 문서의 Ubuntu apt 방법](https://docs.docker.com/engine/install/ubuntu/)을 그대로 따르고, `sudo usermod -aG docker $USER` 후 다시 접속한다.
   - 코드 받기: `git clone https://github.com/tnemnorivnelee/gamza-tech-blog.git` 후 `apps/server/.env.example`을 `.env`로 복사하고 `chmod 600`.
   - `.env` 채우기: 3절의 운영 필수 10개. 무작위 값은 서버에서 만든다(`JWT_SECRET`은 `openssl rand -base64 48`, `GITHUB_TOKEN_ENCRYPTION_KEY`는 `openssl rand -base64 32`, `REDIS_PASSWORD`와 앱 DB 비밀번호는 `openssl rand -hex 24`로 영문·숫자만 나오게 해서 `DATABASE_URL`에 그대로 넣는다). 첫 확인 때 GitHub 로그인 값 두 개와 Gemini 키는 임시 값(`todo`)이어도 시작은 되지만 공개 전에 교체한다(5절 3번). **`DATABASE_URL`이 비어 있으면 서버가 시작하지 않는다.**
   - 앱 DB 계정 만들기: Secrets Manager에서 `rds!db-`로 시작하는 비밀의 값을 꺼내 마스터 비밀번호로 쓴다. `docker run --rm -it mysql:8.4 mysql -h <RDS 엔드포인트> -u gamza_admin -p --ssl-mode=REQUIRED`로 접속해 `CREATE USER 'gamza_app'@'%' IDENTIFIED BY '<앱 비밀번호>'; GRANT ALL PRIVILEGES ON gamza.* TO 'gamza_app'@'%';`를 실행한다. `<...>` 자리 표시는 글자 그대로 입력하면 안 된다(입력창에서 한글이 사라지고 `__`만 남아 약한 비밀번호가 만들어진 적이 있다. `ALTER USER`로 고쳤다). 만든 뒤 앱 계정으로 접속이 되는지 `-u gamza_app ... -e "SELECT 1"`로 확인한다.
   - 3절의 마이그레이션과 서버 켜기 명령을 실행하고, 서버 안에서 `curl http://localhost/api/v1/tags`로 200을 확인한다(HTTPS 적용 뒤에는 `https://api.gamza.xyz/...`로 확인한다).
9. **DNS(가비아)**: `api` 이름의 A 레코드를 탄력적 IP로 추가한다. 기존 `blog` 레코드는 건드리지 않는다.

## 8. 옛 서비스 구성 (참고)

옛 팀원의 포트폴리오(사용자 제공, 2026-12-10)와 옛 레포에서 확인한 것이다. 이 서비스의 DB 위치, 리전, 운영체제, 인스턴스 크기는 포트폴리오에 없다.

- EC2 한 대에서 Docker로 Jenkins, Spring Boot, Nginx, Redis, Grafana, Prometheus가 같이 돌았다. GitHub에 push하면 같은 서버의 Jenkins가 빌드해 Spring 컨테이너를 바꾸는 구조였고, Docker 레이어와 Gradle 캐시로 빌드를 300초에서 90초로 줄였다고 한다. DB는 옛 README에 RDS라고 되어 있다 **[추정]**.
- 옛 레포에는 `Dockerfile`, `README.md`, `application.yml`뿐이고 배포 파이프라인과 nginx 설정은 없다.
- DB 연결 풀은 Hikari 최대 30·최소 유휴 10·유휴 10분·수명 약 28분·대기 10초(기본값)였다. 업로드 한도 3MB, Redis 호스트 이름은 `redis`, 쿠키 도메인 기본값은 옛 도메인이었다. 쿠키는 SameSite를 맞춰 도메인 사이의 로그인 유지 문제를 풀었다고 한다.
- 구조 변경은 앱이 켜질 때 `ddl-auto: update`가 자동으로 했고 이력이 없었다.

## 9. OCI로 옮길 때 사용자가 할 일 (2026-12-08 작성, 2026-12-11에 진행함)

OCI 계정은 Pay As You Go로 업그레이드했고 할당량과 예산 알림도 설정했다(2026-12-10, 사용자 보고). A1 서버를 만들지 못해 이 목록은 아직 시작하지 않았다. 결제 버튼과 자원 생성은 사용자가 직접 한다.

1. A1 서버를 만든다(자동 재시도 스크립트가 만들어지면 알려 준다).
2. HeatWave를 만든다. **만들기 버튼을 누르기 전에** Always Free가 보이는지, 버전을 고를 수 있는지 확인한다. 사설 서브넷에 만든다.
3. DB 포트(3306)는 공개 서브넷에서만 허용한다.
4. 다음 날 비용 분석(Cost Analysis)에서 청구가 없는지 본다.
