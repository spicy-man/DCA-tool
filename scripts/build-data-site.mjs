import { buildReminderSignals } from './reminder-signals.mjs';
import { SYMBOLS } from '../public/js/domain/market.mjs';
import { FUND_GROUPS } from '../public/js/domain/funds.mjs';
import { isSourceHealthy } from '../public/js/domain/data-health.mjs';
import { cp, lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultProject = fileURLToPath(new URL('../', import.meta.url));
export const PUBLIC_DATA_FILES = Object.freeze([
  'fear-greed.csv',
  'status.json',
  ...Object.values(FUND_GROUPS).map(g => g.snapshotFile),
  ...SYMBOLS.map(s => s.toLowerCase() + '.json')
]);

const HEADERS_CONTENT = `/data/*
  Access-Control-Allow-Origin: *
  Access-Control-Allow-Methods: GET, HEAD, OPTIONS
  Cache-Control: public, max-age=60, must-revalidate

/reminder-signals.json
  Access-Control-Allow-Origin: *
  Access-Control-Allow-Methods: GET, HEAD, OPTIONS
  Cache-Control: public, max-age=60, must-revalidate
`;

export async function buildDataSite({ projectDir = defaultProject, outputDir = path.join(projectDir, 'dist-data') } = {}) {
  const resolvedProject = path.resolve(projectDir);
  const resolvedOutput = path.resolve(outputDir);
  if (path.dirname(resolvedOutput) !== resolvedProject || path.basename(resolvedOutput) !== 'dist-data') {
    throw Error('Invalid data build output');
  }
  try {
    if ((await lstat(resolvedOutput)).isSymbolicLink()) throw Error('dist-data 不能为链接');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  await rm(resolvedOutput, { recursive: true, force: true });
  const targetDataDir = path.join(resolvedOutput, 'data');
  await mkdir(targetDataDir, { recursive: true });

  const sourceDataDir = path.join(resolvedProject, 'public', 'data');
  for (const name of PUBLIC_DATA_FILES) {
    const src = path.join(sourceDataDir, name);
    try {
      await cp(src, path.join(targetDataDir, name));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  const statusFile = path.join(targetDataDir, 'status.json');
  let status;
  try {
    status = JSON.parse(await readFile(statusFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  if (status) {
    const sources = ['Fear & Greed', ...SYMBOLS];
    status.results = (status.results || []).filter(result => sources.includes(result.symbol));
    const complete = symbol => status.results.some(result =>
      result.symbol === symbol && isSourceHealthy(result, status.expectedDate));
    status.complete = sources.every(complete);
    if (status.requestedSources) {
      status.requestedSources = status.requestedSources.filter(symbol => sources.includes(symbol));
      status.requestedComplete = status.requestedSources.every(complete);
    }
    await buildReminderSignals(resolvedOutput, status);
    await writeFile(statusFile, JSON.stringify(status, null, 2) + '\n');
  }

  await writeFile(path.join(resolvedOutput, '_headers'), HEADERS_CONTENT);
  return resolvedOutput;
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  console.log(await buildDataSite());
}
