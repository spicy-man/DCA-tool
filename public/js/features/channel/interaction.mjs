import { MS_PER_YEAR, panChannelView, parseIsoDateUtc, zoomChannelView } from '../../domain/log-channel.mjs';
import {
  computeBodyDragAnchor, computeEndpointRotate, hitTestChannelHandle, resolveChannelHover
} from './charts.mjs';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const tryRelease = (canvas, pid) => {
  try { if (pid !== undefined && canvas?.hasPointerCapture?.(pid)) canvas.releasePointerCapture(pid); } catch {}
};

export function createChannelInteraction({
  upperCanvas,
  chartCanvases,
  isCompareActive,
  getActiveModel,
  getActiveConfig,
  getActiveFullBounds,
  getViewRange,
  getLastGeom,
  getShowProjection,
  getHoverT,
  setHover,
  clearHoverState,
  onViewChange,
  onTooltip,
  onRedrawDual,
  onFreezeHistSlope,
  onPersist,
  onRenderAll
}) {
  const activeTouches = new Map();
  let dragState = null, panState = null, pinchState = null;
  let wheelPendingView = null, wheelRaf = 0;
  let clearHoverTimer = null, hoverHandle = null;

  const cancelPendingWheel = () => {
    if (wheelRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(wheelRaf);
    wheelRaf = 0;
    wheelPendingView = null;
  };
  const clearScheduledHover = () => {
    if (clearHoverTimer) { clearTimeout(clearHoverTimer); clearHoverTimer = null; }
  };

  function clearHoverHandle() {
    hoverHandle = null;
    upperCanvas.classList.remove('is-handle-hover');
  }

  function reset() {
    dragState = panState = pinchState = hoverHandle = null;
    activeTouches.clear();
    cancelPendingWheel();
    clearScheduledHover();
    clearHoverState();
    for (const c of chartCanvases) c.classList.remove('is-handle-hover', 'is-dragging', 'is-panning', 'is-pannable');
  }

  function getHandleState() {
    const dragSide = dragState?.mode === 'left' || dragState?.mode === 'right' ? dragState.mode : null;
    return {
      activeHandle: dragSide || hoverHandle,
      pinnedHandle: dragSide ? (dragSide === 'left' ? 'right' : 'left') : null
    };
  }

  function clearHover() {
    clearScheduledHover();
    const hadHandle = Boolean(hoverHandle);
    clearHoverHandle();
    if (getHoverT() === null && !hadHandle) return;
    clearHoverState();
    if (!isCompareActive()) onRedrawDual(getActiveModel());
  }

  function handlePointer(canvas, clientX, clientY) {
    if (isCompareActive() || dragState || panState || pinchState) return;
    clearScheduledHover();
    const model = getActiveModel();
    const hover = model ? resolveChannelHover(canvas, getLastGeom(), model, clientX, getShowProjection()) : null;
    if (!hover) { clearHover(); return; }
    setHover(hover.targetT, hover.dateStr);
    onRedrawDual(model);
    onTooltip(model, clientX, clientY, hover);
  }

  function updateHandleHover(clientX, clientY, model) {
    const geom = getLastGeom();
    const hit = model && geom ? hitTestChannelHandle(upperCanvas, geom, clientX, clientY, model) : null;
    const nextHandle = hit === 'left' || hit === 'right' || hit === 'centerline' ? hit : null;
    const changed = nextHandle !== hoverHandle;
    hoverHandle = nextHandle;
    upperCanvas.classList.toggle('is-handle-hover', Boolean(hoverHandle));
    return { hit, changed };
  }

  function isInsidePlotX(canvas, clientX) {
    const geom = getLastGeom();
    if (!geom) return false;
    const x = clientX - canvas.getBoundingClientRect().left;
    return x >= geom.padLeft && x <= geom.padLeft + geom.plotW;
  }

  function scheduleWheelView(nextView) {
    wheelPendingView = nextView;
    if (typeof requestAnimationFrame !== 'function') { wheelPendingView = null; onViewChange(nextView); return; }
    if (!wheelRaf) wheelRaf = requestAnimationFrame(() => {
      wheelRaf = 0; const target = wheelPendingView; wheelPendingView = null;
      if (target !== undefined) onViewChange(target);
    });
  }

  function beginPinchOrTouch(canvas) {
    const pts = [...activeTouches.values()].filter(p => p.canvas === canvas);
    pinchState = null;
    if (panState?.canvas === canvas && panState.isTouch) { panState = null; canvas.classList.remove('is-panning'); }
    const bounds = getActiveFullBounds(), geom = getLastGeom();
    if (!bounds || !geom) return;
    const viewRange = getViewRange();
    if (pts.length >= 2) {
      const [a, b] = pts, rect = canvas.getBoundingClientRect();
      pinchState = {
        canvas, baseView: viewRange ? { ...viewRange } : { ...bounds },
        distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
        ratio: clamp(((a.x + b.x) / 2 - rect.left - geom.padLeft) / geom.plotW, 0, 1)
      };
      clearHoverState();
    } else if (pts.length === 1 && viewRange) {
      panState = { canvas, pointerId: pts[0].id, isTouch: true, startX: pts[0].x, startView: { ...viewRange }, moved: false };
    }
  }

  function handleSharedMove(canvas, event) {
    const geom = getLastGeom();
    if (event.pointerType === 'touch' && activeTouches.has(event.pointerId)) {
      activeTouches.set(event.pointerId, { id: event.pointerId, canvas, x: event.clientX, y: event.clientY });
      if (pinchState?.canvas === canvas) {
        const pts = [...activeTouches.values()].filter(p => p.canvas === canvas);
        if (pts.length >= 2 && geom) {
          const bounds = getActiveFullBounds(), [a, b] = pts, rect = canvas.getBoundingClientRect();
          const ratio = clamp(((a.x + b.x) / 2 - rect.left - geom.padLeft) / geom.plotW, 0, 1);
          const zoomed = zoomChannelView(pinchState.baseView, pinchState.ratio, pinchState.distance / Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), bounds);
          onViewChange(zoomed ? panChannelView(zoomed, pinchState.ratio - ratio, bounds) : null);
          return true;
        }
      }
      if (panState?.canvas === canvas && panState.pointerId === event.pointerId && geom) {
        const dx = event.clientX - panState.startX;
        if (panState.moved || Math.abs(dx) > 4) {
          panState.moved = true; canvas.classList.add('is-panning');
          onViewChange(panChannelView(panState.startView, -dx / geom.plotW, getActiveFullBounds()));
        }
        return true;
      }
      if (!getViewRange()) handlePointer(canvas, event.clientX, event.clientY);
      return true;
    }
    if (panState?.canvas === canvas && event.pointerId === panState.pointerId && geom) {
      const dx = event.clientX - panState.startX;
      if (!panState.moved && Math.abs(dx) <= 3) return true;
      panState.moved = true; clearHoverState(); canvas.classList.add('is-panning');
      onViewChange(panChannelView(panState.startView, -dx / geom.plotW, getActiveFullBounds()));
      return true;
    }
    return false;
  }

  function finishDrag(event = null, { force = false } = {}) {
    if (event?.pointerType === 'touch' && activeTouches.has(event.pointerId)) {
      const entry = activeTouches.get(event.pointerId);
      activeTouches.delete(event.pointerId);
      tryRelease(entry?.canvas, event.pointerId);
      beginPinchOrTouch(entry.canvas);
      if (!activeTouches.size && !getViewRange()) { clearScheduledHover(); clearHoverTimer = setTimeout(clearHover, 1800); }
    } else if (force && activeTouches.size) { activeTouches.clear(); pinchState = null; }

    let endedPan = false, endedPanCanvas = null;
    if (panState && (force || event?.pointerId === undefined || event.pointerId === panState.pointerId)) {
      endedPanCanvas = panState.canvas; const pid = panState.pointerId;
      panState = null; endedPan = true;
      endedPanCanvas?.classList.remove('is-panning');
      tryRelease(endedPanCanvas, pid);
    }

    const canSync = Boolean(!force && event?.type === 'pointerup' && event?.pointerType === 'mouse' && Number.isFinite(event.clientX) && !isCompareActive() && getLastGeom());
    const endingDrag = dragState && (force || event?.pointerId === undefined || event.pointerId === dragState.pointerId);
    if (!endingDrag) {
      if (endedPan && !isCompareActive()) {
        const hadHover = Boolean(hoverHandle), hadCross = getHoverT() !== null;
        const outside = !canSync || (endedPanCanvas && !isInsidePlotX(endedPanCanvas, event.clientX));
        if (hadHover) clearHoverHandle();
        if (outside && hadCross) clearHoverState();
        if (hadHover || (outside && hadCross)) onRedrawDual(getActiveModel());
      }
      return;
    }

    const { pointerId, moved: didMove, mode } = dragState;
    const wasHandle = mode === 'left' || mode === 'right', prevHover = hoverHandle;
    dragState = null; hoverHandle = null;
    upperCanvas.classList.remove('is-dragging', 'is-handle-hover');
    tryRelease(upperCanvas, pointerId);

    if (didMove) {
      onPersist(); onRenderAll();
      if (canSync) {
        const model = getActiveModel();
        if (updateHandleHover(event.clientX, event.clientY, model).changed) onRedrawDual(model);
      }
      return;
    }
    if (isCompareActive()) return;
    const model = getActiveModel();
    const { hit } = canSync ? updateHandleHover(event.clientX, event.clientY, model) : updateHandleHover(NaN, NaN, null);
    let cleared = false;
    if (!hit && getHoverT() !== null) { clearHoverState(); cleared = true; }
    if (wasHandle || prevHover !== hoverHandle || cleared) onRedrawDual(model);
  }

  for (const canvas of chartCanvases) {
    const isUpper = canvas === upperCanvas;
    canvas.addEventListener('wheel', event => {
      const geom = getLastGeom();
      if (isCompareActive() || !geom || !isInsidePlotX(canvas, event.clientX)) return;
      const bounds = getActiveFullBounds();
      if (!bounds) return;
      event.preventDefault();
      if (dragState || panState || pinchState) return;
      const scale = event.deltaMode === 1 ? 16 : (event.deltaMode === 2 ? canvas.clientHeight : 1);
      const dx = event.deltaX * scale, dy = event.deltaY * scale;
      const curView = wheelPendingView !== null ? wheelPendingView : getViewRange();
      if (event.shiftKey || Math.abs(dx) > Math.abs(dy)) {
        if (curView) scheduleWheelView(panChannelView(curView, (event.shiftKey ? (dy || dx) : dx) / geom.plotW, bounds));
      } else if (dy) {
        const ratio = (event.clientX - canvas.getBoundingClientRect().left - geom.padLeft) / geom.plotW;
        scheduleWheelView(zoomChannelView(curView, ratio, Math.exp(clamp(dy, -500, 500) * 0.002), bounds));
      }
    }, { passive: false });

    canvas.addEventListener('dblclick', event => {
      if (isCompareActive() || !isInsidePlotX(canvas, event.clientX)) return;
      event.preventDefault(); cancelPendingWheel(); onViewChange(null);
    });

    canvas.addEventListener('keydown', event => {
      if (isCompareActive()) return;
      const bounds = getActiveFullBounds();
      if (!bounds) return;
      const viewRange = getViewRange();
      const acts = {
        ArrowLeft: () => viewRange && panChannelView(viewRange, -0.2, bounds),
        ArrowRight: () => viewRange && panChannelView(viewRange, 0.2, bounds),
        '+': () => zoomChannelView(viewRange, 0.5, 0.78, bounds), '=': () => zoomChannelView(viewRange, 0.5, 0.78, bounds),
        ArrowUp: () => zoomChannelView(viewRange, 0.5, 0.78, bounds),
        '-': () => viewRange && zoomChannelView(viewRange, 0.5, 1.28, bounds),
        ArrowDown: () => viewRange && zoomChannelView(viewRange, 0.5, 1.28, bounds)
      };
      if (event.key === 'Home' || event.key === '0') { if (viewRange) { event.preventDefault(); onViewChange(null); } return; }
      const next = acts[event.key]?.();
      if (next !== undefined) { event.preventDefault(); onViewChange(next); }
    });

    canvas.addEventListener('pointerdown', event => {
      const geom = getLastGeom();
      if (isCompareActive() || !geom) return;
      if (!isUpper && !isInsidePlotX(canvas, event.clientX)) return;
      if (isUpper) clearScheduledHover();
      const viewRange = getViewRange();
      if (event.pointerType === 'touch') {
        if ((isUpper && !isInsidePlotX(canvas, event.clientX)) || activeTouches.size >= 2) return;
        activeTouches.set(event.pointerId, { id: event.pointerId, canvas, x: event.clientX, y: event.clientY });
        try { canvas.setPointerCapture?.(event.pointerId); } catch {}
        beginPinchOrTouch(canvas);
        if (activeTouches.size === 1 && !viewRange) handlePointer(canvas, event.clientX, event.clientY);
        return;
      }
      if ((event.pointerType !== 'mouse' && event.pointerType !== 'pen') || event.button !== 0) return;
      if (!isUpper) {
        if (!viewRange) return;
        panState = { canvas, pointerId: event.pointerId, isTouch: false, startX: event.clientX, startView: { ...viewRange }, moved: false };
      } else {
        const model = getActiveModel();
        const hit = model ? hitTestChannelHandle(upperCanvas, geom, event.clientX, event.clientY, model) : null;
        if (!hit) return;
        if (hit === 'left' || hit === 'right') {
          const fixedH = geom.handles?.[hit === 'left' ? 'right' : 'left'], dragH = geom.handles?.[hit];
          if (!fixedH || !dragH) return;
          hoverHandle = hit; upperCanvas.classList.add('is-handle-hover');
          dragState = {
            mode: hit, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
            fixedT: fixedH.t, fixedLnP: fixedH.lnP, dragT: dragH.t, geom: { ...geom },
            lockedYBounds: { lnYMin: geom.lnYMin, lnYMax: geom.lnYMax }, lastSaveAt: 0, moved: false
          };
          onRedrawDual(model, { lockedYBounds: dragState.lockedYBounds });
        } else if (hit === 'body') {
          if (!viewRange) return;
          panState = { canvas: upperCanvas, pointerId: event.pointerId, isTouch: false, startX: event.clientX, startView: { ...viewRange }, moved: false };
        } else {
          const anchorMs = parseIsoDateUtc(model.basePivot.date);
          const anchorT = Number.isFinite(anchorMs) ? (anchorMs - model.dataset.baseMs) / MS_PER_YEAR : model.basePivot.t;
          dragState = {
            mode: viewRange ? 'auto' : 'body', pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
            startView: viewRange ? { ...viewRange } : null, startAnchorDate: model.basePivot.date,
            startAnchorPrice: Math.exp(model.lnFit(anchorT)), geom: { ...geom },
            lockedYBounds: { lnYMin: geom.lnYMin, lnYMax: geom.lnYMax }, lastSaveAt: 0, moved: false
          };
        }
      }
      try { canvas.setPointerCapture?.(event.pointerId); } catch {}
    });

    canvas.addEventListener('pointermove', event => {
      if (handleSharedMove(canvas, event)) return;
      const geom = getLastGeom();
      if (isUpper && dragState && event.pointerId === dragState.pointerId) {
        const dx = event.clientX - dragState.startX, dy = event.clientY - dragState.startY;
        if (!dragState.moved) {
          if (dragState.mode === 'auto') {
            if (Math.hypot(dx, dy) <= 4) return;
            if (Math.abs(dx) >= Math.abs(dy) && dragState.startView) {
              panState = { canvas: upperCanvas, pointerId: dragState.pointerId, isTouch: false, startX: dragState.startX, startView: dragState.startView, moved: true };
              dragState = null; clearHoverHandle();
              upperCanvas.classList.add('is-panning');
              onViewChange(panChannelView(panState.startView, -dx / geom.plotW, getActiveFullBounds()));
              return;
            }
            dragState.mode = 'body';
          } else if (dragState.mode === 'body' ? (Math.abs(dy) <= 4 || Math.abs(dy) < Math.abs(dx)) : Math.abs(dy) <= 3) return;
        }
        dragState.moved = true; clearHoverState(); upperCanvas.classList.add('is-dragging');
        const cfg = getActiveConfig(), model = getActiveModel();
        if (model && cfg) {
          if (dragState.mode === 'left' || dragState.mode === 'right') {
            const { slopePct, offsetPct, customAnchor } = computeEndpointRotate(upperCanvas, dragState.geom, model, dragState, event.clientY, cfg.anchorMode);
            Object.assign(cfg, { slopePct, followHistSlope: false, offsetPct, customAnchor });
          } else {
            onFreezeHistSlope();
            const { customAnchor, offsetPct } = computeBodyDragAnchor(dragState.geom, dragState.startY, event.clientY, model, dragState);
            Object.assign(cfg, { customAnchor, offsetPct });
          }
        }
        if (Date.now() - dragState.lastSaveAt >= 120) { dragState.lastSaveAt = Date.now(); onPersist(); }
        onRenderAll({ lockedYBounds: dragState.lockedYBounds });
        return;
      }
      if (isUpper && event.pointerType === 'mouse' && !isCompareActive() && geom) {
        const model = getActiveModel();
        if (updateHandleHover(event.clientX, event.clientY, model).changed) {
          if (hoverHandle === 'left' || hoverHandle === 'right') clearHoverState();
          onRedrawDual(model);
        }
        if (hoverHandle === 'left' || hoverHandle === 'right') return;
      }
      handlePointer(canvas, event.clientX, event.clientY);
    });

    for (const evt of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(evt, finishDrag);
    canvas.addEventListener('mouseleave', () => { if ((!isUpper || !dragState) && !panState) clearHover(); });
  }

  globalThis.addEventListener?.('pointerup', event => finishDrag(event));
  globalThis.addEventListener?.('blur', () => finishDrag(null, { force: true }));
  globalThis.addEventListener?.('pagehide', () => finishDrag(null, { force: true }));

  return { reset, cancelPendingWheel, clearHoverHandle, getHandleState };
}
