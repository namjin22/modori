# GSMSV 이관 기록 (2026-09-25 ~ 27)

Vercel Hobby + Neon 무료로는 사용자 1000명을 못 버틴다(`docs/capacity.md`).
교내 IaaS인 GSMSV의 VM 한 대로 옮겼다. 아래는 계획부터 끝날 때까지 진행하면서 고친 기록이다.

## 프로젝트 오너 VM으로 옮김 (2026-12-08)

운영자가 GSMSV 프로젝트 오너(PROJECT_OWNER) 계정을 받아 새 VM으로 옮겼다. 순서는 `deploy/README.md`의 "VM을 새로 옮길 때".

| 항목 | 옛 VM (USER, 2026-09-25) | 새 VM (프로젝트 오너, 2026-12-08) |
|---|---|---|
| 노드 | GSM CPU 2 | gsmgpu3 (오너 전용 노드) |
| 사양 | 2 vCPU / 4GB / 20GB | 2 vCPU / 8GB / 30GB. 재시작 없이 CPU 2~8, 메모리 2~32GB로 바꿀 수 있다 |
| 만료 | 30일(15일마다 연장) | 없음 |
| SSH | `ssh.gsmsv.site:24141` | `ssh.gsmsv.site:27151`, 내부 IP 10.0.0.232 |
| OS·MTU | Ubuntu 22.04.5, `eth0` 1400 | 같다 |

- 옮긴 시각: 2026-12-08 14:45 KST. 서비스가 멈춘 시간은 약 33초다.
  그 직전에 한 번 더 멈췄다가(약 30초) 되돌렸다. 행 수를 비교하는 명령의 따옴표가 틀려 비교 값이 비었고, 스크립트가 옛 앱을 다시 켰다. 새 VM으로 넘어간 것은 없었다.
- 데이터: 덤프 0.3MB, 덤프·복원 각 2초. 사용자 85, 할 일 1846(끝냄 1452), 일정 214, 반응 256, 마이그레이션 54와 마지막 할 일 생성·체크 시각이 양쪽에서 같았다.
- 터널은 새로 만들지 않고 같은 터널(`modori`)의 설정·인증 파일을 옮겼다. DNS를 바꾸지 않아도 되고, 옛 VM의 cloudflared를 끄고 새 VM에서 켜는 순간 넘어간다.
- 운영자가 `.env`와 `/etc/cloudflared`를 VM끼리 직접 복사했다(Claude는 값을 보지 않았다). `.env`는 크기·해시가 옛 VM과 같은 것을 확인했다.
- 새 VM에는 저장소 판 `deploy.sh`를 넣었다. 옛 VM의 것은 9월 판이라 DB까지 보는 확인(`/api/health`)이 빠져 있었다(`deploy/README.md` "겪은 문제").
- 옛 VM은 앱·cloudflared·백업 타이머를 끄고 하루 남겨 두었다. 12-09 04:00 새 VM의 첫 자동 백업이 백업용 Neon까지 성공하고 운영자가 폰에서 써 본 뒤, 운영자가 옛 VM을 지웠다(2026-12-09, 포트 24141 접속 안 됨 확인). 옮길 때의 덤프도 지웠다.
- 운영자가 `.env`를 VM 밖에 따로 보관했다(2026-12-09, 운영자 확인). Apple 로그인·iOS 푸시 열쇠는 Apple 계정 주인만 다시 발급할 수 있어 VM과 함께 잃으면 되살릴 수 없다.
- 새 VM 안에서 보이는 메모리가 8GB 설정인데 7.3 → 5.5 → 3.9GiB(12-09 08:19)로 줄었다. 같은 날 08:52에는 5.9GiB로 다시 늘었다. VM에 `virtio_balloon` 장치가 붙어 있어 GSMSV(호스트)가 남는 메모리를 거둬 갔다 돌려주는 것이다(줄기만 하는 누수가 아니다). Docker는 7.28GiB로 본다. 앱·DB는 0.2GiB 남짓만 쓴다. 호스트가 바쁠 때 얼마까지 줄어드는지(관찰한 최저 3.9GiB)는 GSMSV만 안다.
- 새 VM의 보이는 메모리가 만든 직후 7.3GiB에서 몇 분 뒤 5.5GiB로 줄었다. GSMSV가 쓰지 않는 메모리를 거둬 가는 방식(벌룬)으로 보이나 확인하지 못했다.
- 재부팅 시험은 하지 않았다. docker·cloudflared·백업 타이머가 자동 시작(`enabled`)인 것만 확인했다.

