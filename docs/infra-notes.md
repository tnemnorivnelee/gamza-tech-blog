# 인프라 메모

`backend-plan.md`에 없는 인프라 사실을 모아 둔다. 코드에서 알 수 없는 것만 적고, 값이 변하면 날짜와 함께 고친다. 기준일은 2026-12-12이다. 비밀값과 개인키의 경로·내용은 적지 않는다. 결정의 이유, 비교한 안, 서버 절차는 `infra-plan.md`에 있다.

## 목표와 예산

- 학습과 포트폴리오가 목적이다. OCI 무료 한도(Always Free) 안에서 계속 켜 둔다(`infra-plan.md` I1, I8).
- OCI 계정은 Pay As You Go로 올렸고 할당량과 예산 알림을 설정했다(2026-12-10, 사용자 보고). 무료 HeatWave는 할당량으로 유료 생성을 막을 수 없으니 만들 때 Always Free 선택을 확인한다.
- 옛 백엔드와 인프라는 이전 팀원이 AWS 비용(월 약 7만 원)을 감당하지 못해 내렸다.

## 도메인

- 도메인은 `gamza.xyz`(가비아에서 구매, 가비아 기본 네임서버, 2026-11-02).
- 블로그는 `blog.gamza.xyz`. 가비아 DNS에 CNAME `blog`을 Vercel이 알려 준 값으로 넣었다.
- API는 `api.gamza.xyz`. 가비아 DNS의 A 레코드 `api`가 OCI 서버의 예약 IP를 가리킨다(2026-12-11). HTTPS는 nginx + Let's Encrypt다(`infra-plan.md` I7).
- 옛 도메인(`gamza.site`, `gamzatech.site`)은 리다이렉트하지 않는다. 홍보 사이트(`www`)는 폐기했다. 프론트에 `gamzatech` 잔재가 남아 있다(`apps/web/src/app/robots.ts`, `apps/web/package.json`).

## 프론트 배포

- Vercel이 이 저장소의 `apps/web`을 배포한다(Root Directory `apps/web`, 2026-12-11). 프론트는 브라우저에서 백엔드를 직접 부르지 않고 Next 서버를 거친다.
- 팀 저장소 `potato-club/GamzaTechBlog-front`와 개인 포크는 Archive했고 `sync-to-fork.yml`은 지웠다(`backend-plan.md` 결정 3).

## 운영 서버 (OCI, 2026-12-11부터)

- 서버: `VM.Standard.A1.Flex`, 오사카(`ap-osaka-1`, 홈 리전이라 바꿀 수 없음), 2 OCPU·12GB(무료 한도 전부, 더 올리면 과금), Ubuntu 24.04. 공인 IP는 예약 IP다. Docker Compose로 nginx, api, redis, certbot을 돌린다.
- DB: HeatWave `MySQL.Free`(Always Free) 26.10, 사설 서브넷. 점검 때 자동으로 버전이 올라가고 내릴 수 없다. 접속은 암호화만 하고 인증서는 확인하지 않는다(`infra-plan.md` I4). 개인 컴퓨터에서는 서버를 거치는 SSH 터널로 닿는다.
- 이미지: Object Storage 버킷 `gamza-bucket`(공개 읽기, 목록 조회 막음), S3 호환 접속, 이 버킷만 다루는 전용 사용자 `gamza-storage-bot`.
- 네트워크: VCN `gamza-vcn`. 22번은 사용자 IP에만, 80·443은 모두에게, 3306은 공개 서브넷에서만 받는다. 서버 안 iptables에도 80·443을 열었다.
- 배포: main 머지 → CI 통과 → GHCR에 이미지(공개) → 서버의 systemd 타이머가 2분마다 가져와 배포한다(`infra-plan.md` I10).
- 비밀값은 서버의 `apps/server/.env`에만 있고, 사본은 서버 밖(비밀번호 관리자)에 따로 둬야 한다(실제로 뒀는지는 확인하지 않았다). SSH 개인키는 사용자가 로컬에 보관한다.
- 무료 인스턴스는 7일 동안 사용률이 낮으면 회수될 수 있다 **[미검증]**. 그래서 데이터와 비밀값 사본을 서버 밖에 둔다.
- 남은 일: 서버 밖 정기 DB 백업(HeatWave 무료 자동 백업은 1일치뿐), 장애·배포 실패 알림 없음(`infra-plan.md` 5절, 6절).

## AWS (지난 기록)

- 2026-11-05에 OCI 서버 생성이 `Out of capacity`로 계속 실패하고 AWS 크레딧($199.83, 만료 2027-02-11)이 생겨 AWS로 바꿨다. 2026-12-10~11에 EC2 + RDS로 운영했다(`infra-plan.md` I5, I6).
- 2026-12-11에 OCI A1 서버가 만들어져 다시 OCI로 옮기고 AWS 자원을 지웠다(`infra-plan.md` I8). 기본 VPC와 예산 알림만 남긴다. 이 AWS 계정은 무료 플랜이었다.

## 이전 팀원과의 합의

- DB 백업 파일을 받아 2026-12-11에 운영 DB로 옮겼다(`infra-plan.md` 4절). 옛 `github_tokens`는 옮기지 않았다. 복원 규칙은 `AGENTS.md`의 Boundaries를 따른다.
- 옛 S3 버킷(`gamzatech-bucket`)은 없어질 예정이다. 이미지는 백업 183장을 `gamza-bucket`에 올리고 DB의 주소를 바꿔서 더는 옛 버킷에 기대지 않는다(백업에도 없는 1장만 404).
- AWS 비용 내역과 Jasypt 비밀번호는 필수가 아니다.

## 옛 인프라 구조

- 옛 README 다이어그램과 전 팀원 포트폴리오로 확인한 구조는 `infra-plan.md` 8절에 있다. EC2 한 대에 Docker로 Jenkins, Spring, Nginx, Redis(그리고 Grafana, Prometheus), DB는 RDS **[추정]**.
- 앱은 HTTP만 받았고 HTTPS 종단 위치는 알 수 없다(nginx 설정과 인증서가 레포에 없다).
