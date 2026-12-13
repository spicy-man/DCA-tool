import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { SYMBOLS } from '../public/js/domain/market.mjs';
import { buildDataSite } from '../scripts/build-data-site.mjs';
import { seedRemoteData } from '../scripts/seed-remote-data.mjs';
import {
  getDeploymentInfo,
  loadFundSnapshot,
  loadMarketSnapshot,
  loadSentimentRows,
  loadSourceHealth,
  setDataBaseUrl
} from '../public/js/services/data-client.mjs';

test('buildDataSite 仅打包内置数据、过滤个人标的、生成信号与 CORS 头', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dca-data-bundle-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'public', 'data');
  await mkdir(dataDir, { recursive: true });

  for (const symbol of SYMBOLS) {
    await writeFile(
      path.join(dataDir, symbol.toLowerCase() + '.json'),
      JSON.stringify({ symbol, rows: [{ date: '2026-10-20', open: 9.2, high: 10, low: 9, close: 9.5 }] })
    );
  }
  await writeFile(path.join(dataDir, 'fear-greed.csv'), 'Date,Fear Greed,Rating\n2026-10-20,35,Fear\n');
  await writeFile(path.join(dataDir, 'nasdaq100-etfs.json'), JSON.stringify({ version: 1, groupId: 'nasdaq100', rows: [] }));
  await writeFile(path.join(dataDir, 'sp500-etfs.json'), JSON.stringify({ version: 1, groupId: 'sp500', rows: [] }));
  await writeFile(path.join(dataDir, 'custom-symbols.json'), '["NVDA"]');
  await writeFile(path.join(dataDir, 'nvda.json'), '{"symbol":"NVDA","rows":[]}');

  const sources = ['Fear & Greed', ...SYMBOLS];
  const status = {
    version: 1,
    expectedDate: '2026-10-20',
    checkedAt: '2026-10-21T00:00:00Z',
    requestedSources: [...sources, 'NVDA'],
    complete: false,
    requestedComplete: false,
    results: [
      ...sources.map(symbol => ({ symbol, ok: true, date: '2026-10-20', lastSuccessAt: '2026-10-21T00:00:00Z' })),
      { symbol: 'NVDA', ok: false, date: '2026-10-19' }
    ]
  };
  await writeFile(path.join(dataDir, 'status.json'), JSON.stringify(status));

  const outDir = await buildDataSite({ projectDir: root });
  const bundledFiles = (await readdir(path.join(outDir, 'data'))).sort();
  assert.deepEqual(
    bundledFiles,
    ['fear-greed.csv', 'nasdaq100-etfs.json', 'sp500-etfs.json', 'status.json', ...SYMBOLS.map(s => s.toLowerCase() + '.json')].sort()
  );

  const publishedStatus = JSON.parse(await readFile(path.join(outDir, 'data', 'status.json'), 'utf8'));
  assert.equal(publishedStatus.complete, true);
  assert.deepEqual(publishedStatus.requestedSources, sources);

  const signals = JSON.parse(await readFile(path.join(outDir, 'reminder-signals.json'), 'utf8'));
  assert.equal(signals.version, 1);
  assert.ok(signals.assets.SPY['2026-10-20']);

  const headers = await readFile(path.join(outDir, '_headers'), 'utf8');
  assert.match(headers, /Access-Control-Allow-Origin:\s*\*/);
  assert.match(headers, /\/reminder-signals\.json/);
});

