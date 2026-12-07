import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYMBOLS } from '../public/js/domain/market.mjs';
import { FUND_GROUPS } from '../public/js/domain/funds.mjs';

const rootDir = fileURLToPath(new URL('../', import.meta.url));

test('package.json 保持零第三方依赖与 Node >=20 引擎约束', async () => {
  const pkg = JSON.parse(await readFile(path.join(rootDir, 'package.json'), 'utf8'));
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0, 'dependencies must be empty');
  assert.equal(Object.keys(pkg.devDependencies ?? {}).length, 0, 'devDependencies must be empty');
  assert.match(String(pkg.engines?.node ?? ''), />=\s*20/);
});

test('.gitignore 与 git 追踪文件不包含构建产物、锁文件、临时文件或个人自选股数据', async () => {
  const gitignore = await readFile(path.join(rootDir, '.gitignore'), 'utf8');
  for (const rule of ['dist/', '*.tmp', 'public/data/.refresh.lock', 'public/data/*.json']) {
    assert.ok(gitignore.includes(rule), `.gitignore missing ${rule}`);
  }
  const allowedDataFiles = new Set([
    'fear-greed.csv',
    'status.json',
    ...Object.values(FUND_GROUPS).map(group => group.snapshotFile),
    ...SYMBOLS.map(symbol => `${symbol.toLowerCase()}.json`)
  ]);
  for (const file of allowedDataFiles) {
    if (file.endsWith('.json')) {
      assert.ok(gitignore.includes(`!public/data/${file}`), `.gitignore missing exception !public/data/${file}`);
    }
  }

  if (!existsSync(path.join(rootDir, '.git'))) return;
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: rootDir, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);

  assert.equal(tracked.includes('package-lock.json'), false, 'package-lock.json must not be tracked');
  for (const rel of tracked) {
    assert.equal(rel.startsWith('dist/'), false, `dist/ must not be tracked: ${rel}`);
    assert.equal(rel.endsWith('.tmp'), false, `*.tmp must not be tracked: ${rel}`);
    assert.equal(rel, rel === 'public/data/.refresh.lock' ? '__FORBIDDEN__' : rel, 'lock file must not be tracked');
    if (rel.startsWith('public/data/')) {
      const name = rel.slice('public/data/'.length);
      assert.ok(allowedDataFiles.has(name), `non-builtin data file tracked in git: ${rel}`);
    }
  }
});

test('现存核心与活跃文档的相对本地链接均指向真实存在的文件', async () => {
  const docFiles = [];
  for (const name of ['README.md', 'README.en.md', 'AGENTS.md']) {
    if (existsSync(path.join(rootDir, name))) docFiles.push(name);
  }
  const docsPath = path.join(rootDir, 'docs');
  if (existsSync(docsPath)) {
    for (const name of await readdir(docsPath)) {
      if (name.endsWith('.md') && name !== 'review-archive.md') {
        docFiles.push(path.join('docs', name));
      }
    }
  }
  for (const relDoc of docFiles) {
    const absDoc = path.join(rootDir, relDoc);
    const content = await readFile(absDoc, 'utf8');
    for (const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const target = match[1].trim();
      if (/^(https?:|mailto:|#)/i.test(target)) continue;
      const cleanPath = target.split('#')[0].split('?')[0];
      if (!cleanPath) continue;
      const resolved = path.resolve(path.dirname(absDoc), cleanPath);
      assert.ok(existsSync(resolved), `${relDoc}: broken local link -> ${target}`);
    }
  }
});
