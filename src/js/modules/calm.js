/**
 * Rincón de Calma con respiración a ritmo propio o guiada.
 */

import { $, all, on, put, show, visible } from '../core/dom.js';
import { registerPageHook, resumePausedReport } from '../core/router.js';
import { uiState } from '../core/state.js';
import { onLanguageChange, t } from '../services/i18n.js';
import { say } from '../services/speech.js';

const PHASE_MS = 4000;
const CYCLE_COUNT = 5;

let timer;
let phase = 0;
let status = 'idle';

function render() {
  const inSession = status === 'running' || status === 'paused';
  const inhaling = phase % 2 === 0;
  const circle = $('breathing-circle');
  circle.classList.toggle('inhale', inSession && inhaling);
  circle.classList.toggle('exhale', inSession && !inhaling);
  circle.classList.toggle('paused', status === 'paused');

  const instruction = {
    idle: '',
    running: inhaling ? 'calm_inhale' : 'calm_exhale',
    paused: 'calm_paused',
    complete: 'calm_complete',
  }[status];
  put('breathing-text', instruction ? t(instruction) : '');
  put('btn-calm-toggle', t({
    idle: 'calm_start',
    running: 'calm_pause',
    paused: 'calm_resume',
    complete: 'calm_start',
  }[status]));

  show('calm-progress', status !== 'idle');
  all('#calm-progress i').forEach((bar, index) => {
    bar.classList.toggle('on', index < Math.floor(phase / 2));
    bar.classList.toggle('half', inSession && !inhaling && index === Math.floor(phase / 2));
  });
}

function reset() {
  clearInterval(timer);
  phase = 0;
  status = 'idle';
  render();
}

function advance() {
  if (uiState.page !== 'calm') {
    reset();
    return;
  }
  if (visible($('safe-exit-screen'))) return;
  phase += 1;
  if (phase === CYCLE_COUNT * 2) {
    clearInterval(timer);
    status = 'complete';
  }
  render();
}

export function initCalm() {
  registerPageHook('calm', reset);
  onLanguageChange(render);
  on('btn-calm-return-report', () => {
    reset();
    resumePausedReport();
  });

  on('btn-calm-toggle', () => {
    if (status === 'running') {
      clearInterval(timer);
      status = 'paused';
    } else {
      if (status === 'complete') phase = 0;
      status = 'running';
      timer = setInterval(advance, PHASE_MS);
    }
    render();
  });

  on('btn-calm-sound', () => say(t('calm_voice_guide')));
}