test('seedRemoteData 仅覆盖有效远端快照，404 或损坏内容保留本地基线', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dca-seed-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await writeFile(path.join(dataDir, 'spy.json'), '{"symbol":"SPY","rows":[{"date":"2020-01-02"}]}');
  await writeFile(path.join(dataDir, 'qqq.json'), '{"symbol":"QQQ","rows":[{"date":"2020-01-02"}]}');
  await writeFile(path.join(dataDir, 'fear-greed.csv'), 'Date,Fear Greed,Rating\n2020-01-02,50,Neutral\n');

  const fetchImpl = async url => {
    if (url.endsWith('/data/spy.json')) {
      return new Response('{"symbol":"SPY","rows":[{"date":"2026-12-11"}]}', { status: 200 });
    }
    if (url.endsWith('/data/qqq.json')) {
      return new Response('not valid json', { status: 200 });
    }
    if (url.endsWith('/data/fear-greed.csv')) {
      return new Response('Date,Fear Greed,Rating\n2026-12-11,40,Fear\n', { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  const result = await seedRemoteData({
    baseUrl: 'https://dca-data.example.workers.dev/',
    dataDir,
    fetchImpl
  });
  assert.deepEqual(result.seeded.sort(), ['fear-greed.csv', 'spy.json']);
  assert.ok(result.skipped.some(item => item.fileName === 'qqq.json' && item.reason === 'invalid payload'));
  assert.equal(await readFile(path.join(dataDir, 'spy.json'), 'utf8'), '{"symbol":"SPY","rows":[{"date":"2026-12-11"}]}');
  assert.equal(await readFile(path.join(dataDir, 'qqq.json'), 'utf8'), '{"symbol":"QQQ","rows":[{"date":"2020-01-02"}]}');
});

test('build-site.mjs 在配置 DATA_BASE_URL 时写入 deployment.json', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dca-site-data-url-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const file of [
    'scripts/build-site.mjs', 'scripts/reminder-signals.mjs', 'public/js/domain/sentiment.mjs',
    'public/js/domain/kd-strategy.mjs', 'public/js/domain/pyramid-strategy.mjs', 'scripts/version.mjs',
    'package.json', 'CHANGELOG.md', 'public/index.html', 'public/funds.html', 'public/channel.html',
    'public/diagram.html', 'public/js/funds-page.mjs', 'public/js/channel-page.mjs', 'public/style.css',
    'public/js/domain/market.mjs', 'public/js/domain/trading-calendar.mjs', 'public/js/domain/funds.mjs',
    'public/js/domain/data-health.mjs'
  ]) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await copyFile(new URL('../' + file, import.meta.url), path.join(root, file));
  }

  const runBuild = env => execFileSync(process.execPath, [path.join(root, 'scripts/build-site.mjs')], {
    encoding: 'utf8',
    env: { ...process.env, ...env }
  });
  runBuild({ DATA_BASE_URL: 'https://dca-data.ggstar.workers.dev/' });
  const dep = JSON.parse(await readFile(path.join(root, 'dist', 'deployment.json'), 'utf8'));
  assert.equal(dep.dataBaseUrl, 'https://dca-data.ggstar.workers.dev');

  runBuild({ DATA_BASE_URL: 'not-a-url' });
  const depInvalid = JSON.parse(await readFile(path.join(root, 'dist', 'deployment.json'), 'utf8'));
  assert.equal('dataBaseUrl' in depInvalid, false);
});

test('data-client.mjs 在静态模式读取远端 dataBaseUrl，在本地模式始终读取 ./data/', async t => {
  const originalFetch = globalThis.fetch;
  const seen = [];
  t.after(() => {
    globalThis.fetch = originalFetch;
    setDataBaseUrl(null);
  });

  globalThis.fetch = async url => {
    seen.push(String(url));
    if (String(url).endsWith('deployment.json')) {
      return Response.json({ mode: 'static', version: '3.3.2', dataBaseUrl: 'https://dca-data.ggstar.workers.dev/' });
    }
    if (String(url).endsWith('/data/status.json')) return Response.json({ ok: true });
    if (String(url).endsWith('/data/fear-greed.csv')) return new Response('Date,Fear Greed,Rating\n2026-10-20,35,Fear\n');
    if (String(url).endsWith('/data/spy.json')) {
      return Response.json({ symbol: 'SPY', rows: [{ date: '2026-10-20', open: 100, high: 101, low: 99, close: 100 }] });
    }
    if (String(url).endsWith('/data/nasdaq100-etfs.json')) {
      return Response.json({ version: 1, groupId: 'nasdaq100', rows: [] });
    }
    return new Response('missing', { status: 404 });
  };

  const info = await getDeploymentInfo();
  assert.equal(info.dataBaseUrl, 'https://dca-data.ggstar.workers.dev');
  await loadSourceHealth();
  await loadSentimentRows();
  await loadMarketSnapshot('SPY');
  await loadFundSnapshot('nasdaq100');

  assert.deepEqual(seen.slice(1), [
    'https://dca-data.ggstar.workers.dev/data/status.json',
    'https://dca-data.ggstar.workers.dev/data/fear-greed.csv',
    'https://dca-data.ggstar.workers.dev/data/spy.json',
    'https://dca-data.ggstar.workers.dev/data/nasdaq100-etfs.json'
  ]);

  seen.length = 0;
  globalThis.fetch = async url => {
    seen.push(String(url));
    if (String(url).endsWith('deployment.json')) {
      return Response.json({ mode: 'local', version: '3.3.2', dataBaseUrl: 'https://dca-data.ggstar.workers.dev' });
    }
    return Response.json({ ok: true });
  };
  const localInfo = await getDeploymentInfo();
  assert.equal('dataBaseUrl' in localInfo, false);
  await loadSourceHealth();
  assert.equal(seen[1], './data/status.json');
});
