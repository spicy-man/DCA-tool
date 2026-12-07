import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const frontend = new URL('../public/js/', import.meta.url);
const chartsDir = new URL('../public/js/charts/', import.meta.url);
const servicesDir = new URL('../public/js/services/', import.meta.url);
const serverDir = new URL('../server/', import.meta.url);
const publicDir = new URL('../public/', import.meta.url);

async function modules(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
    if (entry.isDirectory()) found.push(...await modules(url));
    else if (entry.name.endsWith('.mjs')) found.push(url);
  }
  return found;
}

test('前端模块可在无 DOM 环境导入，只有启动入口执行初始化', async () => {
  for (const file of await modules(frontend)) {
    if (['app.mjs', 'funds-page.mjs', 'channel-page.mjs'].some(name => file.href === new URL(name, frontend).href)) continue;
    await import(file.href);
  }
});

test('领域层不依赖界面或 I/O，浏览器模块不引用服务端', async () => {
  for (const file of await modules(frontend)) {
    const source = await readFile(file, 'utf8');
    const refs = [...source.matchAll(/from\s*['"]([^'"]+)['"]/g)].map(match => match[1]);
    for (const ref of refs) {
      assert.ok(ref.startsWith('.'), file.pathname + ': browser module imports ' + ref);
      const target = new URL(ref, file);
      assert.ok(target.href.startsWith(frontend.href), file.pathname + ': import escapes frontend');
      await readFile(target);
      if (file.pathname.includes('/domain/')) assert.ok(target.pathname.includes('/domain/'), file.pathname + ': domain imports UI');
    }
    if (file.pathname.includes('/domain/')) assert.doesNotMatch(source, /\b(document|localStorage|fetch|process)\s*[.(]/);
  }
});

test('charts/ 仅做几何与绘图，services/ 不操作 DOM，全站不向 window 派发事件', async () => {
  for (const file of await modules(chartsDir)) {
    const source = await readFile(file, 'utf8');
    const refs = [...source.matchAll(/from\s*['"]([^'"]+)['"]/g)].map(match => match[1]);
    for (const ref of refs) {
      assert.ok(
        ref.startsWith('./') || ref.startsWith('../domain/') || ref.startsWith('../i18n/'),
        `${file.pathname}: charts module imports disallowed target ${ref}`
      );
    }
    assert.doesNotMatch(source, /\b(document|localStorage|fetch)\s*[.(]/, file.pathname);
  }

  for (const file of await modules(servicesDir)) {
    const source = await readFile(file, 'utf8');
    const refs = [...source.matchAll(/from\s*['"]([^'"]+)['"]/g)].map(match => match[1]);
    for (const ref of refs) {
      assert.ok(
        !/^\.\.\/(features|ui|charts)\/|^\.\.\/application\.mjs$/.test(ref),
        `${file.pathname}: services module imports UI/feature target ${ref}`
      );
    }
    assert.doesNotMatch(source, /\b(document|localStorage)\s*[.(]/, file.pathname);
  }

  for (const file of await modules(frontend)) {
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(source, /\bwindow\.dispatchEvent\s*\(/, file.pathname);
  }
});

test('server/ 仅可导入 domain/ 并统一经 storage.mjs 落盘', async () => {
  for (const file of await modules(serverDir)) {
    const source = await readFile(file, 'utf8');
    const refs = [...source.matchAll(/from\s*['"]([^'"]+)['"]/g)].map(match => match[1]);
    for (const ref of refs) {
      if (!ref.startsWith('.')) continue;
      const target = new URL(ref, file);
      if (target.href.startsWith(publicDir.href)) {
        assert.ok(
          target.pathname.includes('/public/js/domain/'),
          `${file.pathname}: server module imports non-domain public file ${ref}`
        );
      }
    }
    if (!file.pathname.endsWith('/server/storage.mjs')) {
      assert.doesNotMatch(source, /\bwriteFile(?:Sync)?\b/, `${file.pathname}: direct writeFile bypasses storage.mjs`);
    }
  }
});

test('前端资源路径兼容 /DCA-tool/ 子路径部署（禁用根绝对路径）', async () => {
  const htmlFiles = (await readdir(publicDir)).filter(name => name.endsWith('.html'));
  for (const name of htmlFiles) {
    const content = await readFile(new URL(name, publicDir), 'utf8');
    assert.doesNotMatch(content, /\b(?:href|src)\s*=\s*['"]\/(?!\/)/i, `public/${name}: root-absolute asset URL`);
    assert.doesNotMatch(content, /\bfetch\s*\(\s*['"]\/(?!\/)/, `public/${name}: root-absolute fetch`);
  }
  const styleContent = await readFile(new URL('style.css', publicDir), 'utf8');
  assert.doesNotMatch(styleContent, /url\(\s*['"]?\/(?!\/)/i, 'public/style.css: root-absolute URL');

  for (const file of await modules(frontend)) {
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(source, /\bfetch\s*\(\s*['"]\/(?!\/)/, `${file.pathname}: root-absolute fetch`);
  }
});

test('CSS 级联顺序、固定浅色主题与本地持久化键向后兼容', async () => {
  const cssDirFiles = (await readdir(new URL('css/', publicDir)))
    .filter(name => name.endsWith('.css'))
    .sort();
  const styleSource = await readFile(new URL('style.css', publicDir), 'utf8');
  const importedCss = [...styleSource.matchAll(/@import\s+url\(\s*['"]\.\/css\/([^'"?]+)(?:\?[^'"]*)?['"]\s*\)/g)]
    .map(match => match[1]);
  assert.equal(importedCss[0], 'page.css', 'style.css must load page.css first');
  assert.equal(importedCss.at(-1), 'modern.css', 'style.css must load modern.css last');
  assert.deepEqual([...importedCss].sort(), cssDirFiles, 'style.css must import every file in public/css/');

  for (const page of ['index.html', 'funds.html', 'channel.html', 'diagram.html']) {
    const html = await readFile(new URL(page, publicDir), 'utf8');
    assert.ok(
      html.includes('<meta name="color-scheme" content="only light">'),
      `public/${page}: missing only-light color-scheme meta`
    );
  }

  const expectedStorageKeys = [
    ['public/js/features/strategy/settings.mjs', ['seeker.pyramid.v1', 'seeker.symbol.v1', 'seeker.strategyView.v1']],
    ['public/js/features/strategy/kd.mjs', ['seeker.kd.v1']],
    ['public/js/features/market/chart.mjs', ['seeker.symbol.v1', 'seeker.priceScale.v1']],
    ['public/js/features/strategy/backtest.mjs', ['seeker.backtestScale.v1', 'seeker.backtestSeries.v1']],
    ['public/js/ui/chart-visibility.mjs', ['seeker.priceChartRevealed.v1']],
    ['public/js/ui/welcome-dialog.mjs', ['seeker.welcome.v1']],
    ['public/js/features/channel/storage.mjs', ['seeker.logChannel.v3', 'seeker.kd.v1']],
    ['public/js/i18n/index.mjs', ['dca.locale.v1']]
  ];
  for (const [relPath, keys] of expectedStorageKeys) {
    const content = await readFile(path.join(rootDir, relPath), 'utf8');
    for (const key of keys) {
      assert.ok(content.includes(`'${key}'`), `${relPath}: missing stable storage key ${key}`);
    }
  }
});

test('非 i18n 前端模块不得自建 locale 前缀/正则解析，须复用 i18n/index.mjs', async () => {
  for (const file of await modules(frontend)) {
    if (file.pathname.includes('/i18n/')) continue;
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(
      source,
      /\blocale\b[^\n;]*(?:\.startsWith\s*\(\s*['"](?:en|zh)|\/\^(?:en|zh))/,
      `${file.pathname}: reimplements locale parsing instead of reusing public/js/i18n/index.mjs`
    );
  }
});
