import { SYMBOLS } from '../../public/js/domain/market.mjs';
import { authorized } from './access.mjs';
import { overview, lookup, change, dashboard, reveal } from './store.mjs';
import { page, client } from './view.mjs';

function reply(body, status = 200, type = 'text/plain') {
  return new Response(body, {status, headers:{
    'Content-Type': type+'; charset=utf-8', 'Cache-Control':'private, no-store',
    'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
    'X-Robots-Tag':'noindex, nofollow','X-Frame-Options':'DENY',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  }});
}
const json = value => reply(JSON.stringify(value),200,'application/json');
function safeUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

async function prices(env) {
  try {
    const base = (env?.DATA_URL || 'https://dca-data.ggstar.workers.dev').replace(/\/?$/, '/');
    const response = env?.DATA?.fetch
      ? await env.DATA.fetch(new Request('https://dca-data/reminder-signals.json'))
      : await fetch(new URL('reminder-signals.json', base).href, {signal:AbortSignal.timeout(10000)});
    if (!response.ok) return {error:'HTTP '+response.status,missing:[]};
    const feed = await response.json();
    if (feed?.version!==1 || typeof feed.assets!=='object' || !feed.assets || !Array.isArray(feed.scores)) return {error:'数据格式不符',missing:[]};
    const missing = SYMBOLS.filter(symbol=>!Object.keys(feed.assets[symbol] || {}).length);
    const dates = SYMBOLS.filter(s=>!missing.includes(s)).map(s=>Object.keys(feed.assets[s]).sort().at(-1));
    return {missing,price:dates.sort()[0],score:feed.scores.at(-1)?.date};
  } catch (err) {
    return {error:err?.name==='TimeoutError'?'请求超时':err instanceof SyntaxError?'解析失败':'网络失败',missing:[]};
  }
}

export default {
  async fetch(req,env) {
    if (!await authorized(req,env)) return reply('Forbidden',403);
    const {pathname,search} = new URL(req.url);
    if (search) return reply('Not found',404);
    try {
      if (req.method==='GET') {
        if (pathname==='/') return reply(page,200,'text/html');
        if (pathname==='/app.js') return reply(client,200,'text/javascript');
      }
      if (req.method!=='POST' || !['/summary','/dashboard','/reveal','/lookup','/change'].includes(pathname)) return reply('Not found',404);
      if (req.headers.get('Origin')!==env.ADMIN_ORIGIN || req.headers.get('X-DCA-Admin')!=='1' ||
          req.headers.get('Content-Type')!=='application/json') return reply('Forbidden',403);
      if (!req.headers.has('Content-Length') || Number(req.headers.get('Content-Length'))>2048) return reply('Invalid request',413);
      const data = await req.json();
      if (!data || typeof data!=='object') return reply('Invalid request',400);
      const now = Date.now();
      if (pathname==='/summary') {
        const [info,market] = await Promise.all([overview(env.DB,now),prices(env)]);
        return json({...info,market,writes:env.ADMIN_WRITES==='on',mailbox:safeUrl(env.MAILBOX_URL)});
      }
      if (pathname==='/dashboard') return json(await dashboard(env.DB,now));
      if (pathname==='/reveal') return json(await reveal(env.DB,data.id));
      if (pathname==='/lookup') return json(await lookup(env.DB,data.email,now));
      if (env.ADMIN_WRITES!=='on' || data.confirmed!==true) return reply('Forbidden',403);
      return await change(env.DB,data,now) ? json({ok:true}) : reply('Not changed',409);
    } catch (err) {
      return err instanceof RangeError || err instanceof SyntaxError ? reply('Invalid request',400) : reply('Unavailable',503);
    }
  }
};
