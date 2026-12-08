import { fileURLToPath } from 'node:url';
import { readJsonOptional } from '../server/storage.mjs';
import { scheduledPlan } from '../server/refresh-schedule.mjs';

const status = await readJsonOptional(fileURLToPath(new URL('../public/data/status.json', import.meta.url)));
const customConfig = await readJsonOptional(fileURLToPath(new URL('../public/data/custom-symbols.json', import.meta.url)));
const customSymbols = Array.isArray(customConfig)
  ? customConfig.map(item => (typeof item === 'string' ? item : item?.symbol)).filter(Boolean)
  : [];

const plan = scheduledPlan(process.env.REFRESH_SCHEDULE, Date.now(), { status, customSymbols, catchUp: true });
console.log('sources=' + plan.sources.join(','));
console.log('funds=' + (plan.funds ? 'true' : 'false'));
