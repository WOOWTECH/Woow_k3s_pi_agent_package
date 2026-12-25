<p align="center">
  <img src="docs/logo.svg" alt="Woow k3s Pi Agent" width="120"/>
</p>

<h1 align="center">Woow k3s Pi Agent 套件</h1>

<p align="center">
  <strong>Kubernetes 上的自架 AI 編碼代理 — 網頁介面、瀏覽器終端與影片產製流程，同在一個 Pod 內</strong><br/>
  pi-web + pi coding agent + ttyd，以 Helm chart 交付，搭配本地管理的 Cloudflare Tunnel
</p>

<p align="center">
  <a href="#概述">概述</a> &bull;
  <a href="#功能特色">功能特色</a> &bull;
  <a href="#系統架構">系統架構</a> &bull;
  <a href="#元件說明">元件說明</a> &bull;
  <a href="#操作介面">操作介面</a> &bull;
  <a href="#安裝說明">安裝說明</a> &bull;
  <a href="#設定指南">設定指南</a> &bull;
  <a href="#安全機制">安全機制</a> &bull;
  <a href="#測試報告">測試報告</a> &bull;
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Kubernetes-k3s-blue?logo=kubernetes" alt="k3s"/>
  <img src="https://img.shields.io/badge/Helm-3.16+-0f1689?logo=helm" alt="Helm 3.16+"/>
  <img src="https://img.shields.io/badge/Node.js-22-green?logo=nodedotjs" alt="Node 22"/>
  <img src="https://img.shields.io/badge/License-MIT-green" alt="License"/>
  <img src="https://img.shields.io/badge/Registry-ghcr.io-black?logo=github" alt="GHCR"/>
</p>

---

## 主要 repo

