# GSMSV 배포

모도리 운영 서버는 GSMSV VM 한 대다. 계획과 VM 사양은 `docs/gsmsv-migration.md`.

```
사용자 ─HTTPS─> Cloudflare ─Tunnel─> cloudflared(VM) ─> app:3000 ─> db(Postgres 18)
```

## VM의 /opt/modori

| 파일 | 하는 일 |
|---|---|
| `docker-compose.yml` | `db`(Postgres 18)와 `app`(modori:latest). 앱은 127.0.0.1:3000에만 열린다 |
| `.env` | 비밀 값. 권한 600. 저장소에 없다. `set-secrets.sh`로만 채운다 |
| `set-secrets.sh` | 사람이 VM에서 직접 돌린다. 값을 화면에 보이지 않게 입력받는다 |
| `set-vapid.sh` | 웹 푸시 서버 열쇠(VAPID)를 VM에서 만들어 `.env`에 넣는다. 이미 있으면 그대로 둔다. 바꾸면 브라우저 구독이 새 열쇠로 다시 맺어질 때까지 컴퓨터 알림이 멈춘다 |
| `deploy.sh` | 이미지 받기 → 마이그레이션 → 앱 교체 → 응답 확인 |
| `migrate-from-neon.sh` | 이관하는 날 한 번. Neon 데이터를 VM DB로 복사 |
| `backup.sh` | 매일 04:00. VM 안 7일치(파일 권한 600) + 백업용 Neon의 `public` 스키마를 비우고 통째로 복원(한 트랜잭션, 실패하면 지난 사본이 그대로). 성공하면 `backups/neon-restore.ok`의 날짜를 새로 쓴다. **배포가 VM에 올리지 않는다.** 바꾸면 VM에서 직접 바꿔 넣는다(아래) |

## 배포 흐름

