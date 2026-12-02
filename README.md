# YunBarter 校園技能交換平台

YunBarter 讓校園成員發佈技能課程、安排授課時段，也能選課、預約和在課後留下評價。前端使用 React / Vite，後端使用 Express 與 PostgreSQL，課程付款使用 Ethereum Sepolia 上的 SKILL 託管合約。

## 快速開始

準備 Node.js 24 和可連線的 PostgreSQL。首次啟動前，先建立 `yunbarter` 資料庫。已有開發資料庫時，可直接使用該資料庫。需要 pgAdmin 操作步驟時，請參考 [PostgreSQL 初次使用](docs/PostgreSQL-初次使用.md)。

### 1. 安裝依賴並設定資料庫

在專案根目錄開啟 PowerShell。

```powershell
npm --prefix yunbarter-backend install
npm --prefix yunbarter-app install
if (-not (Test-Path yunbarter-backend/.env)) {
  Copy-Item yunbarter-backend/.env.example yunbarter-backend/.env
}
```

編輯 `yunbarter-backend/.env`，填寫 `PGHOST`、`PGPORT`、`PGDATABASE`、`PGUSER`、`PGPASSWORD`，或改填 `DATABASE_URL`。專案以 `DATABASE_URL` 優先，連線憑證留在本機 `.env`。

```powershell
npm --prefix yunbarter-backend run db:migrate
```

遷移會建立或更新資料表並保留既有資料。

### 2. 啟動前端與後端

在專案根目錄執行：

```powershell
npm run dev
```

開啟 [前端首頁](http://localhost:5173) 或 [API 健康檢查](http://localhost:5173/api/health)。Vite 會將 `/api` 代理到後端。按 Ctrl+C 可同時停止兩個服務。

### 單一網址執行建置版

在專案根目錄執行 `npm run build` 和 `npm start` 後，可從 [同一個網址](http://localhost:5000) 使用前端與 API。正式部署的 HTTPS 和 Cookie 設定見[開發與維運](docs/開發與維運.md#前端部署與-cookie)。

## 開發與展示

| 操作 | 後端指令或設定 |
| --- | --- |
| 在空白開發庫匯入範例會員與課程 | 完成遷移後執行 `npm run db:seed`。 |
| 建立四個具備獨立綁定錢包的固定測試帳號 | 執行 `npm run db:create-test-accounts`。測試帳號與錢包備份位於 `.local-backups/test-accounts/accounts.json`。 |
| 使用本機的展示帳號 | 在 `.local-backups/test-accounts/README.md` 查看清單，在 `accounts.json` 的 `users` 查看完整資料。這份本機備份由 Git 忽略。 |

新會員註冊時以 MetaMask 簽章永久綁定錢包，之後使用電子郵件與密碼登入。若要驗證付款，需設定 Sepolia 合約與 RPC，並準備 SKILL 以及支付 Gas 的 Sepolia ETH。設定步驟見 [SKILL 鏈上交易與部署](docs/SKILL-交易與部署.md)。

## 常用驗證指令

| 目錄 | 指令 | 用途 |
| --- | --- | --- |
| `yunbarter-backend` | `npm test` | 密碼、Session 與 API 存取驗證 |
| `yunbarter-backend` | `npm run test:integration` | 在獨立 PostgreSQL schema 驗證註冊、預約與資料庫操作 |
| `yunbarter-backend` | `npm run db:audit` | 唯讀檢查資料庫 |
| `yunbarter-app` | `npm run lint`、`npm run build` | 檢查程式碼與建置前端 |
| `blockchain` | `npm test`、`npm run compile` | 使用模擬錢包與 RPC 驗證交易程式，並檢查合約能否編譯 |

專案更新後若有新遷移，請先執行 `npm run db:migrate` 再重啟後端。實際鏈上驗收統一使用 Sepolia `11155111`。

## 延伸文件

| 文件 | 內容 |
| --- | --- |
| [PostgreSQL 初次使用](docs/PostgreSQL-初次使用.md) | 建立本機資料庫、設定 pgAdmin 與檢查資料 |
| [開發與維運](docs/開發與維運.md) | 團隊共用資料庫、前端部署、登入與預約規則 |
| [SKILL 鏈上交易與部署](docs/SKILL-交易與部署.md) | Sepolia 設定、付款流程、鏈上驗證與排錯 |
| [資料庫結構檢查與同步](docs/資料庫結構檢查與同步.md) | 遷移 002、003 的結構與歷史資料檢查 |