主要 repo 是內部 Gitea 的
[`woow-paas/Woow_k3s_pi_agent_package`](https://git-prod.woowtech.io/woow-paas/Woow_k3s_pi_agent_package)，
GitHub 這裡是它 `main` 分支與 tag 的單向鏡像（`.gitea/workflows/mirror-to-github.yml`）。
修改請送 Gitea PR；直接在 GitHub 提交會讓鏡像推送失敗。推上 `v*` tag 後，
GitHub 照樣建置映像與發佈。

## PaaS 版

WOOW PaaS 平台上的 pi-agent 雲端服務，是在**本 repo 發佈的 image 之上**（以 digest 釘版）
再加一層，搭配它自己的每租戶 chart。PaaS 版的原始碼在內部 Gitea，這裡的
[`paas/`](paas/) 是它的唯讀鏡像；同步的來源 commit、兩個版本的差異請見
[`paas/MIRROR.md`](paas/MIRROR.md)。請勿在這裡修改 `paas/`。

其中一台（pi5）已改用這份 chart 跑在本地 k3s，設定與切換紀錄在
[`deploy/local-k3s/pi5`](deploy/local-k3s/pi5/)。

## 概述

本套件在 k3s 叢集上執行 [pi coding agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) 以及它的網頁介面 [pi-web](https://www.npmjs.com/package/@agegr/pi-web)。它是 [`Woow_ha_pi_agent_add_on`](https://github.com/WOOWTECH/Woow_ha_pi_agent_add_on) 的 Kubernetes 版本 — 後者把同一套堆疊包裝成 Home Assistant Supervisor 附加元件。

三個操作介面共用同一個 Pod、同一個磁碟區：對話介面、執行代理自身 TUI 的瀏覽器終端，以及代理可透過 bash 工具驅動的影片產製工具鏈。在終端裡做的變更，就是對網頁介面所服務的那個執行個體做的變更 — 同一份 `models.json`、同一份技能登錄、同一份 session 儲存區。

### 為什麼需要這個套件？

| 挑戰 | 解法 |
|---|---|
| HA 附加元件綁定在 Supervisor 上，而 k3s 沒有 Supervisor | 改用單純的 `debian:bookworm-slim` 基底；kubelet 就是那個 supervisor，一個容器跑一個程序 |
| 上游映像檔的 `PATH` 上找不到 `pi` — 它只以間接相依套件的形式出貨，npm 從不為它連結 bin | 用一支啟動器在執行期解析巢狀的 CLI，再加上建置期斷言：只要 `pi --version` 不能動，映像檔就建置失敗 |
| 早期版本的瀏覽器終端靠 `kubectl exec` 進入另一個 Pod，需要 exec RBAC，而且每次重啟都會斷 | ttyd 以 sidecar 形式跑在同一個 Pod、同一個 PVC 上 — 不用 RBAC、不跨網路、沒有競爭條件 |
| 從 CLI 安裝的技能從來不會出現在網頁介面 | 在 `$PI_CODING_AGENT_DIR/skills` 與 `$HOME/.pi/agent/skills` 之間建立路徑橋接 |
| Tunnel 路由設定放在 Cloudflare 儀表板，多開一個團隊就得在介面上一路點擊 | 本地管理的 tunnel：主機名稱 → 服務的對應是納入版本控管的 chart 模板 |
| 叢集內任何 Pod 都能從未認證的端點讀到供應商 API 金鑰 | NetworkPolicy 只放行 tunnel Pod，並把叢集網段從 egress 中排除 |
| 含 U+3000 的 CJK 檔名會靜默解析到錯誤的檔案 | 建置期修補程式，把 Unicode 空白折疊降級為唯讀的後備行為 |

---

## 功能特色

### 核心能力

- **具備真實工具使用能力的對話介面** — 代理會對持久磁碟區進行讀取、寫入、編輯與執行 shell 指令，並以 SSE 串流輸出。
- **技能（Skills）** — 把一份 `SKILL.md` 丟進登錄目錄，它就會被注入每一個 session 的系統提示詞。探索是即時的，不需重啟。
- **瀏覽器終端** — 在網頁上取得完整的 `pi` TUI，與網頁介面使用同一個資料目錄。`pi config`、`pi auth`、`pi install` 全都作用在網頁介面所服務的那個執行個體上。
- **供應商中立的模型設定** — 在 pi-web 自己的 Models 頁面設定並持久化到磁碟區。任何 OpenAI 相容或 Anthropic 形式的端點皆可；OpenRouter、LiteLLM，或本地的 vLLM 服務都行。
- **影片產製流程** — ffmpeg、Playwright-Chromium、edge-tts 與 rclone，在首次開機時於背景引導安裝到磁碟區，對話介面因此不會被卡住。
- **透過 HTTP 使用 MCP** — pi 0.83.0 沒有原生 MCP 用戶端，但代理能單靠 `bash` + `curl` 自行完成 JSON-RPC/SSE 交握。已對正式運作中的 Odoo MCP 伺服器驗證過。

### 部署特性

- **一份 chart，每個團隊一份 values 檔。** namespace 層級隔離；技能、session 與憑證都是各執行個體獨立的。
- **本地管理的 Cloudflare Tunnel**，兩個主機名稱 — 網頁介面與終端 — 各自由 Cloudflare Access 把關。
- **一切都烘進映像檔。** 執行期不下載任何二進位檔；`ttyd` 在建置期會對照該發行版自帶的 `SHA256SUMS` 驗證校驗碼。
- **相依版本全部釘死。** `@agegr/pi-web` 與 `ttyd` 是固定的建置參數，不是浮動標籤。

---

## 系統架構

### 系統佈局

```
                    Internet
                       │
                       ▼
        ┌─────────────────────────────┐
        │ Cloudflare Access           │  email allow-list, 24h session
        │ pi-agent-woow.woowtech.io   │
        │ pi-agent-woow-tty…          │
        └──────────────┬──────────────┘
                       │  QUIC (tunnel 88f7b0ed…)
                       ▼
   ┌─────────────────────────────────────────────────┐
   │ namespace: pi-agent-woow                        │
   │                                                 │
   │  ┌────────────────────┐                         │
   │  │ cloudflared × 2    │  locally-managed config │
   │  │ podAntiAffinity    │  routing in the chart   │
   │  └─────────┬──────────┘                         │
   │            │  NetworkPolicy: only these pods    │
   │            ▼                                    │
   │  ┌───────────────────────────────────────────┐  │
   │  │ pod: pi-agent  (replicas 1, Recreate)     │  │
   │  │                                           │  │
   │  │  ┌────────┐   ┌─────────┐   ┌─────────┐   │  │
   │  │  │ nginx  │──►│ pi-web  │   │  ttyd   │   │  │
   │  │  │ :30142 │   │ :30141  │   │  :7681  │   │  │
   │  │  └────────┘   └────┬────┘   └────┬────┘   │  │
   │  │   Host/Origin      │             │        │  │
   │  │   rewrite          ▼             ▼        │  │
   │  │              ┌──────────────────────┐     │  │
   │  │              │  /data/pi-agent      │     │  │
   │  │              │  (PVC 20Gi, RWO)     │     │  │
   │  │              │  sessions/ skills/   │     │  │
   │  │              │  models.json  venv/  │     │  │
   │  │              │  playwright-cache/   │     │  │
   │  │              └──────────────────────┘     │  │
   │  └───────────────────────────────────────────┘  │
   │            │  egress: internet allowed,         │
   │            ▼  cluster CIDRs blocked             │
   └─────────────────────────────────────────────────┘
              OpenRouter · GitHub · MCP endpoints
```

### 請求路徑 — 為什麼 nginx 不可省略

pi-web 的 `isApiRequestAllowed()` 會拒絕任何 `Host` 不是 loopback 名稱或裸 IP 的請求，也會拒絕任何不相符的 `Origin`。流量抵達時帶的是對外的公開主機名稱，因此少了 sidecar 的改寫，每一條需要認證的路由都會回 `403 Untrusted API request` — 介面載入得起來，然後什麼都做不了。

```mermaid
sequenceDiagram
    participant B as Browser
    participant CF as Cloudflare Access
    participant CD as cloudflared
    participant N as nginx :30142
    participant P as pi-web :30141
    participant V as PVC /data/pi-agent

    B->>CF: GET /api/models
    CF-->>B: redirect to IdP if no session
    B->>CF: authenticated request
    CF->>CD: over the tunnel
    CD->>N: httpHostHeader localhost
    Note over N: Host: localhost<br/>Origin: ""<br/>proxy_buffering off
    N->>P: proxy_pass 127.0.0.1:30141
    P->>V: read models.json
    V-->>P: provider catalogue
    P-->>N: 200 (SSE for chat)
    N-->>B: streamed, unbuffered
```

這張圖裡有兩個細節是關鍵，不可省略。`Origin: ""` 只有 nginx 會設定 — tunnel 的 `httpHostHeader` 只覆蓋了防護機制中 `Host` 的那一半，`Origin` 那一半沒有。另一個是 `proxy_buffering off`，它才是讓長篇對話回應能夠串流的原因；一旦開啟緩衝，生成內容會在代理層被截斷，介面就這麼在句子中間停住。

從 Pi Web 0.12.0 的映像起，`:30141` 是映像裡的設定頁閘道（與 HA 外掛、Podman 映像同一個）。它套用同樣的 loopback／純 IP `Host` 規則，自己提供設定 → Agent Connect、Omnigent、AI 帳號三頁，其他請求（含 WebSocket）轉給 `127.0.0.1:30143` 上的 Pi Web。

### 儲存與生命週期

```mermaid
flowchart TD
    A[Pod starts] --> B[pi-web-start.sh]
    B --> C{credential files present?}
    C -->|yes| D[chmod 600 models.json, auth.json, rclone.conf]
    C -->|no| E[skip]
    D --> F[bridge skills path]
    E --> F
    F --> G{VIDEO_PIPELINE_ENABLED}
    G -->|true| H[video-tools-init.sh in BACKGROUND]
    G -->|false| I[skip]
    H --> J[exec pi-web]
    I --> J
    J --> K[startupProbe /api/home<br/>up to 300s]
    K --> L[readiness + liveness]

    H -.-> M[(venv + Chromium<br/>~720MB, first boot only)]
    M -.sentinel.-> N[.video-tools-installed]
    N -.-> O[subsequent boots skip in ms]
```

影片工具的引導安裝是丟到背景執行，而不是做成 initContainer。若當成阻塞式的初始化步驟，在冷磁碟區上的第一次開機會讓 Pod 有 10 到 20 分鐘完全無法提供服務，而下載過程中任何一點閃失都會產生一個永遠無法就緒的 Pod。HA 附加元件正是基於同樣的理由，把它跑成一個不帶相依的 s6 oneshot；這裡保留了相同的語意。

### 為什麼只有單一副本

所有狀態都是單一 RWO 磁碟區上的檔案 — session、worktree、`models.json`、技能登錄。兩個副本會把上述每一項都重複寫入。`replicas: 1` 搭配 `strategy: Recreate` 是正確性上的限制，不是沒調過的預設值。

---

## 元件說明

### `Dockerfile` — 映像檔

> Debian bookworm-slim、Node 22，不用 s6-overlay，不用 bashio。

- `pi` 啟動器放在 `PATH` 上，在執行期解析巢狀的 `@earendil-works/pi-coding-agent` CLI
- `ttyd` 1.7.7，下載後對照發行版的 `SHA256SUMS` 驗證
- 影片工具鏈：ffmpeg、`fonts-noto-cjk`、Chromium 執行期所需的 `.so` 集合、rclone
- 建置期斷言：`pi --version` 必須成功，且路徑修補程式必須至少找到兩份 `path-utils.js`

**映像檔：** `ghcr.io/woowtech/woow-k3s-pi-agent` | **架構：** amd64（推送標籤時另出 arm64） | **基底：** `debian:bookworm-slim`

### `charts/pi-agent` — Helm chart

> 一份 chart，每個 release 一份 values 檔。agent release 預設渲染 5 個物件；只跑 tunnel 的 release 渲染 3 個。

- `deployment.yaml` — pi-web 加 nginx sidecar（若重新啟用還有 ttyd）、`automountServiceAccountToken: false`、startup/readiness/liveness 探針
- `configmap-nginx.yaml` — Host/Origin 改寫與 SSE 設定
- `configmap-omnigent-patch.yaml` — Omnigent 模型選單修補，掛給 postStart hook 使用
- `configmap-cloudflared.yaml` + `cloudflared.yaml` — 本地管理的 tunnel、2 個副本、Pod 反親和性
- `networkpolicy.yaml` — ingress 只允許 tunnel（或擋在前面的代理）；egress 排除叢集網段
- `pvc.yaml` — RWO，預設 `longhorn`，uninstall 時保留
- `secret.yaml` — ttyd 憑證，或改用 `existingSecret`
- `tests/smoke.yaml` — `helm test`：pi-web 經 nginx 回 200（啟用 ttyd 時再斷言 ttyd 回 401）。唯讀、會重試，而且只跑 tunnel 的 release 不會渲染它
- `NOTES.txt` — 接下來該執行什麼，以及這個 release 是否會保留資料

兩個開關決定一個 release 的身分：

| 值 | 渲染內容 |
|---|---|
| `agent.enabled=true`、`cloudflare.enabled=false`（預設） | 只有 agent — 對外入口由獨立的 tunnel release 提供 |
| `agent.enabled=false`、`cloudflare.enabled=true` | 只跑 tunnel 的 release：cloudflared、它的設定與憑證 |
| 兩者皆 `true` | 一個 release 同時擁有兩者，也就是原本的單團隊拓撲 |

`keepOnUninstall`（預設 `true`）會在資料 PVC 以及 chart 建立的每一個 Secret 上加 `helm.sh/resource-policy: keep`，所以 `helm uninstall` 不會是「一個月的 session 消失」或「本地管理 tunnel 的唯一一份憑證消失」的原因。chart 從不渲染 Namespace：Helm 的 release 記錄就放在那裡，所以由 `--create-namespace` 負責建立。

### `patches/fix-unicode-space-paths.mjs` — CJK 路徑修正

> 上游會在每一次讀取、寫入與編輯時，把 U+3000 及其他 Unicode 空白折疊成 ASCII 空白。

讀取 `台灣　報告.txt` 會找不到真正的檔案；寫入會落在另一個路徑，卻回報對原檔名操作成功；而當兩個檔案只差在空白字元種類時，讀取其中一個會回傳另一個的內容，並且 `isError: false`。這份修補程式把折疊行為降級成唯讀的後備方案，並對每一個修補區塊做斷言，因此上游一旦升版而修補失效，會直接讓建置失敗，而不是靜悄悄地把修正弄丟。

**套用範圍：** 2 份彼此獨立的上游實作（`pi-agent-core` harness 工具、`pi-coding-agent` core 工具）

### `rootfs/` — 烘進映像檔的腳本

> 放在映像檔裡，不放在 ConfigMap 裡。沒有 checksum annotation 的 ConfigMap 改動，在有人重啟 Pod 之前都是無效的。

| 腳本 | 職責 |
|---|---|
| `usr/local/bin/pi` | 間接安裝的 CLI 的啟動器 |
| `usr/local/bin/pi-agent-env.sh` | 單一份環境變數定義，由 pi-web、ttyd 與 `pi` 包裝器共用 |
| `usr/local/bin/pi-web-start.sh` | pi-web 進入點：檔案權限、技能路徑橋接、時區、影片工具引導 |
| `usr/local/bin/video-tools-init.sh` | 冪等、非致命、以哨兵檔把關的首次開機安裝 |
| `usr/local/bin/ttyd-start.sh` | ttyd sidecar；沒有 `TTYD_PASSWORD` 就拒絕啟動 |
| `usr/local/bin/pi-shell.sh` | ttyd 為每個瀏覽器 session fork 出來的 shell |

### `charts/pi-agent/values/woow-k3s/` — 實機各 release 的 values

> 每個實機 release 一份檔案，這樣重建叢集靠的是這個 repo，而不是 `helm get values`。

| 檔案 | Release | 特別之處 |
|---|---|---|
| `pi-agent.yaml` | `pi-agent` | 51Gi 磁碟區（手動擴容過，絕對不可縮小）、`NODE_OPTIONS=--max-old-space-size=12288`、Omnigent 開啟。沒有 `fullnameOverride`：它的 release 名稱剛好等於 chart 名稱 |
| `pi-agent-2.yaml`、`pi-agent-3.yaml` | `pi-agent-2/-3` | 20Gi、12288MB heap、Omnigent 關閉 |
| `pi-agent-4.yaml`、`pi-agent-5.yaml` | `pi-agent-4/-5` | 20Gi、6144MB heap、Omnigent 開啟 |
| `pi-tunnel.yaml` | `pi-tunnel` | 只跑 tunnel 的 release：`agent.enabled=false`，以及完整的七條路由表，其中兩條其實屬於別的東西（opendesign、NPM 管理介面） |

**這些檔案刻意不含任何憑證。** `pi-tunnel` 的實機 release 是把 tunnel 憑證直接寫在 values 裡，所以升級時必須再餵一次：

```bash
umask 077
helm --kube-context woow-k3s get values pi-tunnel -n pi-agent-woow -o json \
  | jq -r .cloudflare.credentialsJson > /secure/tunnel-credentials.json
```

`scripts/check-drift.sh` 會把每一份 values 渲染出來與實機 release 比對，同時報告物件層級的差異與 pod template 的差異 — 後者才是「升級會不會重啟東西」的答案：

```bash
CONTEXT=woow-k3s NAMESPACE=pi-agent-woow scripts/check-drift.sh
```

### `deploy/npm/` — Nginx Proxy Manager，刻意不放進 chart

NPM 為五台 agent 中的四台提供 Basic Auth，部署方式是 `kubectl apply -f deploy/npm/npm.yaml`。這是擁有者的決定，不是漏掉：把它併進某個 chart release，等於讓所有 agent 的閘門跟其中一台的 `helm upgrade` 綁在一起。chart 的 `networkPolicy.extraCloudflaredApps: [npm]` 才是放行它流量的地方。

---

## 操作介面

本節以文字說明每個操作介面的行為，而不是以截圖呈現 — 螢幕擷取畫面並未納入版本庫。前四項是網頁介面中的面板，後兩項是瀏覽器終端。

### 網頁介面 — 對話，並綁定工作目錄

session 會在持久磁碟區上的 `pi-cwd-YYYYMMDD` 目錄中開啟。模型選擇器、技能、外掛與檔案瀏覽器都能從這一個畫面抵達。

### 模型 — 在介面中設定供應商，持久化到磁碟區

供應商金鑰是在 Models 頁面輸入，而不是以環境變數注入。pi-web 會抓取上游型錄，並把選擇結果寫入 PVC 上的 `models.json`，因此可以撐過 Pod 重啟。

### 技能 — 代理實際看到的登錄

`/data/pi-agent/skills` 底下每一份 `SKILL.md` 都會被解析並注入系統提示詞。格式有誤的技能會被排除並附上診斷訊息，其餘的照常載入。

### 外掛 — 從終端安裝的套件會出現在網頁介面

在瀏覽器終端執行 `pi install <github-url>` 會把套件登記到 `settings.json`；網頁介面讀的是同一個檔案。這就是終端與介面之間「同一事實來源」的契約。

### 瀏覽器終端 — `pi` 就在 `PATH` 上，與介面共用同一個磁碟區

終端開啟時會顯示一段橫幅，標示資料目錄與釘死的版本號。這正是早期版本完全缺席的能力：當時在容器內執行 `pi` 只會得到 command-not-found。

### 瀏覽器終端 — `pi config` TUI

這個 TUI 可直接從瀏覽器啟用或停用套件資源，作用對象就是網頁介面所服務的那個執行個體。

---

## 安裝說明

### 前置需求

- **k3s 或 Kubernetes 1.28+**，且 CNI 必須真正強制執行 NetworkPolicy
- **Helm 3.16+**
- **一個可跨節點搬移的 ReadWriteOnce StorageClass** — Pod 會被重新排程，而節點本地的磁碟區會把狀態困在原節點
- **一個 Cloudflare 帳號**與一個 zone，若要使用內附的 tunnel
- **一組 LLM 供應商 API 金鑰** — 在部署完成後於介面中輸入，安裝時不需要

### 步驟一：建立 Cloudflare tunnel

```bash
# Creates a locally-managed tunnel and writes credentials.json
cloudflared tunnel create pi-agent-<team>

# Point the hostname at it
cloudflared tunnel route dns pi-agent-<team> pi-agent-<team>.example.com
```

記下 tunnel UUID — 它要填進 `cloudflare.tunnelId`。`credentials.json` 請放在 repo 外面：它沒辦法再從 Cloudflare 下載一次。

### 步驟二：建立 namespace 與 tunnel Secret

```bash
kubectl create namespace pi-agent-<team>

# 比用 Helm value 傳憑證更好：這樣它不會落進任何一版 release 記錄。
# 每個 key 的說明見 examples/secrets.example.yaml。
kubectl -n pi-agent-<team> create secret generic pi-agent-cf-creds \
  --from-file=credentials.json=./tunnel-credentials.json
kubectl -n pi-agent-<team> annotate secret pi-agent-cf-creds helm.sh/resource-policy=keep
```

### 步驟三：安裝 agent

從 clone 安裝：

```bash
helm upgrade --install pi-agent ./charts/pi-agent \
  --namespace pi-agent-<team> \
  --set persistence.storageClassName=longhorn \
  --set persistence.size=20Gi
```

或者不 clone，用 GitHub tarball 安裝。chart 放在 `charts/` 底下，所以必須先解開壓縮檔 — Helm 無法直接安裝 tarball 子目錄裡的 chart，而這個 chart 也還沒有 OCI／`helm repo` 發佈管道：

```bash
curl -sSL https://github.com/WOOWTECH/Woow_k3s_pi_agent_package/archive/refs/heads/main.tar.gz | tar xz
helm upgrade --install pi-agent \
  ./Woow_k3s_pi_agent_package-main/charts/pi-agent \
  --namespace pi-agent-<team> \
  --set persistence.storageClassName=longhorn
```

若要重建 WoowTech 既有的某個 release，改帶它的 instance values：

```bash
helm upgrade --install pi-agent-4 ./charts/pi-agent -n pi-agent-woow \
  -f charts/pi-agent/values/woow-k3s/pi-agent-4.yaml
```

首次開機會在背景下載大約 720 MB 的 Python venv 與 Chromium。整個過程中對話介面都可以使用，只有影片產製流程需要等待。

### 步驟四：把 tunnel 裝成獨立的 release

tunnel 刻意**不**屬於任何 agent release：一個 cloudflared 擋在所有 agent 前面，而升級其中一台 agent 不該有能力動到它。

```bash
helm upgrade --install pi-tunnel ./charts/pi-agent \
  --namespace pi-agent-<team> \
  --set agent.enabled=false \
  --set fullnameOverride=pi-tunnel \
  --set cloudflare.enabled=true \
  --set cloudflare.tunnelId=<tunnel-uuid> \
  --set cloudflare.existingCredentialsSecret=pi-agent-cf-creds \
  --set-json 'cloudflare.extraIngress=[{"hostname":"pi-agent-<team>.example.com","service":"http://pi-agent.pi-agent-<team>.svc.cluster.local:30142","originRequest":{"connectTimeout":"30s","httpHostHeader":"localhost"}}]'
```

接著告訴 agent 哪個 tunnel 可以連它 — tunnel 一旦搬走，chart 依 release 名稱產生的那條 selector 就誰也對不上：

```bash
helm upgrade pi-agent ./charts/pi-agent -n pi-agent-<team> --reuse-values \
  --set 'networkPolicy.extraCloudflaredApps[0]=pi-tunnel-cloudflared'
```

### 步驟五：驗證

```bash
kubectl -n pi-agent-<team> rollout status deploy/pi-agent --timeout=10m
helm test pi-agent -n pi-agent-<team> --logs
```

smoke test 是唯讀的：它經 nginx sidecar 向 pi-web 要 `/api/home`，預期 200。它最多重試 150 秒，因為 k3s 的 NetworkPolicy 實作需要幾秒鐘才會放行一個剛建立的 Pod。

> 在 `networkPolicy.enabled=true` 的情況下，`helm test` 需要 `networkPolicy.allowHelmTest=true`（chart 預設值）。這個值在 `values/woow-k3s/*.yaml` 裡是**關閉**的 — 原因見「已知限制」。

### 步驟六：以 Cloudflare Access 保護每個主機名稱

1. 開啟 **Cloudflare Zero Trust > Access > Applications**
2. 為每個主機名稱各新增一個 **Self-hosted** 應用程式
3. 掛上一條 **allow** 政策，使用電子郵件白名單或你的 IdP 群組
4. **不要**掛 IP-bypass 政策 — agent 本身是一個沒有任何認證的 root shell

### 卸載 — 資料會留下

```bash
helm uninstall pi-agent -n pi-agent-<team>
```

Deployment、Service、ConfigMap 與 NetworkPolicy 會消失。PVC 與 chart 建立的每一個 Secret 都會留下，因為 `keepOnUninstall` 是 `true`；之後用同樣名稱 `helm install` 會把它們接回來。刪掉資料是另一件必須刻意去做的事：

```bash
kubectl -n pi-agent-<team> delete pvc pi-agent-data   # 不可逆
```

### 接管既有 release，或搬移 release

woow-k3s 上這六個 release 都已經由 Helm 管理，所以接管就只是帶著正確 values 的 `helm upgrade` — 而且它應該什麼都不會重啟。執行之前先證明這件事：

```bash
CONTEXT=woow-k3s NAMESPACE=pi-agent-woow scripts/check-drift.sh   # 離開碼 0 = 沒有漂移
```

如果某個 release 是要從 `kubectl` 管理的物件接手，升級時再加上 `--take-ownership`。有兩件事即使功能沒變也會讓 Pod 重啟，請先確認：

- **chart 版本。** `helm.sh/chart` 在這裡是 pod template 的標籤，而 nginx／cloudflared 兩個 ConfigMap 也帶著它，所以它們的 `checksum/*` annotation 會跟著動。停在舊 chart 版本的 release，升到目前版本**一定**會重啟。
- **`persistence.size`。** 只能變大。values 裡的數字比實機 PVC 小，升級會直接失敗。

---

## 設定指南

### 1. 供應商設定

在網頁介面中前往 **Models**。新增供應商、貼上 API 金鑰，並挑選要開放的模型。pi-web 會把結果寫入磁碟區上的 `/data/pi-agent/models.json`。

請優先使用 `modelOverrides{}` 而不是直接寫一筆 `models[]`：一筆 `models[]` 項目會完全取代上游型錄中的對應項目，這會靜默地把成本欄位歸零，並把上下文視窗截短成預設值。

### 2. 技能

```bash
# From the browser terminal, or any shell on the volume
mkdir -p /data/pi-agent/skills/my-skill
cat > /data/pi-agent/skills/my-skill/SKILL.md <<'EOF'
---
name: my-skill
description: Use when the user asks to do X. Write this imperatively — it is the exact string the model sees.
---

# Procedure
1. ...
EOF
```

探索是即時的。真正決定觸發時機的是 `description`；描述中若含有太過通用的詞彙，會導致過度觸發。

### 3. 值得知道的 chart values

| 設定值 | 預設 | 說明 |
|---|---|---|
| `networkPolicy.enabled` | `true` | 阻擋叢集內部橫向存取；請保持開啟 |
| `networkPolicy.blockedCIDRs` | pod、service、node、metadata | 請依你的叢集網段調整 |
| `videoPipeline.enabled` | `true` | 首次開機約 720 MB 下載，於背景執行 |
| `videoPipeline.reset` | `false` | 一次性操作：清掉 venv 與 Chromium，之後請改回 |
| `persistence.storageClassName` | `longhorn` | 必須可跨節點搬移。`nfs-data` 在 woow-k3s 根本不存在，只會讓 PVC 卡在 Pending |
| `persistence.size` | `20Gi` | 只能變大 — 比實機 PVC 小就會讓升級失敗 |
| `keepOnUninstall` | `true` | uninstall 時保留 PVC 與 chart 建立的 Secret |
| `agent.enabled` | `true` | 設 `false` 會渲染成只跑 tunnel 的 release |
| `cloudflare.enabled` | `false` | tunnel 應該自己一個 release |
| `networkPolicy.allowHelmTest` | `true` | 讓 smoke Pod 穿過 policy；實機的 instance values 是關閉的 |
| `ttyd.existingSecret` | `""` | 優先於 `ttyd.password` — 可讓憑證不出現在渲染後的 manifest 中 |
| `cloudflare.replicas` | `2` | 單一 tunnel Pod 會成為兩個主機名稱共同的單點故障 |
| `podSecurityContext.runAsUser` | `0` | 參見安全機制 — 改用非 root 需要對既有磁碟區做一次 chown |

---

## 安全機制

### 這套部署確實有強制執行的項目

| 控制項 | 狀態 |
|---|---|
| 每個主機名稱前面都有 Access 把關 | **在 woow-k3s 上並不一致。** 只有 `pi-agent-woow-k3s-3` 在 Cloudflare Access 後面；其餘四台只靠 NPM Basic Auth，而 `pi-agent-npm`（NPM 自己的管理介面）前面什麼都沒有、直接回 200。以實際請求驗證，2026-09 |
| ttyd basic auth | 已強制執行；密碼為空時容器拒絕啟動 |
| NetworkPolicy ingress | 只有 tunnel Pod 能連到應用；直接以 Pod IP 存取會被擋下 |
| NetworkPolicy egress | 允許連外網際網路；Kubernetes API、service CIDR、pod CIDR 與節點網路全部封鎖 |
| ServiceAccount token | 不掛載（`automountServiceAccountToken: false`） |
| 憑證檔案權限 | 每次開機都設為 `0600` |
| Worktree 邊界 | REST 的檔案／git 介面會對允許的根目錄同時做字面路徑檢查**與** realpath 檢查 |

### 它沒有做到的事

以下這些是代理上游本身的性質，不是設定失誤，也正是這個套件**尚不適合用於不受信任或多租戶場景**的原因：

- **沒有沙箱，也沒有核准關卡。** `read`、`write`、`edit` 與 `bash` 接受容器內的任意絕對路徑。`@earendil-works/pi-coding-agent` 裡完全找不到 `permissionMode`、`canUseTool` 掛鉤，或任何核准事件。一個 session 可以改寫共用的技能登錄，而該登錄會被注入之後每一個 session 的系統提示詞。
- **代理以 root 身分執行。** 要改掉這點必須對既有磁碟區做一次 chown；這是已列管的後續工作，不是切換一個 values 就能解決的事。
- **`GET /api/models-config` 會未經認證、未經遮罩地回傳供應商 API 金鑰。** NetworkPolicy 只堵住了叢集內部的路徑；任何通過 Cloudflare Access 的使用者仍然讀得到，代理自己的 `read` 工具也讀得到。
- **這份 chart 本身不提供任何認證機制。** pi-web 每次開機都會記錄 `listening on 0.0.0.0 without authentication`。等效於 Access 的把關是硬性前提，不是選配。
- **抵抗提示詞注入是模型行為，不是被強制執行的控制項。** 測試時它守住了；但這不能被當作保證來宣傳。

在這些問題解決之前，請把它當成一個放在 SSO 之後、**供受信任團隊使用的單租戶工具**。

---

## 測試報告

一份涵蓋十個維度的審查，透過網頁介面實際跑真實對話 — 而不是做 API 斷言 — 而每一項嚴重度高於 medium 的失敗回報，都由另一位審查者獨立複驗，且該審查者的預設立場是「這份回報是錯的」。

| 維度 | 結果 |
|---|---|
| 技能 | 正向觸發、五道提示詞的反向對照、含誘餌的辨義、輔助腳本執行、格式有誤技能的優雅降級 — 在兩個模型上全數通過 |
| Session | 多輪連續性、被驅逐後從磁碟恢復、JSONL 有效、兩個並行 session 互相隔離、HTML 匯出 |
| Git 與 worktree | 以對話操作 git 的結果與基準答案逐位元組相符；允許根目錄的邊界擋下了 `..`、符號連結逃逸與 session-ID 繞道 |
| 韌性 | 約 20 場對話中 `restartCount: 0`；RSS 持平；4 路並行下延遲為 1.46 倍；中止能在 3 ms 內停下 LLM 串流 |
| 文件 | 8 次執行中零份捏造文件，包含對抗性提示詞 |
| 透過 HTTP 使用 MCP | 自行摸索完成交握；認證失敗時不編造資料；答案與基準答案完全相符 |
| 模型 | 兩個模型都能完成含工具使用的回合；在原始 SSE 歸屬中證實可於 session 中途切換 |
| 檔案 | 50 KB／2000 行的截斷從不切斷任何一行；8.9 MB 可正常處理 |
| 安全性 | **確認 3 項阻斷級問題** — 無路徑限制、叢集 egress 未受限（現已修正）、無核准關卡 |
| 文件格式 | CSV、JSON、Markdown、HTML 原生支援；XLSX/DOCX/PDF 需要把套件烘進映像檔 |

完整報告：[`docs/READINESS.md`](docs/READINESS.md)。

---

## 已知限制

- **每個 Pod 只服務單一租戶。** 一個 root home、一份共用技能登錄、一組憑證、一份 session 儲存區。
- **沒有原生 MCP 用戶端。** 代理是靠 `bash` + `curl` 扮演用戶端；重試迴圈沒有上限。
- **未設定視覺模型時只能處理純文字。** 掃描的發票與螢幕截圖無法被預設的 DeepSeek 模型讀取。
- **只有四個工具** — `read`、`write`、`edit`、`bash`。所有列檔與搜尋都是以 shell 指令執行。
- **請求上限 300 秒。** 耗時較長的轉換會在沒有最終答案的情況下被終止。
- **開著的對話無法熱重載外掛。** 修改擴充套件原始碼需要重啟 Pod。
- **Session 儲存會無上限地成長。** 沒有保留期清理工作，`/api/sessions` 也沒有分頁。
- **`helm.sh/chart` 是 pod template 的標籤。** 因此任何 chart 版號變動都會讓每個 release 重啟，所以版號先停在 0.2.4，等擁有者想要一次 rollout 時再動。把這個標籤從 pod template 拿掉才是真正的修法，而那本身也是一次性的重啟。
- **實機 release 目前還跑不過 `helm test`。** `values/woow-k3s/*.yaml` 裡的 `networkPolicy.allowHelmTest` 是 `false`，因為打開它等於在一條正在服務流量的 policy 上新增 ingress 規則。它不會重啟任何東西，只是必須是一個刻意的決定。
- **`pi-tunnel` 把憑證當成 Helm value 傳入**，所以它存在每一版 release 記錄裡。`cloudflare.existingCredentialsSecret` 才是最終樣貌，但切換過去會讓 chart 不再渲染 `pi-tunnel-cf-creds`，屬於擁有者的決定。
- **五個 agent release 的實機 values 還留著 `ttyd.password`**，而那個終端從 0.2.0 起就停用了。它不會渲染出任何東西，但下次升級時應該從 release values 移掉。已提交的 instance values 已經不含它。
- **NPM 是用 `kubectl` 而非 Helm 部署的** — 這是決定。它是五台 agent 中四台的認證閘門，而 `deploy/npm/npm.yaml` 目前仍把管理介面（port 81）開放給 `192.168.0.0/16`，並以 `pi-agent-npm.woowtech.io` 公開，前面沒有 Cloudflare Access。
- **NetworkPolicy 比需要的範圍寬。** 節點實際是 `192.168.10.21-24`，`nodeCIDRs` 卻寫整個 `/16`；ttyd 停用時 ingress 規則仍放行 7681。兩者都會改到實機物件，這次刻意沒動。
- **20Gi 的 PVC 只是宣告值** — 在 NFS subdir provisioner 上並不會被實際強制執行。

---

## 更新日誌

### chart 0.2.4 — Helm 化整理（2026-09）

- `charts/pi-agent/values/woow-k3s/`：六個實機 release 的 values（不含機密），讓叢集可以從這個 repo 重建
- `keepOnUninstall`（預設開啟）：`helm uninstall` 之後資料 PVC **與** chart 建立的 Secret 都會留下
- 預設 StorageClass 由 `nfs-data` 改為 `longhorn`；`nfs-data` 在 woow-k3s 不存在，舊的預設值只會讓 PVC 卡在 Pending
- `cloudflare.enabled` 預設改為 `false`，於是單純執行 `helm template charts/pi-agent` 會成功渲染，而不是因為缺 `tunnelId` 而失敗
- `helm test`：改成重試而非一次定生死、只跑 tunnel 的 release 不再渲染它，並由可選的 `networkPolicy.allowHelmTest` 讓它穿過 NetworkPolicy
- 新增 `scripts/check-drift.sh`、`templates/NOTES.txt`、`.helmignore`、`examples/secrets.example.yaml` 與 chart `icon`
- CI：helm 3.19.5、對每一種 values 組合做 lint 與 render、`kubeconform -strict`、驗證必填值與 `keepOnUninstall` 行為真的成立、掃描是否提交機密，並且不再讓 bot 推送到 `main`
- 移除 `values-woow.yaml` 與 `deploy/rendered/`：兩者描述的 tunnel 與 StorageClass 從 0.2.0 起就沒有任何實機 release 在用

### v0.1.0 (2026-08)

- 首個 k3s 套件版本：映像檔、Helm chart、本地管理的 Cloudflare Tunnel、CI 建置與 chart 渲染
- `pi` 啟動器與建置期斷言 — 瀏覽器終端首次能夠驅動代理的 TUI
- ttyd 改為同 Pod sidecar，取代原本的 `kubectl exec` 終端及其 exec RBAC
- 在 CLI 的寫入位置與 pi-web 的讀取位置之間建立技能路徑橋接
- 影片工具引導改為背景執行，不再阻塞啟動
- NetworkPolicy 預設開啟；ingress 限縮為只允許 tunnel，叢集網段從 egress 中排除
- 針對 CJK 路徑靜默損壞的建置期修補
- 憑證檔案於每次開機強制設為 `0600`

---

## 技術支援

- **問題回報：** [GitHub Issues](https://github.com/WOOWTECH/Woow_k3s_pi_agent_package/issues)
- **上游附加元件：** [Woow_ha_pi_agent_add_on](https://github.com/WOOWTECH/Woow_ha_pi_agent_add_on)
- **信箱：** woowtech@designsmart.com.tw

---

## 授權

本專案採用 **MIT 授權**，與上游附加元件一致。

隨附的軟體各自保留原有授權：`@agegr/pi-web`、`@earendil-works/pi-coding-agent`、`ttyd`、`cloudflared`、`ffmpeg` 與 `rclone` 均受各自上游條款規範。

---

<p align="center">
  <sub>由 <a href="https://github.com/WOOWTECH">WOOWTECH</a> 用心打造 &bull; 基於 k3s</sub>
</p>

## 不含影片工具的精簡版（`VIDEO_TOOLS=0`）— PaaS 版的基底

- **改了什麼。** Dockerfile 多一個建置參數 `VIDEO_TOOLS`（預設 `1`，套件跟以前完全一樣）。設成 `0` 時不裝 ffmpeg、`fonts-noto-color-emoji`、Chromium 共用函式庫那組（`libnss3 … libatspi2.0-0`）與 rclone。兩種都保留 python3/venv/pip 與 `fonts-noto-cjk`＋fontconfig（文件／PDF 工具處理中文也要用）。跟 Podman 映像的 `VIDEO_TOOLS` 是同一個開關。
- **為什麼。** PaaS 的 chart 一律 `videoPipeline: false`，這些工具在租戶上從來不會執行。本變更的試建（amd64，`docker image inspect`）：完整版 3,312,052,038 bytes，與 main `e05162e`（3,312,044,878）相同；精簡版 2,763,617,837 bytes，**少 523 MiB（16.6%）**。已安裝的 Debian 套件從 1,162 MiB 降到 609 MiB。
- **映像內的紀錄。** 環境變數 `PI_VIDEO_TOOLS_BUILT` 與 label `io.woowtech.pi-agent.video-tools` 記著這個值。`0` 的映像上，`pi-web-start.sh` 就算 `VIDEO_PIPELINE_ENABLED=true` 也不啟動影片工具引導（記錄 `video pipeline skipped`），與 Podman 相同。
- **CI 與發布。** `build.yml` 手動執行多一個 `variant`（`full`／`slim`，預設 `full`）；push 與 tag 建置照舊是完整版。精簡版有自己的 concurrency 群組與快取 scope（也讀完整版的快取），候選 tag 以 `slim-` 開頭。發布程式只把精簡版候選寫到 `main-slim`、`latest-slim`（release tag 則是 `X.Y.Z-slim`、`X.Y-slim`、`X-slim`），絕不寫 `main`／`latest`，而且 label 必須與 variant 相符。每個候選都要通過新的 `video-tools:<平台>` 驗收：`tests/image-video-tools.mjs` 檢查套件組，並跑真的 `pi-web-start.sh`（精簡版帶 `VIDEO_PIPELINE_ENABLED=true` 必須記錄 `skipped`、不建 venv；完整版帶 `false` 必須記錄 `disabled`）。
- **內部 k3s 機器**（`charts/pi-agent`，`videoPipeline.enabled: true`）照舊用完整版 `main`，沒有任何改變。
- **PaaS。** `woow-paas/paas-odoo-ci` 的衍生映像（`pi-agent/Dockerfile`）把 `ARG BASE` 改成發布後的 `main-slim` index digest。它的文件／PDF 層（python3-docx、openpyxl、pypdf、reportlab、poppler-utils、fonts-wqy-microhei、bzip2）會自己裝上需要的相依套件。

## Agent Connect 啟動回饋與 AI 帳號 store — 與 HA 0.15.42、Podman 0.12.0-r15 相同的檔案

- **設定 → Agent Connect 啟動中每秒查一次狀態**（原本每次回應後再等 3 秒），最長仍是 120 秒，確認啟動後立刻停止查詢。照 2026-12-23 在 pi1 實測的時間線，「服務已啟動」平均早約 1.4 秒出現。
- **啟動失敗時說明原因**：依外掛自己的錯誤代碼用白話說明（例如 DAEMON_IDENTITY_UNSAFE），不再只寫「請查看外掛紀錄」。bridge 只傳出代碼與時間（`errorCode`、`errorAt`），而且只放行外掛自己的代碼；Node 或系統代碼一律顯示為 RUNTIME_FAILED。上一次啟動留下的錯誤不會讓這次啟動提早結束。
- **外掛沒有排程啟動時**（例如 Agent Connect 0.1.28 遇到 0.11.2 時代留下的停止紀錄）立即說明，不再等 120 秒。映像現在內建 Agent Connect 0.1.29 與 Omnigent 0.3.44，外掛本身也修好了這種情況（見下一節）。
- **AI 帳號**：`store.mjs` 換成 Podman／原生版的同一份檔案（多了 `linkPolicy`／`containRoot`／`claudeCredentials` 選項）。本映像不傳這些選項，登入、切換、登出的行為不變。
- **Pi Web lock（npm audit）**：建置時的 `npm audit --audit-level=high` 從 2026-12-22 起擋下 4 個新公布的 high（es-toolkit GHSA-mc5p-3gj7-h877；parse5 GHSA-wp8c-jm64-5g84，經 hast-util-raw／hast-util-from-html）。原始碼 patch 的 package-lock 只在原本的版本範圍內更新三個套件（es-toolkit 1.54.0、hast-util-raw 9.2.2、hast-util-from-html 2.1.0，後兩者改用 parse5 8.1.1），`package.json` 不變；現在 0 個 high／critical。lock（`8b3c096d…`）與 `patches/patch-omnigent-settings.mjs` 重建後的 pin 都與 HA 0.15.42 相同；HA 的 CI 用這份 lock 建置並跑嚴格的設定頁 patch。
- `app.js`、`bridge.mjs`、`store.mjs` 與 Podman 0.12.0-r15 位元組相同。測試：`tests/paseo-settings-page.test.mjs`（假時鐘，8 項）與 `tests/ai-accounts-contain.test.mjs`（7 項）加進兩份 CI 清單；`tests/connect-paseo.test.mjs` 換成 Podman r15 的版本；`tests/paseo-settings-browser.mjs` 用 Chromium 重播時間線（需要預先裝好的 Playwright，不進 CI）。租戶要等新的根映像、PaaS 映像與 chart 上線後才會看到。

## Agent Connect 0.1.29 — 啟動不再卡住、失敗帶代碼、語音聽寫預設關；配對 Omnigent 0.3.44

映像把 [Agent Connect](https://github.com/WOOWTECH/pi-paseo-plugin/releases/tag/v0.1.29) 0.1.29（source `d6952702252477412e26e3ab7f3ee6bd8d892b7f`）和 [Omnigent 插件](https://github.com/WOOWTECH/pi-omnigent-plugin/releases/tag/v0.3.44) 0.3.44（source `22fd01dd5ba51f884ed5ed6b56374444231432ab`）配成一對；官方 Paseo 0.18.1 改跑 runtime `0.18.1-r1-650ff47586d4`。細節見 [docs/AGENT_CONNECT_0.1.29_PAIR.md](docs/AGENT_CONNECT_0.1.29_PAIR.md)。

- **先停止再啟動不會再停在「啟動中」**；舊版留下、多了群組權限的 daemon 身分檔會修正成 0600（以前會以 DAEMON_IDENTITY_UNSAFE 拒絕）。狀態帶外掛的 `errorCode`，設定頁用白話顯示原因。
- **語音聽寫預設關閉**；使用者自己設過的值保留。
- **升級（pod 重啟）：** 舊 pod 的 daemon 會跟著 pod 結束；原本是開著的 Agent Connect 會自己在新 runtime 上再啟動，大約在容器啟動後 16–17 秒（k3s 上不會出現 `RESTART_REQUIRED`）。在那之前打開的設定頁會一直顯示「已停止」，重新整理才會更新；這時按「啟動服務」會併入同一次啟動。身分、配對、工作區、Tasks 與設定都保留；退回含 0.1.28 的映像會回到 runtime `0.18.1-r1-5c179b2ea977`。
- **pod 重啟後第一次啟動不再隨機失敗。** 舊 pod 會在 volume 上留下 `paseo.pid`，新容器裡的程序可能剛好拿到同一個 PID，外掛就把它當成不是自己的 daemon（DAEMON_NOT_OWNED／COMMAND_FAILED／DAEMON_UNREACHABLE，12-23 試跑約半數的第一次啟動）。`pi-web-start.sh` 在任何東西啟動 Paseo 之前把這個檔案移到旁邊（`pi-paseo-boot-pid.mjs`，只改名、不刪除）；只要有 Paseo 程序在跑或任何一項無法確認，就不動它。試跑：重啟後第一次按「啟動服務」40 次都成功（中位數 8.78 秒），沒有這一步時 10 次只成功 4 次。沒有這一步的映像仍有這個問題。
- **建置稽核：** 0.1.29 的 runtime lock 固定 parse5 8.1.1、hono 4.13.28、cross-spawn 7.1.2。用 0.1.28 時 Paseo runtime 的稽核閘會擋下 parse5 GHSA-wp8c-jm64-5g84；現在報告是空的，也不再接受任何例外（cross-spawn 的例外只留給共用 runtime）。
- **兩個插件一起換。** Omnigent 0.3.44 接受 Agent Connect 0.1.29 與 0.1.28；映像同時安裝兩者，退回時也一起退回。

## Pi Web 0.12.0 — 與 HA 外掛、Podman 映像相同的 Pi Web、設定頁閘道與設定頁

映像現在跑的就是 Home Assistant 外掛和 Podman 映像（Podman 0.12.0-r11）在跑的那一套：

- **Pi Web 0.12.0，從原始碼建置**（`agegr/pi-web` v0.12.0，commit `894e1a28dbeeb7b457c7712e495d975fe9927b89`），套同一份審過的補丁（Next 16.4.6），建置根也相同（`/opt/piweb-source/package`），三邊共用同一份編譯結果與釘選。不再套 Omnigent 插件給 Pi Web 0.10.0 用的 combined adapter。Pi SDK 由 adapter 的 1.4.0 回到 0.12.0 鎖定的 1.1.0；兩版寫出的對話與 `auth.json` 格式相同，既有資料卷照常可讀。
- **Pi Web 前面多一層設定頁閘道。** `pi-web-start.sh` 最後改為 `exec node /usr/local/lib/pi-connect/launch.mjs`。閘道佔 `PORT`（30141），設定 → Agent Connect、Omnigent、**AI 帳號** 由 agent 目錄裡各自的 socket 提供；其他請求（含 WebSocket）轉給 `127.0.0.1:30143` 上的 Pi Web（`PI_WEB_UPSTREAM_PORT`；30142 是 nginx sidecar 的埠）。seed 與官方 git 釘選的搬移照舊先跑。
- **AI 帳號**（存多個 Claude Code／Codex 登入、一鍵切換）只有 `PI_AI_ACCOUNTS_ENABLED=true` 才開。root chart 預設關（`piWeb.aiAccounts.enabled: false`）：這個映像以 root 執行，nginx 也沒有自己的登入。關閉時分頁只顯示固定的「沒有開啟」說明頁，不讀也不寫任何東西。 PaaS 租戶不受這一版影響：PaaS 映像（`paas/image`）仍以 root 映像 0.3.24 為底；之後改用這一版為底時，PaaS chart 必須設 `PI_AI_ACCOUNTS_ENABLED=true`，否則租戶的 AI 帳號分頁會變成「沒有開啟」說明頁。權杖是空的 Claude Code／Codex 登入檔一律當成沒登入（與 HA 0.15.39、Podman 0.12.0-r12 同一修正）。
- **啟動順序與 HA、Podman 相同：** 先還原 Agent Connect、再啟動 Pi Web，所以 Agent Connect 啟動慢時，Pod 第一次回應 `/api/home` 也會跟著晚（chart 的 startup probe 約可等 310 秒）。之前 Pi Web 是獨立啟動的。
- **HA／Podman 已有的修正一併帶進來：** 預覽模式 ID 每次啟動都在私有的 `/tmp/pi-web-preview` 重新產生（之前所有租戶共用映像裡建好的同一組 ID）、外掛快取改成每個資料夾一份（修正切換供應商卡住）、中日韓路徑修正、ChatGPT 裝置 ID。
- **`pi-omnigent`** 改為 Podman 的白名單 wrapper：拒絕 `install-ui`、`activate`、`install-host`、`launch-web`（插件自己那套 Pi Web 0.10 安裝）。
- **Chart：** 新增 `piWeb.upstreamPort`（預設 30143；等於 `piWeb.port`、`nginx.port` 或 `ttyd.port` 時拒絕產生）與 `piWeb.aiAccounts.enabled`（預設 false）。`helm test` 也會經由 nginx 檢查三個設定頁。

## Agent Connect 0.1.28 — 官方 Paseo 0.18.1，配對 Omnigent 0.3.43

映像把 [Agent Connect](https://github.com/WOOWTECH/pi-paseo-plugin) 0.1.28（source `5f93b865a63a64bbacbdd9a0401c96575d726111`）和 Omnigent 插件 0.3.43（source `90a8fb6f21224bfef494fb4db9111016a9340c82`）配成一對，執行官方 Paseo 0.18.1（runtime `0.18.1-r1-5c179b2ea977`）。細節見 [docs/AGENT_CONNECT_0.1.28_PAIR.md](docs/AGENT_CONNECT_0.1.28_PAIR.md)。

- **Paseo 0.18.1 首次啟動。** 還在執行的 0.17.5 daemon 會繼續服務並回報 `RESTART_REQUIRED`，停止再啟動後才換版。daemon 身分、配對、工作區、Tasks 和設定都會保留。
- **關著的 Paseo 維持關著。** 從 Agent Connect 0.1.4–0.1.23 升級時，不會再把主機原本關掉的 Paseo 打開（pi-paseo-plugin #29）。
- **兩個插件一起換。** Omnigent 0.3.43 只接受 Agent Connect 0.1.28；映像會同時安裝兩者，退回時也一起退回。

## Agent Connect 0.1.27-rc.3 — 官方 Paseo 應用程式、完整 Better Paseo 內建外掛與 daemon 0.17.5-r3

此協同候選將 [Agent Connect](https://github.com/WOOWTECH/pi-paseo-plugin) 0.1.27-rc.3（source `88857bd86a4bf982aef6d85122f16b7d4a03d009`）與 Omnigent 插件 0.3.42-rc.3（source `828d136eca97f9f985250b14be3e43715ec2bf4d`）配成精確組合，官方 Paseo 為 0.17.5（runtime `0.17.5-r3-8664f2c3f8f5`）。產品管理的 Better Paseo 1.7.0 使用 smart commit `2b012f9f91377908c75b076c40a5917c712b66aa` 的完整 builtin（SHA-256 `ecfd6599fead8aab92a06c12123230c2df76c70ae211b24e5dd0f301e8e4fa2d`）；Tasks 預設開啟，聊天增強與自動更新關閉。RC 套件尚未發布，這也不是已建置或發布的根映像。在已驗收根映像取得真實 index digest 前，PaaS BASE 維持原值；之後 PaaS 才以該精確 `tag@sha256` 建置獨立衍生映像。詳見[映像發布流程](docs/IMAGE_PUBLICATION.md)。

- **Paseo 選項改開官方應用程式。** 選擇 Paseo 目標時，設定 → Agent Connect 會在 <https://app.paseo.sh/#offer=…> 開啟並配對，就像 Woowtech Smart 與 Apporo Smart 目標各自開啟自己的網站。配對不再等待網頁 client，Pi Web 內建的 `/paseo-web` 路由也已移除。
- **曾透過舊版 `/paseo-web` 配對的瀏覽器需要再配對一次。** 到設定 → Agent Connect 產生新的配對連結並開啟即可。host 身分、各供應商登入與既有 agent 都不變。
- **租戶需要重啟映像。** 執行中的 Pod 在換用新映像並重啟之前，行為維持舊樣子。重啟後 Agent Connect 第一次啟用時，會從自己的狀態目錄（`pi-paseo/web-client`，約 28 MiB）移除舊 client 的副本；開機 seed 不需要、也不會重建這個目錄。
- **建置。** 映像不再下載、內建或預置修正版 Paseo Web（已移除 `scripts/prepare-paseo-web.mjs`、`pi-paseo-web-seed.mjs`、`PI_PASEO_WEB_ARCHIVE` 與 `tests/paseo-web-offline.mjs`）。
- **PID 檔相容性（0.1.21）。** daemon 目錄為擁有者私有的 `0700` 時，允許群組可寫的 PID 檔（上游在 umask `002` 下可能建立這種檔案）。仍核對擁有者、一般檔案、單一連結與私有身分證明；不接受所有人可寫的 PID 檔。
- **「允許代理彼此協作」（0.1.22）預設關閉。** 開啟 `daemon.mcp.injectIntoAgents` 後，代理可建立並操作其他代理、終端機與排程，切換權限模式並批准權限請求；終端機可不經確認直接執行指令。變更只影響新對話，關閉不會移除既有代理的工具或取消排程；要立即重設，須停止再啟動 Agent Connect 並檢查排程。這個開關不是沙盒。
- **Omnigent 維護拒絕原因（0.3.36–0.3.37）。** `MAINTENANCE_PRESERVATION_REQUIRED` 增加固定格式的 `reason`。`unsafe-source-file` 可指出 SDK 原始檔有硬連結；復原提示為 `repair --update`，以複製模式重裝受管理 SDK，再驗證維護保留功能。
- **Paseo 0.17.5 首次啟動。** 仍在執行的 0.11.2 daemon 繼續服務並回報 `RESTART_REQUIRED`，停止再啟動才換版。新版本依 0.17.5 規則轉換語音／OpenAI 設定；若回報 `CONFIG_INCOMPATIBLE` 或 `CONFIG_CORRUPT`，先修正再停止舊 daemon。同一個 daemon home、身分、登入與對話資料保留；容器換版則先結束舊程序再啟動。
- **Smart relay 相容性。** 選 Woowtech Smart 或 Apporo Smart 時，每次啟動設為 `daemon.relay.requireProtectedSecurity=false`。執行中若又開啟，配對回報 `PAIRING_SECURITY_UNSUPPORTED`；Paseo 目標維持用戶端選擇。Smart 品牌 relay 的實際配對仍須驗收。
- **終端機清理與磁碟。** 映像內建 procps `ps`，供 0.17.5 的獨立終端機 worker 核對程序；不相容的 `ps` 可能留下背景工作。即使 HOME 留著 0.11.2，也使用 `/opt/woow/pi-paseo-runtime` 的預建 runtime，遷移無須執行 runtime `npm ci`。每個 runtime 安裝後約 0.7 GB，新舊並存約 1.3 GB；自行覆寫 runtime 目錄仍可能需要安裝。詳見[預設值、退回限制與儲存空間](docs/AGENT_CONNECT_CANDIDATE.md#2026-11-25--paseo-0174-and-the-complete-upgrade)。

## 預裝 Claude Code 與 Codex（0.3.24）

映像內建官方 **Claude Code 2.1.296** 與 **Codex 0.162.1**（amd64、arm64），用這個映像建立的 Pi Agent 都能在 Pi Web 終端直接執行 `claude`、`codex`。
- **版本鎖定：** 版本與完整性雜湊來自 `cli-runtime/{claude,codex}/package-lock.json`，和 Home Assistant add-on 的鎖檔逐位元組相同。安裝在 `/opt/pi-clis/{claude,codex}`（各自一層），連結為 `/usr/local/bin/claude`、`/usr/local/bin/codex`；用不到的 musl 版 Claude 已移除。
- **共享：** 內建的 shared runtime 開機時會找到兩個 CLI，把 Pi 的技能（在 `~/.claude/skills`、`~/.codex/skills`、`~/.agents/skills` 建符號連結）與 Pi Web 的全域 MCP（在 `~/.claude.json`、`~/.codex/config.toml` 加一個 `pi_shared_runtime`）共享給它們。
- **驗收：** `tests/image-cli-sharing.mjs` 在離線的一次性驗收容器裡證明這件事，內容包括版本、Claude 與 Codex 看得到 Pi 的技能、兩個 CLI 都列出這條橋接，透過它呼叫 Pi Web 全域 MCP 工具有正確回應，以及 Claude、Codex、Pi 三方同時呼叫也都成功。
- **登入：** 兩個 CLI 仍要各自完成官方登入（`claude auth login`、`codex login`）。不複製任何提供者 token，租戶開機時也不下載任何東西。
- **大小：** 每個架構約多 680 MB（未壓縮；Claude 246 MB、Codex 432 MB）。
- **PaaS：** PaaS 衍生映像不再自行安裝一份，改用這裡的 CLI。

## Omnigent 0.3.31（0.3.23）

映像固定使用 [Omnigent 插件 0.3.31](https://github.com/WOOWTECH/pi-omnigent-plugin/releases/tag/v0.3.31)；Paseo 0.1.15 與 Pi Web 補丁不變。

- **設定 → Omnigent 打開更快**（之前在正式租戶實測約 4 秒）：引擎版本檢查的快取由 15 秒改為 10 分鐘（換掉或移除引擎仍會立刻重新檢查）；已登入時，狀態與模型清單同時讀取，不再一前一後。
- Pi 模型清單為空時仍會執行 `pi update --models`，但頁面最多等 5 秒；刷新在背景完成，下次讀取就看得到模型。

## Omnigent 0.3.30 與 Paseo 0.1.15（0.3.22）

映像固定使用 [Omnigent 插件 0.3.30](https://github.com/WOOWTECH/pi-omnigent-plugin/releases/tag/v0.3.30) 與 [Paseo 插件 0.1.15](https://github.com/WOOWTECH/pi-paseo-plugin/releases/tag/v0.1.15)，並在 Pi Web 啟動前把官方插件的 git 釘選改成映像內建版本（見下一節）。

- **Omnigent 0.3.30**：換插件來源（git 釘選、映像內建、npm）時保留已核准的登入；設定 → Omnigent 會顯示每個問題代碼的原因與下一步（主機被別的帳號佔用時，先請你用擁有它的帳號登入，`reset-id` 留到最後）；啟動器記錄的 Pi Web 不見時，自動改用可用的 `pi-web`；這個映像已有原生設定頁，`install-ui` 會略過、不影響 Paseo 安裝；新增 `pi-omnigent doctor [--fix]` 與 `pi-omnigent connect --password-stdin`。
- **Paseo 0.1.15**：換插件來源後 Paseo 不會再被關掉（重啟的情況 0.1.14 已修好）。
- Paseo runtime 不再帶用不到的 musl 版 Claude SDK。

## 開機時把官方插件的 git 釘選改成映像內建版本（0.3.22）

Pi Web 啟動前，映像會把 Pi `settings.json` 裡指向官方 GitHub repo（`github.com/WOOWTECH/pi-omnigent-plugin` 或 `github.com/WOOWTECH/pi-paseo-plugin`，寫法限下列幾種）的套件項目，改成映像內建的插件（`/opt/woow/pi-omnigent-plugin`、`/opt/woow/pi-paseo-plugin`）。這時還沒有任何舊插件在執行，所以這次切換不會被當成「插件被移除」：Omnigent 保留登入與引擎驗證結果，Paseo 保留使用者設定。這類資料卷升級後，不必再到 Settings → Omnigent 重新登入。

- 認得的寫法：`git:github.com/WOOWTECH/<插件>`、`git:git@github.com:WOOWTECH/<插件>`，以及 `github.com/WOOWTECH/<插件>` 的 `https://`、`http://`、`ssh://`、`git://` 網址（前面加不加 `git:`、有沒有 `user@` 都可以）；後面都可以接 `.git`、`/` 與 `@<ref>` 或 `#<ref>`。主機、擁有者與 repo 名稱不分大小寫。其他寫法，例如 `git:WOOWTECH/<插件>`、`www.github.com`、`/tree/<ref>` 網址或帶連接埠的網址，都不認得、維持原樣。
- 維持原樣、並在收據寫明原因：已停用的項目（`"extensions": []`）、比映像內建版本新的 release tag、分支／commit／沒有 ref 的釘選且已 clone 的副本不比內建版本舊（或讀不到版本）、home 專案的 `.pi/settings.json` 也列了同一個插件、同一個插件有兩個項目。
- 完全不碰：fork 與其他 repo、本機路徑、npm 來源。
- 第一次遷移前，`settings.json` 會備份成 `settings.json.pre-image-migration.bak`。備份先寫到暫存檔、寫完才出現，不會是半份；之後兩個插件的遷移都不會取代它，所以它存的是第一次遷移前的設定，不是最近一次遷移前的。每一筆改動（舊來源與新來源）與每一筆維持原樣的項目（含原因）會附加到 `omnigent-plugin/image-migration.json` 或 `pi-paseo/image-migration.json`；git 網址裡的帳密在這裡與 `image-seed.json` 都會遮蔽。沒有新內容可記的開機不寫任何檔案。
- 搬動 Omnigent 釘選的那次開機若無法把映像的 Pi Web 啟動器裝好（插件回報 `conflict`、`host-unavailable`，或直接失敗），Pi Web 可能仍經由舊插件的啟動器啟動，而那份舊插件會發現自己沒有註冊、把登入重設。所以 seed 會在 Pi Web 啟動前，把 `settings.json` 寫回該次開機前的原始位元組，在收據附加一筆 `rolled-back`（含原因代碼 `launcher-conflict`、`launcher-host-unavailable`、`launcher-error` 與被復原的改動），並以錯誤結束；下次開機會再試。seed 改寫 `settings.json` 後才失敗時也一樣復原，原因代碼是 `seed-error`（Paseo 也是）。寫不回去時，收據記 `rollback-failed`，日誌也會照實寫。`host.json` 的修正（下一項）會保留。
- 映像內建的 Omnigent 插件是生效中的插件，而 `omnigent-plugin/host.json` 仍會啟動舊插件在資料卷上建的 Pi Web 副本（`~/.local/share/pi-omnigent-web/…` 或 `~/.local/share/pi-paseo/…`），或指向已不存在的路徑時，`realWeb` 會改成映像的 `/usr/local/bin/pi-web`（`host.json` 只備份一次，存成 `host.json.pre-image-migration.bak`）。舊副本仍留在磁碟上。其他啟動器、以及 Shared Runtime 自己的 `shared-runtime/host.json` 都不會改。
- `PI_OMNIGENT_AUTO_SETUP=false`、`PI_PASEO_AUTO_SETUP=false` 也會關掉這項改寫。

內建的 Paseo runtime 不再於 glibc 版旁邊多帶 musl 版的 Claude SDK 執行檔。它的 lockfile 沒有 `libc` 欄位，所以 `npm ci` 會兩版都裝；SDK 先啟動 glibc 版，musl 版（每個架構約 230 MiB）從來不會執行。現在若缺少 glibc 執行檔或仍留有 musl 版，映像建置會失敗。

## Paseo 重啟後保留使用者設定（0.3.21）

映像固定使用 [Omnigent 插件 0.3.29](https://github.com/WOOWTECH/pi-omnigent-plugin/releases/tag/v0.3.29) 與 [Paseo 插件 0.1.14](https://github.com/WOOWTECH/pi-paseo-plugin/releases/tag/v0.1.14)。綁定仍只在 Settings → Omnigent，不建立或開啟設定對話。Paseo 插件有兩項修正：Paseo supervisor 只是被停止（容器重啟，或外掛來源改變後由新的 supervisor 接手）時不再把「停用」寫成持久狀態，所以重啟不會再把 Paseo 關掉（只有使用者在設定頁真的停用、或 Pi 停用該套件才會）；供應商模型清單為空或快取到錯誤時，登入後會重整一次，新登入不必重啟就看得到模型。

## 全新安裝（沒有任何對話）的修正（0.3.20）

映像固定使用 [Omnigent 插件 0.3.29](https://github.com/WOOWTECH/pi-omnigent-plugin/releases/tag/v0.3.29) 與 [Paseo 插件 0.1.13](https://github.com/WOOWTECH/pi-paseo-plugin/releases/tag/v0.1.13)。綁定仍只在 Settings → Omnigent。全新磁碟（沒有對話、也沒選專案）原本有三個問題，現已修正：Settings → Paseo 會回 404、無法產生配對連結（現在改由伺服器自己決定的目錄載入；客戶端指定的目錄仍必須是 Pi Web 已服務的）；首頁完全沒提 Omnigent（現在第三步以純文字指向 Settings → Omnigent，不是按鈕或連結，也不開啟對話）；Paseo 設定分頁在手機與小視窗無法捲動。映像驗收現在會在全新磁碟上、桌面與手機寬度、重啟前後都檢查這三項。

升級注意：Pi Web 執行中把固定在 git 來源的 Omnigent 插件改成本映像內建的插件路徑時，插件會要求在 Settings → Omnigent 再登入一次。受影響的只有 Pi Web 的 Settings → Omnigent 面板：它顯示「Complete server setup」，而且在重新登入前，各引擎的模型清單是空的，因為面板要確認登入後才會讀取模型目錄。主機仍是 Online，Omnigent 網頁端不受影響（已在既有租戶觀察到）。全新安裝不受影響，因為插件來源本來就是內建路徑。從下一版映像起，官方 git 釘選會在 Pi Web 啟動前於開機時切換，不必重新登入（見「開機時把官方插件的 git 釘選改成映像內建版本」）。

## Omnigent 僅於設定頁綁定（0.3.19）

映像固定使用 [Omnigent 插件 0.3.28](https://github.com/WOOWTECH/pi-omnigent-plugin/releases/tag/v0.3.28)。新安裝只在 Settings → Omnigent 綁定；啟動和重新啟動都不建立或開啟設定對話。舊版對話的中繼資料會被忽略，使用者資料仍保留。0.3.18（插件 0.3.27）會在首次啟動建立設定對話，已由 0.3.19 取代。映像及 Helm Chart 預設版為 0.3.19；已明確固定舊映像的租戶須自行升級，原有登入與配對資料保留在租戶磁碟。

## Pi 模型清單更新（0.3.17）

0.3.17 固定使用 [Omnigent 插件 0.3.26](https://github.com/WOOWTECH/pi-omnigent-plugin/releases/tag/v0.3.26)。Pi 供應商完成獨立登入後，若已授權的模型快取仍為空，下一次讀取 Omnigent 模型清單或驗證時會自動更新。

## Paseo 僅於設定頁配對（0.3.16）

映像固定 Paseo 0.1.12 與 Omnigent 0.3.25。安裝及重啟只準備背景服務，不建立或自動開啟設定對話；Paseo 由 **Settings → Paseo** 的按鈕手動配對，Omnigent 由 **Settings → Omnigent** 綁定。聊天首頁不提供 Paseo 快捷入口。既有對話、供應商登入與配對資料保留。根 Helm Chart 預設使用 0.3.16 映像；明確固定映像版本的租戶需自行升級。

## Paseo 配對更新（0.3.15）

0.3.15 映像與對應 Helm Chart 固定 [Paseo 0.1.11](https://github.com/WOOWTECH/pi-paseo-plugin/releases/tag/v0.1.11) 與 Omnigent 0.3.22。Pi Web 的配對確認頁位於 `/paseo-web/welcome`，頁面導覽時可保留私有配對資訊；Omnigent 合併介面也會將舊版 Paseo 配對連結導向該頁。Pi 的 `auth.json` 若為空白，診斷會正確顯示缺少憑證。各租戶仍須登入自己的 Claude Code、Codex 和 Pi 提供者，才能驗證模型對話。PaaS 映像與 Chart 另行定版。（內建的 `/paseo-web` client 之後已移除，見「Agent Connect 改開官方 Paseo 應用程式」。）

## Omnigent 部署套件（0.3.13）

映像內建 `@woowtech/pi-omnigent-plugin` **0.3.21**，並於 MCP 右側加入 Omnigent 設定頁，也可從 `/omnigent` 開啟。建置時會驗證公開套件與介面 patch 的 SHA-256；預設 chart 選用 `0.3.13`。0.3.21 會短暫重查原生套件狀態，避免一次讀取失敗使已連線的設定頁誤顯示停用；明確停用仍立即生效。組合介面檔案維持 0.3.20 的版本。
映像驗收會先從映像 index 驗證 amd64／arm64 各自的子 digest，再以不同參照拉取；0.3.11 的多架構驗收因 Docker 拒絕以同一本地 index 參照切換架構而未完成。

全新資料目錄會註冊插件，建立 **Omnigent 連線設定** 對話，並在尚未操作的首頁自動開啟。填入 server URL、帳號與密碼即可設定；已有明確導覽、工作或輸入時不會搶走畫面。映像不包含登入憑證、host ID 或提供者授權，只連接容器中已安裝的引擎。外部插件與明確停用、移除狀態會保留；官方 GitHub 的 git 釘選會在開機時改成內建插件（見「開機時把官方插件的 git 釘選改成映像內建版本」）。`PI_OMNIGENT_AUTO_SETUP=false` 可停用首次自動註冊與這項改寫。

Pi 啟動器保留 Omnigent 傳入的 `PI_CODING_AGENT_DIR`，讓各對話使用自己的模型目錄。PaaS 衍生映像保留鎖定的 Omnigent Python runtime；獨立 k3s 套件則由插件安裝缺少的依賴。提供者仍需要使用者自己的有效登入；能列出模型不代表已完成對話驗證。

HA add-on 另有 Pi Web 0.12 與 Supervisor/local build 發行流程，請使用該 repository 的版本。Shared Runtime 會偵測已安裝的 Claude/Codex，而不在初始化對話時下載缺少的引擎；需要安裝時由管理員明確操作。

## Paseo 部署套件（0.3.13）

*本節所述的內建 `/paseo-web` client 已移除；Paseo 選項改開官方應用程式（見上方「Agent Connect 改開官方 Paseo 應用程式」）。*

映像內建 Paseo 插件 **0.1.10**、Omnigent 插件 **0.3.21** 與鎖定的 Paseo **0.11.2** 執行套件。Pi Web 維持 0.10.0，設定順序為 MCP → Omnigent → Paseo。從 `/paseo/setup` 配對，即可使用同一 Pi Web 網域、受既有登入保護的 `/paseo-web/`。這個 client 修正串流中重新整理時的重複訊息及截斷回覆，沿用加密 relay；官方 `app.paseo.sh` 的部署另由上游管理。

建置時驗證並內建 **0.13.0-woow.1** 靜態 client archive（10,558,821 bytes；SHA256 `7e7495f70f721e96e121f76bd91573150cf91aa112143d9f4d51a3fcf9dc8bce`）。啟動時使用插件原本的安全安裝器，從映像中的 archive 離線展開到 `${PI_PASEO_STATE_DIR:-${PI_CODING_AGENT_DIR}/pi-paseo}/web-client/<sha256>`；有效快取直接重用，不再下載。持久磁碟約增加 28 MiB，映像保留 10.6 MB 壓縮檔；amd64/arm64 都明確安裝 `tar`、`gzip`、`flock`。

Omnigent 0.3.21 保留 0.3.19 的程序復原修補：在保留明確授權、啟用狀態及相同 server／host／工作區的成功連線回條時，於重啟後恢復既有 host，包含可信紀錄所指的 PID 被其他使用者程序重用的情況；不改提供者設定、不自動送出模型訊息。首次安裝、停用或取消連線後仍須明確登入，無法確認本機程序身分時拒絕恢復。上游已知限制：取消連線後明確切換至另一 server，若仍有舊程序回條，可能回報 `HOST_PROCESS_MISMATCH`；不影響同一身分的重啟恢復，詳見插件 release 說明。

新環境只註冊一次，由 Pi Web 建立或恢復初始化對話並啟動服務；升級映像管理的插件時，保留既有提供者登入、daemon 身分、設定及舊版 client 快取。映像不含登入憑證或配對密鑰。外部自行安裝的插件保留原設定，須另外升級才能使用這版 client。

Paseo 0.1.10 會保存已驗證的 daemon 程序出生資訊，並讓插件與內建 CLI 共用 Linux 程序鎖。當已驗證的舊程序消失、PID 被其他程序重用時，可恢復原服務，不會終止無關程序。執行套件修訂版為 `0.11.2-r3-6d8dbe515479`，Paseo 本體版本維持 0.11.2。新版套件尚未安裝完成時，仍可辨識並正常停止既有 r2 daemon；只更新插件而仍運行 r2 時，需在設定頁正常停止後重新啟動。缺乏可信出生紀錄的舊異常紀錄會保留，交由管理員確認。

保留已停用、移除及外部安裝的插件；官方 GitHub 的 git 釘選會在開機時改成內建插件（見「開機時把官方插件的 git 釘選改成映像內建版本」）。`PI_PASEO_AUTO_SETUP=false` 會關閉新的預設註冊與這項改寫。手動停止服務後，需在 Paseo 設定頁重新啟動。現有服務維持原版本，只有明確升級才套用。

0.3.24 起映像本身就內建 Claude Code 與 Codex（見「預裝 Claude Code 與 Codex」），PaaS 另加 Omnigent gateway；提供者仍需有效登入或 gateway 權限。預裝套件不等於對話驗證通過。HA 套件另以 ingress 整合其 Pi Web 0.12。
