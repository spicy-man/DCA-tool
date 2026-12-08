import { bindDialogExitFallback, closeDialog, enableDialogLightDismiss } from './dialog-utils.mjs';
import { readStorage, writeStorage } from './format.mjs';

const storageKey = 'seeker.welcome.v1';

export function initWelcomeDialog({ openStrategyDialog }) {
  const $ = id => document.getElementById(id), dialog = $('welcome-dialog'), preference = $('welcome-show-again');
  const saved = readStorage(storageKey);
  preference.checked = saved === 'always';
  const open = () => { dialog.showModal(); dialog.querySelector('.welcome-body').scrollTop = 0; };
  const save = () => writeStorage(storageKey, preference.checked ? 'always' : 'seen');
  preference.addEventListener('change', save);
  $('welcome-help').addEventListener('click', open);
  $('welcome-strategy').addEventListener('click', async () => { await closeDialog(dialog); openStrategyDialog(); });
  dialog.addEventListener('close', save);
  bindDialogExitFallback(dialog); enableDialogLightDismiss(dialog);
  if (saved !== 'seen') open();
}
