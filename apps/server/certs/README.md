# DB 인증기관 묶음

운영 DB(AWS RDS)에 접속할 때 서버 인증서를 확인하는 데 쓰는 인증기관 목록이다(PEM). 서버와 마이그레이션 도구가 `DATABASE_SSL_CA_FILE`로 이 파일을 읽는다.

- 비밀이 아니다. AWS가 누구에게나 공개하는 파일이고 개인 키는 들어 있지 않다. 커밋해도 된다.
- 받은 곳: https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem (모든 지역용 묶음)
- 받은 날: 2026-12-10, 인증서 114개, sha256 `90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b`
- 파일 이름에 받은 날짜를 적는다. AWS가 인증기관을 바꾸면 서버가 DB를 믿지 못해 접속이 거부된다(오류에 `certificate verify failed`가 보인다). 그때 아래대로 바꾼다.

## 바꾸는 법

1. 위 주소에서 새로 받아 `rds-global-bundle-<오늘 날짜>.pem`으로 저장하고, 옛 파일은 지운다.
2. `docker-compose.prod.yml`의 연결 경로와 `src/infra/prisma/rds-ca-bundle.spec.ts`의 파일 이름, 해시(`shasum -a 256 파일`), 인증서 개수(`grep -c BEGIN 파일`)를 맞춘다.
3. 이 문서의 날짜와 해시도 맞춘다.
