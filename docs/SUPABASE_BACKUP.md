# 美昇業務資料備份

這個 repo 的備份由 `.github/workflows/supabase-backup.yml` 執行，備份的是平台內的業務資料，不是整個 Supabase 系統備份，也不把資料備份檔寫回 Git repository

## 啟用前設定

在 GitHub repository 的 Settings → Secrets and variables → Actions 新增：

- `SUPABASE_URL`：Supabase project URL
- `SUPABASE_SERVICE_ROLE_KEY`：Supabase service role key
- `GOOGLE_SHEET_ID`：Google Sheet 的檔案 ID
- `GOOGLE_SERVICE_ACCOUNT_JSON`：Google service account JSON，並將該 service account 的 email 以編輯者身分分享給這份 Google Sheet

`SUPABASE_SERVICE_ROLE_KEY` 具有高權限，只能放在 GitHub Actions Secret，不要放進 workflow log 或 Git

Google Sheet 是業務資料的可讀鏡像，不取代完整 JSON 快照。service account 若尚未設定，GitHub Actions 仍會完成 JSON 壓縮備份，並在 log 顯示尚未啟用 Google Sheet 鏡像

## 備份內容與驗證

每天台北時間 08:30 自動執行，也可以在 GitHub Actions 手動執行 `Business data backup`

每次執行會：

1. 只讀取平台業務表，每張表使用分頁，避免單次資料量過大導致失敗
2. 對暫時性 HTTP 失敗自動重試，並使用 timeout 避免工作永久卡住
3. 產生包含資料列、筆數與缺少選配表清單的 JSON
4. 以暫存檔寫入後原子改名，避免留下半份備份
5. 打包成 gzip 並產生 SHA-256 checksum
6. 將備份總覽與業務資料列同步到 Google Sheet
7. 上傳到 GitHub Actions private artifact，保留 30 天

Google Sheet 會維持兩個工作表：

- `備份總覽`：本次備份時間、各資料表筆數與備份狀態
- `業務資料`：每筆業務資料的資料表、ID、JSON 內容與內容長度；過長欄位會標示截斷，完整內容仍以 GitHub Actions JSON artifact 為準

目前納入的業務表包含行銷案、文案、新聞關鍵字、成功案例、任務、預算、文件 metadata、風險、成效、資源、公會、投標專案、投標結果與掃描紀錄

明確排除登入帳號、密碼、登入權限、Supabase system schema 與 Storage 實際檔案內容。文件與資源的 `file_path`、`file_name` 等 metadata 會備份，但 `campaign-documents`、`marketing-resource-files`、`case-study-photos` 的實際檔案仍須另訂檔案備份政策

## 還原基本流程

下載並確認 artifact checksum 後解壓：

```sh
sha256sum -c meishen-business-data-backup-<run-id>.json.gz.sha256
gzip -dc meishen-business-data-backup-<run-id>.json.gz > business-data.json
```

JSON 備份是業務資料快照，還原時應先在新的 Supabase project 依外鍵順序寫入核心表、子表與掃描紀錄，再核對 `rowCounts`；不要直接覆寫現有正式資料庫
