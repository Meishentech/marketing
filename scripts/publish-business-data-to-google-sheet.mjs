import fs from 'node:fs/promises';
import crypto from 'node:crypto';

const BUSINESS_TABLES = [
  'marketing_campaigns',
  'marketing_content_drafts',
  'marketing_news_keywords',
  'marketing_case_studies',
  'marketing_campaign_tasks',
  'marketing_campaign_budget_items',
  'marketing_campaign_documents',
  'marketing_campaign_risks',
  'marketing_campaign_risk_updates',
  'marketing_campaign_performance',
  'marketing_resources',
  'associations',
  'association_fee_records',
  'association_benefits',
  'association_publication_schedules',
  'association_events',
  'association_notes',
  'association_tasks',
  'association_task_expenses',
  'tender_projects',
  'tender_keywords',
  'tender_results',
  'tender_scan_runs'
];

const SHEET_ID = process.env.GOOGLE_SHEET_ID;
const SERVICE_ACCOUNT_JSON = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
const INPUT = process.env.BUSINESS_BACKUP_INPUT || process.argv[2];
const SHEETS_API = 'https://sheets.googleapis.com/v4';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const MAX_CELL_LENGTH = 45000;

if (!SHEET_ID) throw new Error('Missing GOOGLE_SHEET_ID');
if (!SERVICE_ACCOUNT_JSON) throw new Error('Missing GOOGLE_SERVICE_ACCOUNT_JSON');
if (!INPUT) throw new Error('Missing BUSINESS_BACKUP_INPUT or input file argument');

const serviceAccount = JSON.parse(SERVICE_ACCOUNT_JSON);
if (!serviceAccount.client_email || !serviceAccount.private_key) {
  throw new Error('Google service account JSON must include client_email and private_key');
}

const backup = JSON.parse(await fs.readFile(INPUT, 'utf8'));
if (backup.format !== 'meishen-business-data-v1' || !backup.tables || !backup.rowCounts) {
  throw new Error('Invalid business backup format');
}

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

async function readResponse(response) {
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { text: text.slice(0, 1000) };
  }
  if (!response.ok) {
    throw new Error(`Google API ${response.status}: ${JSON.stringify(body).slice(0, 1200)}`);
  }
  return body;
}

async function getAccessToken() {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600
  }));
  const unsigned = `${header}.${claims}`;
  const signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(serviceAccount.private_key, 'base64url');
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`
    })
  });
  const token = await readResponse(response);
  if (!token.access_token) throw new Error('Google token response did not include access_token');
  return token.access_token;
}

function apiUrl(path) {
  return `${SHEETS_API}/spreadsheets/${encodeURIComponent(SHEET_ID)}${path}`;
}

async function sheetsRequest(token, path, options = {}) {
  const response = await fetch(apiUrl(path), {
    ...options,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...(options.headers || {})
    }
  });
  return readResponse(response);
}

async function clearRange(token, range) {
  await sheetsRequest(token, `/values/${encodeURIComponent(range)}:clear`, {
    method: 'POST',
    body: '{}'
  });
}

async function writeValues(token, data) {
  if (!data.length) return;
  await sheetsRequest(token, '/values:batchUpdate', {
    method: 'POST',
    body: JSON.stringify({ valueInputOption: 'RAW', data })
  });
}

function recordId(record) {
  return record.id ?? record.uuid ?? record.key ?? '';
}

function dataRows() {
  const rows = [];
  for (const table of BUSINESS_TABLES) {
    for (const record of backup.tables[table] || []) {
      const json = JSON.stringify(record);
      const truncated = json.length > MAX_CELL_LENGTH;
      const safeJson = truncated
        ? `${json.slice(0, MAX_CELL_LENGTH - 90)}... [內容過長，完整內容請使用 GitHub Actions JSON artifact]`
        : json;
      rows.push([
        backup.exportedAt || '',
        table,
        String(recordId(record)),
        safeJson,
        json.length,
        truncated ? '是' : '否'
      ]);
    }
  }
  return rows;
}

const token = await getAccessToken();
await clearRange(token, "'備份總覽'!B2:D1000");
await clearRange(token, "'業務資料'!B5:G100000");

const missingTables = new Set(backup.missingTables || []);
const overviewRows = BUSINESS_TABLES.map(table => [
  table,
  Number(backup.rowCounts[table] || 0),
  missingTables.has(table) ? '缺少資料表' : '完成'
]);
await writeValues(token, [
  { range: "'備份總覽'!B2:D2", values: [['美昇業務平台｜業務資料備份', '', '']] },
  { range: "'備份總覽'!B3", values: [['備份總覽']] },
  {
    range: "'備份總覽'!B5:C8",
    values: [
      ['備份狀態', '完成'],
      ['來源', 'Supabase 業務資料表'],
      ['備份頻率', '每天台北時間 08:30'],
      ['最後備份時間', backup.exportedAt || '']
    ]
  },
  { range: "'備份總覽'!B10:D10", values: [['資料表', '筆數', '備份狀態']] },
  { range: `'備份總覽'!B11:D${10 + BUSINESS_TABLES.length}`, values: overviewRows }
]);

const rows = dataRows();
await writeValues(token, [
  { range: "'業務資料'!B2:F2", values: [['業務資料快照', '', '', '', '']] },
  { range: "'業務資料'!B3", values: [['業務資料']] },
  { range: "'業務資料'!B5:G5", values: [['備份時間', '資料表', '資料列 ID', '資料內容 JSON', '內容字數', '內容是否截斷']] }
]);

for (let offset = 0; offset < rows.length; offset += 500) {
  const chunk = rows.slice(offset, offset + 500);
  const startRow = 6 + offset;
  const endRow = startRow + chunk.length - 1;
  await writeValues(token, [{
    range: `'業務資料'!B${startRow}:G${endRow}`,
    values: chunk
  }]);
}

console.log(JSON.stringify({
  spreadsheetId: SHEET_ID,
  exportedAt: backup.exportedAt,
  tableCount: BUSINESS_TABLES.length,
  rowCount: rows.length,
  missingTables: backup.missingTables || []
}));
