const WEEKDAY_INDEX = Object.freeze({
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
});

const SLOT_SPECS = Object.freeze([
  ['11 9 * * 2-6', 'Asia/Shanghai', 11, 9, null, [2, 3, 4, 5, 6]],
  ['17 15 * * 1-6', 'Asia/Shanghai', 17, 15, null, [1, 2, 3, 4, 5, 6]],
  ['23 21 * * 1-6', 'Asia/Shanghai', 23, 21, null, [1, 2, 3, 4, 5, 6]],
  ['29 4 * * 2-6', 'America/New_York', 29, 4, null, [2, 3, 4, 5, 6]],
  ['17 10 * * 1-5', 'America/New_York', 17, 10, null, [1, 2, 3, 4, 5]],
  ['13 13 * 7,11,12 1-5', 'America/New_York', 13, 13, [7, 11, 12], [1, 2, 3, 4, 5]],
  ['19 14 * 7,11,12 1-5', 'America/New_York', 19, 14, [7, 11, 12], [1, 2, 3, 4, 5]],
  ['13 16 * * 1-5', 'America/New_York', 13, 16, null, [1, 2, 3, 4, 5]],
  ['19 17 * * 1-5', 'America/New_York', 19, 17, null, [1, 2, 3, 4, 5]],
  ['37 18 * * 1-5', 'America/New_York', 37, 18, null, [1, 2, 3, 4, 5]],
  ['23 22 * * 1-5', 'America/New_York', 23, 22, null, [1, 2, 3, 4, 5]]
]);

export const DATA_REFRESH_SLOTS = Object.freeze(
  SLOT_SPECS.map(([cron, timeZone, minute, hour, months, weekdays]) =>
    Object.freeze({
      cron,
      timeZone,
      minute,
      hour,
      months: months ? Object.freeze([...months]) : null,
      weekdays: Object.freeze([...weekdays])
    })
  )
);

const FORMATTERS = new Map();

function zonedParts(timestamp, timeZone) {
  let formatter = FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      month: 'numeric',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23'
    });
    FORMATTERS.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(new Date(timestamp));
  const values = {};
  for (const part of parts) {
    if (part.type !== 'literal') values[part.type] = part.value;
  }
  return {
    month: Number(values.month),
    weekday: WEEKDAY_INDEX[values.weekday],
    hour: Number(values.hour) % 24,
    minute: Number(values.minute)
  };
}

export function matchRefreshSlot(timestamp = Date.now()) {
  const byZone = new Map();
  for (const slot of DATA_REFRESH_SLOTS) {
    let parts = byZone.get(slot.timeZone);
    if (!parts) {
      parts = zonedParts(timestamp, slot.timeZone);
      byZone.set(slot.timeZone, parts);
    }
    if (parts.minute !== slot.minute || parts.hour !== slot.hour) continue;
    if (!slot.weekdays.includes(parts.weekday)) continue;
    if (slot.months && !slot.months.includes(parts.month)) continue;
    return slot;
  }
  return null;
}

export async function dispatchRefreshWorkflow(env, slot, fetchImpl = globalThis.fetch) {
  const token = String(env?.GITHUB_DISPATCH_TOKEN || '').trim();
  if (!token) {
    console.warn(`Skipping workflow dispatch for "${slot.cron}": GITHUB_DISPATCH_TOKEN is not set.`);
    return { dispatched: false, reason: 'missing_token', cron: slot.cron };
  }
  const repo = String(env?.GITHUB_REPO || 'spicy-man/DCA-tool').trim();
  const workflow = String(env?.GITHUB_WORKFLOW || 'update-data.yml').trim();
  const ref = String(env?.GITHUB_REF || 'main').trim();
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'dca-data-cron',
      'X-GitHub-Api-Version': '2022-11-28'
    },
    body: JSON.stringify({
      ref,
      inputs: {
        force: 'false',
        schedule: slot.cron
      }
    })
  });

  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    throw Error(`GitHub workflow dispatch failed (${response.status}) for "${slot.cron}": ${detail}`);
  }
  return { dispatched: true, cron: slot.cron, status: response.status };
}

export default {
  async fetch(request, env) {
    return env.ASSETS.fetch(request);
  },
  async scheduled(event, env) {
    const slot = matchRefreshSlot(event?.scheduledTime ?? Date.now());
    if (!slot) return;
    await dispatchRefreshWorkflow(env, slot);
  }
};
