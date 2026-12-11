#!/usr/bin/env bash
# 서버가 스스로 새 버전을 가져와 배포한다. systemd 타이머(gamza-deploy.timer)가 몇 분마다 부른다.
# GitHub Actions가 main의 CI를 통과한 커밋으로 이미지를 만들어 GHCR에 올리고(.github/workflows/deploy.yml),
# 이 스크립트는 저장소(Compose·nginx 설정)와 이미지를 받아 보고, 바뀐 것이 있을 때만 마이그레이션 → 서버 교체를 한다.
# 기록은 `journalctl -u gamza-deploy`로 본다.
set -euo pipefail

# git pull이 실행 중인 이 파일을 바꿀 수 있다. bash는 스크립트를 읽어 가며 실행하므로,
# 전부를 함수에 넣고 마지막 줄에서 부르면 바뀌기 전 내용을 끝까지 쓴다.
main() {
  cd "$(dirname "$0")/../../.."
  local dc=(docker compose -f apps/server/docker-compose.prod.yml)
  local api=ghcr.io/tnemnorivnelee/gamza-server:latest
  local migrate=ghcr.io/tnemnorivnelee/gamza-server-migrate:latest

  # 마지막으로 성공한 배포의 (커밋, 이미지들). 실패하면 적지 않으므로 다음 회차에 다시 시도한다.
  local state="$HOME/.gamza-deployed" now
  git pull --ff-only --quiet
  "${dc[@]}" pull --quiet api
  "${dc[@]}" --profile migrate pull --quiet migrate
  now="$(git rev-parse HEAD) $(image_id "$api") $(image_id "$migrate")"

  [ "$now" = "$(cat "$state" 2>/dev/null)" ] && return 0

  echo "배포 시작: $now"
  # run에는 --no-build가 없다. 바로 앞에서 받은 이미지가 있어서 빌드하지 않는다.
  "${dc[@]}" run --rm migrate
  "${dc[@]}" up -d --no-build --wait
  echo "$now" > "$state"
  # 받기 전의 옛 이미지는 이름표가 떨어져(dangling) 남는다. 디스크가 차지 않게 지운다.
  docker image prune -f >/dev/null
  echo "배포 끝: $(git rev-parse --short HEAD)"
}

image_id() { docker image inspect --format '{{.Id}}' "$1" 2>/dev/null || echo none; }

main "$@"
exit
