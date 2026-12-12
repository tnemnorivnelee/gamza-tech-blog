# 🥔 감자 기술 블로그 (Gamza Tech Blog)

<div align="center">
  <img src="apps/web/docs/images/hero.png" alt="감자 기술 블로그 화면" width="100%" />
</div>

<p align="center">
  <a href="https://blog.gamza.xyz"><b>서비스 바로가기</b></a> ·
  <a href="https://api.gamza.xyz/swagger-ui">API 문서 (Swagger)</a> ·
  <a href="docs/backend-plan.md">설계·결정 기록</a>
</p>

동아리 감자(potato-club)의 기술 블로그입니다. 운영하던 Spring 백엔드가 내려가 사이트가 멈춘 뒤, **프론트를 고치지 않아도 되도록 같은 API 계약을 지키며 백엔드를 NestJS로 다시 만들고**, 프론트와 한 저장소(모노레포)로 합쳐 무료 클라우드에서 운영하고 있습니다.

## 주요 화면

<table>
<tr><td width="50%" align="center"><img src="apps/web/docs/images/screens/home.png" alt="홈: 글 목록·태그·주간 인기 글" width="100%"><br><sub>홈: 글 목록·태그·주간 인기 글</sub></td><td width="50%" align="center"><img src="apps/web/docs/images/screens/post.png" alt="글 상세: 마크다운 본문" width="100%"><br><sub>글 상세: 마크다운 본문</sub></td></tr>
<tr><td width="50%" align="center"><img src="apps/web/docs/images/screens/search.png" alt="검색" width="100%"><br><sub>검색</sub></td><td width="50%" align="center"><img src="apps/web/docs/images/screens/profile.png" alt="프로필: 작성 글·댓글·좋아요" width="100%"><br><sub>프로필: 작성 글·댓글·좋아요</sub></td></tr>
<tr><td width="50%" align="center"><img src="apps/web/docs/images/screens/chatbot.png" alt="챗봇 (Gemini)" width="100%"><br><sub>챗봇 (Gemini)</sub></td><td width="50%" align="center"><img src="apps/web/docs/images/screens/intro.png" alt="첫 방문 소개 창" width="100%"><br><sub>첫 방문 소개 창</sub></td></tr>
</table>

<sub>운영 사이트(blog.gamza.xyz)를 로그인하지 않은 상태로 1280×800 화면에서 캡처했습니다(2026-12-12). 글쓰기·마이페이지·관리자 화면은 로그인이 필요해 넣지 않았습니다.</sub>

## 구성

> 비교용으로 두 가지 구성도를 함께 둡니다. 하나를 고르면 다른 하나는 지웁니다.

**안 2: stack-diagram (로고 타일, 라이트·다크 자동 전환)**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/architecture/architecture-dark.png">
  <img src="docs/images/architecture/architecture-light.png" alt="감자 기술 블로그 운영 구성도" width="100%">
</picture>

**안 1: mermaid (GitHub가 코드로 그림)**

```mermaid
flowchart LR
  user([브라우저]) --> web["apps/web<br/>Next.js 16 · Vercel"]
  web -- "서버에서만 호출 (BFF)" --> nginx["nginx · HTTPS"]
  subgraph oci["OCI 서버 한 대 (A1, Always Free)"]
    nginx --> api["apps/server<br/>NestJS 12 · Docker"]
    api --> redis[(Redis)]
  end
  subgraph managed["OCI 관리형 서비스"]
    db[("MySQL HeatWave<br/>사설 서브넷")]
    os[("Object Storage<br/>이미지")]
  end
  subgraph ext["외부 API"]
    gh["GitHub<br/>로그인·글 자동 커밋"]
    gemini["Gemini<br/>챗봇"]
  end
  api -- 암호화 --> db
  api --> os
  api --> gh
  api --> gemini
```

- 브라우저는 백엔드를 직접 부르지 않습니다. Next.js 서버(Server Actions, Route Handler)가 HttpOnly 쿠키를 읽어 대신 부릅니다.
- `main`에 머지하면 프론트는 Vercel이, 서버는 아래 자동 배포가 반영합니다.

