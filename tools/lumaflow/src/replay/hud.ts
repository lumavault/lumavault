import type { BrowserContext, Page } from 'playwright'

import {
  REPLAY_HUD_HOST_ATTR,
  REPLAY_HUD_NEXT_STEP_BINDING,
  REPLAY_HUD_PAUSE_BINDING,
  REPLAY_HUD_PLAY_REST_BINDING,
  REPLAY_HUD_STATE_BINDING,
  REPLAY_HUD_SYNC_EVENT,
  REPLAY_HUD_TAKE_OVER_BINDING,
} from './constants'
import type { StepHudPhase, StepHudState } from './types'

export interface InternalHudState {
  readonly active: boolean
  readonly phase: StepHudPhase
  readonly stepName: string | null
  readonly stepIndex: number | null
  readonly totalSteps: number | null
  readonly seq: number
}

export interface StepHudController {
  update(state: StepHudState, pages: readonly Page[]): Promise<void>
  dispose(): void
}

export function buildStepHudInitScript(): string {
  const stateBinding = JSON.stringify(REPLAY_HUD_STATE_BINDING)
  const takeOverBinding = JSON.stringify(REPLAY_HUD_TAKE_OVER_BINDING)
  const pauseBinding = JSON.stringify(REPLAY_HUD_PAUSE_BINDING)
  const nextStepBinding = JSON.stringify(REPLAY_HUD_NEXT_STEP_BINDING)
  const playRestBinding = JSON.stringify(REPLAY_HUD_PLAY_REST_BINDING)
  const syncEvent = JSON.stringify(REPLAY_HUD_SYNC_EVENT)
  const hostAttr = JSON.stringify(REPLAY_HUD_HOST_ATTR)

  // Plain JS string avoids esbuild keepNames (__name) injection when run under tsx.
  return `(() => {
  if (window !== window.top) return;
  const stateBinding = ${stateBinding};
  const takeOverBinding = ${takeOverBinding};
  const pauseBinding = ${pauseBinding};
  const nextStepBinding = ${nextStepBinding};
  const playRestBinding = ${playRestBinding};
  const syncEvent = ${syncEvent};
  const hostAttr = ${hostAttr};
  const refs = new WeakMap();
  let latestSeq = -1;

  const applyCss = (el, css) => {
    try {
      el.style.cssText = css;
    } catch {}
  };

  const primaryBtnCss =
    'appearance:none;border:1px solid rgba(56,189,248,0.55);background:#0284c7;color:#ffffff;border-radius:999px;padding:4px 10px;font-family:inherit;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;';
  const secondaryBtnCss =
    'appearance:none;border:1px solid rgba(148,163,184,0.45);background:rgba(30,41,59,0.92);color:#f8fafc;border-radius:999px;padding:4px 10px;font-family:inherit;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;';

  const makeButton = (label, css, bindingName, pendingLabel) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    applyCss(btn, css);
    btn.addEventListener('click', () => {
      btn.disabled = true;
      btn.textContent = pendingLabel;
      const trigger = window[bindingName];
      if (typeof trigger === 'function') {
        void trigger();
      }
    });
    return btn;
  };

  const sync = (state) => {
    if (state && typeof state.seq === 'number') {
      if (state.seq < latestSeq) return;
      latestSeq = state.seq;
    }
    const root = document.documentElement;
    if (!root) return;

    let host = root.querySelector('[' + hostAttr + ']');
    if (!state || !state.active) {
      if (host) host.remove();
      return;
    }

    if (!host) {
      host = document.createElement('div');
      host.setAttribute(hostAttr, '1');
      host.setAttribute('aria-hidden', 'true');
      applyCss(
        host,
        'all:initial;position:fixed;top:12px;right:12px;z-index:2147483647;pointer-events:auto;',
      );

      // Closed shadow root keeps page locators and aria snapshots isolated from the HUD.
      const shadow = host.attachShadow({ mode: 'closed' });
      const pill = document.createElement('div');
      applyCss(
        pill,
        'display:flex;align-items:center;gap:8px;padding:7px 12px;border-radius:999px;background:rgba(15,23,42,0.92);color:#f8fafc;border:1px solid rgba(148,163,184,0.35);box-shadow:0 6px 20px rgba(0,0,0,0.32);font-family:system-ui,-apple-system,sans-serif;font-size:12px;line-height:1.2;',
      );

      const dot = document.createElement('span');
      applyCss(
        dot,
        'width:8px;height:8px;border-radius:999px;background:#38bdf8;flex-shrink:0;',
      );

      const labelEl = document.createElement('span');
      applyCss(
        labelEl,
        'max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
      );

      const pauseBtn = makeButton('Pause', secondaryBtnCss, pauseBinding, 'Pausing...');
      const nextStepBtn = makeButton('Next step', primaryBtnCss, nextStepBinding, 'Stepping...');
      const playRestBtn = makeButton('Play rest', secondaryBtnCss, playRestBinding, 'Resuming...');
      const takeOverBtn = makeButton('Take over', primaryBtnCss, takeOverBinding, 'Handing over...');

      // Keep Take over as the rightmost control so existing edge-click coordinates stay stable.
      pill.append(dot, labelEl, pauseBtn, nextStepBtn, playRestBtn, takeOverBtn);
      shadow.append(pill);
      refs.set(host, {
        dot: dot,
        labelEl: labelEl,
        pauseBtn: pauseBtn,
        nextStepBtn: nextStepBtn,
        playRestBtn: playRestBtn,
        takeOverBtn: takeOverBtn,
      });
      root.appendChild(host);
    }

    const entry = refs.get(host);
    if (!entry) return;

    const phase = state.phase || 'stepping';
    const counter =
      typeof state.stepIndex === 'number' && typeof state.totalSteps === 'number'
        ? ' ' + state.stepIndex + '/' + state.totalSteps
        : '';

    if (phase === 'paused') {
      entry.dot.style.background = '#f59e0b';
      entry.labelEl.textContent = state.stepName
        ? 'Paused · Next' + counter + ': ' + state.stepName
        : 'Paused';
    } else if (phase === 'pausing') {
      entry.dot.style.background = '#f59e0b';
      entry.labelEl.textContent = state.stepName
        ? 'Pausing after' + counter + ': ' + state.stepName
        : 'Pausing...';
    } else {
      entry.dot.style.background = '#38bdf8';
      entry.labelEl.textContent = state.stepName
        ? 'Replay' + counter + ': ' + state.stepName
        : 'Replaying...';
    }

    const hasMoreSteps =
      typeof state.stepIndex !== 'number' ||
      typeof state.totalSteps !== 'number' ||
      state.stepIndex < state.totalSteps

    entry.pauseBtn.style.display =
      phase === 'stepping' && hasMoreSteps ? 'inline-block' : 'none';
    entry.pauseBtn.disabled = false;
    entry.pauseBtn.textContent = 'Pause';

    entry.nextStepBtn.style.display = phase === 'paused' ? 'inline-block' : 'none';
    entry.nextStepBtn.disabled = false;
    entry.nextStepBtn.textContent = 'Next step';

    entry.playRestBtn.style.display =
      phase === 'paused' || phase === 'pausing' ? 'inline-block' : 'none';
    entry.playRestBtn.disabled = false;
    entry.playRestBtn.textContent = 'Play rest';

    applyCss(entry.takeOverBtn, phase === 'paused' ? secondaryBtnCss : primaryBtnCss);
    if (entry.takeOverBtn.textContent !== 'Handing over...') {
      entry.takeOverBtn.disabled = false;
      entry.takeOverBtn.textContent = 'Take over';
    }
  };

  window.addEventListener(syncEvent, (event) => {
    sync(event && event.detail ? event.detail : null);
  });

  const refresh = () => {
    const readState = window[stateBinding];
    if (typeof readState !== 'function') return;
    void readState()
      .then((state) => sync(state))
      .catch(() => {});
  };

  if (document.documentElement) {
    refresh();
  } else {
    window.addEventListener('DOMContentLoaded', refresh, { once: true });
  }
})();`
}

