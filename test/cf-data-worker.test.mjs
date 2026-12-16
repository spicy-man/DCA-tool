import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, {
  DATA_REFRESH_SLOTS,
  dispatchRefreshWorkflow,
  matchRefreshSlot
} from '../scripts/cf-data-worker.mjs';

test('DATA_REFRESH_SLOTS 与 wrangler.data.toml 单 cron 触发器一致，且 update-data.yml 已停用原生 schedule', () => {
  const workflow = readFileSync(new URL('../.github/workflows/update-data.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const onSection = workflow.split('\npermissions:\n')[0];
  assert.doesNotMatch(onSection, /\n  schedule:\n/, 'update-data.yml should not duplicate schedule triggers');
  assert.match(onSection, /\n  workflow_dispatch:\n/, 'update-data.yml must keep workflow_dispatch');

  assert.equal(DATA_REFRESH_SLOTS.length, 6);
  assert.equal(new Set(DATA_REFRESH_SLOTS.map(slot => slot.cron)).size, DATA_REFRESH_SLOTS.length);

  const wrangler = readFileSync(new URL('../wrangler.data.toml', import.meta.url), 'utf8');
  const cronMatch = /crons\s*=\s*\[\s*"([^"]+)"\s*\]/.exec(wrangler);
  assert.ok(cronMatch, 'wrangler.data.toml must declare exactly one cron trigger');
  const triggerMinutes = new Set(cronMatch[1].split(' ')[0].split(',').map(Number));
  const slotMinutes = new Set(DATA_REFRESH_SLOTS.map(slot => slot.minute));
  assert.deepEqual(triggerMinutes, slotMinutes);
});

test('matchRefreshSlot 正确处理夏令时、冬令时、北京时区与提前收盘月份', () => {
  // 北京时间周一至周五 10:45 = 02:45Z，15:15 = 07:15Z
  assert.equal(matchRefreshSlot(Date.parse('2026-12-14T02:45:00Z'))?.cron, '45 10 * * 1-5');
  assert.equal(matchRefreshSlot(Date.parse('2026-12-14T07:15:00Z'))?.cron, '15 15 * * 1-5');
  // 周六北京时间不抓国内 ETF
  assert.equal(matchRefreshSlot(Date.parse('2026-12-12T02:45:00Z')), null);
  assert.equal(matchRefreshSlot(Date.parse('2026-12-12T07:15:00Z')), null);

  // 美东冬令时（EST = UTC-5）：2026-12-14 16:15 EST = 21:15Z，17:15 EST = 22:15Z
  assert.equal(matchRefreshSlot(Date.parse('2026-12-14T21:15:00Z'))?.cron, '15 16 * * 1-5');
  assert.equal(matchRefreshSlot(Date.parse('2026-12-14T22:15:00Z'))?.cron, '15 17 * * 1-5');
  // 美东夏令时（EDT = UTC-4）：2026-07-06 16:15 EDT = 20:15Z
  assert.equal(matchRefreshSlot(Date.parse('2026-07-06T20:15:00Z'))?.cron, '15 16 * * 1-5');

  // 提前收盘槽位仅匹配 7/11/12 月
  assert.equal(matchRefreshSlot(Date.parse('2026-12-24T18:15:00Z'))?.cron, '15 13 * 7,11,12 1-5');
  assert.equal(matchRefreshSlot(Date.parse('2026-10-15T17:15:00Z')), null);

  // 周六美东 04:15 EST = 09:15Z（恐贪凌晨修正）
  assert.equal(matchRefreshSlot(Date.parse('2026-12-12T09:15:00Z'))?.cron, '15 4 * * 2-6');
  // 周日不匹配
  assert.equal(matchRefreshSlot(Date.parse('2026-12-13T09:15:00Z')), null);
});

test('dispatchRefreshWorkflow 在缺令牌时跳过，配置令牌时发送 workflow_dispatch 并在失败时抛错', async () => {
  const slot = DATA_REFRESH_SLOTS.find(item => item.cron === '15 16 * * 1-5');
  const skipped = await dispatchRefreshWorkflow({}, slot, () => {
    throw Error('should not fetch without token');
  });
  assert.deepEqual(skipped, { dispatched: false, reason: 'missing_token', cron: '15 16 * * 1-5' });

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
  assert.deepEqual(okResult, { dispatched: true, cron: '15 16 * * 1-5', status: 204 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.github.com/repos/spicy-man/DCA-tool/actions/workflows/update-data.yml/dispatches');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer ghp_test_token');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    ref: 'main',
    inputs: { force: 'false', schedule: '15 16 * * 1-5' }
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
