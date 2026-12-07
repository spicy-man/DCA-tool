import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {checkVersion,syncVersion,readVersion,projectRoot} from '../scripts/version.mjs';

test('项目版本、徽标、更新记录和可选锁文件保持一致',async()=>{
 assert.equal(await checkVersion(),await readVersion());
});
test('拒绝版本漂移，同步脚本修复生成字段并保留人工版本条目',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'dca-version-'));
 t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(path.join(root,'public'));
 await writeFile(path.join(root,'package.json'),JSON.stringify({version:'99.8.7'}));
 await writeFile(path.join(root,'public/index.html'),await readFile(path.join(projectRoot,'public/index.html')));
 await writeFile(path.join(root,'public/funds.html'),await readFile(path.join(projectRoot,'public/funds.html')));
 await writeFile(path.join(root,'public/channel.html'),await readFile(path.join(projectRoot,'public/channel.html')));
 await writeFile(path.join(root,'public/style.css'),(await readFile(path.join(projectRoot,'public/style.css'),'utf8')).replace(/\?v=[^'")]+/g,''));
 const log=await readFile(path.join(projectRoot,'CHANGELOG.md'),'utf8');await writeFile(path.join(root,'CHANGELOG.md'),log.replace(/^(## [^\n]* )v\d+\.\d+\.\d+ /m,'$1v99.8.7 '));
 await writeFile(path.join(root,'package-lock.json'),JSON.stringify({version:'1.0.0',packages:{'':{version:'1.0.0'}}}));
 await assert.rejects(checkVersion(root),/徽标/);
 await syncVersion({root,date:'2026-10-17'});assert.equal(await checkVersion(root),'99.8.7');
 for(const page of ['public/index.html','public/funds.html','public/channel.html']){
  const pageHtml=await readFile(path.join(root,page),'utf8');
  assert.ok(pageHtml.includes('style.css?v=99.8.7'),page);
  assert.ok(pageHtml.includes('<meta name="app-version" content="99.8.7">'),page);
 }
 const fundsFile=path.join(root,'public/funds.html');
 await writeFile(fundsFile,(await readFile(fundsFile,'utf8')).replace('<meta name="app-version" content="99.8.7">','<meta name="app-version" content="1.0.0">'));
 await assert.rejects(checkVersion(root),/应用版本元数据/);
 await syncVersion({root,date:'2026-10-17'});assert.equal(await checkVersion(root),'99.8.7');
 await writeFile(fundsFile,(await readFile(fundsFile,'utf8')).replace('?v=99.8.7',''));
 await assert.rejects(checkVersion(root),/CSS 缓存版本/);
 await syncVersion({root,date:'2026-10-17'});assert.equal(await checkVersion(root),'99.8.7');
 const styleFile=path.join(root,'public/style.css');
 const styles=await readFile(styleFile,'utf8');
 assert.equal((styles.match(/@import/g)||[]).length,(styles.match(/\?v=99\.8\.7/g)||[]).length);
 await writeFile(styleFile,styles.replace('?v=99.8.7','?v=1.0.0'));
 await assert.rejects(checkVersion(root),/CSS 缓存版本/);
 await syncVersion({root,date:'2026-10-17'});assert.equal(await checkVersion(root),'99.8.7');
 const synced=await readFile(path.join(root,'CHANGELOG.md'),'utf8');await writeFile(path.join(root,'CHANGELOG.md'),synced.replace(/^(## [^\n]* )v99\.8\.7 /m,'$1v1.0.0 '));
 await assert.rejects(checkVersion(root),/最新版本条目/);
 await writeFile(path.join(root,'CHANGELOG.md'),synced.replace(/更新日期: \d{4}-\d{2}-\d{2}/,'更新日期: 2026-02-30'));
 await assert.rejects(checkVersion(root),/更新日期/);
 await writeFile(path.join(root,'CHANGELOG.md'),synced.replace(/ \[(NEW|FIX|BREAKING)\]$/m,''));
 await assert.rejects(checkVersion(root),/类型标签/);
 await writeFile(path.join(root,'CHANGELOG.md'),synced.replace(/^## [^\s]+ (v99\.8\.7 .+ )\[(NEW|FIX|BREAKING)\]$/m,'## ✨ $1[FIX]'));
 await assert.rejects(checkVersion(root),/图标或类型标签/);
 await writeFile(path.join(root,'package.json'),JSON.stringify({version:'099.8.7'}));await assert.rejects(readVersion(root),/MAJOR/);
});
