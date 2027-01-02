# GamzaTechBlog 백엔드 구현 계획

작성일 2026-11-03 · 상태: **초안 2판** (이식 원칙 반영, 제안 항목은 사용자 검토 전, 레포 형식은 11-04 확정)

## 0. 읽는 법

- **[확정]** 사용자와 이미 합의한 것. 다시 열지 않는다.
- **[이식]** 옛 백엔드 코드에서 확인한 동작을 그대로 옮기는 것.
- **[제안]** 사용자가 결정을 위임해서 Claude가 정한 것(기능을 더하는 것은 없다). 이유를 읽고 싫으면 바꾼다.
- **[미검증]** 덤프나 실물을 보기 전에는 사실이 아닌 것. 구현 중 확인한다.
- 프론트 비유: Nest 모듈 ≈ `src/features/*`, DTO ≈ 생성된 API 타입, Repository ≈ ORM을 감싸는 서비스 레이어.

## 1. 목표와 범위

- **이식 원칙** [확정, 2026-11-03 사용자 지시]: 옛 백엔드와 동작이 같게 옮긴다. 옛 서비스에 없던 기능이나 동작 변경은 1차에 넣지 않는다. 새 기능은 이식이 끝난 뒤 따로 논의한다.
- **1차 종료** [확정, 2026-12-11 사용자 선언]: M0~M8이 끝나고 프론트가 새 백엔드로 전환되어 운영에서 읽기·로그인·글쓰기와 삭제·이미지·챗봇을 확인했다. 이식 원칙 문서(`porting-principle.md`)는 규칙에서 빼고 근거 기록으로 남겼다. 이제 동작 변경과 개선은 `improvement-candidates.md`에서 골라 하나씩 정한다. API 계약을 바꾸는 변경은 프론트의 생성 코드와 계약 시험(`test/contract`)을 함께 바꾼다.
- **목표** [확정]: 옛 Java 백엔드를 NestJS로 다시 만든다. 프론트가 쓰는 API 35개를 **같은 계약**으로 제공해서 프론트 수정을 최소로 한다.
- **1차 범위 밖** [제안, 기능을 더하는 게 아니라 덜하는 제안]: 프론트가 안 쓰는 13개(admission 5, project 4, 프로필 이미지 조회·삭제, 댓글 단독 조회, 커밋 이력). 이유: 쓰는 곳이 없고(홍보 사이트도 폐기), 덤프를 본 뒤 필요하면 추가해도 늦지 않다. 테이블은 DB에 그대로 있으므로 데이터는 잃지 않는다.
  - 2026-12-16: project 목록 조회(`getAllProjects`)를 옮겼다(#131). 옛 동작 그대로 공개, 기본 20개, 최신순 고정, 설명 100자 요약, 쪽 정보 없는 배열이다. project 쓰기 3개(썸네일 업로드가 필요하다)와 프론트 화면은 아직 없다.
  - 2026-12-16: 합격 결과 공개 조회(`lookup`)를 옮겼다(#133). 옛 동작 그대로 공개, 이름(Java trim 뒤 소문자)·전화번호로 찾고, 검사 위반은 400 C001, 없으면 404 AD002다. 요청 횟수 제한은 없다(옛 동작). 관리자 API 4개는 아직 없다.

## 2. 레포 형식

**[확정] 안 2 (2026-11-04 사용자 선택). 폴더는 `apps/web`(프론트, 나중에 이동)과 `apps/server`(백엔드).** 사용자가 모노레포 경험을 원한다. CI/CD를 빼고 봐도 판단 기준이 남는다.

- CI/CD와 별개로 남는 것: 프론트 `main`에 push하면 `sync-to-fork.yml`이 개인 포크로 **force push**하고 Vercel이 이어서 빌드한다. 이것은 배포 자동화가 아니라 **지금 운영 중인 프론트의 연결 구성**이다. 프론트를 옮기는 안은 CI/CD를 생각하지 않아도 이 구성을 건드린다.
- 모노레포의 대표 이점인 코드 공유는 이 프로젝트에서 약하다. 두 쪽이 공유하는 것은 OpenAPI 계약뿐이고 `gen:api`로 이미 분리돼 있다. 이점은 한 곳에서 관리하는 경험 쪽이다.

후보 세 가지:

- **안 1. 별도 레포로 시작하고 나중에 합친다.** 운영 중인 프론트를 건드리지 않는다. 합칠 때는 `git subtree` 등으로 양쪽 히스토리를 보존할 수 있어서 지금 선택이 나중을 막지 않는다.
- **안 2. 새 모노레포를 만들고 백엔드를 `apps/server`에 넣는다. 프론트는 나중에 `apps/web`으로 옮긴다. (Claude 추천, 사용자 선택)** 워크스페이스 구성, 공통 tsconfig·eslint 같은 모노레포 경험을 지금 시작하면서 운영 프론트는 건드리지 않는다. 프론트가 들어오기 전까지는 앱이 하나뿐인 모노레포다.
- **안 3. 지금 프론트 레포를 `apps/web` + `apps/server`로 재구성한다.** 가장 완전한 경험이지만 운영 사이트의 배포 경로를 바꾼다: Vercel Root Directory, `sync-to-fork.yml`의 force push(백엔드 코드도 개인 포크로 나간다), 파일 이동에 따른 `git blame`과 이슈·PR 흐름, CLAUDE.md 경로. blog.gamza.xyz를 막 연결한 시점이라 위험이 가장 크다.

- 도구는 패키지 매니저의 워크스페이스만 쓴다(처음 yarn, 2026-12-11부터 pnpm). 모노레포 작업 도구(Turborepo·Nx: 앱 사이 빌드 순서와 작업 결과 캐시를 관리)는 **앱끼리 코드를 빌드해 쓰는 공유 패키지(예: `packages/types`)가 생기면** 검토한다 [2026-12-12 갱신]. 두 앱이 같이 쓰는 의존성(`typescript`, `prettier`, `@types/node`)의 버전은 pnpm catalog(`pnpm-workspace.yaml`)에 둔다. 이때 프론트 TypeScript를 5에서 6으로 올렸다 [2026-12-16, 사용자 결정, 이슈 #134]. 앱이 둘이어도 지금은 server와 web이 서로의 코드를 import하지 않고 OpenAPI 계약(`gen:api`)으로만 이어져 빌드 순서 문제가 없고, CI는 이미 두 앱을 동시에 돌리며 Vercel은 영향 없는 커밋을 건너뛴다. 서버만 바뀐 PR에서 web 검사를 건너뛰는 정도는 GitHub Actions의 `paths` 조건으로 충분하다.
- **패키지 매니저: pnpm** [확정, 2026-12-11 사용자 선택, 이슈 #114, PR #115]. 비교와 이유는 이 절 끝의 "패키지 매니저 비교"에 적는다.

**프론트 이동** [진행, 2026-12-11 사용자 선택]: 1차가 끝나 프론트를 `apps/web`로 옮긴다. 결정은 셋으로 나눠 하나씩 정한다.

1. **가져오는 방법: 안 A(기록째)** [확정]. 후보는 A 기록째(경로만 `apps/web/`로 다시 써서 합침), B 파일만 복사(커밋 1개), C `git subtree --squash`(커밋 1개 + 옛 저장소와 연결)였다. 옛 기록을 근거 자료로 쓰려는 목적(옛 문서도 지우지 않고 둔다)에 A가 맞다. 커밋 744개를 복사본에서 `git filter-branch`로 다시 썼고 원본은 건드리지 않았다. 커밋 ID가 바뀌므로 옛 메시지의 `#번호`는 옛 저장소 기준이다. 잠금 파일은 루트 하나로 합치고, 훅(lint-staged)과 CI는 루트로 옮겼다. 옛 pre-push 시험 훅은 CI가 같은 시험을 돌리므로 뺐다.
2. **배포 옮기기(Vercel): 안 A(기존 프로젝트를 이 저장소에 다시 연결)** [확정]. 후보는 A 다시 연결(도메인·환경변수·배포 기록 유지), B 새 프로젝트로 리허설 후 도메인 이전, C 포크 경로 유지(`git subtree split`으로 `apps/web`만 포크에 push)였다. A는 첫 배포를 Preview로 확인할 수 있어 B의 이점이 작고, C는 토큰과 force push를 남긴다. 설정: Root Directory `apps/web`, 루트 밖 파일 포함(루트 `yarn.lock`), Skip deployment(서버만 바뀐 커밋은 건너뜀), Node 24.x(루트 `engines`). 되돌리기는 포크로 다시 연결하면 된다. 이제 프론트도 이 저장소에서 고친다.
3. **팀 저장소(`potato-club/GamzaTechBlog-front`) 처리: 안 A(안내 후 보관)** [확정]. 후보는 A 안내·보관(Archive), B 안내만 남기고 열어 두기, C 그대로 두고 동기화만 끄기였다. 옛 기록을 읽기 전용으로 남기면서 두 곳에서 코드가 갈라지는 것을 막는다. 팀 저장소 PR #177로 README 맨 위에 이전 안내를 넣고 `sync-to-fork.yml`을 지운 뒤, 사용자가 팀 저장소와 개인 포크를 Archive하고 포크 동기화 토큰을 폐기했다. 열린 이슈 중 가져올 것(14개)은 이 저장소의 #108~#111로 옮기고 옛 이슈에는 링크를 남겨 닫았다. 이 저장소의 규칙 문서는 공통(루트 `AGENTS.md`)과 앱별(`apps/server/AGENTS.md`, `apps/web/AGENTS.md`)로 나눴고, 옛 프론트 규칙 파일은 `apps/web/docs/archive/`에 그대로 남겼다.
- **새 레포**로 만든다. 옛 `GamzaTechBlog-back`은 재사용하지 않는다. 이유: public이고 Jasypt 암호문이 커밋돼 있고 Java다.
- **위치는 개인 계정을 추천**한다(안 1·2 기준. 안 3은 프론트가 있는 org 레포). org에서 사용자는 `member`이고 org 설정상 멤버도 레포를 만들 수 있다(확인함). 레포를 만든 사람은 그 레포의 admin이 되므로 시크릿 설정 자체는 가능하다. 그래도 org 레포의 최종 통제권은 org 소유자에게 있고, 팀원이 떠나 인프라가 내려간 전례가 있으며, 포트폴리오로 보여 주기에는 개인 계정이 낫다. 이름은 `gamza-tech-blog`로 정했다(개인 계정에 글 저장용 `GamzaTechBlog` 레포가 이미 있어서 겹치지 않게 했다). 비공개로 시작한다.

### 패키지 매니저 비교 (2026-12-11)

결정할 때 후보는 yarn v1 유지, pnpm, bun이었다. 기록하면서 npm과 yarn Berry(v4)를 더해 공식 문서로 다시 확인했고, 최종 후보 pnpm과 bun은 이 저장소에서 직접 쟀다(로컬·GitHub Actions·Vercel). bun은 런타임까지 바꾸는 것이 아니라 패키지 매니저로만 평가했다(실행은 Node 24 그대로).

**판단 틀: 조건 1개 + 기준 3개**

- 조건(통과 못 하면 탈락): 앞으로도 관리되는 도구인가. yarn v1(개발 종료)이 여기서 빠진다.
- 기준 A. 모노레포 의존성 관리: 한 앱이 적지 않은 패키지를 다른 앱 덕분에 쓰는 일(유령 의존성)을 막고, 두 앱의 공통 도구 버전을 한 곳(catalog)에서 관리하는가.
- 기준 B. 속도: 로컬·CI·Docker·Vercel에서의 설치와, 실제로 기다리는 시간.
- 기준 C. 호환성: 지금 도구(NestJS, Prisma, Next.js, jest, Vercel, Docker, GitHub Actions)와 이 저장소에서 그대로 돌고, 배포 환경에서도 같은 버전으로 재현되는가. 우리가 쓰는 방식으로 얼마나 오래 검증되었는지도 본다.

등급: 상 = 기본 동작으로 충족, 중 = 설정을 바꾸면 충족하거나 일부만, 하 = 못 함. 근거는 [실측](이 저장소), [문서](공식 문서), [추정](알려진 경향, 재지 않음).

**도구별 등급**

- **npm** — A 하 [문서]: 기본(`hoisted`)은 평평하고 `install-strategy=linked`로 바꿔야 엄격해지며, catalog가 없다. B 하 [추정]. C 상 [문서]: Node에 포함.
- **yarn v1** — 조건에서 탈락(개발 종료). A 하 [실측]: pnpm으로 바꾸자 유령 의존성 6개가 드러났다. B 하 [실측]. C 상 [실측]: 전환 전까지 모두 이걸로 돌았다.
- **yarn Berry (v4)** — A 상/중/하 [문서]: 기본 Plug'n'Play(PnP)는 엄격, `nodeLinker: pnpm`은 일부만(공식 문서 표현), `node-modules`는 평평. catalog는 4.10부터. B 상 [추정]. C 중 [문서]: PnP는 `node_modules`가 없어 에디터 SDK와 도구 호환을 따로 챙겨야 한다. 재지 않았다.
- **pnpm (선택)** — A 상 [실측]: 기본이 엄격(`isolated`)하고 catalog를 지원한다. B 상 [실측]: 아래 수치. C 상 [실측]: 이 저장소의 모든 검사·Docker·CI·Vercel을 통과했고, 루트 `packageManager`(12.29.0)가 Vercel에서도 그대로 쓰였다. 엄격한 설치 방식이 기본이다.
- **bun (패키지 매니저만)** — A 상 [문서]: 1.3.2부터 새 워크스페이스의 기본이 `isolated`(yarn·npm에서 옮기면 `linker = "isolated"`를 직접 지정)이고 catalog를 지원한다. B 상 [실측]: 설치 자체는 가장 빨랐다. C 중~상 [실측]: 이 저장소의 모든 검사·Docker·CI·Vercel을 통과했다. 다만 Vercel은 `packageManager`의 1.4.3이 아니라 스스로 고른 1.4.4로 설치했고, 배포용 설치(`--production`)에 Prisma CLI 같은 개발용 패키지가 따라 들어와 `--omit=peer`를 붙여야 했다. 엄격한 설치 방식이 기본이 된 지(1.3.2) 오래되지 않았다.

**실측 수치** (그림과 측정 화면: `docs/images/pnpm-migration/`)

- 로컬(같은 Mac, Apple M2, 세 도구를 번갈아 잼. 설치 5바퀴·Docker 3바퀴 중앙값)
  - 설치, 빈 캐시: yarn 78.2초 · pnpm 24.4초 · bun 11.7초
  - 설치, 캐시 있음: 27.9초 · 5.4초 · 3.5초
  - 설치, 이미 설치됨: 0.6초 · 0.2초 · 0.9초
  - 서버 이미지 빌드(캐시 없이) runtime: 67.7초 · 57.6초 · 32.7초 / migrate: 75.0초 · 64.8초 · 48.9초. bun은 실행 파일을 설치 단계에만 빌려 쓰고 pnpm은 빌드마다 corepack이 pnpm을 내려받아, 이 차이가 bun 쪽에 섞여 있다.
  - 크기: node_modules 1,397MB · 1,274MB · 1,273MB, 캐시 4,088MB · 2,777MB · 1,250MB, runtime 이미지 595MB · 583MB · 594MB
- GitHub Actions CI(캐시 있음, 중앙값. yarn은 main 실행, pnpm은 PR #115, bun은 측정용 PR #116 재실행 3회)
  - check 작업 전체: 152초 · 103초 · 101초 / web 작업 전체: 84초 · 56초 · 48초 / 설치 단계: 29.5초 · 8.5초 · 2.0초
  - check와 web은 동시에 돌고 PR은 늦게 끝나는 check를 기다리므로, PR 대기 차이는 pnpm·bun 사이 약 2초다.
- Vercel(빌드 로그로 캐시 상태를 확인해 나눴다)
  - 캐시 없음: 설치 pnpm 14.8~18.0초(3회) · bun 10.4초(1회), 빌드 전체 39~47초 · 36초
  - 캐시 있음: 설치 pnpm 0.05초 · bun 2.3~2.7초, 빌드 전체 둘 다 약 10초
  - 측정 중 bun만 15초로 끝난 것처럼 보였는데, 로그를 보니 bun 배포만 캐시를 복원했고 pnpm 배포는 "yarn에서 바뀌어 캐시를 건너뜀"이었다. 도구 차이보다 캐시 차이가 컸다.

**결론**: bun은 설치 자체는 pnpm보다 2~4배 빨랐지만, 실제로 기다리는 시간(CI는 check와 web이 동시에 돌아 PR 대기가 약 2초 차이, Vercel은 캐시가 있으면 둘 다 10초)에서는 차이가 작았다. 이 정도 차이로는 pnpm이 엄격한 모노레포 설치 방식으로 오래 검증된 점(bun은 이 방식이 1.3.2부터 기본)을 포기할 이유가 되지 않아 pnpm을 유지한다.

**측정 방법**: 로컬은 herdr pane 세 개에서 세 도구를 번갈아(한 바퀴에 yarn → pnpm → bun) 재고, 캐시는 임시 폴더를 썼다. CI는 같은 실행을 다시 돌려(`gh run rerun`) 캐시 있는 값을 모았고, bun CI에는 pnpm의 setup-node 캐시와 같은 수준으로 `actions/cache`를 넣었다. Vercel은 `vercel inspect --logs`로 캐시 복원 여부를 확인했다. 저장소의 캡처 13장(`docs/images/pnpm-migration/`: 비교 그림, 로컬 pane 3장, CI 실행 화면 5장, Vercel 로그 4장)은 계정명·기기명·로컬 경로만 가렸고, 가리기 전 원본과 원자료(측정 값, Vercel 로그, 측정 스크립트)는 사용자의 Mac에 따로 보관한다. 처음 yarn과 pnpm만 차례로 잰 1차 측정 그림(`docs/images/pnpm-migration-compare.png`)은 기록으로 둔다(회차마다 20~35% 흔들려서 번갈아 재는 방식으로 다시 쟀다).

**전환에서 정한 것**: `pnpm import`로 yarn.lock의 버전을 그대로 옮겼다. 의존성 설치 스크립트는 `allowBuilds`로 Prisma(`prisma`, `@prisma/engines`)만 허용하고, `msw`(이미 커밋된 파일을 다시 씀), `@openapitools/openapi-generator-cli`(실행할 때 받음), `@scarf/scarf`(사용 통계 전송)는 막았다. CI는 `pnpm/action-setup`, Docker는 corepack으로 pnpm을 켜고 서버만(`--filter`) 설치한다.

## 3. 기술 스택

- **Node 24(LTS) + NestJS 12 + TypeScript strict + Express** [제안]. Nest 12 CLI의 개발 의존성이 Node `^22.22.3 || ^24.15 || >=26`을 요구한다(로컬 22.21.1로는 설치가 막히는 것을 확인했다). Nest 12 공식 템플릿의 `@types/node`도 24 기준이라 Node 24로 정했다. Fastify는 이 규모에서 얻는 게 없다.
- **테스트는 vitest, 린트는 oxlint, 모듈은 ESM** [제안]. Nest 12 공식 템플릿의 기본값이다. Jest·ESLint와 사용법이 거의 같고, 기본값을 거스르면 설정을 직접 유지해야 한다. 우리 쪽 변경은 `any` 금지(`no-explicit-any: error`)를 켠 것뿐이다. 템플릿의 `oxlint.json`은 oxlint가 자동으로 읽지 않는 이름이라 `.oxlintrc.json`으로 바꿨다(이전 이름에서는 `any`가 통과함을 확인). 2026-12-01에 두 가지를 더했다(#70). ① 같은 설정에 있던 `no-floating-promises`가 타입을 읽는 도구가 없어서 한 번도 작동하지 않은 것을 확인하고, `oxlint-tsgolint`로 타입 인식을 켜서 `error`로 올렸다(`await`를 빠뜨리면 CI가 막는다). ② 커밋하면 husky + lint-staged가 바뀐 `apps/server`의 `.ts`·`.mjs`만 prettier로 정리하고 oxlint로 검사한다(프론트와 같은 방식). prettier 모양은 그대로이고, CI의 prettier 검사와 에디터 설정은 넣지 않기로 했다.
- **패키지 매니저는 yarn** [제안]. 프론트와 같은 습관을 유지한다. → 2026-12-11 pnpm으로 바꿨다(2절 "패키지 매니저 비교").
- **검증은 class-validator DTO** [제안]. `@nestjs/swagger`가 클래스 데코레이터에서 스키마를 뽑아서, zod를 쓰면 어댑터가 하나 더 필요하다.
- **설정은 `@nestjs/config` + 시작 시 검증** [제안]. 환경변수가 하나라도 빠지면 부팅을 실패시킨다. 운영 중에 터지는 것보다 낫다.
- **로깅은 Nest 기본 Logger** [제안]. JSON 구조화 로깅은 서버를 올릴 때 다시 본다.
- 확정된 것: MySQL 8, Prisma(조건부), Redis [확정].

## 4. 프로젝트 내부 구조

```
apps/server/src/      (모노레포 루트는 yarn 워크스페이스 "apps/*")
  main.ts            부팅, Swagger, 쿠키·CORS 설정
  config/            환경변수 스키마와 검증
  common/            ResponseDto, PagedResponse, ErrorCode, 예외 필터, 가드, 데코레이터
  infra/             prisma/ redis/ storage/(이미지) gemini/ github/
  modules/
    auth/  user/  admin/  post/  tag/  comment/  like/  intro/  image/  chat/
```

- **도메인당 Nest 모듈 하나**, 옛 `domain/` 폴더를 그대로 따라간다. [제안] 이유: 옛 코드를 보면서 옮기기 쉽다.
- **층은 controller → service → repository** [제안]. Prisma는 `*.repository.ts`에서만 import한다. 그러면 "ORM은 어댑터 안에만"이라는 확정 사항이 지켜진다.
- **인터페이스는 갈아끼울 곳에만** 둔다 [제안]: `TokenStore`(Redis), `ImageStorage`, `ChatClient`(Gemini), `GithubClient`. 이유: 저장소와 외부 API는 실제로 바뀔 가능성이 있고, 나머지는 바뀔 일이 거의 없다.
- 인증은 사용자 테이블에 기대므로(6절) `auth`는 `user` 모듈의 `UserRepository`를 주입받는다. M2~M3에서는 인메모리 구현으로 바꿔 끼워(Nest provider override) 개발하고, Prisma 구현은 M4에서 넣는다. [제안]
- 도메인마다 완전한 헥사고날을 만들지 않고, CQRS도 쓰지 않는다. 이유: API 35개 규모에서는 파일만 늘고 얻는 게 없다.
- 응답 래핑은 **컨트롤러가 `ResponseDto.of(message, data)`를 직접 호출**한다 [제안]. 옛 `ResponseDto.of(HttpStatus, message, data)`와 같은 모양이다. 자동 인터셉터는 쓰지 않는다. 이유: 옛 코드가 메시지를 직접 지정했고 Swagger 스키마도 명시적으로 남는다.

## 5. API 계약 호환 (가장 큰 위험)

"OpenAPI 계약 유지"는 경로만 맞추면 끝이 아니다. 아래가 전부 **필수 조건**이다.

**확인한 사실**
- 스펙 주소는 `/v3/api-docs/all`이다(springdoc 그룹 `all`). `gen:api`는 openapi-generator 7.14.0의 `typescript-fetch`, 옵션 `typescriptThreePlus, useInterfaces, disableESLint`로 `DefaultApi` 클래스 **하나**(48개)와 모델 65개를 만든다.
- 성공 응답은 `ResponseDto {status, message, data(null이면 생략), timestamp(epoch ms)}`이고 목록은 `PagedResponse {content, page(0부터), size, totalElements, totalPages}`이다.
- 에러 응답은 `{message, status, code(문자열), errors:[{field,value,reason}]}`이다. 프론트는 `body.message`와 `body.code`를 읽는다(`src/lib/actionResult.ts`, `imageService.ts`).
- 스키마 이름은 `ResponseDtoXxx`, `PagedResponseXxx`, `ResponseDtoListXxx` 같은 형태다. 날짜는 프론트가 `new Date(json[...])`로 읽는다.

**포팅 기준** [제안]: 옛 레포의 컨트롤러·DTO·`ErrorCode`를 필드 단위로 1:1 옮긴다(무엇을 만들지의 기준). 프론트의 생성 코드(`src/generated/api/`)는 운영 스펙을 받아 만든 결과라서 **최종 심판**으로 쓴다(맞는지의 기준). 옛 레포 `master`가 운영에 배포된 코드와 다를 수 있으므로 둘이 어긋나면 프론트 생성 코드를 따른다. 이 두 출처로 충분하고 옛 서버를 다시 띄울 필요는 없다(DB, Redis, 복호화 비밀번호가 필요하다).

**지켜야 할 것** [제안]
1. **operationId = 메서드 이름.** `operationIdFactory: (_, method) => method`. `DefaultApi`가 하나뿐이라 메서드 이름은 컨트롤러 전체에서 유일해야 하고, 비교 함수가 중복을 검사한다. 예약어 `delete`는 그대로 쓴다(생성기가 `_delete`로 바꾼다).
2. **태그를 붙이지 않는다.** typescript-fetch는 태그마다 API 클래스를 나눠서 프론트 import가 전부 깨진다. `@nestjs/swagger`는 컨트롤러 이름으로 태그를 **자동으로 붙이므로**(시험에서 `FakeComment` 태그가 실제로 나왔다) `createDocument`에 `autoTagControllers: false`를 준다. [확인함] 옛 컨트롤러는 `@Operation(tags = "댓글 기능")` 같은 한글 태그를 `@Operation` 45개 중 32개에 붙였는데도 프론트에는 `DefaultApi`뿐이다. 한글만 있는 태그를 생성기가 지워서 기본 클래스로 모았을 가능성이 있지만 [미검증], 우리는 태그를 두지 않으므로 어느 쪽이든 `DefaultApi`가 되는 것이 기대값이다. 전체 생성기 diff(M8)로 확인한다.
3. **제네릭 래퍼는 클래스를 만들지 않고, 응답마다 데코레이터로 `data` 자리만 적는다.** [통상적인 방식으로 결정, 2026-11-04] 실제 응답 클래스 `ResponseDto`·`PagedResponse`는 `common/dto/`에 하나씩만 두고, 각 응답에 `@OkOf(모델)`, `@OkListOf(모델)`, `@OkPagedOf(모델)`, `@OkString()`·`@OkLong()`·`@OkBoolean()`·`@OkVoid()`(`common/swagger/api-decorators.ts`)를 붙인다. 이 데코레이터가 `allOf`로 "공통 껍데기 + data 자리"를 문서에 적고 HTTP 200도 함께 건다. TypeScript는 제네릭을 남기지 않아서(Nest 공식 문서에도 나오는 한계) `T`는 엔드포인트마다 문서에 직접 적어야 한다. [확인함]
   - 공통 껍데기 스키마(`ResponseDto`, `PagedResponse`)는 `data`/`content` 없이 나머지 필드만 갖는다. `data`까지 적으면 `allOf`에서 타입이 충돌한다(문자열 응답의 `data`가 `object`이면서 `string`이 된다). 응답 필드는 옛 springdoc 명세처럼 전부 선택(required 없음)이다.
   - **이름**: 이름 없는 스키마라서 `title`에 옛 이름(`ResponseDtoCommentResponse` 등)을 넣는다. 이 방식(커스텀 데코레이터 + `allOf` + `title`)은 Nest 공식 문서의 "Generic ApiResponse"(`docs.nestjs.com/openapi/operations`)가 `ApiPaginatedResponse` 예시로 그대로 소개한다. 문서는 `title`을 넣으면 클라이언트 생성기가 반환 타입 이름을 그 값으로 정한다고 설명하지만 예시는 Angular 생성기 기준이다. 우리가 쓰는 typescript-fetch 7.14에서도 같은지는 [미검증]이고, 쓰지 않으면 `AddComment200Response` 같은 자동 이름이 붙는다. M8의 전체 생성기 비교에서 확인한다. 프론트에 주는 영향은 15절에 따로 적었다.
   - 계약 비교는 이름이 아니라 구조로 한다: `$ref`를 따라가고 `allOf`를 합쳐 필드·필수 여부·타입을 계약의 `ResponseDtoXxx` 모델과 비교하고, `title`이 계약의 이름과 같은지도 본다.
4. **응답 모양을 같게 한다.** `data` null 생략, `timestamp` epoch ms, 페이지 번호 0부터, 에러 `code` 문자열은 옛 `ErrorCode` 표를 그대로 옮긴다.
   - **HTTP 상태는 모두 200이다.** 옛 컨트롤러는 `ResponseEntity`도 `@ResponseStatus`도 쓰지 않아서, `ResponseDto.of(HttpStatus.CREATED, …)`를 돌려줘도 HTTP는 200이었고 본문 `status`만 201이었다. Nest는 POST를 201로 내므로 `@Ok(모델)` 데코레이터가 `@HttpCode(200)`과 문서의 200 응답을 **함께** 건다. 한쪽만 걸면 문서와 실제가 어긋난다. [확인함]
   - 본문은 `common/dto/response.dto.ts`의 `ResponseDto.of(message, data, status)`가 만들고(옛 `ResponseDto.of`와 같은 모양), `status`는 컨트롤러가 넘기는 값이다. HTTP 상태와 별개다.
5. **날짜 형식을 같게 한다.** 옛 코드는 `LocalDateTime`(12개 파일)이라 오프셋 없는 ISO일 가능성이 높지만 [미검증], 덤프와 실제 응답으로 확인한다.
   - 2026-12-30: 옛 계약에 없던 필드 `PendingUserResponse.requestedAt`(가입 요청 일시)을 더했다(#142). 전용 컬럼 없이 `users.updated_at`을 쓴다: 가입 폼을 내면 PENDING이 되면서 갱신되고, 승인 전에는 프로필을 고칠 수 없다. `created_at`은 GitHub 첫 로그인 시각이라 쓰지 않는다. 한계: 이메일 없이 가입한 사람이 승인 전에 다시 로그인하면 이메일이 채워지며 시각이 밀린다. 명세의 타입은 `date-time`이 아닌 문자열이다(시간대 표시가 없어 `Date`로 바꾸면 UTC 서버와 KST 브라우저가 다르게 읽는다).
6. **검증은 두 단계로 한다.**
   - 가벼운 검사(CI에서 매번): Nest가 만든 `openapi.json`의 operationId, 메서드, 경로, 파라미터, 스키마 이름, **모델의 필드 이름과 타입**을 옛 계약과 비교한다. 옛 계약은 `extract-api.mjs`처럼 생성 코드(`DefaultApi.ts`와 모델 65개)를 `apps/server/scripts/extract-contract.mjs`로 읽어 `apps/server/contract/front-contract.json`에 저장해 둔다(operation 48개). `test/contract/diff-contract.ts`가 이것과 비교하고, 지금은 가짜 컨트롤러가 흉내 내는 작업 4개만 대상이다. 생성기가 예약어 이름에 붙이는 `_`(`delete` → `_delete`)는 비교할 때 뗀다. 비교 함수가 틀린 것을 실제로 잡는지도 시험한다. 기대하는 차이는 1절에서 뺀 13개 operation(과 그것만 쓰는 모델)뿐이고, 목록에 `deferred`로 표시해 둔다. Java가 필요 없다.
   - 전체 검사(프론트 전환 직전 1회): 같은 generator 7.14.0으로 임시 폴더에 생성해서 `src/generated/api/`와 diff한다. **로컬에 Java도 Docker도 없으므로** Docker 설치 후 generator의 Docker 이미지로 돌리는 것을 추천한다.
7. **프론트에서 `yarn gen:api`를 돌리지 않는다.** 새 백엔드의 diff가 깨끗해진 뒤, 서버 URL을 바꾸는 별도 프론트 이슈와 PR에서 한다.
8. 스펙 주소는 `SwaggerModule.setup`의 `jsonDocumentUrl: 'v3/api-docs/all'`로 같게 한다. 보안 스킴 이름은 정확히 `bearerAuth`(http bearer JWT)이고 전역으로 건다. 생성된 클라이언트가 `token("bearerAuth")`로 토큰을 찾는다(48개 모두). 명세는 OpenAPI 3.0.0으로 나온다. [확인함]
9. **`servers`는 환경변수 `OPENAPI_SERVER_URL`(선택)로 내보낸다.** 프론트의 `BASE_PATH`가 `https://gamzatech.site`인 것은 옛 명세에 `servers` 항목이 있었기 때문이다(옛 `openapi.server-url`). 새 주소가 정해지면 이 값을 넣고 프론트에서 `gen:api`를 돌리면 `BASE_PATH`가 바뀐다. 비어 있으면 항목을 내보내지 않는다.
10. **`@nestjs/swagger` CLI 플러그인을 켜지 않고, 모든 `@ApiProperty`에 `type`을 명시한다.** vitest(oxc)와 `nest build`(tsc)가 만드는 타입 메타데이터가 다를 수 있다. 시험이 검사하는 문서와 실제로 나가는 문서가 같아야 한다.
11. **프론트가 쓰는 `Pageable`은 내보낸다.** 프론트는 `Pageable`을 쿼리 파라미터 타입으로 직접 import한다(11곳). 원시 `ResponseDto`·`PagedResponse` 스키마는 이제 `allOf`의 공통 껍데기로 나가지만 옛 명세와 모양이 다르다 [허용한 차이]. 옛 `ResponseDto`는 springdoc이 제네릭의 첫 인스턴스에 기본 이름을 붙인 흔적이라 `data`가 `ProjectListResponse`였고, 옛 `PagedResponse`는 `content`가 `Array<object>`였다. 새 것에는 `data`/`content`가 없다. 프론트 코드는 이 두 모델을 직접 쓰지 않는다(2026-11-04 확인). 쿼리 파라미터 `page`·`size`·`sort`는 `@ApiPageable()`이 옛 `@ParameterObject Pageable`처럼 펼친다.

## 6. 인증

[확정] JWT(HS256), 쿠키 `authorization`과 `refreshToken`(둘 다 HttpOnly), `exp` 클레임 필수, `/api/auth/reissue`는 Set-Cookie 배열 응답, 저장소는 Redis, 쿠키 도메인은 `.gamza.xyz`(환경변수).

**② 토큰 갱신·로그아웃** [확정 2026-12-28, #139. 옛 방식의 기록은 `m2-auth-plan.md` 3절, 비교한 안과 고른 과정은 `auth-token-decisions.md`]
- **토큰에 담는 값.** 액세스: `githubId`, `role`, `sid`(로그인 번호). 리프레시: `githubId`, `sid`, `jti`(토큰 번호). `type`으로 둘을 구별한다. 토큰은 누구나 읽을 수 있으므로 이메일 같은 개인정보는 담지 않는다.
- **가드는 토큰만 본다.** 서명, 만료, `type`, `role`을 확인하고 DB와 Redis를 조회하지 않는다. 블랙리스트는 없앴다.
- **수명.** 액세스 1시간, 리프레시는 로그인한 날부터 30일이고 갱신해도 늘어나지 않는다. `PENDING`의 액세스 토큰만 1분이다. 승인이 곧 반영되게 하려는 것이고, 프론트에 분기를 두지 않아도 된다.
- **회전.** `reissue`는 두 토큰을 모두 새로 준다. Redis에는 로그인마다 지금 유효한 토큰 번호 하나만 둔다(`login:<githubId>:<sid>` → `jti`). 확인과 교체는 Lua로 한 번에 한다.
- **멱등성.** 교체 결과를 10초 동안 저장해(`rotated:<옛 jti>`) 같은 토큰이 다시 오면 같은 결과를 준다. 여러 탭이나 미리 읽기가 동시에 갱신해도 로그인이 풀리지 않는다.
- **재사용 감지.** 이미 쓴 토큰이 10초 뒤에 다시 오면 훔친 토큰으로 보고 그 로그인을 끝낸다.
- **여러 기기.** 로그인마다 `sid`가 달라 서로 영향을 주지 않는다. 로그아웃은 그 기기의 로그인만 끝낸다. 네 role 모두 로그아웃할 수 있다.
- **role이 바뀔 때.** `reissue`가 DB에서 다시 읽는다. 가입 완료 응답은 액세스 쿠키를, 탈퇴 응답은 두 쿠키를 만료시킨다. 가입 완료는 DB의 role이 `PRE_REGISTER`일 때만 쓴다(옛 토큰으로 다시 불러 승인된 사용자를 `PENDING`으로 되돌리는 일을 막는다).
- **프론트.** `proxy.ts`는 액세스 쿠키가 없고 리프레시 쿠키가 있을 때만 갱신한다. 만료 전 미리 갱신과 JWT 해석은 없앴다. 서버 액션은 백엔드의 `Set-Cookie`를 `relaySetCookies`로 브라우저에 전달한다.
- **장애 때.** Redis 명령은 1초, 프론트의 재발급과 `/api/users/me`의 백엔드 조회는 3초에서 포기한다. 바깥 제한이 더 길어야 백엔드가 먼저 실패를 알리고, 유예 10초보다 짧아야 다시 시도할 수 있다. 확인하지 못하면 화면은 비로그인으로 보여 주고 쿠키는 지우지 않아서, 복구 뒤 새로고침하면 로그인 상태로 돌아온다. 제한이 없을 때는 쿠키가 만료된 사용자의 정적 페이지가 25초 넘게 열리지 않았다(2026-12-28 QA).
- **탈퇴.** 파일과 DB보다 먼저 그 사용자의 로그인을 모든 기기에서 끝낸다(`login:<githubId>:*`). `githubId`는 재가입해도 같아서, 남겨 두면 옛 리프레시 토큰이 새 계정에 통한다. Redis가 실패하면 탈퇴도 멈춘다. DB가 실패하면 탈퇴는 안 되고 로그인만 끝난다.
- **쿠키 수명.** 액세스 쿠키는 토큰보다 10초 먼저 없앤다. 브라우저와 서버의 만료 계산이 응답 시간만큼 어긋나, 만료된 토큰을 보내고 400을 받는 일을 막는다.
- **탈퇴한 사용자의 남은 토큰.** 가드를 지나므로 좋아요·댓글·소개 쓰기는 저장 전에 사용자가 있는지 보고 404 U001로 답한다.
- **고른 이유.** 세션 방식(요청마다 Redis 조회)은 즉시 끊을 수 있지만 요청마다 저장소에 기댄다. 리프레시 토큰을 그대로 두는 옛 방식은 도난을 알 수 없다. 회전은 갱신할 때만 저장소를 쓰면서 도난을 감지한다. 근거: RFC 9700 4.14.2절(공개 클라이언트는 회전이나 발신자 제한 중 하나가 필수), RFC 10017(회전한 토큰의 만료를 처음 정한 만료보다 늘리지 않는다).
- **받아들인 단점.** 로그아웃·탈퇴 뒤에도 복사해 둔 액세스 토큰은 최대 1시간 통한다. 갱신 응답을 잃어버리면 10초 안에 다시 요청해야 복구되고, 넘으면 다시 로그인해야 한다. 30일마다 한 번은 다시 로그인한다.

**③ GitHub 로그인**
- [확정 2026-11-09] **Passport 없이 직접 구현**한다(`m3-github-login-plan.md` D4에 비교한 안이 있다). 리다이렉트, 콜백, 코드 교환, 사용자 조회까지 Node 24 내장 `fetch`로 약 80줄이다. 동작은 옛 Spring OAuth2 흐름과 같게 하고 `state` 검증을 포함한다. 구현 방식의 선택일 뿐 기능을 더하지 않는다. JWT 발급은 `@nestjs/jwt`, 가드는 직접 만든 `AuthGuard`.
- [이식] 로그인 후 프론트로 돌려보내는 주소 규칙(`location` 값)은 옛 성공 핸들러를 읽고 그대로 맞춘다. [미검증]
- [미검증] 옛 앱의 요청 스코프는 설정에 Jasypt 암호문으로만 있고 복호화 비밀번호가 없어 읽을 수 없다. ④의 결정에 맞춰 정하고, 옛 값이 필요하면 이전 팀원에게 묻는다.

**④ GitHub 토큰·자동 커밋** [제안, 범위를 덜어내는 제안]
- 옛 동작: 로그인 후 GitHub 토큰을 평문으로 저장하고, 글을 사용자의 GitHub 레포에 커밋한다. 평문 저장 금지(확정) 때문에 그대로는 옮길 수 없다.
- 1차에서는 토큰을 저장하지 않고 자동 커밋을 보류한다. 이식하려면 토큰을 암호화해서 저장해야 하고 스코프도 필요해진다. 글 저장 경로에 GitHub 호출이 동기로 끼어 있는지는 옛 `PostService`를 읽고 확인한다 [미검증]. 있으면 저장 경로에서 분리한다.
- 이식을 원하면 이 항목을 바꾼다.

**인가** [이식]
- **권한(role)은 액세스 토큰에서 읽는다**(2026-12-28, #139). 옛 서버와 1차는 요청마다 DB에서 읽었다. 로그인과 재발급이 DB의 role을 토큰에 담는다.
- 옛 접근 규칙표(공개 13 / 로그인 27 / ADMIN 6 / 특수 2)를 `@Public()`과 `@Roles()` 데코레이터로 옮긴다. 로그아웃만 네 role 모두로 넓혔다(#139). 전역 가드는 기본 거부(공개 표시가 없으면 로그인 필요)로 두어 옛 `anyRequest().authenticated()`와 같게 한다.
- **작성자 검사(수정·삭제)는 서비스에 둔다.** 확인한 사실: 옛 `PostValidator.validateOwnership`, `IntroValidator.validateOwner`, `CommentValidator.validateCommentOwnership`은 모두 작성자 id만 비교하고 관리자 예외가 없다. 프론트 #173의 "작성자 전용" 변경과 같은 방향이다.

## 7. 데이터 계층

- Prisma는 [확정](조건부). **스키마를 손으로 쓰지 않고 `prisma db pull`로 만든 뒤 이름을 정리**한다 [제안]. 옛 DB는 `ddl-auto: update`로 자라서 마이그레이션 이력이 없으므로, 공식 베이스라이닝 절차로 "현재 상태 = 첫 마이그레이션"을 만든 뒤 이후 변경을 마이그레이션으로 관리한다.
- **복잡한 쿼리는 `$queryRaw`를 repository 안에서만 허용**한다 [제안]. 옛 `PostQueryAdapter`(leftJoin 16개, groupBy 2개)와 고아 태그 정리(`NOT EXISTS`)가 대상이다. 억지로 ORM 문법에 맞추면 읽기 어렵다. 파라미터 바인딩(태그드 템플릿)만 쓴다.
- 글 저장과 태그 연결은 `$transaction`으로 묶는다.
- **[확인함, 2026-11-09]** Prisma는 7.10.1로 고정한다(npm `latest`가 8.0.0 릴리스 후보라서). 덤프의 날짜는 KST 벽시계 값으로 보인다 [추정]. TINYINT(1) 컬럼은 덤프에 없다. 상세는 `docs/m4-prisma-plan.md`.
- **[미검증]**: Prisma가 DATETIME을 읽고 쓰는 시간대(9시간 어긋남 가능성), ENUM·MEDIUMTEXT 매핑, `db pull` 결과 품질.

## 8. 횡단 관심사

- **챗봇** [이식]: 옛 코드는 메시지 2000자 초과를 거부하고, Gemini 응답을 Redis에 TTL을 두고 캐시한다. 키와 TTL은 옛 `GamzaChatService`에서 그대로 옮긴다. 단 옛 `master` 설정의 TTL이 0이라 캐시는 꺼져 있었다(`m7-chatbot-plan.md` 2절). 새 서버도 기본값 0이다.
- **챗봇 요청 횟수 제한은 이식하지 않는다.** 옛 설정에 20회/60초 값이 있지만 설정 파일과 프로퍼티 클래스에만 있고 읽는 코드가 없다 [확인함: 코드 검색, `m7-chatbot-plan.md` 2절]. 적용되지 않던 설정이다. 횟수 제한은 새 기능이라 이식이 끝난 뒤 따로 논의한다.
- **CORS·쿠키** [이식]: 허용 출처를 환경변수로 받고(`blog.gamza.xyz`와 로컬) `credentials: true`. 쿠키는 `Cookie` 헤더를 직접 읽고(`m2-auth-plan.md` D6) `Secure`, 두 쿠키 모두 `SameSite=Lax`(리프레시 쿠키는 2027-01-02에 `None`에서 바꿈, #139. 이유는 `auth-token-decisions.md` 3.14절), 도메인은 환경변수.
- **프록시 신뢰 설정은 넣지 않는다** [제안]: 옛 앱도 포워딩 헤더 설정이 없었고 쿠키의 Secure를 고정으로 썼다. `res.cookie`로 직접 설정하면 요청이 HTTP로 들어와도 Secure 속성이 붙는다. 세션 라이브러리를 쓰게 되면 다시 본다.
- **이미지 업로드** [이식]: 옛 검증을 그대로 옮긴다. 확인한 값은 프로필 이미지 기준으로 확장자 jpg·jpeg·png·gif, 최대 3MB(멀티파트 설정도 3MB)다. 글 이미지의 검증은 옛 `PostImageServiceUtil` 등을 읽고 맞춘다 [미검증].
- **이미지 저장소** [제안]: `ImageStorage` 인터페이스 뒤에 두고, 구현은 S3 호환 클라이언트(`@aws-sdk/client-s3`, endpoint는 환경변수)로 한다. 옛 이미지 URL이 이미 S3를 가리키고, 저장소 종류는 인프라 단계에서 정해도 코드가 같다.
- **에러 처리** [이식]: 옛 `GlobalExceptionHandler`와 같은 매핑이다(`common/error/global-exception.filter.ts`). 응답은 `{message, status, errors, code}`이고, `ErrorCode` 46개는 옛 enum에서 생성해 그대로 옮겼다(값이 이상해도 바꾸지 않는다. 예: `ENTITY_NOT_FOUND`가 400).
  - `BusinessException` → `ErrorCode`의 status와 message. 옛 하위 예외 약 20개는 전부 `ErrorCode` 하나만 넘겼으므로 하위 클래스 없이 `new BusinessException(ErrorCode.X)`로 던진다. 응답에는 예외 메시지가 아니라 `ErrorCode`의 message가 나간다(옛 동작).
  - 본문 검증 실패 → 400 `C001`과 필드별 오류(`ValidationFailedException`), 경로·쿼리 타입 불일치 → 400 `C005`(`ArgumentTypeMismatchException`). 던지는 쪽(검증 파이프)은 첫 검증이 필요한 컨트롤러를 옮길 때 연결한다. null 값은 빈 문자열로 나간다.
  - 그 밖의 모든 예외 → 500 `C004`. 원인은 응답에 싣지 않고 로그에만 남긴다. Nest 내부의 `HttpException`(없는 경로, 잘못된 JSON 등)도 여기로 간다(옛 catch-all이 그랬다). 그래서 가드·파이프도 `HttpException` 대신 `BusinessException`을 던진다.
  - **알려진 차이**: 옛 서버는 잘못된 HTTP 메서드에 405 `C002`를 줬지만 Express는 이를 없는 경로와 구별하지 못해 500 `C004`가 나간다. 옛 처리기의 `AccessDeniedException` 분기는 Spring Security가 아니라 `java.nio.file`의 것을 잘못 import해서 실제로는 동작하지 않았으므로 옮기지 않았다.
  - **알려진 차이**: 토큰 없이 없는 경로나 잘못된 메서드를 부르면 옛 필터가 라우팅보다 먼저 돌아 403 `J004`를 줬다. Nest 가드는 맞는 라우트에서만 돌아서 500 `C004`가 나간다. 위의 "없는 경로 → 500"은 토큰이 있는 요청에 해당한다(`m2-auth-plan.md` 5절).
  - **인증 실패 응답**은 이 처리기가 아니라 옛 `JwtAuthenticationEntryPoint`가 `ResponseDto` 모양(`data`에 코드 문자열)으로 만들었다. 옛 `SecurityConfig`에는 접근 거부 처리기가 없어서, role이 안 맞는 로그인 사용자의 응답은 확인하지 못했다. 자세한 내용은 `docs/m2-auth-plan.md` 3.2와 5절.
- **예약 작업** [이식]: 임시 이미지 정리(`TempImageCleanupScheduler`)는 `@nestjs/schedule`로 옮긴다. 주기와 규칙은 옛 코드를 읽고 맞춘다.

## 9. 테스트와 CI

- **접근 규칙 표 테스트**: 옛 `SecurityConfig`와 `JwtSkipPathMatcher`를 계약 48개에 적용한 분류(데이터 파일은 M2-2에서 만든다)를 입력으로, 각 경로가 공개/로그인/ADMIN/특수 규칙대로 동작하는지 표 기반으로 검사한다. 값싸고 실수를 가장 잘 잡는다.
- **단위 테스트**: 토큰 서비스(Redis는 가짜로 대체), 인증 가드, 에러 변환. 단, `RedisTokenStore` 자체는 가짜로 시험할 수 없어서 진짜 Redis로 시험한다(로컬은 Redis가 없으면 건너뛰고, CI는 서비스 컨테이너로 항상 실행. 2026-11-06 결정, `m2-auth-plan.md` D4).
- **계약 검사**: 5절의 가벼운 diff를 CI에서 돌린다.
- **e2e**: supertest와 실제 MySQL·Redis. GitHub Actions의 서비스 컨테이너를 쓰면 로컬 Docker 없이도 CI에서 돌릴 수 있다.
- **CI는 lint → test → build까지만** 만든다. 배포는 인프라 단계에서 한다. 커버리지 수치 목표와 전체 스냅샷 테스트는 하지 않는다.

## 10. 개발 환경과 보안 규칙

- `.env.example`은 변수 **이름만** 두고, 실제 값은 레포에 두지 않는다. 옛 레포의 암호문 커밋 방식은 따르지 않는다.
- `.gitignore`에 `*.sql`, `*.dump`, `*.sql.gz`, 덤프 보관 폴더를 넣는다(덤프에 개인정보가 있다).
- 로컬 MySQL·Redis는 `apps/server/docker-compose.dev.yml`로 띄우고 Nest는 호스트에서 `yarn start:dev`로 실행한다. 이미지는 번호를 고정한다 [확정 2026-11-06]: `mysql:26.10.0`(운영 DB인 HeatWave 26.10.0과 같은 버전이다. CI도 같다: `infra-plan.md` I9. 2026-11-10에 8.0.41에서 8.4.13으로, 2026-12-11에 9.7.4를 거쳐 26.10.0으로 올렸다), `redis:8.10.3`(사용자가 고른 최신 안정 버전이고 옛 Redis 서버 버전은 확인되지 않았다). 포트는 `127.0.0.1`에만 열고, 데이터는 이름 붙인 볼륨에 남기고, 비밀번호는 `apps/server/.env`에서 받는다. 루트의 `yarn dev:local`은 Compose의 `up --wait`와 두 서비스의 healthcheck(MySQL은 앱 계정으로 `SELECT 1`, Redis는 인증한 `PING`)가 통과한 뒤에 `yarn dev`를 실행한다 [확정 2026-11-06]. 배포용 구성은 `apps/server/docker-compose.prod.yml`이다(`infra-plan.md`).
- 이 컴퓨터에는 Docker가 없었는데 2026-11-06에 Docker Desktop을 설치했다(Docker 29.9.2, Compose v5.6.1, Mac arm64). Java는 이번에 다시 확인하지 않았다(앞서는 없었다).

## 11. 구현 순서

**A. 지금 시작 가능 (덤프 불필요. 단 M2~M3의 사용자 저장은 M4 이후에 연결)**
- **M0** 레포 생성(승인 후), 스켈레톤, lint/test/build CI, 환경변수 검증
- **M1** 가장 큰 위험(계약)을 맨 앞에 둔다. **M1-1** 응답 래퍼, Swagger 설정, 가짜 컨트롤러로 계약 diff 시험(통과). **M1-2** `ErrorCode`와 전역 예외 필터(통과)
- **M2** 인증: JWT, `TokenStore`(Redis), 쿠키, reissue·logout, 가드, 접근 규칙 표 테스트. 가드가 role을 `UserRepository`로 읽으므로 **인메모리 구현으로 개발**한다. 상세 계획은 `docs/m2-auth-plan.md`.
- **M3** GitHub 로그인 (새 OAuth 앱 필요). 콜백이 사용자를 찾거나 PRE_REGISTER로 만드는 부분은 `UserRepository`까지만 만들고, 실제 저장은 M4 뒤에 연결한다.

**B. 덤프를 받은 뒤**
- **M4** Prisma: 덤프 복원, `db pull`, 베이스라인, v7 검증, 시간대·ENUM 점검, 그리고 `UserRepository`의 Prisma 구현을 넣어 M2~M3와 연결 (복원은 끝났고 나머지는 M4-1~M4-3으로 나눈다. 상세는 `docs/m4-prisma-plan.md`)
- **M5** 읽기 API 17개(공개 9, 로그인 7, 관리자 1): 목록, 피드, 상세, 인기, 검색, 태그, 내 정보·활동·좋아요·댓글, 공개 프로필, 소개. 상세는 `docs/m5-read-api-plan.md` (M5-1 글 목록 4개, M5-2 글 상세·인기·홈 피드·태그 4개, M5-3 사용자·소개 6개, M5-4 내 댓글·좋아요 3개, M5-5 읽기 캐시 12개, M5-6 서버 실행 확인은 구현함. M5 끝)
- **M6** 쓰기 API 16개: 글 CRUD, 댓글, 좋아요, 소개, 프로필, 이미지 업로드, 관리자 승인, 회원 탈퇴, 그리고 쓰기 때 읽기 캐시 지우기. 상세는 `docs/m6-write-api-plan.md` (M6-1 캐시 지우기와 좋아요, M6-2 댓글·소개, M6-3 사용자, M6-4 이미지, M6-4b S3 어댑터, M6-5a GitHub 토큰 보관, M6-5b GitHub 호출, M6-5c-1 글 쓰기 기반, M6-5c-2 글 작성, M6-5c-3 글 수정·삭제, M6-6 회원 탈퇴, M6-6b 로그인 아바타 복사, M6-7 앱 전체 확인과 정리는 구현함. **M6 완료**)
- **M7** 챗봇(Gemini)과 응답 캐시. 상세는 `docs/m7-chatbot-plan.md` (구현함. 진짜 Gemini는 새 키로 한 번 불러서 확인함. **M7 완료**)
- **M8** 계약 전체 diff 통과 → 프론트 전환(별도 프론트 이슈·PR). 프론트에서 기억할 것은 15절. **M8 완료**(2026-12-11, 프론트 PR potato-club/GamzaTechBlog-front#175)

**C. 인프라 단계**: ~~Dockerfile, 배포용 Compose, Nginx~~(구현함), HTTPS, 백업, CI/CD, 이미지 저장소 결정, 서버 확보. 결정과 남은 일은 `docs/infra-plan.md`

읽기를 쓰기보다 먼저 두는 이유: 읽기 API는 덤프의 실제 데이터와 프론트 화면으로 바로 검증할 수 있고, 데이터를 망칠 위험이 없다.

## 12. 하지 않는 것

옛 서비스에 없던 기능이나 동작 변경은 1차에서 넣지 않는다.

**제안했다가 뺀 것**(여러 기기 동시 로그인은 #139에서 넣었다): 리프레시 토큰 형식 변경(무작위 문자열), 로그인·챗봇 요청 횟수 제한, 보안 헤더(helmet), 이미지 파일 시그니처 검사, 헬스체크 엔드포인트, GitHub 스코프 축소

**처음부터 안 하기로 한 것**: CQRS, 도메인별 풀 헥사고날, GraphQL, 마이크로서비스, Passport, 일괄 로그아웃 기능, 로그·모니터링 스택, 옛 admission·project 쓰기 이식(덤프 후 재결정, project 목록 조회와 합격 결과 공개 조회는 2026-12-16에 옮겼다)

## 13. 사용자가 해야 할 일

1. ~~레포 위치와 이름 승인~~ 완료: `tnemnorivnelee/gamza-tech-blog` (공개로 확인함 2026-11-10, Secret scanning·push protection을 켬. 로컬 `~/projects/gamza-tech-blog`)
2. **Node 24.22.2 설치**: `fnm install 24.22.2` (레포 루트의 `.nvmrc`가 이 버전을 가리킨다. 지금 Node 22.21.1로는 의존성 설치가 막힌다)
3. ~~Docker Desktop 설치~~ 완료(2026-11-06): M2의 로컬 Redis와 M4의 로컬 MySQL에 필요하고, M8의 계약 전체 검사에도 쓴다
4. 새 GitHub OAuth 앱 생성 (M3 전)
5. ~~Gemini API 키 발급 (M7 전)~~ 완료
6. ~~DB 덤프 수령~~ 완료(2026-11-09): 로컬 MySQL에 복원함(`github_tokens` 제외, `docs/m4-prisma-plan.md`)
7. SSH 개인키를 `~/.ssh`로 옮기고 `chmod 600` (기존 할 일)
8. ~~AWS 크레딧 만료일(2027-02-11) 전에 처리 방법 정하기~~ 2026-12-11에 OCI로 옮기기로 하고 AWS 자원을 지우기 시작했다(`infra-plan.md` I8). 계정 유형은 **무료 플랜**으로 확인함(2026-12-10, RDS 백업 보존일 7일이 거부되어 알게 됨). 자세한 것은 `infra-plan.md` 5절 8번

## 14. 검증 대기 항목 모음

| 항목 | 언제 |
|---|---|
| 한글 태그가 생성기에서 `DefaultApi`로 모이는지(옛 명세가 한 클래스였던 이유의 가설) | M8 |
| 옛 레포 `master`와 운영 스펙(프론트 생성 코드)이 어긋나는 곳 | M5~M6 (컨트롤러를 옮기며 비교 대상이 늘 때) |
| enum 필드의 비교(6개 모델이 쓴다. 비교 함수는 아직 enum을 보지 않는다) | M5 |
| ~~`@NotBlank`·`@Size` 같은 요청 검증이 `@Valid` 없이도 실제로 실행됐는지(`addComment`에는 `@Valid`가 없다)~~ 돌지 않았다. `publishPost`·`revisePost`·`addComment`에는 `@Valid`가 없어서 검사가 없었다(코드로 확인함, 2026-11-24, `m6-write-api-plan.md` 3.3). 옛 동작대로 옮기고 해당 작업에서 개선 후보로 적는다 | M6-2·M6-5 |
| openapi-generator가 이름 없는 응답 스키마의 `title`을 모델 이름으로 쓰는지(안 쓰면 프론트 타입 이름이 바뀐다, 15절) | M8 |
| 같은 `title`의 이름 없는 스키마가 여러 작업에서 쓰일 때 하나의 모델로 합쳐지는지(`PagedResponsePostListResponse`는 여러 API가 공유한다) | M8 |
| 생성기가 `allOf` 응답을 TypeScript로 어떻게 만드는지(`extends`, 교차 타입 등)와 프론트가 그대로 컴파일되는지 | M8 |
| ADMIN 부여 경로(코드에는 없다. 덤프에 ADMIN 3명이 있어서 DB에 직접 넣은 것으로 추정한다) | 덤프에서 확인함(2026-11-09). 방법은 추정으로 둔다 |
| role이 안 맞는 로그인 사용자의 응답 본문(진입점 본문은 확인함. 거부 처리기는 설정에 없어서 403 `J005` `ResponseDto` 모양으로 추정해 구현한다) | 덤프·운영 로그가 있으면 |
| 옛 서버가 없는 경로·잘못된 JSON에 실제로 500을 줬는지(코드만 읽고 내린 판단이라 운영 중 응답은 못 봤다) | 덤프·운영 로그가 있으면 |
| 옛 GitHub 로그인 스코프(암호문)와 성공 후 리다이렉트 규칙 | M3 |
| Prisma 7.10.1 고정은 확인함(2026-11-09). MySQL `db pull` 결과 품질 | M4-1 |
| 날짜: 시간대는 M4-2에서 확정(서울 벽시계 값을 `Date`의 UTC 필드로 읽고 쓴다). 옛 응답의 마이크로초는 못 봤지만 프론트가 `Date`로 파싱해서 영향이 없다고 본다 [추정] | M5 |
| ~~글 저장 경로의 GitHub 커밋 호출 여부~~ 호출한다. 글을 저장하면 사용자의 GitHub 저장소에 파일을 만들거나 고치거나 지우고, 실패해도 응답은 성공이다(코드로 확인함, 2026-11-24, `m6-write-api-plan.md` 3.2). 토큰 보관 방식은 M6-5 전에 정한다 | M6-5 |
| ~~글 이미지 업로드의 검증 기준~~ 없다. 형식·크기 검사가 앱 코드에 없고 전체 업로드 한도 3MB만 있었다(코드로 확인함, 2026-11-24, `m6-write-api-plan.md` 3.4) | M6-4 |
| ~~챗봇 응답 캐시 키·TTL, 횟수 설정이 실제로 적용됐는지~~ 캐시 만료는 옛 `master` 설정이 0이라 꺼져 있었고, 횟수 설정은 읽는 코드가 없어 적용되지 않았다(코드로 확인함, 2026-12-03, `m7-chatbot-plan.md` 2절) | M7 |
| ~~S3 이미지 공개 읽기 여부~~ 샘플 3개가 HTTP 200이라 공개 읽기로 확인함(2026-11-10). 새 저장소도 공개 읽기로 설정해야 한다 | 인프라 단계 |

## 15. 프론트 전환 때 기억할 것 (M8 메모)

**결과 (2026-12-11, 프론트 이슈 #174·PR #175)**: 운영 명세로 generator 7.14.0(공식 Docker 이미지, `gen:api`와 같은 옵션)을 돌린 결과, 아래 1번의 타입 이름이 모두 그대로였다(`title`이 모델 이름으로 쓰였다). 작업 48개 중 1차 범위 밖 12개(1절)와 그 모델 15개가 빠졌고 프론트는 그중 아무것도 쓰지 않았다. 프론트 코드는 생성 코드 말고 바꾼 곳이 없다. 새 생성 코드로 `tsc`, jest 129개, eslint, `next build`가 통과했다. 함께 `next.config.ts`의 이미지 허용 주소를 OCI 버킷 경로로 바꿨다(다른 버킷은 400). 프론트는 브라우저에서 백엔드를 직접 부르지 않고 Next 서버를 거쳐서(BFF) CORS 설정 없이 동작한다. 로컬에 Java가 없어 `yarn gen:api` 대신 Docker로 생성했고, 프론트 커밋 훅의 eslint가 eslint 설정이 무시하는 생성 폴더에 경고를 내며 막아서 그 커밋만 훅을 건너뛰었다. 배포는 Vercel 환경 변수(`NEXT_PUBLIC_API_BASE_URL`, `NEXT_PUBLIC_OAUTH_LOGIN_URL`, 종류는 Config)를 바꾼 뒤 머지했다. 아래는 전환 전의 메모다.

응답 래퍼를 이름 있는 클래스 대신 `allOf` 데코레이터로 문서화하기로 했다(5절 3번). 프론트에서 `yarn gen:api`를 다시 돌릴 때 아래를 확인한다. 프론트 전환은 별도 프론트 이슈·PR로 하고, 이 레포에서는 프론트 코드를 건드리지 않는다.

**1. 이름이 바뀔 수 있는 타입.** 프론트 코드가 생성된 타입을 이름으로 직접 쓰는 곳이다(2026-11-04, 프론트 `main` 기준).

| 타입 | 쓰는 파일 (`src/` 아래) |
|---|---|
| `PagedResponsePostListResponse` | `app/page.tsx`, `features/posts/services/postService.server.ts`, `features/user/components/mypage/MyPageTabContent.server.tsx` |
| `PagedResponseIntroResponse` | `app/page.tsx`, `features/intro/services/introService.server.ts` |
| `PagedResponseLikeResponse` | `features/posts/services/postService.server.ts`, `features/user/components/mypage/MyPageTabContent.server.tsx` |
| `PagedResponseCommentListResponse` | `features/comments/services/commentService.server.ts`, `features/user/components/mypage/MyPageTabContent.server.tsx` |
| `ResponseDtoString` | `features/posts/services/imageService.ts` |

`ResponseDtoString`은 생성된 함수가 아니라 손으로 쓴 `fetch` 코드(`imageService.ts`)의 응답 타입이라서, 이름이 사라지면 컴파일 에러로 가장 먼저 드러난다.

**2. 결과에 따른 판단 (M8의 전체 생성기 비교로 확인)**
- 생성기가 `title`을 모델 이름으로 쓰면: 위 이름이 그대로 유지되어 프론트 수정이 없을 것으로 기대한다.
- 쓰지 않으면: 위 5개 이름이 자동 이름(`AddComment200Response` 같은 형태)으로 바뀌어 위 6개 파일을 고쳐야 한다. 이름만 바꾸는 수준이지만, `PagedResponsePostListResponse`처럼 여러 API가 공유하던 타입이 API마다 다른 타입으로 갈라지지 않는지 먼저 본다.
- 같은 `title`이 여러 작업에 쓰일 때 생성기가 하나로 합치는지, 번호를 붙여 나누는지(`...1`)도 본다.

**3. 그 밖에 확인할 것**
- `DefaultApi` 하나로 나오는지(태그 없음), 작업(메서드) 이름이 그대로인지, 예약어 `delete`가 `_delete`로 나오는지.
- 원시 `ResponseDto`·`PagedResponse` 모델은 `data`/`content` 필드가 없는 모양으로 바뀐다. 프론트가 이 둘을 직접 쓰지 않는 것을 확인했지만(grep) 재생성 뒤 컴파일로 다시 확인한다. `Pageable`은 유지된다(프론트 11곳).
- `BASE_PATH`는 서버의 `OPENAPI_SERVER_URL`에서 나온다. 새 API 주소가 정해진 뒤 그 값을 넣은 서버에서 받아야 한다.

**4. 순서.** 새 서버가 뜨기 전에는 프론트에서 `yarn gen:api`를 돌리지 않는다(죽은 옛 URL로 `src/generated/api/`를 덮어쓴다). 순서는 (1) Docker로 generator 7.14.0을 임시 폴더에 돌려 `src/generated/api/`와 diff, (2) 이름 차이 목록 확정, (3) 별도 프론트 이슈·PR에서 `gen:api`와 필요한 import 수정, (4) 프론트 빌드와 화면 확인.
