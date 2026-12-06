# CaseBee 正式多人版部署手冊

## US$0 雙帳號登入驗收

用 **Render Hobby 的 Free Node Web Service＋Neon Free PostgreSQL 16**，透過 Render 配發的 HTTPS 網址提供網頁與同源 API。資料庫持久保存 Session、使用者與 Workspace。登入體驗可使用雙帳號名單，或接受經 Google 驗證的帳號。私人資料、Gmail／LINE、Webhook 與排程維持關閉。Render 的 Web filesystem 可重建，因此 Session 保存在 Neon。

- **Render** 提供 512 MB RAM、0.1 CPU，Hobby Workspace 每月共用 750 免費實例小時、5 GB outbound bandwidth 與 500 Starter 建置分鐘。閒置 15 分鐘後休眠，冷啟動約一分鐘。沒有付款方式時，流量用盡會暫停服務，建置時間用盡會暫停新建置。連 Neon 的對外流量也計入用量。若 Render 因對外流量暫停服務，先停止驗收並確認用量。短期備案是同區 Render Free PostgreSQL，需另行核准，並接受 30 天到期及無自動備份。 [Render Free](https://render.com/docs/free) · [Outbound Bandwidth](https://render.com/docs/outbound-bandwidth) · [Build Pipeline](https://render.com/docs/build-pipeline)
- **Neon** 的現行 Free 價格頁列每專案每月 100 CU-hours、5 GB network transfer 與 1 GB 儲存，閒置 5 分鐘停止運算。用盡運算或流量額度會停到下期。0.25 CU 直連最多 112 條 PostgreSQL 連線，105 條可用於應用程式，驗收版 API pool 上限 3 條，閒置及連線等待各 10 秒。建專案時以 Console 實際 Free 額度為準，保留無付款方式及 Free 設定。 [Neon Pricing](https://neon.com/pricing) · [連線限制](https://neon.com/docs/connect/connection-pooling)

### 發布候選版範圍

- 發布分支 `release/google-login-acceptance-v1` 包含 Node API、Web、共用套件、lockfile、Migration 001～011、環境變數範例與部署文件。
- 本輪新驗收程式、Demo 資料修改、驗收截圖與 `docs/27-linking-browser-acceptance.md` 的變更保留在開發工作樹。Render 使用編譯後的 Node 入口，對外靜態檔僅來自正式 `apps/web/dist`。正式 build 不載入 Demo 案件資料，也不發布本機 Acceptance 頁、測試 fixture 或 seed SQL。
- 推送與手動部署前，由維護者核准準備好的 Git SHA。

### 先準備版本與 Google Client

1. 審查要釋出的 Git 版本，納入目前仍在工作樹內的 Auth、Migration 及本次變更。選定 Render service name，在建立畫面確認實際配發的 hostname。首次按下 Deploy 會啟動部署，請將這一步留到資料庫及 Google Client 準備完成後。
2. 在 Google Cloud 的 Google Auth Platform 建立驗收用專案與 **Web application** Client。Branding 填應用程式名、使用者支援信箱與開發聯絡信箱。Audience 設 External／Testing，填兩個驗收帳號。Data Access 只配置 `openid email profile`。Authorized JavaScript origins 留空，Authorized Redirect URI 填 `https://<實際服務名>.onrender.com/api/auth/google/callback`。若實際主機名不同，同步更新 Client 與下方三項 URL。若 Console 要求已驗證的網域並拒絕此 hostname，先停止上線；可改用已擁有且可驗證、無新增成本的子網域。 [Google Redirect URI 規則](https://developers.google.com/identity/protocols/oauth2/web-server#uri-validation) · [Google 網域驗證](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)
3. 將兩個確切帳號 email 填入 Render 的 `CASEBEE_GOOGLE_ALLOWED_EMAILS`。建議使用兩個 Gmail 帳號，也支援 Google Workspace 的已驗證帳號。CaseBee 在既有驗簽、state、PKCE、nonce 驗證後才接受名單中的地址，且要求 Google 對該地址具權威性。帳號仍以 Google 的 `sub` 作為識別。Google Testing 對基本身分 scope 有名單例外，實際限制由 CaseBee 執行。 [Google Testing 範圍](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview) · [Google 身分欄位](https://developers.google.com/identity/sign-in/web/backend-auth)

### Neon 建庫與權限

1. 經核准後建立全新 Free PostgreSQL 16 專案，選和 Render 接近的區域，從空庫驗收。從 Neon Connect 選 **Direct connection**，資料庫擁有者的 URL 只在受控終端執行 Migration。確認 URL 指向驗收庫，並用 `sslmode=verify-full` 驗證 TLS 憑證與 hostname。001 → 011 的編譯指令和 checksum 檢查見下方正式手冊。Migration 使用 session-level advisory lock，請用 direct endpoint。
2. 使用擁有者連線套用 001～011 後，於 `psql` 建立執行角色。以下為**登入驗收專用**權限，客戶、案件、訊息、平台與 migration ledger 都不授權。Neon Console 或 API 建立的 role 會加入 `neon_superuser`，此處用 SQL 建角色。

   ```sql
   CREATE ROLE casebee_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
   \password casebee_app
   GRANT CONNECT ON DATABASE casebee TO casebee_app;
   GRANT USAGE ON SCHEMA public TO casebee_app;
   GRANT SELECT, INSERT, UPDATE ON public.users, public.workspaces, public.sessions TO casebee_app;
   GRANT SELECT, INSERT, DELETE ON public.auth_oauth_states TO casebee_app;
   ```

3. 用 API 角色直連確認 `current_user`、`rolsuper=false`、`rolbypassrls=false`、無高權限 membership、無 schema CREATE、無 migration ledger 和租戶業務表寫權限，並核對下方 RLS 查詢。Render 的 `DATABASE_URL` 只放這個 API 角色的 direct URL，使用 `sslmode=verify-full`。同一個 Node 程序已有連線池，兩人驗收不必使用 `-pooler` 端點。 [Neon Role 權限](https://neon.com/docs/manage/roles) · [Neon TLS](https://neon.com/docs/connect/connect-securely)

`psql` 用 `PGSSLROOTCERT` 指向作業系統的 CA bundle，例如 Debian／Ubuntu 的 `/etc/ssl/certs/ca-certificates.crt`，以 `\conninfo` 確認 TLS。Neon proxy 終止 TLS，因此雲端 PostgreSQL 的 `pg_stat_ssl` 無法代表客戶端連線。透過安全輸入提供擁有者密碼或 URL。

### Render 設定與現場驗收

選 **Hobby／Free／Native Node**。Root Directory 留空，關閉 Auto-Deploy 與 PR Preview，Node 選目前的 24 LTS 修補版。保持無付款方式；如果平台要求付款方式或顯示費用，停止操作。使用如下命令。Health Check Path 填 **`/healthz`**，它不查資料庫，以免定期探針阻止 Neon 休眠。需要診斷時手動查 `/api/health`。 [Render Web Services](https://render.com/docs/web-services) · [健康探針](https://render.com/docs/health-checks)

```sh
# Build
npm ci --include=dev && VITE_API_BASE_URL='' VITE_DATA_ACCESS_ENABLED=false VITE_WORKSPACE_PREVIEW_ENABLED=true npm run build
# Start
npm run start --workspace @casebee/api
```

| Render 變數 | 設定 |
| --- | --- |
| `NODE_ENV` | `production` |
| `CASEBEE_SERVE_WEB`, `CASEBEE_AUTH_REQUIRED`, `CASEBEE_LOGIN_ONLY` | `true` |
| `CASEBEE_WEB_ORIGIN`, `FRONTEND_URL` | `https://<實際服務名>.onrender.com`，無尾斜線 |
| `GOOGLE_OIDC_REDIRECT_URI` | 與 Google Client 登記完全相同的 HTTPS callback |
| `GOOGLE_OIDC_CLIENT_ID`, `GOOGLE_OIDC_CLIENT_SECRET` | 驗收用 Google Client，Secret 只放 Render |
| `CASEBEE_GOOGLE_PUBLIC_LOGIN` | 公開登入體驗設 `true`，保留 `CASEBEE_LOGIN_ONLY=true`。伺服器驗證 Google ID token 與 `email_verified`，以 `sub` 建立或查找 Workspace。 |
| `CASEBEE_GOOGLE_ALLOWED_EMAILS` | 雙帳號模式填兩個確切 email，以逗號分隔。公開登入體驗留空。 |
| `DATABASE_URL` | API 角色的 Neon 直連 URL，`sslmode=verify-full` |
| `CASEBEE_DATA_ACCESS_ENABLED`, `CASEBEE_LINE_ENABLED`, `GMAIL_AUTO_POLL_ENABLED`, `LINE_WORKER_ENABLED` | `false` |
| `VITE_WORKSPACE_PREVIEW_ENABLED` | Build Command 設為 `true`。通過真實 Session 與 CSRF 驗證後，可瀏覽合成工作區。資料只存在瀏覽器記憶體，重新整理、登出或換帳號時重建。 |
| `AI_PROVIDER` | `rule` |
| `API_PORT`, `CASEBEE_TEST_MODE`、Gmail／LINE 與加密金鑰 | 留空或保留未設定，`PORT` 由 Render 提供 |

核准後部署已審查版本。確認 HTTP 導 HTTPS、Cookie 的 Secure／HttpOnly／SameSite=Lax、同源 CORS、缺 CSRF 的登出回 403。A／B 分別登入建立不同 Workspace，重登沿用原本的 Workspace，登出 A 後 B 仍可用。雙帳號模式用第三個帳號驗證拒絕登入。公開登入體驗應驗證原名單以外的 Google 已驗證帳號可登入。兩種模式均要求私人資料與整合 API 維持封鎖。等兩個服務閒置後重測冷啟動與 Session。Google Console 接受實際網域、Render 到 Neon 的 TLS、冷啟動與真實帳號是這輪部署後的驗收項目。

首次登入後確認教學會自動開啟。完成或跳過後可瀏覽合成示範工作區，工作區操作只更新此分頁記憶體。確認瀏覽過程只有 Session 相關 API 請求，私人資料、Gmail／LINE、Webhook 與排程維持關閉。

## Gmail 私人工作區驗收

先以兩個明確授權的測試信箱執行。部署前須審查並核准 Gmail 驗收版、目標資料庫、Migration 012 與下列角色權限。由 Migration Owner 執行既有 migration runner，只套用尚未記錄的 012。012 為 `integration_oauth_states` 啟用並強制 Workspace RLS，並在已有 RLS 保護的 `platform_connections` 增加可空的 Gmail 同步游標欄位。它不修改或歸屬舊郵件、案件及客戶。保持 API 角色 `casebee_app` 的 `NOSUPERUSER NOBYPASSRLS`，沿用 Google 登入所需的四張驗證表權限。

```sql
GRANT SELECT, INSERT, DELETE ON public.integration_oauth_states TO casebee_app;
GRANT SELECT, INSERT, UPDATE ON public.platform_connections, public.gmail_skipped_messages,
  public.customers, public.cases, public.messages, public.ai_extractions, public.ai_review_items,
  public.alerts, public.message_exclusion_rules TO casebee_app;
GRANT SELECT, INSERT ON public.message_reply_status_history, public.ai_review_history TO casebee_app;
GRANT SELECT ON public.rag_examples, public.business_profiles, public.business_risk_scores TO casebee_app;
```

Gmail 開關只放行 OAuth、手動同步及既有訊息、案件、客戶和人工審核流程所需的端點。驗收版保持 LINE、Webhook、背景排程、Demo 匯入、跨平台連結寫入及其他一般業務 API 關閉。API 密碼與 Gmail OAuth Secret 只寫入平台秘密欄位。保留 `CASEBEE_SERVE_WEB=true`、`CASEBEE_AUTH_REQUIRED=true`、`CASEBEE_LOGIN_ONLY=true`、原有同源 HTTPS 設定及 `DATABASE_URL` 的 `sslmode=verify-full`。

| 設定 | Gmail 驗收值 |
| --- | --- |
| `CASEBEE_GMAIL_WORKSPACE_ENABLED`、`VITE_GMAIL_WORKSPACE_ENABLED` | `true` |
| `CASEBEE_DATA_ACCESS_ENABLED`、`VITE_DATA_ACCESS_ENABLED`、`VITE_WORKSPACE_PREVIEW_ENABLED` | `false`。同時移除 Build Command 內任何舊的 `VITE_WORKSPACE_PREVIEW_ENABLED=true` 指派 |
| `VITE_API_BASE_URL` | 空值 |
| `CASEBEE_GOOGLE_PUBLIC_LOGIN`、`CASEBEE_GOOGLE_ALLOWED_EMAILS` | 驗收用 `false`，填入兩個核准的登入帳號 |
| `CASEBEE_LINE_ENABLED`、`LINE_WORKER_ENABLED`、`GMAIL_AUTO_POLL_ENABLED` | `false` |
| `CASEBEE_TEST_MODE` | 留空 |
| `AI_PROVIDER` | `rule`，使用本機規則判讀 |
| `GMAIL_POLL_QUERY`、`GMAIL_POLL_MAX_RESULTS` | 建議 `in:inbox newer_than:30d`、`10`。每次掃描一批，使用者可手動同步下一批，搜尋範圍由設定決定 |
| `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` | Gmail API 專用 Google Cloud 專案的 Web OAuth Client，與登入 OAuth 專案分開 |
| `GOOGLE_REDIRECT_URI` | `https://casebee.onrender.com/api/integrations/gmail/callback`，Google Cloud 登記相同網址 |
| `CASEBEE_TOKEN_ENCRYPTION_KEY` | 32 bytes 的金鑰，以 Hex 或 Base64 輸入。若已存在有效金鑰，沿用 |

Gmail 授權頁使用 Testing 發布狀態，將核准的驗收信箱列為測試使用者。Gmail 讀取使用 `gmail.readonly` 與 `userinfo.email`。案例與郵件會在伺服器持久化；公開開放前須確認 Google 的 restricted scope 驗證及安全評估要求。解除連線會清除 CaseBee 中的 Gmail 憑證並保留資料；使用者可另從 Google 帳戶的第三方連線移除該專案的授權。 [Gmail OAuth scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Google 第三方連線](https://myaccount.google.com/connections)

本機驗收使用 Node、OpenSSL、Docker 與已下載的 `postgres:16-alpine` 映像。以下指令會以合成 Gmail 供應商測試實際 API、TLS、Session、CSRF、RLS 與分批同步。測試只連線到本機，結束後清除自己建立的容器。

```sh
VITE_GMAIL_WORKSPACE_ENABLED=true VITE_WORKSPACE_PREVIEW_ENABLED=false VITE_DATA_ACCESS_ENABLED=false npm run build
bash tests/api/gmail-workspace-acceptance.sh
```

真實環境驗收時，A 登入後授權並查看狀態，重複同步同一批確認去重，再同步下一批。核對訊息、AI 判讀、客戶與案件，登出並重登入後重看。B 先確認無法讀取 A 的連線及資料，再授權自己的信箱並同步。A 解除連線後，確認無法再同步、既有案件仍在、B 保持可用。另驗證缺少 Session 或 CSRF 的請求、錯誤或重放 OAuth state，以及 LINE／Webhook／Demo 匯入均被拒絕。

## 建議架構與費用

選 **Render 同區域的一個付費 Node Web Service，加一個付費 Render Postgres 16**。兩個服務選同一區域，台灣使用者可先評估 Singapore。Web Service 由 Render 終止 HTTPS，Express 在同一網址提供 Vite 靜態檔與 `/api/*`。Gmail、LINE 的背景排程原本就在 API 程序內，初期用一個執行個體即可，不需另租 Worker、Redis、靜態站或自管反向代理。Gmail 工作與 LINE 收件匣保存在 PostgreSQL，勿使用 Web Service 的暫存檔案系統儲存資料。 [Render Web Services](https://render.com/docs/web-services) · [區域](https://render.com/docs/regions) · [網域與 TLS](https://render.com/docs/custom-domains)

| 方案 | 預估月費，USD | 適用與限制 |
| --- | ---: | --- |
| **Render Hobby + 付費 Web + 付費 PostgreSQL，推薦** | **$13.30 起** | Web $7（512 MB），Postgres $6（256 MB），1 GB 儲存 $0.30。5 GB 儲存約 $14.50 起。適合低流量驗收與小規模試用。Hobby 付費 DB 的 PITR 為三天，仍要驗證還原程序。 |
| Render 免費 Web + 免費 PostgreSQL | $0 | Web 閒置 15 分鐘休眠，免費 DB 30 天到期且無 PITR。適用暫時驗收，會中斷 OAuth 和背景工作。 |
| 單台自管 VPS | 例如 Hetzner 歐洲 CX23 $6.49 起 | 官方月費未含 IPv4 和稅。自管 HTTPS、PostgreSQL、更新、監控、異地備份與還原，維護成本較高。 |

以上為 2026-12-03 查核的公開價格。實際帳單另受儲存、流量、建置使用量、稅、網域與外部 API 影響。先用 `AI_PROVIDER=rule`，不需要付費模型。Web 若無法在 512 MB 內穩定運行，Render 2 GB 方案 $25，Web + 基本 DB + 1 GB 儲存約 $31.30/月。Render Hobby 的管理席位與 CaseBee 可登入的帳號是不同層級。 [Render 定價](https://render.com/pricing) · [最小儲存量](https://render.com/tutorials/postgres-on-render/provisioning-and-immutable-fields) · [免費限制](https://render.com/docs/free) · [備份](https://render.com/docs/postgresql-backups) · [Hetzner 定價](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/)

## 最短部署順序

1. **先確認費用、網域、對外註冊範圍，以及要釋出的 Git 版本。** 目前含未提交及 untracked 檔案，Render 不會讀到本機工作樹。核准後先審查版本，確認 Migration 009～011、Auth 模組及這次的部署修改都納入，關閉自動部署，手動選擇已審核版本。
2. **開立全新、同區域的 PostgreSQL。** 首選空資料庫，Legacy 資料留原庫。確認 DB 名稱、主機、帳號與備份後，由資料庫擁有者用直連 URL 套用 Migration，建立最小權限的 API 帳號，依下一節驗證。Web Service 使用 API 帳號的內部直連 URL。管理端若需要外部直連，僅暫時允許管理 IP 並驗證 TLS 憑證。完成後限制或撤除外部入口。 [Render DB 連線與 ACL](https://render.com/docs/postgresql-creating-connecting) · [Render DB 帳號管理](https://render.com/docs/postgresql-credentials)
3. **建立 Google 登入 Client。** 使用核准的自有域名完成 Branding 與回呼設定。先不配置 Gmail Client，也不註冊 LINE。
4. **建立一個 Native Node Web Service。** Render Root Directory 留空，Node 建議 24 LTS，實際選定並記錄最新可用修補版。Build 與 Start 如下，Health Check Path 設為 `/api/health`。設定正式 DNS、HTTPS 與環境變數後，才手動部署已核准的版本。 [Render Web Service](https://render.com/docs/web-services) · [Node 版本設定](https://render.com/docs/node-version)

   ```sh
   # Render Build Command
   npm ci --include=dev && VITE_API_BASE_URL='' VITE_DATA_ACCESS_ENABLED=false npm run build

   # Render Start Command
   npm run start --workspace @casebee/api
   ```

5. **先驗收 Google 登入與登出。** 新 Workspace 可以建立，前後端私人資料開關都維持關閉。完成下列真實雙帳號驗收後，再由環境擁有者另行審查資料 API 的開放與回復方式。啟用私人資料需要 API 環境變數和 Web 重新建置配合。Gmail／LINE 必須各自完成驗收後才開放。

## 環境變數與同源路由

下例的 `https://casebee.example.com` 是佔位網域。準備時請同時核對 scheme、host 與 callback 路徑。

| 變數 | 登入驗收設定 |
| --- | --- |
| `NODE_ENV`, `CASEBEE_SERVE_WEB`, `CASEBEE_AUTH_REQUIRED` | `production`, `true`, `true` |
| `PORT` | Render 注入。保留應用程式 `API_PORT` 未設定，避免覆蓋 Render 的值。 |
| `CASEBEE_WEB_ORIGIN`, `FRONTEND_URL` | 同一個 HTTPS origin，無尾斜線，例如 `https://casebee.example.com` |
| `DATABASE_URL` | 專用執行帳號的內部 direct URL，存於主機 Secrets。Migration 改由終端暫時注入擁有者 URL。 |
| `GOOGLE_OIDC_CLIENT_ID`, `GOOGLE_OIDC_CLIENT_SECRET`, `GOOGLE_OIDC_REDIRECT_URI` | 登入專用的 Web application client 與 `https://casebee.example.com/api/auth/google/callback` |
| `CASEBEE_DATA_ACCESS_ENABLED`, `VITE_DATA_ACCESS_ENABLED` | 都是 `false`。後者是建置輸入。 |
| `VITE_API_BASE_URL` | 空字串，同源路徑。正式建置的預設也是同源。 |
| `CASEBEE_LINE_ENABLED`, `LINE_WORKER_ENABLED`, `GMAIL_AUTO_POLL_ENABLED` | 都明確設為 `false`。LINE webhook 和註冊開關與 Worker 開關分開。 |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | 登入驗收先留空。日後才配置 Gmail 專用 client。 |
| `CASEBEE_TOKEN_ENCRYPTION_KEY`, `AI_PROVIDER` | 登入階段留空、`rule`。串接階段才配置專用金鑰。 |
| `CASEBEE_TEST_MODE`, `CROSS_PLATFORM_LINK_OPERATORS`, `LINE_CHANNEL_*` | 正式保留未設定。 |

同源瀏覽器會呼叫 `/api/auth/*` 與 `/api/*`。Session 是 host-only、`Path=/`、`Secure`、`HttpOnly`、`SameSite=Lax`，效期約 8 小時。CSRF cookie 同源且為 Secure，允許前端讀取並在變更狀態時送 `X-CSRF-Token`。登入相關回應採 `Cache-Control: no-store`。保持 CORS 僅允許配置的前端 origin，勿加入 wildcard 或對私有 API 加公用快取。確認自訂域名運作後，可關閉多出的 `onrender.com` 入口，避免兩組 host-only cookie 分裂。Google 導回時須確認 HTTPS、canonical host 及登入狀態。 [Render 自訂網域](https://render.com/docs/custom-domains)

## Migration、執行帳號及 Legacy

- 全新庫按檔名順序套用 001～011。既有庫先確認 `schema_migrations` 中已套用檔案的 SHA-256，再按 **009 Auth → 010 Workspace 欄位與 RLS → 011 平台連線、加密欄位、路由與工作表**。不要補寫假的 migration ledger 或在正式庫 seed。
- 經核准後，由 schema 擁有者在受控終端對已確認的直連 URL 執行 `NODE_ENV=production npm run db:migrate:compiled --workspace @casebee/api`。先在 release checkout 完成 Build，將擁有者 `DATABASE_URL` 從安全的程序環境注入。Migration runner 使用同一連線持有鎖與記錄 checksum，各檔一個交易。核對後用執行帳號重啟 API，因為安全檢查結果會快取於程序內。
- API role 由資料庫管理者建立，例如 `CREATE ROLE casebee_app LOGIN NOINHERIT;`，於 `psql` 用 `\password casebee_app` 設密碼。保持 `NOSUPERUSER NOBYPASSRLS` 且不具 `CREATEROLE`、`CREATEDB` 或高權限 membership，不持有 DB 或 schema 物件。部署中切勿把 Render 預設 DB account URL 當 API URL。依實際連線政策提供 DB `CONNECT`、public schema `USAGE`、應用程式表的 DML 與必要序列的 `USAGE`。在全新的專用庫中，可由擁有者將以下 DML SQL 限於已安裝的應用程式表，且排除 ledger。

  ```sql
  GRANT USAGE ON SCHEMA public TO casebee_app;
  SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.%I TO casebee_app;', schemaname, tablename)
  FROM pg_tables
  WHERE schemaname = 'public' AND tablename <> 'schema_migrations' \gexec
  GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO casebee_app;
  ```

- 用 API role 查 `current_user`、`pg_roles`、`pg_auth_members` 及物件 owner，以 `pg_policies` 核對 [010 的 19 表](../database/migrations/010_p0_workspace_scope.sql) 都有 `ENABLE/FORCE ROW LEVEL SECURITY`，且 `USING`、`WITH CHECK` 同時以交易內的 Workspace ID 篩選。確認 API role 無 ledger 權限，無法修改政策。Auth 的 users、workspaces、sessions、OIDC state 與 011 的跨 Workspace 路由、工作控制表不是一般 tenant 資料表，須由伺服器專用對應路徑控制存取。

  ```sql
  SELECT current_database(), current_user, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole,
         has_schema_privilege('public', 'CREATE') AS can_create_in_public,
         has_table_privilege('public.schema_migrations', 'INSERT') AS can_write_ledger
    FROM pg_roles WHERE rolname = current_user;

  SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, p.policyname, p.qual, p.with_check
    FROM pg_class c
    LEFT JOIN pg_policies p ON p.schemaname = 'public' AND p.tablename = c.relname
   WHERE c.relnamespace = 'public'::regnamespace AND c.relrowsecurity
   ORDER BY c.relname, p.policyname;
  ```
- Migration 010 無法推斷 Legacy 歸屬。正常在未設定 Workspace 的管理連線上套用時，既有資料的 Workspace ID 保持 NULL，執行角色的 Workspace 政策會隱藏這些列。建議正式庫從空庫開始。若需要搬移，先取得各筆所有權、關聯一致性及授權清單，另開資料搬遷方案。在此之前保留原庫及備份，勿複製舊 token 或以固定 Workspace ID 批次回填。
- 回復時先關閉資料開關及排程。應用程式只回滾到相容 schema 的已知版本。若資料庫必須回復，從備份還原到另一個庫並確認資料、policy、權限，經核准才切換 URL。

## Google 真實帳號驗收

在 Google Auth Platform 配置應用程式名稱、支援信箱、開發聯絡方式與已授權的自有網域。若公開使用，準備可公開存取的首頁和隱私政策。建立 **Web application** client，Authorized Redirect URI 填 `https://casebee.example.com/api/auth/google/callback`，完全一致。既有 CaseBee 使用伺服器端 authorization code 加 PKCE、state、nonce，流程不使用瀏覽器 Google JS SDK，Authorized JavaScript origins 可以留空。Scope 僅 `openid email profile`，以 Google subject 辨識帳號及建立 Workspace。兩個真實測試帳號由使用者指定，若 Console 要求測試名單就加入。Google 的測試狀態對基本身分 scope 有免列名單例外，因此若要限定兩人登入，需先核准額外的入口限制，不能把 Testing 當成登入名單。 [Google OIDC](https://developers.google.com/identity/openid-connect/openid-connect) · [OAuth App 狀態](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview) · [OAuth 網域政策](https://developers.google.com/identity/protocols/oauth2/policies)

1. 用兩個獨立瀏覽器設定檔 A、B，在 canonical HTTPS 網址分別登入。無 Session 時 `/api/auth/me` 應為 401，取消同意應回首頁，成功後 `/api/auth/me` 回傳不同的 user ID 和 Workspace ID。A 重登仍用原 ID。
2. 在瀏覽器開發者工具確認 Set-Cookie 旗標、同源與 CORS。登入後讀取私人 API 應回 503。移除 CSRF header 的 POST 登出應回 403。正常登出應撤銷伺服器 Session，下一次 `/api/auth/me` 回 401，B 仍登入。
3. **另行核准的隔離驗收環境**才開資料開關，僅建立測試案件或手動匯入合成內容。A、B 各寫一筆，兩方向驗證對方的列表、詳情、更新、關聯與審核權限均無法越界。驗證同寄件者或同輸入在兩 Workspace 可各自操作，並檢查無 scope 的 DB 查詢及跨 Workspace 寫入。這些測試通過及下列阻礙處理完，才討論正式啟用。

## Gmail、LINE 與 Background Worker

- Gmail 需另開 Gmail API 與授權流程，建議使用不同 Client（可用不同專案隔離發布狀態）。其變數為 `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`GOOGLE_REDIRECT_URI=https://casebee.example.com/api/integrations/gmail/callback`。已登入 CaseBee 的使用者再從 Settings 授權 `gmail.readonly` 與 `userinfo.email`。Gmail read-only 是 restricted scope，對外發布且由伺服器傳輸或保存資料時須確認資格、驗證與安全評估。External Testing 的 Gmail refresh token 通常 7 天到期。先以授權的測試信箱驗證 OAuth、手動同步、撤銷與隔離，再考慮自動同步。 [Gmail OAuth scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification) · [Google refresh token 政策](https://developers.google.com/identity/protocols/oauth2)
- LINE 使用 Settings 的 Workspace Channel ID、Secret 和 Access Token，`POST https://casebee.example.com/api/webhooks/line`。反向代理要保留原始 body，驗收真實簽章、錯誤簽章拒絕、正確路由與重送去重。註冊與 webhook 驗簽通過後才允許 Worker 讀取持久化收件匣。在核准的整合驗收以前，`CASEBEE_LINE_ENABLED=false`、`LINE_WORKER_ENABLED=false`。 [LINE Messaging API Webhook](https://developers.line.biz/en/reference/messaging-api/#webhooks) · [簽章驗證](https://developers.line.biz/en/docs/messaging-api/verify-webhook-signature/)
- 兩個整合都依賴 011、Workspace RLS 與可解密的 32-byte `CASEBEE_TOKEN_ENCRYPTION_KEY`。AES-256-GCM 金鑰請由擁有者放入 Secret Manager 並安全留備份，不能每次重啟換值，換值前須安排既有憑證重新授權或明確重加密。資料庫備份與金鑰分開保管。
- 排程目前只有程序內防重疊，Gmail 的工作查詢與開始標記分開。Worker 開放前應驗證滾動部署時的重複處理及重送行為。一開始僅一個 Web instance，保持外部服務停用，等有多實例需求才另行設計租約或獨立 Worker。

## 現在的放行狀態

- **可做**：用編譯出的單源網站部署登入驗收，待擁有者批准費用、正式域名、Google client 和 DB 操作。使用者 A、B 的真實 OIDC、TLS、正式設定與還原皆須在目標環境確認。
- **資料存取阻礙**：Migration 007 的 active identity 唯一索引跨 Workspace，沒有 connection ID 的同平台、同 sender 會產生同一 identity key。即使 RLS 隔離查閱，也可能讓其中一方無法建立連結。另有全庫唯一的案件代碼，現行產生方式僅取毫秒時間戳末六位，可能在同毫秒或相隔 1,000 秒時撞號。正式開啟私人資料前，需補齊 tenant-scoped 關聯約束與耐並發的案件代碼配置，加入同寄件者與並行建案回歸。Legacy 歸屬若有資料搬移需求亦待決策。
- **LINE 阻礙**：目前註冊把 Channel ID 寫進 integration route，webhook 以 `destination` 查找，而 LINE 送的是 bot user ID。現有合成測試直接準備能對上的 route，尚不能證明真實 Settings 註冊與收訊相通。保持 LINE 註冊、入口與 Worker 全部關閉。 [LINE 的 webhook destination 說明](https://developers.line.biz/en/docs/messaging-api/receiving-messages/)
- **Gmail 阻礙**：授權發布條件、真實信箱、撤銷、資料政策及 Worker 跟進均未驗收。登入可獨立先驗收。
- **本機驗收**：以發布版本建置，從開發工作樹取用 `tests/api/workspace-isolation.mjs --production-layout --browser` 與相依的測試工具。使用一次性本機 PostgreSQL 驗證編譯後 Migration、正式模式 HTTP、Session／CSRF 及合成 Workspace 隔離。正式 TLS 代理與 Google 帳號操作由目標環境驗收。

## LINE Workspace 文字訊息驗收

沿用上方 Gmail Workspace 的限縮 API、Google Session、CSRF、Workspace RLS 及 `AI_PROVIDER=rule`。LINE Workspace 預設關閉。正式啟用前，由 Migration Owner 在已核准的資料庫用既有 runner 套用 013，再確認登入 Role 仍為 `NOSUPERUSER NOBYPASSRLS`。013 新增限定用途的路由函式，並讓既有 LINE 收件匣 Policy 阻擋關聯到其他 Workspace 的連線或訊息。套用時不回填既有資料。依序新增下列權限。維持路由表、排程表與 Migration Ledger 的直接存取關閉。

```sql
GRANT SELECT, INSERT, UPDATE ON public.line_webhook_events TO casebee_app;
GRANT USAGE ON SEQUENCE public.line_webhook_events_id_seq TO casebee_app;
GRANT EXECUTE ON FUNCTION public.lookup_line_webhook_route(text) TO casebee_app;
GRANT EXECUTE ON FUNCTION public.update_line_webhook_route(text, text, text) TO casebee_app;
```

- Render Runtime 設 `CASEBEE_LINE_WORKSPACE_ENABLED=true`。前端 Build 設 `VITE_LINE_WORKSPACE_ENABLED=true` 並重新建置。保留 `CASEBEE_GMAIL_WORKSPACE_ENABLED=true`、`VITE_GMAIL_WORKSPACE_ENABLED=true`、`CASEBEE_LOGIN_ONLY=true` 和既有 `CASEBEE_TOKEN_ENCRYPTION_KEY`。維持 `CASEBEE_LINE_ENABLED=false`、`LINE_WORKER_ENABLED=false`、`GMAIL_AUTO_POLL_ENABLED=false`、`CASEBEE_DATA_ACCESS_ENABLED=false`、`VITE_DATA_ACCESS_ENABLED=false`、`VITE_WORKSPACE_PREVIEW_ENABLED=false`。不用設定全域 LINE Channel ID、Secret 或 Token。
- 在 CaseBee「設定 → 平台串接」填入 LINE Developers Console 上同一 Messaging API 頻道的 Channel ID、Channel Secret 與 Console 發行的 Channel Access Token。也支援 LINE 短效 token，其他 token 類型未納入。憑證加密儲存於所屬工作區。收到有效簽章才顯示已連接。
- 確認官方帳號現有 Webhook 的用途後，在 LINE Developers Console → Messaging API 設定 `https://casebee.onrender.com/api/webhooks/line`，按 Verify，再開啟 Use webhook 和 Webhook redelivery。一個頻道使用一個 Webhook URL。先以隔離測試官方帳號驗證，再核准替換現有端點。空事件的 Verify 不會新增訊息。 [LINE Webhook 驗證](https://developers.line.biz/en/docs/messaging-api/verify-webhook-url/) · [LINE 訊息與重送](https://developers.line.biz/en/docs/messaging-api/receiving-messages/)
- 驗收真實文字來訊、案件及 AI 協助、重送去重、第二工作區不可見、解除後拒絕及 Gmail 手動同步。CaseBee 解除連線會清除憑證、停止接收並保留既有案件與訊息。原工作區保留頻道綁定，跨工作區移轉需另外審核。若不再使用，管理員應在 LINE 端停用 Webhook，並視需要撤銷 Token。
- 匯入重試依賴 LINE Webhook redelivery 及後續合法事件。LINE 重送有時限，免費主機冷啟動或大量事件可能延後匯入。上線前要實測冷啟動及 LINE Console 的錯誤統計。本階段支援文字來訊與既有 AI 規則，不呼叫 LINE 發訊 API、不抓取聊天歷史或附件。LINE 未提供 sender ID 的事件不進入案件流程。

本機驗收沿用前文的隔離 PostgreSQL 與 Google 測試供應商，加上模擬 LINE 回應與已安裝的 Chromium：

```sh
VITE_GMAIL_WORKSPACE_ENABLED=true VITE_LINE_WORKSPACE_ENABLED=true npm run build
CASEBEE_FIXTURE_LINE_WORKSPACE=true bash tests/api/gmail-workspace-acceptance.sh
```

### 核准後的正式上線順序

1. 在 Neon 確認 `casebee / production / neondb`、可用復原時間與 001–012 Ledger。記錄應用前的 UTC 復原點。若復原窗不足，先安排由管理者保管的備份。先核准備份或復原方案，再變更資料庫。Neon Free 的歷史復原窗有限，依專案畫面確認。 [Neon 復原設定](https://neon.com/docs/introduction/branching)
2. 已核准目標、精確 host 與 Owner 後，在本機候選提交的根目錄用正式編譯版 runner。先確認 Ledger 恰有 001–012 且沒有未知版本，runner 會比對這 12 份 checksum，僅執行缺少的 013。命令使用隱藏輸入的 Owner Direct URL，先於 Neon Console 核對為核准分支、`neondb_owner` 與 `sslmode=verify-full`。保留既有 Render API 密碼。

   ```bash
   (
     set -e
     set +x
     IFS= read -rp '已核准的 Neon Direct Host: ' CASEBEE_NEON_APPROVED_HOST
     IFS= read -rsp 'Neon Owner Direct URL: ' DATABASE_URL
     printf '\n'
     export CASEBEE_NEON_APPROVED_HOST DATABASE_URL NODE_ENV=production
     node --input-type=module <<'JS'
     import pg from 'pg';
     let db;
     try {
       const url = new URL(process.env.DATABASE_URL);
       if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
           url.hostname !== process.env.CASEBEE_NEON_APPROVED_HOST ||
           !url.hostname.endsWith('.neon.tech') || url.hostname.split('.')[0].endsWith('-pooler') ||
           !['', '5432'].includes(url.port) || url.username !== 'neondb_owner' ||
           url.pathname !== '/neondb' || url.searchParams.getAll('sslmode').join(',') !== 'verify-full' ||
           url.searchParams.has('ssl') || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
         throw new Error();
       }
       db = new pg.Client({connectionString: url.href});
       await db.connect();
       const {rows: [target]} = await db.query(`
         SELECT current_user = 'neondb_owner' AND current_database() = 'neondb'
           AND current_setting('server_version_num')::integer BETWEEN 160000 AND 169999
           AND EXISTS (SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS verified
       `);
       const {rows: [ledger]} = await db.query(`
         SELECT count(*) = 12 AND count(DISTINCT left(filename,3)) = 12
           AND bool_and(left(filename,3) BETWEEN '001' AND '012') AS verified
         FROM public.schema_migrations
       `);
       if (!target?.verified || !ledger?.verified) throw new Error();
       console.log('Neon target, TLS, PostgreSQL 16, and Ledger 001–012 verified');
     } catch {
       console.error('Neon target or baseline Ledger could not be verified');
       process.exitCode = 1;
     } finally {
       await db?.end().catch(() => undefined);
     }
   JS
     npm run db:migrate:compiled --workspace @casebee/api
   )
   ```

   Owner 在核對 013 後，以 `BEGIN`／`COMMIT` 包住上方四項 GRANT。讀取 `schema_migrations` 核對 013 checksum 與 001–012；查 `pg_class` 核對收件匣 RLS／FORCE，`pg_policies` 核對寫入條件，`pg_proc` 核對函式擁有者與 PUBLIC 撤銷。以 `casebee_app` 確認收件匣在無 Workspace context 時不可見，直接讀取路由表與寫 Ledger 皆被拒。以同一讀取範圍核對變更前後的既有資料。若已套用 013，先核對現況，再處理未完成的 GRANT，不重跑這段首次執行指令。
   ```sql
   SELECT filename, checksum, ran_at FROM public.schema_migrations ORDER BY filename;
   SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='public.line_webhook_events'::regclass;
   SELECT policyname, qual, with_check FROM pg_policies WHERE schemaname='public' AND tablename='line_webhook_events';
   SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname='casebee_app';
   SELECT has_table_privilege('casebee_app','public.line_webhook_events','SELECT') AS inbox_read,
          has_table_privilege('casebee_app','public.line_webhook_events','INSERT') AS inbox_insert,
          has_table_privilege('casebee_app','public.line_webhook_events','UPDATE') AS inbox_update,
          has_sequence_privilege('casebee_app','public.line_webhook_events_id_seq','USAGE') AS event_sequence,
          has_function_privilege('casebee_app','public.lookup_line_webhook_route(text)','EXECUTE') AS route_lookup,
          has_function_privilege('casebee_app','public.update_line_webhook_route(text,text,text)','EXECUTE') AS route_update,
          has_table_privilege('casebee_app','public.integration_connection_routes','SELECT,INSERT,UPDATE,DELETE') AS route_table_access,
          has_table_privilege('casebee_app','public.schema_migrations','INSERT,UPDATE,DELETE') AS ledger_write;
   ```

3. 在 Render Environment 以 **Save only** 儲存上述兩個 LINE 開關，確認 Build Command 不覆寫 Vite 變數。推送已核准 SHA 以同一輪 Build/Deploy 生效。確認 Render Deploys 顯示該 SHA 為 Live，`/healthz` 為 200；另驗證未登入的 LINE 設定 API 被拒，無簽章的測試 Webhook 被拒。 [Render 環境變數](https://render.com/docs/configure-environment-variables) · [Render 健康檢查](https://render.com/docs/health-checks)
4. LINE 頻道管理員在 CaseBee 填寫憑證並在 LINE Developers Console 驗證 URL。先確認既有端點用途；只使用無衝突的 UAT 頻道。完成一次熱機及一次休眠後的實際 LINE 來訊，並驗證 Gmail 手動同步與兩個已獲授權的 Google／Gmail 帳號。先確認 UAT 帳號符合現有 CaseBee 登入設定。若 Gmail OAuth Client 仍為 Testing，須將需要測試 Gmail 的朋友加入該 Client 所屬專案的 Test users。朋友 UAT 僅需登入自己的 Workspace、連接獲准的平台並用測試訊息驗收。
5. 若需回復，先停用或還原 LINE Console 的 Webhook。將前後端 LINE 開關設回 `false` 並重新建置部署，必要時回到 `e980d514`。保留已接收資料及 013；整庫復原會涉及部署後 Gmail 等寫入，須另外核准。 [Render 回復](https://render.com/docs/rollbacks)
