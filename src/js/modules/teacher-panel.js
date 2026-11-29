/**
 * Módulo del Panel Receptor del Profesorado (bandeja, filtros, acceso autenticado y mapa de puntos calientes).
 */

import { $, all, node, on, put, show, stamp, submit, value } from '../core/dom.js';
import { save } from '../core/storage.js';
import {
  addNotice,
  clearResolvedReports,
  fetchServerReports,
  inbox,
  uiState,
  updateReportStatus,
  updateTeacherBadge,
  verifyStaffToken,
} from '../core/state.js';
import { registerPageHook } from '../core/router.js';
import {
  getLocale,
  onLanguageChange,
  t,
  translatePlace,
  translateRecipient,
} from '../services/i18n.js';
import { message } from '../services/speech.js';
import { normalizePlaceId } from './heatmap-engine.js';
import { focusZoneOnMap, initTeacherHeatmap, renderTeacherHeatmap } from './teacher-heatmap.js';

const STAFF_TOKEN_KEY = 'contigo.staffToken';
let zoneFilter = '';
let searchQuery = '';
let demoCycleIndex = 0;

const DEMO_SCENARIOS = [
  { place: 'patio', recipient: 'guidance', priority: 'normal', structuredHelp: true },
  { place: 'hallways', recipient: 'tutor', priority: 'critica', structuredHelp: false },
  { place: 'class', recipient: 'teacher', priority: 'normal', structuredHelp: false },
  { place: 'canteen', recipient: 'guidance', priority: 'normal', structuredHelp: true },
  { place: 'digital', recipient: 'director', priority: 'critica', structuredHelp: false },
  { place: 'entrance', recipient: 'tutor', priority: 'normal', structuredHelp: false },
];

function getStaffToken() {
  return sessionStorage.getItem(STAFF_TOKEN_KEY) || '';
}

function isStaffAuthenticated() {
  return Boolean(getStaffToken());
}

function setAuthError(text) {
  const errEl = $('teacher-auth-error');
  if (errEl) {
    put('teacher-auth-error', text || '');
    show('teacher-auth-error', Boolean(text));
  }
  if (text) message(text);
}

async function syncServerReports() {
  const token = getStaffToken();
  if (!token) return;
  const result = await fetchServerReports(token);
  if (!result.ok && (result.status === 401 || result.status === 403)) {
    sessionStorage.removeItem(STAFF_TOKEN_KEY);
    setAuthError(t('tp_auth_error_invalid'));
  }
}

export function setTeacherFilter(nextFilter) {
  uiState.filter = nextFilter;
  drawInbox();
}

