import { waitAnimations } from './format.mjs';

let supportsDisplayTransition;

export function canTransitionDisplay() {
  if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
  if (!globalThis.CSS?.supports?.('transition-behavior', 'allow-discrete') || !globalThis.document?.body) return false;
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  globalThis.getComputedStyle?.(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransition = globalThis.getComputedStyle?.(probe).display === 'block';
  probe.remove();
  return Boolean(supportsDisplayTransition);
}

const supportsTopLayerExit = () => Boolean(globalThis.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay());

export async function closeDialog(dialog) {
  if (!dialog) return;
  if (supportsTopLayerExit() || !dialog.getAnimations || !dialog.setAttribute) { dialog.close?.(); return; }
  if (dialog.hasAttribute?.('data-closing')) return;
  dialog.setAttribute('data-closing', '');
  await waitAnimations(dialog.getAnimations({ subtree: true }), 600);
  if (!dialog.hasAttribute?.('data-closing')) return;
  dialog.removeAttribute?.('data-closing');
  dialog.close?.();
}

export function bindDialogExitFallback(dialog) {
  if (!dialog?.addEventListener) return;
  for (const type of ['cancel', 'command']) {
    dialog.addEventListener(type, e => {
      if ((type === 'command' && e.command !== 'close') || supportsTopLayerExit()) return;
      e.preventDefault(); closeDialog(dialog);
    });
  }
}

export function enableDialogLightDismiss(dialog) {
  if (!dialog?.addEventListener || Boolean(globalThis.HTMLDialogElement?.prototype && 'closedBy' in HTMLDialogElement.prototype)) return;
  const outside = e => {
    if (!dialog.getBoundingClientRect) return false;
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', e => { pressedOutside = e.target === dialog && outside(e); });
  dialog.addEventListener('pointerup', e => { if (pressedOutside && e.target === dialog && outside(e)) closeDialog(dialog); pressedOutside = false; });
}

export function bindDialogCommands(root = globalThis.document) {
  if (!root?.querySelectorAll || Boolean(globalThis.HTMLButtonElement?.prototype && 'commandForElement' in HTMLButtonElement.prototype)) return;
  for (const button of root.querySelectorAll('button[commandfor][command]')) {
    button.addEventListener('click', () => {
      const target = root.getElementById?.(button.getAttribute('commandfor')), cmd = button.getAttribute('command');
      if (target && cmd === 'close') closeDialog(target);
      else if (target && cmd === 'show-modal') target.showModal?.();
    });
  }
}
