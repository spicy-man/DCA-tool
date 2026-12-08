import { refreshFunds, summarizeFundGroups } from '../server/updater.mjs';

try {
  const group = process.argv.find(arg => arg.startsWith('--group='))?.slice('--group='.length);
  const snapshot = await refreshFunds(group ? { group } : {});
  const summary = snapshot.groups ? summarizeFundGroups(snapshot.groups) : {
    ok: snapshot.ok,
    checkedAt: snapshot.checkedAt,
    count: snapshot.rows.length,
    performanceDate: snapshot.performance?.endDate,
    performanceComplete: snapshot.performance?.complete,
    error: snapshot.error || snapshot.performance?.error
  };
  console.log(JSON.stringify({
    ok: summary.ok,
    checkedAt: summary.checkedAt,
    count: summary.count,
    performanceDate: summary.performanceDate,
    performanceComplete: summary.performanceComplete,
    groups: snapshot.groups,
    error: summary.error
  }));
  if (!snapshot.complete) process.exitCode = 1;
} catch (error) {
  console.error('基金快照更新失败，请检查数据源连接或更新锁。', error?.publicMessage || error?.message || error);
  process.exitCode = 1;
}
