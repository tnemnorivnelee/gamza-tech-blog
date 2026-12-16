#!/usr/bin/env bash
# DB를 덤프해 암호화한 뒤 서버 밖 비공개 버킷(OCI Object Storage)에 올린다. systemd 타이머(gamza-backup.timer)가 매일 부른다.
# 설치와 복원: docs/infra-plan.md의 "DB 백업 켜기". 기록: journalctl -u gamza-backup
#
# 읽는 값(apps/server/.env):
#   DATABASE_URL          서버가 쓰는 주소를 그대로 쓴다(비밀번호를 두 곳에 두지 않으려고).
#   BACKUP_PAR_URL        버킷의 쓰기 전용 사전 인증 요청(PAR) 주소. /o/로 끝난다. 이 주소 자체가 비밀이다.
#   BACKUP_AGE_RECIPIENT  age 공개키(age1...). 개인키는 서버에 두지 않아서 서버에서는 백업을 풀 수 없다.
set -euo pipefail

main() {
  cd "$(dirname "$0")/.."
  local env_file="${BACKUP_ENV_FILE:-.env}"
  local db_url par_url recipient
  db_url="$(env_value DATABASE_URL "$env_file")"
  par_url="$(env_value BACKUP_PAR_URL "$env_file")"
  recipient="$(env_value BACKUP_AGE_RECIPIENT "$env_file")"
  [ -n "$db_url" ] && [ -n "$par_url" ] && [ -n "$recipient" ] || {
    echo "$env_file에 DATABASE_URL, BACKUP_PAR_URL, BACKUP_AGE_RECIPIENT가 모두 있어야 합니다." >&2
    exit 1
  }

  # 평문은 디스크에 남기지 않는다. 임시 폴더에는 접속 설정 파일과 암호화된 결과만 생긴다.
  # tmp는 local로 두지 않는다. EXIT trap은 함수가 끝난 뒤에 돌아서 local 변수가 이미 없다.
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  chmod 700 "$tmp"

  local db
  db="$(write_client_config "$db_url" "$tmp/client.cnf")"
  local name
  name="gamza-$(date -u +%Y%m%dT%H%M%SZ).sql.gz.age"

  # 비밀번호는 명령줄(ps, docker inspect에 보인다)이 아니라 읽기 전용으로 붙인 설정 파일로 넘긴다.
  # --no-tablespaces: 앱 계정에는 PROCESS 권한이 없다. --set-gtid-purged=OFF: HeatWave는 GTID가 켜져 있어,
  # 이 옵션이 없으면 다른 DB에 복원할 때 걸리는 GTID 문장이 덤프에 들어간다.
  # --skip-masking-policies: 26.x의 mysqldump는 마스킹 정책도 덤프하려다 앱 계정 권한이 없어 오류를 낸다. 쓰지 않는 기능이다.
  # awk는 내용을 그대로 넘기고, 마지막 줄이 덤프 완료 표시가 아니면 실패한다(중간에 끊긴 덤프를 올리지 않는다).
  docker run --rm -v "$tmp/client.cnf:/run/client.cnf:ro" "${MYSQL_IMAGE:-mysql:26.10.0}" \
    mysqldump --defaults-extra-file=/run/client.cnf --ssl-mode=REQUIRED \
    --single-transaction --no-tablespaces --set-gtid-purged=OFF --skip-masking-policies --hex-blob --routines --triggers "$db" |
    awk '{ print } END { if ($0 !~ /^-- Dump completed/) exit 1 }' |
    gzip |
    age -r "$recipient" >"$tmp/$name"

  # PAR 문서는 일반 PUT만 안내해서, 흘려보내지 않고 완성된 파일을 올린다.
  curl -fsS --retry 3 -T "$tmp/$name" "$par_url$name" >/dev/null
  echo "백업 끝: $name ($(du -h "$tmp/$name" | cut -f1))"
}

# .env를 source하지 않고 한 줄만 읽는다(값의 특수문자를 셸이 해석하지 않게). 양끝 따옴표는 벗긴다.
env_value() {
  sed -n "s/^$1=//p" "$2" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

# mysql://사용자:비밀번호@호스트:포트/DB 를 mysqldump 설정 파일로 바꾸고 DB 이름을 출력한다.
write_client_config() {
  (umask 077 && python3 - "$1" "$2" <<'PY'
import sys
from urllib.parse import unquote, urlsplit

u = urlsplit(sys.argv[1])
if u.scheme != "mysql" or not u.hostname or not u.username or not u.path.strip("/"):
    sys.exit("DATABASE_URL을 해석할 수 없습니다(mysql://사용자:비밀번호@호스트:포트/DB).")

def quote(value):
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'

with open(sys.argv[2], "w") as f:
    f.write("[client]\n")
    f.write(f"host={u.hostname}\nport={u.port or 3306}\n")
    f.write(f"user={quote(unquote(u.username))}\npassword={quote(unquote(u.password or ''))}\n")
print(u.path.strip("/"))
PY
  )
}

main "$@"
exit
