import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, {
  DATA_REFRESH_SLOTS,
  dispatchRefreshWorkflow,
  matchRefreshSlot
} from '../scripts/cf-data-worker.mjs';

test('DATA_REFRESH_SLOTS 与 update-data.yml 及 wrangler.data.toml 单 cron 触发器保持一致', () => {
  const workflow = readFileSync(new URL('../.github/workflows/update-data.yml', import.meta.url), 'utf8');
  const scheduleSection = workflow.replaceAll('\r\n', '\n').split('\n  schedule:\n')[1]?.split('\n  workflow_dispatch:\n')[0] || '';
  const workflowSlots = [...scheduleSection.matchAll(/-\s*cron:\s*'([^']+)'\s*\n\s*timezone:\s*(\S+)/g)]
    .map(([, cron, timeZone]) => ({ cron, timeZone }));

  assert.deepEqual(
    DATA_REFRESH_SLOTS.map(({ cron, timeZone }) => ({ cron, timeZone })),
    workflowSlots
  );

  const wrangler = readFileSync(new URL('../wrangler.data.toml', import.meta.url), 'utf8');
  const cronMatch = /crons\s*=\s*\[\s*"([^"]+)"\s*\]/.exec(wrangler);
  assert.ok(cronMatch, 'wrangler.data.toml must declare exactly one cron trigger');
  const triggerMinutes = new Set(cronMatch[1].split(' ')[0].split(',').map(Number));
  for (const slot of DATA_REFRESH_SLOTS) {
    assert.ok(triggerMinutes.has(slot.minute), `wrangler.data.toml cron missing minute ${slot.minute}`);
  }
});

test('matchRefreshSlot 正确处理夏令时、冬令时、北京时区与提前收盘月份', () => {
  assert.equal(matchRefreshSlot(Date.parse('2026-12-15T01:11:00Z'))?.cron, '11 9 * * 2-6');
  assert.equal(matchRefreshSlot(Date.parse('2026-12-14T01:11:00Z')), null);
  assert.equal(matchRefreshSlot(Date.parse('2026-12-14T07:17:00Z'))?.cron, '17 15 * * 1-6');
  assert.equal(matchRefreshSlot(Date.parse('2026-12-14T13:23:00Z'))?.cron, '23 21 * * 1-6');

  // 美东冬令时（EST = UTC-5）：2026-12-14 16:13 EST = 21:13Z
  assert.equal(matchRefreshSlot(Date.parse('2026-12-14T21:13:00Z'))?.cron, '13 16 * * 1-5');
  // 美东夏令时（EDT = UTC-4）：2026-07-06 16:13 EDT = 20:13Z
  assert.equal(matchRefreshSlot(Date.parse('2026-07-06T20:13:00Z'))?.cron, '13 16 * * 1-5');

  // 提前收盘槽位仅匹配 7/11/12 月
  assert.equal(matchRefreshSlot(Date.parse('2026-12-24T18:13:00Z'))?.cron, '13 13 * 7,11,12 1-5');
  assert.equal(matchRefreshSlot(Date.parse('2026-10-15T17:13:00Z')), null);

  // 周六美东 04:29 EST = 09:29Z
  assert.equal(matchRefreshSlot(Date.parse('2026-12-12T09:29:00Z'))?.cron, '29 4 * * 2-6');
  // 周日不匹配
  assert.equal(matchRefreshSlot(Date.parse('2026-12-13T09:29:00Z')), null);
});

test('dispatchRefreshWorkflow 在缺令牌时跳过，配置令牌时发送 workflow_dispatch 并在失败时抛错', async () => {
  const slot = DATA_REFRESH_SLOTS.find(item => item.cron === '13 16 * * 1-5');
  const skipped = await dispatchRefreshWorkflow({}, slot, () => {
    throw Error('should not fetch without token');
  });
  assert.deepEqual(skipped, { dispatched: false, reason: 'missing_token', cron: '13 16 * * 1-5' });

  const calls = [];
  const okResult = await dispatchRefreshWorkflow(
    {
      GITHUB_DISPATCH_TOKEN: 'ghp_test_token',
      GITHUB_REPO: 'spicy-man/DCA-tool',
      GITHUB_WORKFLOW: 'update-data.yml',
      GITHUB_REF: 'main'
    },
    slot,
    async (url, init) => {
      calls.push({ url, init });
      return new Response(null, { status: 204 });
    }
  );
  assert.deepEqual(okResult, { dispatched: true, cron: '13 16 * * 1-5', status: 204 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.github.com/repos/spicy-man/DCA-tool/actions/workflows/update-data.yml/dispatches');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer ghp_test_token');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    ref: 'main',
    inputs: { force: 'false', schedule: '13 16 * * 1-5' }
  });

  await assert.rejects(
    dispatchRefreshWorkflow(
      { GITHUB_DISPATCH_TOKEN: 'ghp_bad' },
      slot,
      async () => new Response('Bad credentials', { status: 401 })
    ),
    /GitHub workflow dispatch failed \(401\)/
  );
});

test('worker.fetch 透传静态资产，worker.scheduled 仅在命中槽位时派发', async () => {
  const seen = [];
  const env = {
    ASSETS: {
      async fetch(req) {
        seen.push(req.url);
        return new Response('ok', { status: 200 });
      }
    }
  };
  const res = await worker.fetch(new Request('https://dca-data.ggstar.workers.dev/reminder-signals.json'), env);
  assert.equal(res.status, 200);
  assert.deepEqual(seen, ['https://dca-data.ggstar.workers.dev/reminder-signals.json']);

  // 非槽位分钟直接返回，不触发任何网络调用
  await worker.scheduled({ scheduledTime: Date.parse('2026-12-14T12:00:00Z') }, {});
});
