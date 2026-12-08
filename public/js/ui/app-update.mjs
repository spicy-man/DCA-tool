import { getDeploymentInfo } from '../services/data-client.mjs';
import { bi } from '../i18n/index.mjs';

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const parseSemver = v => (typeof v === 'string' ? v.trim().match(SEMVER_RE)?.slice(1).map(Number) ?? null : null);

export function isNewerVersion(remoteVersion, currentVersion) {
  const remote = parseSemver(remoteVersion), current = parseSemver(currentVersion);
  if (!remote || !current) return false;
  for (let i = 0; i < 3; i++) if (remote[i] !== current[i]) return remote[i] > current[i];
  return false;
}

export const readCurrentAppVersion = (doc = globalThis.document) => doc?.querySelector?.('meta[name="app-version"]')?.content?.trim() || '';

function mountBanner(doc, banner) {
  const shell = doc.querySelector?.('.shell');
  if (shell) {
    const main = shell.querySelector?.('main');
    if (main && typeof shell.insertBefore === 'function') { shell.insertBefore(banner, main); return; }
    if (typeof shell.prepend === 'function') { shell.prepend(banner); return; }
  }
  doc.body?.prepend?.(banner);
}

export function createAppUpdateWatcher({ doc = globalThis.document, win = globalThis, getDeployment = getDeploymentInfo, reload = () => win?.location?.reload?.() } = {}) {
  let checking = false, dismissedVersion = null, banner = null, textNode = null;
  const makeNode = (tag, cls, text) => Object.assign(doc.createElement(tag), { className: cls, ...(text !== undefined ? { textContent: text } : {}) });

  function showBanner(nextVersion) {
    if (!doc?.createElement) return;
    if (!banner) {
      banner = makeNode('div', 'app-update-banner');
      banner.id = 'app-update-banner';
      banner.setAttribute?.('role', 'status'); banner.setAttribute?.('aria-live', 'polite');
      textNode = makeNode('span', 'app-update-text');
      const actions = makeNode('div', 'app-update-actions');
      const reloadBtn = Object.assign(makeNode('button', 'app-update-reload', bi('立即更新', 'Refresh Now')), { type: 'button' });
      const dismissBtn = Object.assign(makeNode('button', 'app-update-dismiss', bi('稍后', 'Later')), { type: 'button' });
      reloadBtn.addEventListener('click', () => reload());
      dismissBtn.addEventListener('click', () => { dismissedVersion = banner.dataset?.version || nextVersion; banner.hidden = true; });
      actions.append(reloadBtn, dismissBtn);
      banner.append(textNode, actions);
      mountBanner(doc, banner);
    }
    if (banner.dataset) banner.dataset.version = nextVersion;
    textNode.textContent = bi(`发现新版本 v${nextVersion}，刷新后生效。`, `New version v${nextVersion} available. Refresh to update.`);
    banner.hidden = false;
  }

  async function checkForUpdate(prefetchedInfo = null) {
    const currentVersion = readCurrentAppVersion(doc);
    if (!currentVersion) return false;
    let info = prefetchedInfo;
    if (!info) {
      if (win?.navigator?.onLine === false || checking) return false;
      checking = true;
      try { info = await getDeployment(); } catch { return false; } finally { checking = false; }
    }
    const nextVersion = info?.version?.trim?.() || '';
    if (!isNewerVersion(nextVersion, currentVersion) || nextVersion === dismissedVersion) return false;
    showBanner(nextVersion);
    return true;
  }
  return { checkForUpdate };
}