`main`에 합치면 먼저 `verify`(타입·lint·단위·E2E)가 돈다. **그 커밋의 `verify`가 성공해야**
`.github/workflows/deploy.yml`이 같은 커밋으로 이미지를 만들고 `docker save | ssh`로 VM에 보낸다
(2026-09-29부터, 이슈 #112). 검증이 실패하거나 취소되면 배포하지 않는다. 빌드(2~3GB)는 VM에서 하지 않는다. 운영 중인 앱·DB와 메모리를 다투지 않게 한다.

- 검증이 일시적으로 깨졌으면(테스트 DB 지연 등) Actions에서 그 `verify` 실행을 다시 돌린다. 통과하면 그때 배포된다.
- 급한 배포: Actions → `deploy-gsmsv` → "Run workflow"(`main`). 검증 없이 `main`의 최신 커밋을 올리므로
  그 커밋의 `verify` 결과를 먼저 확인한다. 쓴 날과 이유를 `docs/incidents.md`에 남긴다.
- PR에서 돈 `verify`(포크 PR 포함)는 배포로 이어지지 않는다. `main`에 push되어 돈 것만 본다.
- **`main`의 `verify`가 시험을 건너뛰는 두 경우**(2026-11-23, `docs/ci-cd.md`): ① 문서(`docs/`, `.md`)만 바뀐 변경 ② 합친 코드 묶음(git tree)이
  PR에서 이미 통과한 것과 한 글자도 다르지 않을 때(PR 검증이 끝까지 통과하면 남기는 `verified-<해시>` 아티팩트로 확인, 보관 7일).
  건너뛴 실행도 "성공"이라 배포는 그대로 이어진다. 기준 브랜치가 그 사이 움직여 코드 묶음이 달라졌거나 확인이 실패하면 전부 돌린다.
- **문서만 바뀐 변경은 배포도 건너뛴다.** 마지막으로 성공한 배포의 커밋과 비교해 문서만 달라졌으면 이미지를 만들지도 앱을 다시 띄우지도 않는다
  (앞 배포가 실패했거나 여러 커밋이 한꺼번에 올라가도 그 사이의 코드 변경을 놓치지 않는다). 급한 배포(Run workflow)는 항상 배포한다.

Actions가 쓰는 SSH 키(`GSMSV_DEPLOY_KEY`)는 VM의 `authorized_keys`에
`command="/opt/modori/deploy.sh",restrict`로 묶여 있다. 그 키로는 셸을 열 수 없고
배포 스크립트만 돈다. 키가 새도 할 수 있는 일은 "이미지를 넣고 다시 띄우기"뿐이다.

## 자주 쓰는 명령 (VM에서)

```bash
cd /opt/modori
docker compose ps                  # 상태
docker compose logs -f --tail 100 app
docker compose restart app
bash set-secrets.sh                # 비밀 값 넣기/바꾸기 (비우면 그대로 둔다)
bash set-vapid.sh                  # 웹 푸시 열쇠 만들기(한 번만, 다음 배포 때 적용)
bash backup.sh                     # 지금 백업
systemctl list-timers modori-backup.timer
```

## 감시

| 워크플로 | 간격 | 하는 일 |
|---|---|---|
| `health` | 예약 15분(실제로는 GitHub가 밀려 2.5~6시간) | `https://modori.site/api/health`가 200이 아니면 실패 → 메일 |
| `errors` | 매시간 44분 | `/api/errors/summary?minutes=65`로 최근 오류 **수만** 받아 1건 이상이면 실패 → 메일 |

`errors`는 `MONITOR_TOKEN`이 필요하다. GitHub secret과 VM `.env`에 같은 값을 넣는다. 값이 틀리면 404가 온다.
Windows(Git Bash)에서 `openssl rand -hex 24`로 만들면 줄 끝에 `\r\n`이 붙는다. `tr -d '\r\n'`으로 둘 다 지운다
(`\n`만 지웠다가 49자가 되어 한 번 틀렸다). 오류 내용은 운영자 계정으로 `/admin/errors`에서 본다.

### 백업 감시와 컨테이너 상태 켜기 (2026-10-03, 사람이 VM에서 한 번)

`/api/health/backup`은 앱 컨테이너가 `/opt/modori/backups`를 읽기 전용으로 붙여야 동작한다(안 붙이면 "skipped"로 200).
`deploy/docker-compose.yml`의 새 내용(앱 `healthcheck`와 `./backups:/backups:ro`)을 VM의 `/opt/modori/docker-compose.yml`에 복사하고
`cd /opt/modori && docker compose up -d app`으로 앱만 다시 띄운다. 25초쯤 뒤 `docker compose ps`에 앱이 `(healthy)`로 보이고
`curl -s localhost:3000/api/health/backup`이 `{"status":"ok",...}`를 주면 된다. 이후 `health` 워크플로가 백업이 36시간 넘게 멈추면 메일을 보낸다.

`backups/neon-restore.ok`가 있으면 `/api/health/backup`은 덤프 파일이 아니라 이 파일의 날짜를 본다(덤프는 Neon 복원보다 먼저 만들어져서,
복원이 계속 실패해도 새로 생긴다. 2026-10-27~11-22에 그랬다, `docs/incidents.md` INC-23). 응답의 `of`가 `restore`면 복원 기준, `dump`면 아직 표시가 없어 덤프 기준이다.

### backup.sh를 바꿨을 때 (사람이 VM에서)

배포(`deploy.sh`)는 `backup.sh`를 올리지 않는다. 저장소의 `deploy/backup.sh`를 VM의 `/opt/modori/backup.sh`에 같은 내용으로 넣는다
(Windows에서 파일을 옮기면 줄바꿈이 CRLF가 되어 bash가 못 읽는다. 저장소는 LF로 고정했지만 복사본은 아닐 수 있다. 붙여 넣기가 안전하다).
넣은 뒤 `bash -n /opt/modori/backup.sh`(문법), `bash /opt/modori/backup.sh`(지금 한 번 실행)로 확인한다. 끝에 `백업 완료`가 나와야 하고,
`ls -l /opt/modori/backups/neon-restore.ok`가 방금 시각이어야 한다. 실패하면 백업용 Neon은 지난 사본 그대로다(한 트랜잭션).
`curl -s localhost:3000/api/health/backup`에 `"of":"restore"`가 보이면 새 감시가 켜진 것이다.

## 되살리기

VM 안 파일에서: `docker compose exec -T db pg_restore --clean --if-exists --no-owner -U modori -d modori < backups/<파일>.dump`

VM이 통째로 사라졌으면: 새 VM에 이 폴더를 다시 만들고, 백업용 Neon에서
`pg_dump -Fc "$BACKUP_DATABASE_URL"`로 받아 같은 명령으로 복원한다.

## 겪은 문제

- **컨테이너에서 밖으로 나가는 TLS 연결이 멈춘다** (2026-09-27): VM의 `eth0` MTU가 1400인데 Docker는
  1500을 쓴다. 작은 응답(Google 404)은 오가지만 Postgres TLS처럼 큰 패킷은 버려져 연결이 멈췄다.
  `/etc/docker/daemon.json`에 `{ "mtu": 1400 }`, compose 기본 네트워크에도 같은 값을 넣었다.
  VM을 새로 만들면 daemon.json부터 넣는다.
- **`cloudflared tunnel login`은 링크를 연 뒤 약 8분 안에 승인해야 한다.** 늦으면 인증서를 못 받는다.
- **VM의 `deploy.sh`·`set-secrets.sh`는 저장소보다 옛 판이었다** (2026-12-08 이전 때 발견): 배포는 이미지만 보내고 이 파일들은 올리지 않는다.
  옛 VM의 `deploy.sh`는 9월 판이라 새 버전이 떴는지 `/login`만 봤다(저장소 판은 DB까지 보는 `/api/health`). 저장소의 `deploy/` 파일을 고치면 VM에도 손으로 넣는다.

## VM을 새로 옮길 때 (2026-12-08에 한 순서)

운영 주소·터널·데이터는 그대로 두고 VM만 바꾼다. 서비스가 멈추는 것은 5단계뿐이다(이번에는 약 33초).

1. 새 VM: 시간대, 스왑, `daemon.json`, 자동 재부팅 설정, `docker.io`·`docker-compose-v2`, cloudflared(옛 VM과 같은 판의 공식 `.deb`).
   **`/etc/cloudflared` 폴더는 패키지가 만들지 않는다.** 먼저 만든다.
2. 새 VM `/opt/modori`에 저장소의 `deploy/` 파일, systemd에 `modori-backup.*`·`cloudflared.service`(옛 VM에서 복사). 배포 키 한 줄(`command=` 묶인 것)을 `authorized_keys`에.
   **백업 타이머는 아직 켜지 않는다.** `backup.sh`는 VM DB로 백업용 Neon을 덮어쓰므로 빈 DB로 돌면 백업이 지워진다.
3. 리허설: **푸시 열쇠가 없는 임시 `.env`**(`POSTGRES_PASSWORD`·`AUTH_SECRET`·`AUTH_TRUST_HOST`만)로 운영 DB 사본을 복원하고 운영 이미지를 `deploy.sh`로 띄워 본다.
   앱은 켜지면 1분마다 알림을 보내므로(`lib/push-loop.ts`) 진짜 `.env`로 띄우면 사용자에게 알림이 두 번 간다. 끝나면 `docker compose down -v`로 리허설 DB를 지운다(DB 비밀번호가 볼륨을 처음 만들 때 정해지므로 진짜 `.env`로 새로 만들어야 한다).
4. 사람이 옛 VM의 `.env`와 `/etc/cloudflared`를 새 VM으로 곧바로 복사한다(`ssh 옛 'cat …' | ssh 새 'cat > …'`, 값이 화면에 나오지 않는다).
5. 옛 앱 `docker compose stop app` → 덤프 → 새 VM에 `pg_restore --clean --if-exists` → 양쪽 행 수 비교 → 새 앱 `up -d app`, `/api/health` →
   **옛 VM cloudflared를 먼저 끄고(`disable --now`)** 새 VM에서 켠다. 두 VM에서 같은 터널이 동시에 돌면 Cloudflare가 요청을 나눠 보내 데이터가 두 DB로 갈라진다.
6. 옛 VM 백업 타이머 끄기 → 새 VM 타이머 켜고 `backup.sh` 한 번, `/api/health/backup`의 `"of":"restore"`.
7. GitHub secret `GSMSV_KNOWN_HOSTS`(새 VM 안에서 읽은 지문과 `ssh-keyscan` 결과를 대조), `deploy.yml`의 SSH 포트.
8. 옛 VM은 앱·터널·백업 타이머만 끈 채 며칠 남겨 두고(되돌아갈 곳), 문제가 없으면 지운다.

## 배포 되돌리기 시험

`deploy.sh`는 새 버전이 60초 안에 DB까지 확인하는 `/api/health`에 응답하지 않으면 직전 이미지(`modori:previous`)로 되돌리고 실패로 끝난다. 되돌린 버전도 같은 경로로 확인한다.
마이그레이션은 되돌리지 않는다(열을 더하는 식으로만 바꾸므로 직전 앱도 돈다).

운영을 멈추지 않고 시험하려면 폴더·포트·이미지 이름을 바꿔 돌린다. 2026-09-27에 이렇게 확인했다.

```bash
T=/tmp/deploytest; mkdir -p $T; cp deploy.sh docker-compose.yml $T/
printf "POSTGRES_PASSWORD='x'
AUTH_SECRET='x'
AUTH_TRUST_HOST='true'
IMAGE='modoritest'
APP_PORT='3999'
" > $T/.env
docker tag modori:latest modoritest:latest
docker save modoritest:latest | gzip | DEPLOY_DIR=$T bash $T/deploy.sh      # 배포 완료
# 켜자마자 죽는 이미지를 파일로 만든 뒤(로컬 latest는 정상 버전으로 되돌려 두고) 넣으면 → 직전 버전으로 되돌렸다
cd $T && docker compose down -v; docker rmi modoritest:latest modoritest:previous
```

## VM 운영 설정 (deploy/ 밖, VM에 직접)

| 설정 | 위치 | 이유 |
|---|---|---|
| Docker MTU 1400, 로그 10MB×3 | `/etc/docker/daemon.json` | MTU는 "겪은 문제", 로그는 디스크(30GB) 보호 |
| 스왑 2GB | `/swapfile` | 메모리가 갑자기 몰려도 앱·DB가 죽지 않게(옛 VM 4GB 때부터, 지금 8GB) |
| 보안 업데이트 후 필요하면 05:00 자동 재부팅 | `/etc/apt/apt.conf.d/52modori-auto-reboot` | 커널·libc 업데이트는 재부팅해야 적용된다 |
| cloudflared 설정 | `/etc/cloudflared/config.yml` | 터널 `modori`, http2 |
| 백업 타이머 | `/etc/systemd/system/modori-backup.*` | 매일 04:00 |

재부팅 시험(2026-09-27 06:00): 재부팅 명령 뒤 33초 만에 `https://modori.site/api/health` 200.
docker·cloudflared·백업 타이머 모두 자동 시작, 앱·DB는 `restart: unless-stopped`로 다시 뜬다.

## 서버가 죽었을 때 보이는 오류 화면 (2026-11-19)

사용자가 보는 오류 화면은 **누가 응답하느냐**에 따라 다르다.

| 상황 | 응답하는 곳 | 화면 |
|---|---|---|
| 앱은 살아 있고 주소가 없다 | 앱 | 모도리 화면, 큰 **404** (배포하면 바로) |
| 앱 안에서 오류가 났다 | 앱 | 모도리 화면, 큰 **500**과 문의용 번호(있을 때) (배포하면 바로) |
| 앱 컨테이너·VM·터널이 죽었다(1033·530·502·522 …) | **Cloudflare** | Cloudflare 기본 화면. 2026-11-18 정전 때 이것을 봤다(INC-22) |

앱이 안 돌 때는 앱 안의 화면을 쓸 수 없다. 마지막 줄의 화면을 모도리 모양으로 바꾸는 길은 Cloudflare 공식 문서(2026-11-19 확인) 기준으로 이렇다.

- **대시보드의 Error Pages**: Pro 이상 유료 플랜만(무료 불가). 원서버 오류용 Origin Error Pages는 Enterprise 전용.
- **Custom Error Rules**: 유료 플랜만(무료 0개).
- **Cloudflare Worker**(`error-worker.mjs`): 무료 플랜에서 된다. 아래.

### Worker로 켜기(무료)

`deploy/error-worker.mjs`는 모든 요청을 원래 서버로 넘기다가, **화면(HTML) 요청**의 응답이 502·503·504·520~530이면 그 응답 대신 모도리 오류 화면(큰 오류 번호, 안내, 20초마다 자동 새로고침, Cloudflare 요청 번호)을 같은 상태 번호로 돌려준다. 정상 응답과 앱이 직접 낸 404·500, 화면이 아닌 요청(API·이미지)은 건드리지 않는다. 화면은 한국어·영어·일본어(쿠키 `locale` → 브라우저 언어 순)이고 바깥 글꼴·이미지를 쓰지 않는다.

1. Cloudflare 대시보드 **Workers & Pages**에서 새 Worker를 만들고 `deploy/error-worker.mjs` 내용을 붙여 넣어 배포한다(Worker 만드는 화면 이름은 확인하지 못했다).
2. 먼저 Worker 주소(`…workers.dev`)로 `/__error-preview?code=530`을 열어 모양을 본다. 원서버를 건드리지 않는다. `code`는 502·503·504·520~530.
3. 켜기(공식 문서 순서): **Workers & Pages → Overview → 그 Worker → Settings → Domains & Routes → Add → Route**, 구역 `modori.site`, 패턴 `modori.site/*`. 도메인의 DNS 기록이 프록시(주황 구름) 상태여야 Worker가 불린다.
4. 끄기: 그 Route를 지우면 바로 원래대로 돌아간다.

### 알아 둘 한계

- **실제 장애(터널이 끊긴 1033)에서 Worker가 그 응답을 받아 바꿔 주는지는 확인하지 못했다.** 모양은 미리보기와 단위 시험(`tests/unit/error-worker.test.ts`)으로만 봤다. 확인하려면 `systemctl stop cloudflared`로 터널을 잠깐 끊어야 하는데 그동안 서비스가 멈추므로 사람이 정해서 한다.
- **모든 요청이 Worker를 지난다**(수 ms 늘 수 있다). 무료 플랜은 하루 100,000건, 요청당 CPU 10ms다. 하루 한도를 넘으면 Route가 fail closed일 때 Cloudflare가 1027 오류를 낸다. 문서는 Route를 fail open(Worker를 건너뜀)으로 둘 수 있다고만 하고 기본값과 위치는 밝히지 않아서, 켠 뒤 Route 설정에서 fail open인지 꼭 확인한다.
- VM 전체가 꺼져도 Cloudflare 쪽 Worker는 살아 있어서 화면은 뜬다. 정전처럼 인터넷이 끊기는 것은 Cloudflare가 아니라 사용자 쪽 문제라 이 화면도 못 본다.
