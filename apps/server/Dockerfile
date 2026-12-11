# 서버 이미지를 만드는 순서다. 빌드 컨텍스트는 저장소 루트다(pnpm-lock.yaml과 pnpm-workspace.yaml이 루트에 있다). 들어갈 파일은 루트의 .dockerignore가 정한다.
# 단계(FROM ... AS 이름)는 build(설치·컴파일), migrate(DB 구조 변경 도구), runtime(실행에 필요한 것만, 기본 대상)이다.
# Node 버전은 .nvmrc와 같게 고정한다.

FROM node:24.22.2-slim AS base
WORKDIR /repo
# 컨테이너에는 git 저장소가 없으므로 husky(커밋 훅) 설치를 건너뛴다.
ENV HUSKY=0
# pnpm은 corepack(Node에 딸린 패키지 매니저 관리 도구)으로 켠다. 버전은 루트 package.json의 packageManager를 따른다.
# 설치 전에 버전 확인 질문을 하지 않게 한다. 받은 pnpm(COREPACK_HOME), 패키지 저장소(store), 메타데이터 캐시는 모두 /tmp에 두고
# 설치한 RUN에서 지운다. 지우지 않으면 캐시만 수백 MB가 이미지에 남는다(전환 때 runtime이 595MB → 1.35GB로 커졌던 원인).
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_HOME=/tmp/corepack
RUN corepack enable

FROM base AS build
# Prisma의 명령줄 도구가 OpenSSL을 찾는데 slim 이미지에는 없다.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
# 의존성 목록을 소스보다 먼저 복사한다. 소스만 바뀌면 아래 설치 결과를 캐시에서 다시 쓴다.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/prisma.config.ts apps/server/
# 설치 뒤의 postinstall이 prisma generate를 실행해서 스키마가 먼저 있어야 한다.
COPY apps/server/prisma apps/server/prisma
# 저장소는 같은 RUN에서 지워야 이미지에 남지 않는다. 서버(@gamza/server)만 설치한다.
RUN pnpm install --frozen-lockfile --filter @gamza/server --store-dir /tmp/pnpm-store --cache-dir /tmp/pnpm-cache \
    && rm -rf /tmp/pnpm-store /tmp/pnpm-cache
COPY apps/server apps/server
RUN pnpm --filter @gamza/server build && rm -rf /tmp/corepack

FROM build AS migrate
# Prisma 명령줄 도구의 사용 통계 전송을 끈다.
ENV CHECKPOINT_DISABLE=1
WORKDIR /repo/apps/server
USER node
# `run migrate`는 CMD를 실행하고, 뒤에 인자를 붙이면 CMD만 바뀐다(예: migrate resolve --applied 0_init).
ENTRYPOINT ["/repo/apps/server/node_modules/.bin/prisma"]
CMD ["migrate", "deploy"]

FROM base AS runtime
ENV NODE_ENV=production
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
# 개발 도구를 빼고 설치한다. postinstall(prisma generate)은 개발 도구가 필요해서 건너뛴다. 생성된 클라이언트는 dist에 이미 컴파일돼 있다.
RUN pnpm install --frozen-lockfile --prod --ignore-scripts --filter @gamza/server --store-dir /tmp/pnpm-store --cache-dir /tmp/pnpm-cache \
    && rm -rf /tmp/pnpm-store /tmp/pnpm-cache /tmp/corepack
COPY --from=build /repo/apps/server/dist apps/server/dist
WORKDIR /repo/apps/server
# root가 아닌 계정으로 실행한다.
USER node
CMD ["node", "dist/main"]
