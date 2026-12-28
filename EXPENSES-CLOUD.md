# 公司支出雲端帳本

支出、固定支出、核對與報銷批次存放於 Supabase 專案 `afsowcntqlimbtyfnceu`（luby-music）。
程式鎖定此專案；`SUPABASE_URL` 若指向其他專案會停止存取。

## 啟用

1. 在該專案的 SQL Editor 執行 `supabase/migrations/20261228090000_company_expenses.sql`。只新增 `expense_*` 物件，可重複執行。
2. 確認 Vercel 的 Preview 與 Production 都有 `SUPABASE_SECRET_KEY`。
3. 未完成前，頁面會顯示「尚未建立」並停用記帳，但仍可備份裝置舊資料。

## 帳本分離

`VERCEL_ENV=production` 使用 `production` 帳本，其餘一律使用 `preview` 帳本。瀏覽器不能指定。
載入測試資料、CSV 匯入與清空功能只能作用於 `preview`。

## 防覆蓋

- 編輯、刪除與報銷會附上使用者當時看到的版本，已被其他裝置改過就拒絕並保留輸入。
- 每次寫入先鎖定帳本並比對 revision；同一操作編號只會執行一次。
- 同一筆支出只能存在於一個有效批次（資料庫唯一索引）。批次只能撤銷，不能修改；支出刪除為標記。

## 權限

瀏覽器只呼叫 `/api/expenses`，須有後台 Session，寫入另驗證同源。
資料表啟用 RLS 且沒有 policy；`anon`、`authenticated` 無任何權限，伺服器金鑰也只能執行指定函式。

## 舊資料搬移（正式）

舊資料綁定正式網域及原瀏覽器，Preview 網址讀不到，必須在正式版上線後於原 iPhone 操作。

1. 上線前：在原 iPhone 正式站匯出支出明細 CSV，存到「檔案」。
2. 上線後：同一支 iPhone、同一個瀏覽器入口開啟公司支出，點「備份與搬移」。
3. 「核對並搬到雲端」會先下載逐字原始備份，再顯示筆數、各月金額與差異；核對階段不寫入。
4. 確認後以單一交易匯入，並重新讀取雲端逐筆比對。任何衝突或格式異常都會整批停止。
5. 重複執行只會補上缺少的資料；雲端已編輯、刪除或撤銷的內容不會被還原。
6. 原瀏覽器資料永遠不修改、不清除。

## 測試

```bash
node --test tests/expenses/api.test.mjs
NODE_PATH="$(npm root -g)" node --test tests/expenses/ui.test.mjs
```

測試自行建立拋棄式 PostgreSQL，不連線任何 Supabase 專案。