export function drawInbox() {
  const area = $('teacher-inbox-list');
  const authed = isStaffAuthenticated();

  show('teacher-auth-gate', !authed);
  show('teacher-panel-content', authed);
  show('teacher-panel-actions', authed);
  updateTeacherBadge();

  if (!area) return;
  area.replaceChildren();
  if (!authed) return;

  all('[data-teacher-filter]').forEach((btn) =>
    btn.setAttribute('aria-pressed', String(btn.dataset.teacherFilter === uiState.filter))
  );

  const q = searchQuery.trim().toLowerCase();
  const rows = inbox.filter((item) => {
    const matchesStatus = uiState.filter === 'todos' || item.status === uiState.filter;
    const matchesZone = !zoneFilter || normalizePlaceId(item.place) === zoneFilter;
    if (!matchesStatus || !matchesZone) return false;
    if (!q) return true;
    const haystack = [
      item.id,
      item.textKey ? t(item.textKey) : item.text,
      item.contextKey ? t(item.contextKey) : item.context,
      translatePlace(item.place),
      translateRecipient(item.recipient),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });

  show('teacher-zone-filter-bar', Boolean(zoneFilter));
  if (zoneFilter) {
    put('teacher-zone-filter-label', t('hm_active_zone_filter', { place: translatePlace(zoneFilter) }));
  }

  if (!rows.length) {
    area.append(node('p', t('tp_empty')));
  }

  const locale = getLocale();
  const statuses = [
    ['pendiente', t('tp_status_pending')],
    ['seguimiento', t('tp_status_tracking')],
    ['resuelto', t('tp_status_resolved')],
  ];

  for (const item of rows) {
    const recipientLabel = translateRecipient(item.recipient);
    const placeLabel = translatePlace(item.place);
    const senderLabel = item.contextKey ? t(item.contextKey) : item.context || t('tp_anon_sender');
    const bodyText = item.textKey ? t(item.textKey) : item.text;

    const card = node('article', '', 'record');
    if (item.priority === 'critica') {
      card.classList.add('report-card-critical');
    }

    const select = node('select', '', 'form-control');
    select.style.marginTop = '8px';
    select.setAttribute('aria-label', `${item.id || 'SAFE'} — ${placeLabel}`);
    for (const [val, label] of statuses) {
      select.add(new Option(label, val));
    }
    select.value = item.status;
    select.onchange = async () => {
      await updateReportStatus(item.id, select.value, t('tp_status_updated_note'), getStaffToken());
      drawInbox();
    };

    if (item.structuredHelp) {
      card.append(
        node('strong', t('tp_structured_help_title')),
        node('small', t('tp_structured_help_guide'))
      );
    }

    const priorityEl = node(
      'small',
      item.priority === 'critica' ? t('tp_priority_critical') : t('tp_priority_normal'),
      item.priority === 'critica' ? 'report-priority-critical' : ''
    );

    const mapBtn = node('button', t('hm_btn_view_on_map'), 'btn btn-ghost hm-inbox-map-btn');
    mapBtn.type = 'button';
    mapBtn.addEventListener('click', () => focusZoneOnMap(item.place));

    const cardFooter = node('div', '', 'hm-inbox-card-footer');
    cardFooter.append(select, mapBtn);

    card.append(
      node(
        'strong',
        t('tp_item_header', {
          id: item.id || 'SAFE',
          recipient: recipientLabel,
          date: stamp(item.date, locale),
        })
      ),
      node('small', t('tp_item_meta', { place: placeLabel, sender: senderLabel })),
      node('p', bodyText),
      priorityEl,
      cardFooter
    );
    area.append(card);
  }

  renderTeacherHeatmap(inbox, uiState.filter);
}

export function initTeacherPanel() {
  initTeacherHeatmap({
    onFilterZone: (zoneId) => {
      zoneFilter = zoneId ? normalizePlaceId(zoneId) : '';
      drawInbox();
    },
    onRefresh: async () => {
      await syncServerReports();
      drawInbox();
      message(t('hm_refreshed_toast'));
    },
    onStatusChange: async (reportId, nextStatus) => {
      await updateReportStatus(reportId, nextStatus, t('tp_status_updated_note'), getStaffToken());
      drawInbox();
      message(t('tp_status_updated_note'));
    },
    onAddInternalNote: async (reportId, noteText) => {
      const target = inbox.find((item) => item.id === reportId);
      if (target) {
        target.internalNotes = Array.isArray(target.internalNotes) ? target.internalNotes : [];
        target.internalNotes.push({ text: noteText.slice(0, 180), at: new Date().toISOString() });
        save('panel', inbox);
        drawInbox();
        message(t('hm_note_saved_toast'));
      }
    },
  });

  $('teacher-search-input')?.addEventListener('input', (e) => {
    searchQuery = e.target.value || '';
    drawInbox();
  });

  on('btn-teacher-clear-zone-filter', () => {
    zoneFilter = '';
    drawInbox();
  });

  registerPageHook('teacher-panel', async () => {
    setAuthError('');
    drawInbox();
    if (isStaffAuthenticated()) {
      await syncServerReports();
      drawInbox();
    } else {
      $('teacher-auth-token')?.focus();
    }
  });

  onLanguageChange(drawInbox);

  submit('form-teacher-auth', async () => {
    const token = value('teacher-auth-token');
    if (!token) {
      setAuthError(t('tp_auth_error_empty'));
      $('teacher-auth-token')?.focus();
      return;
    }

    const submitBtn = $('btn-teacher-auth-submit');
    if (submitBtn) submitBtn.disabled = true;
    setAuthError('');

    try {
      const result = await verifyStaffToken(token);
      if (!result?.ok && !result?.offline) {
        setAuthError(t('tp_auth_error_invalid'));
        $('teacher-auth-token')?.focus();
        return;
      }

      sessionStorage.setItem(STAFF_TOKEN_KEY, token);
      if ($('teacher-auth-token')) $('teacher-auth-token').value = '';
      if (result.ok) {
        await fetchServerReports(token);
      }
      drawInbox();
      message(t('tp_auth_success'));
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  on('btn-teacher-logout', () => {
    sessionStorage.removeItem(STAFF_TOKEN_KEY);
    sessionStorage.removeItem('contigo.staffRole');
    zoneFilter = '';
    if ($('teacher-auth-token')) $('teacher-auth-token').value = '';
    setAuthError('');
    drawInbox();
    message(t('tp_logged_out'));
    $('teacher-auth-token')?.focus();
  });

  on('btn-teacher-seed-demo', () => {
    const scenario = DEMO_SCENARIOS[demoCycleIndex % DEMO_SCENARIOS.length];
    demoCycleIndex += 1;
    addNotice(t('tp_demo_notice'), scenario.place, scenario.recipient, t('tp_demo_context'), {
      textKey: 'tp_demo_notice',
      contextKey: 'tp_demo_context',
      priority: scenario.priority,
      structuredHelp: scenario.structuredHelp,
    });
    drawInbox();
    message(t('tp_demo_toast'));
  });

  on('btn-teacher-clear-resolved', async () => {
    const hasResolved = inbox.some((item) => item.status === 'resuelto');
    if (!hasResolved) return message(t('tp_no_resolved'));

    await clearResolvedReports(getStaffToken());
    drawInbox();
    message(t('tp_cleared_toast'));
  });

  drawInbox();
}
