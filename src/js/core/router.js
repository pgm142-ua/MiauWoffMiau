/**
 * Enrutador de pantallas, gestión accesible de modales, historial y barra de progreso.
 */

import { $, all, put, show } from './dom.js';
import { pages, uiState } from './state.js';
import { onLanguageChange, t } from '../services/i18n.js';
import { sayWithGuide, stopSpeaking } from '../services/speech.js';

const FLOW_STEPS = {
  '0-voice': { current: 1, total: 3 },
  '0-disability': { current: 2, total: 3 },
  '1-role': { current: 3, total: 3 },
  'adapted-1': { current: 1, total: 3 },
  'adapted-2': { current: 2, total: 3 },
  'adapted-3': { current: 3, total: 3 },
  'daily-story': { current: 2, total: 3 },
  'guided-help': { current: 2, total: 3 },
  'safe-status': { current: 1, total: 1 },
};

const NAV_TAB_MAP = {
  home: 'home',
  'safe-status': 'home',
  caa: 'caa',
  diary: 'diary',
  calm: 'calm',
  '0-voice': 'talk',
  '0-disability': 'talk',
  '1-role': 'talk',
  '2-mode': 'talk',
  '3-situation-type': 'talk',
  'urgent-choice': 'talk',
  'adapted-1': 'talk',
  'adapted-2': 'talk',
  'adapted-3': 'talk',
  'daily-story': 'talk',
  'guided-help': 'talk',
  witness: 'talk',
  'report-review': 'talk',
  'report-receipt': 'talk',
  'no-adapted': 'talk',
  questionnaire: 'talk',
  feedback: 'talk',
};

const pageHooks = new Map();
const reportPages = new Set([
  'adapted-1', 'adapted-2', 'adapted-3', 'daily-story', 'guided-help',
  'witness', 'report-review', 'no-adapted', 'caa', 'questionnaire',
]);
let pausedReport;
let lastReportFocus;

document.addEventListener('focusin', (event) => {
  if (reportPages.has(uiState.page) && visiblePage()?.contains(event.target) &&
      !event.target.closest('[data-go="calm"]')) {
    lastReportFocus = event.target;
  }
});

export function resumePausedReport() {
  if (!pausedReport || uiState.page !== 'calm') return;
  go(pausedReport.page, false);
}

export function registerPageHook(pageName, fn) {
  pageHooks.set(pageName, fn);
}

export function visiblePage() {
  return $('screen-' + uiState.page);
}

export function initialPageFromHash() {
  const raw = window.location.hash.replace(/^#/, '').trim();
  return raw && $('screen-' + raw) ? raw : 'home';
}

function syncNavTabs(page) {
  const activeTab = NAV_TAB_MAP[page] || '';
  all('[data-nav-tab]').forEach((btn) => {
    const isActive = Boolean(activeTab && btn.dataset.navTab === activeTab);
    btn.classList.toggle('active', isActive);
    if (isActive) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  });
}

function updateProgressLabel() {
  const stepInfo = FLOW_STEPS[uiState.page];
  show('flow-bar', Boolean(stepInfo));
  if (!stepInfo) return;

  const vp = visiblePage();
  const badgeText = vp?.querySelector('.step-badge')?.innerText;
  put('progress-label', badgeText || t('step_progress', stepInfo));

  const progressBar = $('progress-bar');
  if (progressBar) {
    progressBar.max = stepInfo.total;
    progressBar.value = stepInfo.current;
  }
}

onLanguageChange(updateProgressLabel);

export function background(inert) {
  document.querySelector('main').inert = inert;
  document.querySelector('header').inert = inert;
  document.querySelector('footer').inert = inert;
  const mobileNav = document.querySelector('.mobile-bottom-nav');
  if (mobileNav) mobileNav.inert = inert;
}

export function closeModal() {
  if (!uiState.modal) return;
  const dialog = $(uiState.modal);
  if (dialog?.open && typeof dialog.close === 'function') {
    dialog.close();
  }
  show(uiState.modal, false);
  uiState.modal = '';
  background(false);
  uiState.opener?.focus();
}

export function openModal(id) {
  closeModal();
  const dialog = $(id);
  if (!dialog) return;
  uiState.opener = document.activeElement;
  uiState.modal = id;
  background(true);
  show(id, true);
  if (typeof dialog.showModal === 'function' && !dialog.open) {
    dialog.showModal();
  }
  dialog.querySelector('button')?.focus();
}

export function go(target, push = true, syncHash = true) {
  if (!$('screen-' + target)) return;
  const previousPage = uiState.page;
  const resuming = previousPage === 'calm' && pausedReport?.page === target ? pausedReport : null;
  if (target === 'calm' && previousPage !== 'calm') {
    const active = document.activeElement;
    const editor = visiblePage();
    const focus = editor?.contains(active) && !active.closest('[data-go="calm"]')
      ? active
      : editor?.contains(lastReportFocus) ? lastReportFocus : null;
    pausedReport = reportPages.has(previousPage) ? {
      page: previousPage,
      focus,
      selection: typeof focus?.selectionStart === 'number'
        ? [focus.selectionStart, focus.selectionEnd, focus.selectionDirection]
        : null,
      scrollY: window.scrollY,
    } : null;
  } else if (target !== 'calm') {
    pausedReport = null;
  }
  closeModal();
  stopSpeaking();

  if (resuming && pages.at(-1) === target) pages.pop();
  if (target === 'home') {
    pages.length = 0;
  } else if (uiState.page !== target && push && pages[pages.length - 1] !== uiState.page) {
    pages.push(uiState.page);
  }

  show('screen-' + uiState.page, false);
  uiState.page = target;
  show('screen-' + uiState.page, true);

  if (syncHash && window.history?.replaceState) {
    const nextHash = '#' + uiState.page;
    if (window.location.hash !== nextHash) {
      if (push) {
        window.history.pushState({ page: uiState.page }, '', nextHash);
      } else {
        window.history.replaceState({ page: uiState.page }, '', nextHash);
      }
    }
  }

  const vp = visiblePage();
  const heading = vp?.querySelector('h1');
  if (heading) {
    heading.tabIndex = -1;
    if (!resuming) heading.focus({ preventScroll: true });
  }
  syncNavTabs(uiState.page);
  updateProgressLabel();

  const hook = pageHooks.get(uiState.page);
  if (hook) hook({ previousPage, resuming: Boolean(resuming) });

  if (target === 'calm') {
    show('btn-calm-return-report', Boolean(pausedReport));
    show('btn-calm-back', !pausedReport);
  }
  const focus = resuming?.focus;
  const restoredFocus = focus?.isConnected ? focus : focus?.id && $(focus.id);
  if (restoredFocus && vp?.contains(restoredFocus)) {
    restoredFocus.focus({ preventScroll: true });
    if (resuming.selection) restoredFocus.setSelectionRange(...resuming.selection);
  } else if (resuming) {
    heading?.focus({ preventScroll: true });
  }
  const reduceMotion = document.body.classList.contains('still') ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo({
    top: resuming?.scrollY ?? 0,
    behavior: resuming || reduceMotion ? 'instant' : 'smooth',
  });

  if (heading && !resuming) {
    const lead = vp.querySelector('.lead-text, .lead')?.innerText || '';
    sayWithGuide(heading.innerText + (lead ? '. ' + lead : ''));
  }
}

window.addEventListener('popstate', () => {
  const target = initialPageFromHash();
  if (target !== uiState.page) {
    go(target, false, false);
  }
});
