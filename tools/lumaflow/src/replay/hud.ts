import type { BrowserContext, Page } from 'playwright'

import {
  REPLAY_HUD_HOST_ATTR,
  REPLAY_HUD_STATE_BINDING,
  REPLAY_HUD_SYNC_EVENT,
  REPLAY_HUD_TAKE_OVER_BINDING,
} from './constants'
import type { StepHudState } from './types'

export interface InternalHudState {
  readonly active: boolean
  readonly stepName: string | null
  readonly seq: number
}

export interface StepHudController {
  update(state: StepHudState, pages: readonly Page[]): Promise<void>
  dispose(): void
}

export function buildStepHudInitScript(): string {
  const stateBinding = JSON.stringify(REPLAY_HUD_STATE_BINDING)
  const takeOverBinding = JSON.stringify(REPLAY_HUD_TAKE_OVER_BINDING)
  const syncEvent = JSON.stringify(REPLAY_HUD_SYNC_EVENT)
  const hostAttr = JSON.stringify(REPLAY_HUD_HOST_ATTR)

  // Plain JS string avoids esbuild keepNames (__name) injection when run under tsx.
  return `(() => {
  if (window !== window.top) return;
  const stateBinding = ${stateBinding};
  const takeOverBinding = ${takeOverBinding};
  const syncEvent = ${syncEvent};
  const hostAttr = ${hostAttr};
  const refs = new WeakMap();
  let latestSeq = -1;

  const applyCss = (el, css) => {
    try {
      el.style.cssText = css;
    } catch {}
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
        'display:flex;align-items:center;gap:10px;padding:7px 12px;border-radius:999px;background:rgba(15,23,42,0.92);color:#f8fafc;border:1px solid rgba(148,163,184,0.35);box-shadow:0 6px 20px rgba(0,0,0,0.32);font-family:system-ui,-apple-system,sans-serif;font-size:12px;line-height:1.2;',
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

      const buttonEl = document.createElement('button');
      buttonEl.type = 'button';
      buttonEl.textContent = 'Take over';
      applyCss(
        buttonEl,
        'appearance:none;border:1px solid rgba(56,189,248,0.55);background:#0284c7;color:#ffffff;border-radius:999px;padding:4px 10px;font-family:inherit;font-size:12px;font-weight:600;cursor:pointer;',
      );
      buttonEl.addEventListener('click', () => {
        buttonEl.disabled = true;
        buttonEl.textContent = 'Handing over...';
        const trigger = window[takeOverBinding];
        if (typeof trigger === 'function') {
          void trigger();
        }
      });

      pill.append(dot, labelEl, buttonEl);
      shadow.append(pill);
      refs.set(host, { labelEl: labelEl, buttonEl: buttonEl });
      root.appendChild(host);
    }

    const entry = refs.get(host);
    if (entry) {
      entry.labelEl.textContent = state.stepName
        ? 'Replay: ' + state.stepName
        : 'Replaying...';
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
    stepName: null,
    seq,
  }
  let takeOverHandler: (() => void) | undefined
  let disposed = false

  await context.exposeBinding(REPLAY_HUD_STATE_BINDING, () => hudState)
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
        stepName: state.stepName,
        seq,
      }
      takeOverHandler = state.onTakeOver
      const syncScript = buildStepHudSyncScript(hudState)
      for (const openPage of pages) {
        await openPage.evaluate(syncScript).catch(() => {})
      }
    },
    dispose(): void {
      disposed = true
      seq += 1
      hudState = { active: false, stepName: null, seq }
      takeOverHandler = undefined
    },
  }
}
