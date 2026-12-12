import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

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

const REQUIRED_TABLES = new Set(['marketing_campaigns']);
const PAGE_SIZE = 1000;
const MAX_ATTEMPTS = 4;
const supabaseUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const output = resolve(process.env.BACKUP_OUTPUT || `backup/business-data-${timestamp()}.json`);

if (!supabaseUrl) throw new Error('Missing SUPABASE_URL');
if (!serviceKey) throw new Error('Missing SUPABASE_SERVICE_ROLE_KEY');

const tables = {};
const missingTables = [];

for (const table of BUSINESS_TABLES) {
  try {
    tables[table] = await readTable(table);
    console.log(`${table}: ${tables[table].length} rows`);
  } catch (error) {
    if (error.status === 404 && !REQUIRED_TABLES.has(table)) {
      missingTables.push(table);
      console.warn(`${table}: skipped because the table does not exist`);
      continue;
    }
    throw error;
  }
}

const backup = {
  format: 'meishen-business-data-v1',
  exportedAt: new Date().toISOString(),
  source: 'Supabase public business tables via REST',
  tables: Object.fromEntries(BUSINESS_TABLES.map(table => [table, tables[table] || []])),
  rowCounts: Object.fromEntries(BUSINESS_TABLES.map(table => [table, tables[table]?.length || 0])),
  missingTables,
  excluded: [
    'auth.users and authentication data',
    'app_user_access and login permissions',
    'Supabase system schemas and Storage file bytes'
  ]
};

await mkdir(dirname(output), { recursive: true, mode: 0o700 });
const temp = `${output}.tmp-${process.pid}`;
try {
  await writeFile(temp, `${JSON.stringify(backup)}\n`, { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, output);
} catch (error) {
  await rm(temp, { force: true });
  throw error;
}

if (missingTables.length) {
  console.warn(`Backup completed with missing optional tables: ${missingTables.join(', ')}`);
}
console.log(`Business data backup written to ${output}`);

async function readTable(table) {
  const rows = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const url = new URL(`${supabaseUrl}/rest/v1/${table}`);
    url.searchParams.set('select', '*');
    url.searchParams.set('order', 'id.asc');
    url.searchParams.set('limit', String(PAGE_SIZE));
    url.searchParams.set('offset', String(offset));
    const response = await request(url);
    rows.push(...response);
    if (response.length < PAGE_SIZE) return rows;
  }
}

async function request(url) {
  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch(url, {
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          Accept: 'application/json',
          Prefer: 'count=exact'
        },
        signal: controller.signal
      });
      if (response.ok) return response.json();
      const detail = (await response.text()).slice(0, 500);
      const error = new Error(`Supabase request failed (${response.status}): ${detail}`);
      error.status = response.status;
      if (response.status === 404) throw error;
      lastError = error;
    } catch (error) {
      if (error.status === 404) throw error;
      lastError = error;
    } finally {
      clearTimeout(timeout);
    }
    if (attempt < MAX_ATTEMPTS) await new Promise(resolve => setTimeout(resolve, 2 ** attempt * 500));
  }
  throw lastError;
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}
