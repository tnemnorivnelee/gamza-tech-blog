# gamza-tech-blog

감자 기술 블로그 모노레포입니다. 내려간 옛 백엔드를 NestJS로 같은 API 계약에 맞춰 다시 만들고 있습니다.

## 구조

- `apps/server`: NestJS API 서버
- `apps/web`: 프론트엔드(Next.js). 2026-12-11 `potato-club/GamzaTechBlog-front`에서 커밋 기록째 옮겼습니다. 운영 배포는 Vercel이 이 저장소의 `apps/web`에서 합니다(`main` 머지 → `blog.gamza.xyz`).
- `docs/backend-plan.md`: 구현 계획과 결정 이유
- `docs/infra-notes.md`: 코드에 드러나지 않는 인프라 사실(도메인, 서버, 팀원 합의)
- `docs/infra-plan.md`: 배포 구성과 인프라 결정, 남은 일
- `docs/porting-principle.md`: 1차(이식) 때 쓴 이식 원칙. 지금은 규칙이 아니라 기록
- `AGENTS.md`: 두 앱 공통 작업 규칙과 AI 도구용 지침. 앱별 규칙은 `apps/server/AGENTS.md`, `apps/web/AGENTS.md` (각 폴더의 `CLAUDE.md`는 같은 폴더의 `AGENTS.md`를 불러옵니다)

## 개발

Node 버전은 `.nvmrc`를 따릅니다. 패키지 매니저는 pnpm입니다(버전은 루트 `package.json`의 `packageManager`). 설치 스크립트 허용 목록은 `pnpm-workspace.yaml`에 있습니다.

```bash
fnm use                                    # .nvmrc의 Node 사용
pnpm install
cp apps/server/.env.example apps/server/.env
pnpm dev                                   # 개발 서버
pnpm lint && pnpm typecheck && pnpm test && pnpm build   # CI와 같은 검사
```

로컬 MySQL·Redis(Docker)는 `apps/server/.env`에 `MYSQL_ROOT_PASSWORD`, `MYSQL_PASSWORD`, `REDIS_PASSWORD`를 채운 뒤 띄웁니다(`openssl rand -hex 24`로 만들 수 있습니다). 서버는 아직 이 둘에 연결하지 않습니다.

`pnpm dev:local` 한 번이면 두 컨테이너를 띄우고(이미 떠 있으면 그대로 둡니다), 둘이 실제 요청을 받을 수 있을 때까지 기다린 뒤 `pnpm dev`를 실행합니다. 준비에 실패하면 서버를 띄우지 않습니다. `Ctrl+C`는 서버만 끄고 컨테이너는 남깁니다. 이 명령이 성공해도 서버가 DB·Redis에 연결한다는 뜻은 아닙니다(연결 구현은 별도 작업입니다).

```bash
docker compose -f apps/server/docker-compose.dev.yml up -d     # 띄우기 (데이터는 볼륨에 남음)
docker compose -f apps/server/docker-compose.dev.yml down      # 끄기 (데이터 유지, -v를 붙이면 삭제)
```

## 배포

서버 한 대(OCI A1, 오사카)에서 `apps/server/docker-compose.prod.yml`로 nginx·api·redis·certbot을 띄우고, DB는 서버 밖의 관리형 MySQL(OCI HeatWave)을 씁니다. 설정값은 `apps/server/.env`에 둡니다. HTTPS 인증서는 처음 한 번 직접 받아야 하고(`docs/infra-plan.md`의 첫 발급 절차), 그 뒤 갱신은 certbot이 합니다.

```bash
docker compose -f apps/server/docker-compose.prod.yml run --rm --build migrate   # DB 구조 변경(필요할 때, 서버를 올리기 전에)
docker compose -f apps/server/docker-compose.prod.yml up -d --build --wait       # 서버 올리기
```

AWS 구성과 결정, 서버 만드는 순서, 남은 일은 `docs/infra-plan.md`를 봅니다.

## 지켜야 할 것

- `.env`, DB 덤프(`*.sql`, `*.dump` 등)는 커밋하지 않습니다. 덤프에 개인정보가 있습니다.
- 작업은 Issue → Branch(`<type>/<이슈번호>-<설명>`) → PR 순서로 합니다. 커밋 메시지는 한국어로 씁니다.
- 자세한 규칙은 루트 `AGENTS.md`(공통 규칙, 절대 하지 않는 것)와 각 앱의 `AGENTS.md`(코딩·시험 규칙)를 봅니다.
