import { atomicWrite } from '../server/storage.mjs';
import { PUBLIC_DATA_FILES } from './build-data-site.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpath } from 'node:fs/promises';

const defaultDataDir = fileURLToPath(new URL('../public/data', import.meta.url));
export const DEFAULT_DATA_BASE_URL = 'https://dca-data.ggstar.workers.dev';

function isValidPayload(fileName, text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  if (fileName.endsWith('.json')) {
    try {
      const parsed = JSON.parse(text);
      return parsed !== null && typeof parsed === 'object';
    } catch {
      return false;
    }
  }
  if (fileName.endsWith('.csv')) {
    return text.trim().split(/\r?\n/).length >= 2;
  }
  return true;
}

export async function seedRemoteData({
  baseUrl = process.env.DATA_BASE_URL || DEFAULT_DATA_BASE_URL,
  dataDir = defaultDataDir,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
  retries = 2,
  retryDelayMs = 500
} = {}) {
  const normalizedBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+/i.test(normalizedBase)) {
    throw Error(`Invalid DATA_BASE_URL: ${baseUrl}`);
  }

  const seeded = [];
  const skipped = [];
  for (const fileName of PUBLIC_DATA_FILES) {
    const url = `${normalizedBase}/data/${fileName}`;
    let lastReason = 'network error';
    let ok = false;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetchImpl(url, {
          cache: 'no-store',
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (!res.ok) {
          lastReason = `HTTP ${res.status}`;
          if (res.status < 500 || attempt === retries) break;
        } else {
          const text = await res.text();
          if (!isValidPayload(fileName, text)) {
            lastReason = 'invalid payload';
            break;
          }
          await atomicWrite(path.join(dataDir, fileName), text);
          seeded.push(fileName);
          ok = true;
          break;
        }
      } catch (error) {
        lastReason = error?.name === 'TimeoutError' ? 'timeout' : (error?.message || 'network error');
        if (attempt === retries) break;
      }
      if (retryDelayMs > 0) await new Promise(r => setTimeout(r, retryDelayMs * (attempt + 1)));
    }
    if (!ok) skipped.push({ fileName, reason: lastReason });
  }
  return { baseUrl: normalizedBase, seeded, skipped };
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  const result = await seedRemoteData();
  console.log(JSON.stringify(result, null, 2));
  if (result.skipped.length && process.env.SEED_ALLOW_PARTIAL !== '1') {
    console.error(`Remote data seeding incomplete (${result.skipped.length} skipped); aborting to prevent stale rollback.`);
    process.exitCode = 1;
  }
}