## 지금 상태 (2026-09-28)

- 운영: https://modori.site → Cloudflare Tunnel → VM의 앱(:3000) → VM 안 Postgres 18. 2026-09-27 새벽에 옮겼다.
- 배포는 GitHub Actions가 이미지를 만들어 `docker save | ssh`로 보낸다(계획 단계에서 적은 GHCR은 쓰지 않았다).
- Google·DataGSM 로그인 모두 운영에서 확인했다.
- 옮긴 뒤 사용자 요청으로 운영 DB의 계정과 기록을 비우고 새로 시작했다(9/27 한 번, 출시 전 9/28 한 번 더).
  예전 Neon에 남아 있던 실제 사용자 데이터도 지웠다. 예전 Neon은 테스트·CI 전용이다.
- 백업: 매일 04:00, VM 안 7일 + 백업용 Neon(us-east-2) 최신본 하나. 백업용 Neon만으로 복원하는 훈련을 해 봤다
  (17초, 표 9개 행 수 일치).
- 남은 운영 일은 `docs/release-checklist.md`, 명령은 `deploy/README.md`.

---

## GSMSV 조건 (사용자가 준 공식 문서 기준)

- Ubuntu 22.04 LTS VM. USER 티어 최대 `large` = vCPU 4, RAM 8GB, 디스크 50GB. VM 3개까지.
- USER VM은 만든 지 30일 뒤 만료되고, 만료 15일 전부터 연장할 수 있다. **삭제되면 복구할 수 없다.**
  사용자가 15일마다 연장하고, 나중에 PROJECT_OWNER(만료 없음)를 받을 계획이다.
- NAT 뒤에 있다. 포트 세 개가 자동으로 붙는다: SSH, HTTP(VM의 80), SVC(VM의 10000).
  외부 주소는 `http://ssh.gsmsv.site:<포트>` 평문 HTTP뿐이다. Public IP는 전체 7개 한정.
- 교육 목적에 맞지 않으면 예고 없이 삭제될 수 있다.

## 구조

```
사용자 ──HTTPS──> Cloudflare ──터널(VM에서 밖으로 연결)──> cloudflared ──> Next.js(:3000) ──> Postgres(:5432, VM 안)
```

- HTTPS는 Cloudflare Tunnel로 붙인다. VM이 Cloudflare로 나가는 연결이라 Public IP나 포트포워딩이 필요 없다.
- Next.js·Postgres·cloudflared를 Docker Compose로 띄운다.
- DB는 VM 안 Postgres(사용자 결정). Neon은 이관 뒤 **테스트·CI 전용**으로 돌린다. 테스트가 운영 DB를
  같이 쓰는 문제도 함께 풀린다.
- VM은 지금 USER가 고를 수 있는 최대인 standard(2 vCPU / 4GB / 20GB). PROJECT_OWNER를 받으면 키운다.
  메모리가 4GB라 VM에서 `next build`(2~3GB)와 Postgres·앱을 같이 돌리면 빠듯하다.
  **이미지는 GitHub Actions에서 만들고, VM은 받아서 띄우기만 한다.** 스왑 2GB를 둔다.
  (계획은 GHCR이었지만 실제로는 `docker save | ssh`로 보냈다. 레지스트리 계정과 토큰을 VM에 두지 않아도 된다.)

## VM (2026-09-25 생성, 확인함)