export function buildStepHudSyncScript(state: InternalHudState): string {
  const eventName = JSON.stringify(REPLAY_HUD_SYNC_EVENT)
  const payload = JSON.stringify(state)
  return `typeof CustomEvent === 'function' && window.dispatchEvent(new CustomEvent(${eventName}, { detail: ${payload} }))`
}

export async function installStepHud(
  context: BrowserContext,
): Promise<StepHudController> {
  let seq = 0
  let hudState: InternalHudState = {
    active: false,
    phase: 'stepping',
    stepName: null,
    stepIndex: null,
    totalSteps: null,
    seq,
  }
  let pauseHandler: (() => void) | undefined
  let nextStepHandler: (() => void) | undefined
  let playRestHandler: (() => void) | undefined
  let takeOverHandler: (() => void) | undefined
  let disposed = false

  await context.exposeBinding(REPLAY_HUD_STATE_BINDING, () => hudState)
  await context.exposeBinding(REPLAY_HUD_PAUSE_BINDING, () => {
    if (!disposed) {
      pauseHandler?.()
    }
  })
  await context.exposeBinding(REPLAY_HUD_NEXT_STEP_BINDING, () => {
    if (!disposed) {
      nextStepHandler?.()
    }
  })
  await context.exposeBinding(REPLAY_HUD_PLAY_REST_BINDING, () => {
    if (!disposed) {
      playRestHandler?.()
    }
  })
  await context.exposeBinding(REPLAY_HUD_TAKE_OVER_BINDING, () => {
    if (!disposed) {
      takeOverHandler?.()
    }
  })

  await context.addInitScript(buildStepHudInitScript())

  return {
    async update(state: StepHudState, pages: readonly Page[]): Promise<void> {
      if (disposed) return
      seq += 1
      hudState = {
        active: state.active,
        phase: state.phase ?? 'stepping',
        stepName: state.stepName,
        stepIndex: state.stepIndex ?? null,
        totalSteps: state.totalSteps ?? null,
        seq,
      }
      pauseHandler = state.onPause
      nextStepHandler = state.onNextStep
      playRestHandler = state.onPlayRest
      takeOverHandler = state.onTakeOver
      const syncScript = buildStepHudSyncScript(hudState)
      for (const openPage of pages) {
        await openPage.evaluate(syncScript).catch(() => {})
      }
    },
    dispose(): void {
      disposed = true
      seq += 1
      hudState = {
        active: false,
        phase: 'stepping',
        stepName: null,
        stepIndex: null,
        totalSteps: null,
        seq,
      }
      pauseHandler = undefined
      nextStepHandler = undefined
      playRestHandler = undefined
      takeOverHandler = undefined
    },
  }
}