## 기술 스택

| 영역 | 사용 기술 |
|---|---|
| 프론트엔드 | Next.js 16 (App Router, Turbopack), React 19, TypeScript, Tailwind CSS 4, shadcn/ui, Jest, ESLint |
| 백엔드 | NestJS 12, TypeScript (strict, ESM), Prisma 7, Redis, Vitest, oxlint |
| 데이터 | MySQL HeatWave 26.10 (OCI), Object Storage (S3 호환) |
| 인프라 | OCI A1 서버 + Docker Compose (nginx, Let's Encrypt), Vercel, GitHub Actions, GHCR |
| 모노레포 | pnpm workspaces (`apps/server`, `apps/web`) |

## 핵심 작업과 결정

결정마다 후보를 3개 이상 비교해 고르고, 그 이유와 확인 결과를 문서에 남겼습니다.

### 1. 같은 API 계약으로 백엔드 다시 만들기
- **문제**: 옛 Spring 백엔드가 내려갔고, 프론트는 옛 OpenAPI 명세로 생성한 클라이언트에 묶여 있었습니다.
- **한 일**: 프론트가 쓰는 API 35개를 같은 경로·필드·응답 형태로 NestJS에 옮겼습니다. 프론트의 생성 코드에서 계약을 뽑아, Nest가 만든 명세와 **구조까지 비교하는 계약 시험**을 CI에서 매번 돌립니다.
- **결과**: 새 백엔드 명세로 프론트 클라이언트를 다시 생성해도 타입 이름이 그대로였고, 프론트는 API 주소·이미지 허용 주소를 바꾸고 클라이언트를 다시 생성하는 것으로 전환했습니다. 서버 시험 1,854개.
- 근거: [`docs/backend-plan.md`](docs/backend-plan.md) 5절(API 계약 호환), 15절(프론트 전환)

### 2. 데이터와 이미지를 잃지 않고 옮기기
- **한 일**: 옛 DB 백업을 새 MySQL로 옮기고 이미지를 Object Storage로 올린 뒤, DB에 저장된 이미지 주소를 일괄로 바꿨습니다. 주소를 바꾸기 전에 되돌리기(ROLLBACK)로 바뀔 행 수를 먼저 확인했습니다.
- **결과**: 표 13개의 행 수 일치, 이미지 183장 이전, 옛 주소 0건. 평문 OAuth 토큰이 든 표는 옮기지 않았습니다.
- 근거: [`docs/infra-plan.md`](docs/infra-plan.md) 4절(확인한 것)

### 3. 무료 한도 안에서, 서버를 열지 않는 자동 배포
- **문제**: 서버 SSH는 관리자 IP에만 열려 있어 GitHub Actions가 들어올 수 없고, 열면 공격받을 곳이 넓어집니다.
- **한 일**: GitHub Actions가 arm64 이미지를 빌드해 GHCR에 올리고, **서버가 2분마다 새 이미지를 확인해 가져가는(pull) 방식**으로 배포합니다. DB 구조 변경(마이그레이션)을 먼저 하고, 실패하면 이전 배포를 그대로 둡니다.
- **결과**: 열린 배포용 포트 없이 머지만으로 배포됩니다. 서버·DB·저장소는 OCI Always Free 한도 안에서 운영합니다.
- 근거: [`docs/infra-plan.md`](docs/infra-plan.md) I8(OCI 이전), I10(자동 배포)

### 4. 커밋 기록째 모노레포로 합치기
- **한 일**: 따로 있던 프론트 저장소의 커밋 744개를 경로만 `apps/web/`로 바꿔 합치고, Vercel 배포를 이 저장소로 다시 연결했습니다. 작업 규칙 문서도 공통(루트)과 앱별로 나눴습니다.
- **결과**: `git blame`으로 프론트 코드의 옛 기록을 그대로 따라갈 수 있고, 한 PR에서 서버와 프론트를 함께 바꿀 수 있습니다.
- 근거: [`docs/backend-plan.md`](docs/backend-plan.md) 2절(레포 형식, 프론트 이동)

### 5. 측정으로 고른 패키지 매니저
- **한 일**: yarn v1·pnpm·bun을 로컬(세 도구를 번갈아 5바퀴)·GitHub Actions·Vercel에서 같은 조건으로 재고, 실제 측정 화면을 남겼습니다.
- **결과**: bun은 설치가 가장 빨랐지만 실제 대기 시간 차이는 몇 초였고, 엄격한 모노레포 설치 방식으로 오래 검증된 **pnpm**을 골랐습니다. 바꾸면서 다른 앱 덕분에 몰래 쓰던 의존성 6개를 찾아 고쳤습니다.
- 근거: [`docs/backend-plan.md`](docs/backend-plan.md) 2절 "패키지 매니저 비교", 측정 화면 [`docs/images/pnpm-migration/`](docs/images/pnpm-migration/)

<img src="docs/images/pnpm-migration/compare.png" alt="yarn v1 · pnpm · bun 측정 비교" width="100%" />

## 저장소 구조

```
apps/
  server/     NestJS API 서버 (규칙: apps/server/AGENTS.md)
  web/        Next.js 프론트엔드 (소개: apps/web/README.md, 규칙: apps/web/AGENTS.md)
docs/         설계·결정 기록 (한국어)
.github/      CI(check·web), 서버 이미지 배포
```

## 개발 시작

Node는 `.nvmrc`, pnpm은 루트 `package.json`의 `packageManager`가 정한 버전을 씁니다.

```bash
fnm use                                        # .nvmrc의 Node 사용
pnpm install                                   # 두 앱 설치 + 커밋 훅
cp apps/server/.env.example apps/server/.env   # 값 채우기
pnpm dev:local                                 # 로컬 MySQL·Redis·가짜 S3를 띄우고 서버 실행
pnpm dev:web                                   # 프론트 개발 서버
```

PR을 열기 전에 바뀐 앱의 검사가 통과해야 합니다(CI도 같은 것을 돌립니다).

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build              # 서버
pnpm --filter gamza-tech-blog-front lint                            # 프론트
pnpm --filter gamza-tech-blog-front test && pnpm --filter gamza-tech-blog-front build
```

로컬 컨테이너는 `apps/server/docker-compose.dev.yml`로 따로 띄우고 끌 수도 있습니다(`up -d` / `down`, 데이터는 볼륨에 남습니다).

## 배포

- **프론트**: `main` 머지 → Vercel이 `apps/web`을 빌드해 `blog.gamza.xyz`에 반영
- **서버**: `main` 머지 → CI 통과 → 서버 이미지를 GHCR에 올림 → OCI 서버가 2분 안에 가져가 마이그레이션 후 교체
- 되돌리기와 손으로 하는 비상 배포는 [`docs/infra-plan.md`](docs/infra-plan.md) I10에 있습니다.

## 문서

- [`docs/backend-plan.md`](docs/backend-plan.md): 구현 계획과 결정 이유(진실의 원천)
- [`docs/infra-plan.md`](docs/infra-plan.md): 배포 구성, 인프라 결정, 확인한 것, 남은 일
- [`docs/improvement-candidates.md`](docs/improvement-candidates.md): 옮기면서 찾은 개선 후보
- [`docs/infra-notes.md`](docs/infra-notes.md): 코드에 드러나지 않는 인프라 사실
- [`docs/porting-principle.md`](docs/porting-principle.md): 1차(이식) 때 쓴 원칙(기록)
- `AGENTS.md`: 두 앱 공통 작업 규칙과 AI 도구용 지침(앱별 규칙은 각 앱의 `AGENTS.md`)

## 작업 규칙

- `.env`, DB 덤프(`*.sql`, `*.dump`)는 커밋하지 않습니다. 덤프에 회원 개인정보가 있습니다.
- Issue → Branch(`<type>/<이슈번호>-<설명>`) → PR 순서로 작업하고, 커밋 메시지는 한국어로 씁니다.