| 항목 | 값 |
|---|---|
| 노드 | GSM CPU 2 |
| OS | Ubuntu 22.04.5 LTS (커널 5.15) |
| 사양 | vCPU 2, RAM 3.8GiB, 디스크 20GB(사용 1.9GB), 스왑 없음 |
| 내부 IP | 10.0.0.133 |
| SSH | `ssh gsmsv-modori` (이 PC `~/.ssh/config`, 키 `~/.ssh/id_ed25519_gsmsv`) |
| sudo | 비밀번호 없이 됨 |
| 설치된 것 | Docker·Node 없음 |
| 바깥 연결 | Google·GitHub·npm·Cloudflare API·GHCR·Neon 모두 됨. Tunnel용 TCP 7844 열림, IPv6 안 됨 |

만료: 만든 지 30일. 만료 15일 전부터 연장 버튼이 켜진다. 사용자가 15일마다 연장한다.

## 도메인

Google 로그인은 리디렉트 주소의 도메인이 공개 접미사 목록(PSL) 기준 "최상위 개인 도메인"이어야 한다.
그래서 무료 도메인은 **상위 도메인이 PSL에 올라 있어야** 쓸 수 있다. 2026-09-25 PSL 원본에서 확인:

| 후보 | PSL | Cloudflare에 올리기 | 판단 |
|---|---|---|---|
| `modori.dpdns.org` (DigitalPlat FreeDomain) | 있음 | 네임서버 위임 가능 | **추천** |
| `modori.is-a.dev` | 있음 | GitHub PR로 신청, 레코드 제한 있음 | 대안 |
| `modori.kro.kr` 등 내도메인.한국 | **없음** | — | Google 로그인 불가 |
| `*.ts.net` (Tailscale Funnel) | 있음 | 불필요 | 주소를 고를 수 없어 제외 |

DigitalPlat은 제3자 무료 서비스라 1년마다 갱신해야 하고, 서비스가 사라질 위험이 있다.
나중에 여유가 생기면 유료 도메인으로 옮기는 편이 안전하다.

## 코드에서 바꿀 것

- `next.config`에 `output: "standalone"`, Dockerfile, `docker-compose.yml`
- Auth.js: Vercel 밖에서는 `AUTH_URL`(공개 주소)과 `AUTH_TRUST_HOST=true`가 필요하다.
  Auth.js v5 beta.32의 실제 동작을 확인한 뒤 넣는다.
- mock 로그인 가드: Vercel이 아니면 `VERCEL_ENV`가 없다. 지금 요청 호스트로 한 번 더 막고 있으니
  공개 주소에서 mock이 안 열리는지 배포 전에 확인한다.
- 배포: `main`에 합치면 VM이 새 버전을 받아 다시 띄운다(방식은 VM을 받은 뒤 정한다).
- 백업: 매일 `pg_dump`. **VM이 지워지면 VM 안의 백업도 같이 사라지므로 VM 밖으로 내보내야 한다.**

## 사용자가 할 일 (계정·비밀 값이 필요해서 대신할 수 없다)

1. ~~VM 생성~~ 완료
2. ~~SSH 키 등록~~ 완료(이 PC에서 키를 만들어 등록함)
3. 도메인: 가비아 `modori.site` 검토 중 → 사면 Cloudflare 무료 계정에 추가하고 가비아에서 네임서버를 Cloudflare로 바꾼다
4. 이관 당일: Google·DataGSM 콘솔에 새 리디렉트 주소 추가

## SSH 키

GSMSV 문서 순서 그대로다. 개인키는 이 PC 밖으로 보내지 않는다.

```bash
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_gsmsv
ssh ubuntu@ssh.gsmsv.site -p <SSH 포트>          # 초기 비밀번호로 한 번 접속
mkdir -p ~/.ssh && chmod 700 ~/.ssh
echo "<id_ed25519_gsmsv.pub 내용>" >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
```

이 PC의 `~/.ssh/config`에 추가:

