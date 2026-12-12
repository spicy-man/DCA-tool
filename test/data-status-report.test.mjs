import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

test('Actions 汇总区分部署、本轮与整体，数据未齐或更新异常均退出失败', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dca-report-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const file of ['scripts/report-data-status.mjs', 'public/js/domain/data-health.mjs', 'public/js/domain/trading-calendar.mjs', 'public/js/domain/market.mjs', 'public/js/domain/funds.mjs']) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await copyFile(new URL('../' + file, import.meta.url), path.join(root, file));
  }
  await mkdir(path.join(root, 'public/data'), { recursive: true });
  const status = { checkedAt: '2026-10-20T23:35:37Z', expectedDate: '2026-10-20',
    requestedSources: ['SPY', 'QQQ', 'VGT', 'SMH', 'BRK-B'], requestedComplete: true, complete: false,
    results: ['Fear & Greed', 'SPY', 'QQQ', 'VGT', 'SMH', 'BRK-B'].map(symbol => ({ symbol, ok: true,
      date: symbol === 'Fear & Greed' ? '2026-10-19' : '2026-10-20', checkedAt: '2026-10-20T23:35:37Z' })) };
  const summary = path.join(root, 'summary.md');
  const run = (outcome, extraEnv = {}) => spawnSync(process.execPath, [path.join(root, 'scripts/report-data-status.mjs')], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, DEPLOY_OUTCOME: 'success', UPDATE_OUTCOME: outcome, GITHUB_STEP_SUMMARY: summary, ...extraEnv }
  });
  const save = () => writeFile(path.join(root, 'public/data/status.json'), JSON.stringify(status));
  await save();
  let result = run('failure');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /Pages 部署步骤：success/);
  assert.ok(result.stdout.startsWith('## 数据更新与部署'+String.fromCharCode(10,10)+'数据更新步骤：failure'));
  assert.ok(!result.stdout.includes(String.fromCharCode(92,110)));
  assert.match(result.stdout, /本轮所选来源：成功且日期到齐/);
  assert.match(result.stdout, /整体数据：未全部到齐/);
  assert.equal((await readFile(summary, 'utf8')).trimEnd(), result.stdout.trimEnd());
  status.results[0].date = '2026-10-20';status.complete = true;await save();
  result = run('success');assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /整体数据：已到齐/);
  result = run('failure');assert.equal(result.status, 1);
  assert.match(result.stdout, /数据更新步骤：failure/);

  // 收盘后 2 小时宽限期内：未选 ETF 仍停在上一交易日且 ok=true，应退出 0 而不误报
  const graceStatus = {
    checkedAt: '2026-10-20T20:45:00Z',
    expectedDate: '2026-10-20',
    requestedSources: ['Fear & Greed'],
    requestedComplete: true,
    complete: false,
    results: ['Fear & Greed', 'SPY', 'QQQ', 'VGT', 'SMH', 'BRK-B'].map(symbol => ({
      symbol,
      ok: true,
      date: symbol === 'Fear & Greed' ? '2026-10-20' : '2026-10-19',
      checkedAt: '2026-10-20T20:45:00Z'
    }))
  };
  await writeFile(path.join(root, 'public/data/status.json'), JSON.stringify(graceStatus));
  result = run('success');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /宽限窗口内/);

  // 本轮已请求的行情仍为上一交易日，更新器按当日写入 fresh=false。
  graceStatus.requestedSources.push('SPY');
  graceStatus.requestedComplete = false;
  Object.assign(graceStatus.results[1], { fresh: false, expectedDate: graceStatus.expectedDate });
  const checkGrace = async expected => {
    await writeFile(path.join(root, 'public/data/status.json'), JSON.stringify(graceStatus));
    assert.equal(run('success').status, expected);
  };
  await checkGrace(0);
  graceStatus.results[1].missingDates = ['2026-10-16'];
  await checkGrace(1);
  delete graceStatus.results[1].missingDates;
  graceStatus.checkedAt = '2026-10-20T22:00:00Z';
  await checkGrace(1);
  graceStatus.checkedAt = '2026-10-20T20:45:00Z';

  // 宽限期内若存在多日滞后（T-2）或 ok=false，仍必须退出 1
  graceStatus.results[1].date = '2026-10-16';
  await writeFile(path.join(root, 'public/data/status.json'), JSON.stringify(graceStatus));
  result = run('success');
  assert.equal(result.status, 1);
  graceStatus.results[1].date = '2026-10-19';
  graceStatus.results[2].ok = false;
  await writeFile(path.join(root, 'public/data/status.json'), JSON.stringify(graceStatus));
  result = run('success');
  assert.equal(result.status, 1);

  // STATUS_FILE 优先覆盖还原后的旧 public/data/status.json，准确汇报本轮状态
  const tempStatusFile = path.join(root, 'run-status.json');
  const freshRunStatus = {
    checkedAt: '2026-10-20T21:30:00Z',
    expectedDate: '2026-10-20',
    requestedSources: ['Fear & Greed'],
    requestedComplete: true,
    complete: true,
    results: ['Fear & Greed', 'SPY', 'QQQ', 'VGT', 'SMH', 'BRK-B'].map(symbol => ({
      symbol, ok: true, date: '2026-10-20', checkedAt: '2026-10-20T21:30:00Z'
    }))
  };
  await writeFile(tempStatusFile, JSON.stringify(freshRunStatus));
  result = run('success', { STATUS_FILE: tempStatusFile });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /本轮选择：Fear & Greed\n/);
  assert.match(result.stdout, /整体数据：已到齐/);
});
