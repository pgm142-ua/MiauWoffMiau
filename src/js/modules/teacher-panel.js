/**
 * Módulo del Panel Receptor del Profesorado (bandeja, filtros, acceso autenticado y mapa de puntos calientes).
 */

import { $, all, node, on, put, show, stamp, submit, value } from '../core/dom.js';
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

const STAFF_TOKEN_KEY = 'contigo.staffToken';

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

const RECENT_REPORT_DAYS = 30;

function calendarDay(date) {
  const time = new Date(date);
  if (!Number.isFinite(time.getTime())) return '';
  return [
    time.getFullYear(),
    String(time.getMonth() + 1).padStart(2, '0'),
    String(time.getDate()).padStart(2, '0'),
  ].join('-');
}

function observationMatches(item) {
  const reportedAt = Date.parse(item.date);
  const day = calendarDay(item.date);
  return inbox.flatMap((previous) => {
    const age = reportedAt - Date.parse(previous.date);
    if (previous === item || !(age >= 0 && age <= RECENT_REPORT_DAYS * 86_400_000)) return [];

    const coincidences = [];
    if (item.place && previous.place === item.place) coincidences.push('lugar');
    if (item.routine && item.routine !== 'no-lo-se' && previous.routine === item.routine) {
      coincidences.push('franja');
    }
    if (!coincidences.length) return [];
    if (day && day === (previous.observedDate || calendarDay(previous.date))) coincidences.push('día');
    return [{ previous, coincidences }];
  }).sort((a, b) =>
    b.coincidences.length - a.coincidences.length || Date.parse(b.previous.date) - Date.parse(a.previous.date)
  ).slice(0, 5);
}

function renderGuidedHelp(item, placeLabel, locale) {
  const details = node('details');
  details.append(node('summary', 'Ver pistas, coincidencias y pauta de acogida'));
  const data = item.guidedDetails;
  if (data) {
    const fields = node('dl');
    fields.append(
      node('dt', 'Señales corporales'),
      node('dd', data.sensations.join(', ') || 'No indicadas'),
      node('dt', 'Momento de la rutina'),
      node('dd', data.routineLabel || 'No indicado'),
      node('dt', 'Respuestas sobre la situación')
    );
    const answers = node('dd');
    if (data.scenes.length) {
      const list = node('ul');
      data.scenes.forEach(({ question, answer }) => list.append(node('li', `${question} · ${answer}`)));
      answers.append(list);
    } else {
      answers.textContent = 'Sin respuestas';
    }
    fields.append(answers);
    details.append(fields);
  } else {
    details.append(node('p', 'Pistas del aviso original'), node('p', item.text));
  }

  details.append(node('h3', 'Coincidencias recientes'));
  const matches = observationMatches(item);
  if (matches.length) {
    details.append(node('p', 'Hipótesis de observación. Las coincidencias no identifican al estudiante ni confirman una causa.'));
    const list = node('ul');
    matches.forEach(({ previous, coincidences }) => {
      const source = previous.source === 'family' ? 'Señal de familia' : 'Aviso previo';
      const date = previous.observedDate
        ? `Fecha observada: ${previous.observedDate}`
        : `Recibido: ${stamp(previous.date, locale)}`;
      list.append(node('li',
        `${source} ${previous.id} · ${date} · Coincide en ${coincidences.join(', ')}`
      ));
    });
    details.append(list);
  } else {
    details.append(node('p', 'No hay avisos previos con una franja o un lugar coincidente.'));
  }

  details.append(node('h3', 'Pauta de acogida sin interrogatorio'));
  const actions = node('ol');
  const where = item.place ? placeLabel : '';
  const when = item.routine && item.routine !== 'no-lo-se' ? data?.routineLabel : '';
  const context = [when, where].filter(Boolean).join(' · ');
  [
    'Acércate con calma, valida el malestar y evita insistir con «¿Por qué lloras?» o «¿Por qué estás así?».',
    'Ofrece un espacio tranquilo y tiempo para regularse.',
    'Ofrece pictogramas o tarjetas «Sí», «No» y «No lo sé» para que pueda responder a su ritmo.',
    context
      ? `Observa discretamente la franja o zona señalada (${context}).`
      : 'Observa discretamente la franja o zona cuando haya alguna pista que permita situarla.',
  ].forEach((action) => actions.append(node('li', action)));
  details.append(actions);
  return details;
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

  const rows = inbox.filter((item) => uiState.filter === 'todos' || item.status === uiState.filter);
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
    const placeLabel = item.place ? translatePlace(item.place) : 'No indicado';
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

    const priorityEl = node(
      'small',
      item.priority === 'critica' ? t('tp_priority_critical') : t('tp_priority_normal'),
      item.priority === 'critica' ? 'report-priority-critical' : ''
    );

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
      priorityEl
    );
    if (item.structuredHelp) {
      card.append(node('strong', t('tp_structured_help_title')), renderGuidedHelp(item, placeLabel, locale));
    } else {
      card.append(node('p', bodyText));
    }
    card.append(select);
    area.append(card);
  }

  const counts = new Map();
  inbox.forEach((item) => {
    if (!item.place) return;
    const placeLabel = translatePlace(item.place);
    counts.set(placeLabel, (counts.get(placeLabel) || 0) + 1);
  });

  put(
    'teacher-hotspot-bars',
    [...counts].map(([place, count]) => t('tp_hotspot_entry', { place, count })).join('  |  ') ||
      t('tp_hotspot_empty')
  );
}

export function initTeacherPanel() {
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
    if ($('teacher-auth-token')) $('teacher-auth-token').value = '';
    setAuthError('');
    drawInbox();
    message(t('tp_logged_out'));
    $('teacher-auth-token')?.focus();
  });

  on('btn-teacher-seed-demo', () => {
    addNotice(t('tp_demo_notice'), 'patio', 'guidance', t('tp_demo_context'), {
      textKey: 'tp_demo_notice',
      contextKey: 'tp_demo_context',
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