```
Host gsmsv-modori
  HostName ssh.gsmsv.site
  Port <SSH 포트>
  User ubuntu
  IdentityFile ~/.ssh/id_ed25519_gsmsv
```

## 진행 (2026-09-26)

- 도메인: 사용자가 가비아에서 `modori.site` 1년 구매(자동 갱신 안 함 — 만료일 챙길 것).
- VM: 스왑 2GB, Docker 29 + Compose, 시간대 Asia/Seoul, cloudflared 설치.
- `/opt/modori`에 `deploy/` 파일 배치. `.env`에 DB 비밀번호·AUTH_SECRET·AUTH_URL 생성.
  Google·DataGSM·Neon 값은 아직 비어 있다(사용자가 `set-secrets.sh`로 넣는다).
- `deploy-gsmsv` 워크플로로 첫 배포 성공(PR #69). 마이그레이션 5개 적용, `/login` 200.
  아직 Tunnel이 없어 밖에서는 접속할 수 없다. 운영은 여전히 Vercel + Neon.
- 비밀번호 로그인은 사용자 결정으로 켜 둔다.

남은 순서:
1. (사용자) Cloudflare에 `modori.site` 추가 → 가비아 네임서버를 Cloudflare 것으로 변경 → Active 확인
2. (Claude) VM에서 `cloudflared tunnel login` → (사용자) 나온 주소를 브라우저로 열어 승인 → 터널·DNS 연결
3. (사용자) 백업용 Neon 프로젝트 생성, Google·DataGSM 콘솔에 `https://modori.site/api/auth/callback/...` 추가,
   VM에서 `bash /opt/modori/set-secrets.sh`로 값 입력
4. (Claude) 로그인 확인 → 이관 당일 `migrate-from-neon.sh` → 백업 타이머 켜기 → Vercel 주소에서 새 주소로 안내

## 이관 완료 (2026-09-27 새벽)

- Cloudflare Tunnel `modori`(http2) → `modori.site`, `www.modori.site` CNAME. cloudflared는 systemd 서비스.
- 컨테이너 MTU 문제를 고쳤다(`deploy/README.md`의 "겪은 문제").
- Neon이 Postgres 18이라 VM DB도 `postgres:18-alpine`으로 맞췄다. 빈 17 볼륨은 지우고 새로 만들었다.
- `migrate-from-neon.sh`로 데이터 복사: 사용자 12명(테스트 계정 포함), 할 일 16개.
- `modori.vercel.app`은 307로, `www.modori.site`는 308로 `https://modori.site`에 넘긴다(`next.config.ts`).
- 백업: 매일 04:00 타이머. 이관 직후 한 번 돌려 백업용 Neon(us-east-2)에 들어간 것을 확인.

남은 일(이후 처리한 것은 줄을 그었다):
- ~~사용자가 Google·DataGSM으로 `https://modori.site`에 실제 로그인해 본다.~~ 확인함.
- ~~예전 Neon에 실제 사용자 3명의 데이터 사본이 남아 있다.~~ 사용자 요청으로 지웠다.
- `modori-backup` 비밀번호가 채팅에 노출됐다. Neon에서 비밀번호를 바꾸고 `set-secrets.sh`로 다시 넣는다.
- VM 연장(15일마다), 도메인 만료일(1년, 자동 갱신 없음) 챙기기.

## Vercel 자동 배포 끄기 (2026-10-12)

이관 뒤에도 Vercel의 GitHub 연동이 남아 푸시·PR마다 Vercel이 빌드했다. 사용자는 Vercel을 거치지 않는데 배포물이 쌓여
무료 한도(Function Storage 10GB)의 75%가 찼다는 메일이 왔다. `vercel.json`에 `git.deploymentEnabled: false`를 넣어 새 배포를 끈다.
남은 일(운영자, Vercel 화면): 옛 배포 지우기 또는 프로젝트 삭제. 프로젝트를 지우면 `modori.vercel.app` → `modori.site` 넘김도 사라진다.

