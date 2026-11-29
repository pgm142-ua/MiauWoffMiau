/**
 * Módulo del Panel Receptor del Profesorado (bandeja, filtros y mapa de puntos calientes).
 */

import { $, all, node, on, put, show, stamp, submit, value } from '../core/dom.js';
import { addNotice, inbox, uiState, updateTeacherBadge } from '../core/state.js';
import { save } from '../core/storage.js';
import { registerPageHook } from '../core/router.js';
import {
  getLocale,
  onLanguageChange,
  t,
  translatePlace,
  translateRecipient,
} from '../services/i18n.js';
import { message } from '../services/speech.js';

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
  if (!area) return;
  area.replaceChildren();
  const hasAccess = sessionStorage.getItem('contigo.staffRole') === 'docente';
  show('form-teacher-access', !hasAccess);
  show('btn-teacher-seed-demo', hasAccess);
  show('btn-teacher-clear-resolved', hasAccess);
  updateTeacherBadge();
  if (!hasAccess) return;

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
    const select = node('select', '', 'form-control');
    select.style.marginTop = '8px';
    select.setAttribute('aria-label', `${item.id || 'SAFE'} — ${placeLabel}`);
    for (const [val, label] of statuses) {
      select.add(new Option(label, val));
    }
    select.value = item.status;
    select.onchange = () => {
      item.status = select.value;
      item.statusHistory = item.statusHistory || [];
      item.statusHistory.push({
        status: select.value,
        date: new Date().toISOString(),
        note: 'Actualizado por docente',
      });
      save('panel', inbox);
      fetch('/api/reports', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ id: item.id, status: item.status }),
      }).catch(() => {});
      drawInbox();
    };
    if (item.priority === 'critica') {
      card.style.border = '3px solid #b42318';
    }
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
      node('small', item.priority === 'critica' ? 'PRIORIDAD CRÍTICA · Revisar ahora' : 'Prioridad normal')
    );
    if (item.structuredHelp) {
      card.append(node('strong', 'Malestar sin causa identificada'), renderGuidedHelp(item, placeLabel, locale));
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
  registerPageHook('teacher-panel', drawInbox);
  onLanguageChange(drawInbox);

  submit('form-teacher-access', () => {
    const input = $('teacher-access-code');
    if (value('teacher-access-code') !== 'CONTIGO') {
      put('teacher-access-error', 'Código incorrecto. Compruébalo e inténtalo de nuevo.');
      input.focus();
      input.select();
      return;
    }
    sessionStorage.setItem('contigo.staffRole', 'docente');
    input.value = '';
    put('teacher-access-error', '');
    drawInbox();
    $('title-teacher-panel')?.focus();
  });

  on('btn-teacher-seed-demo', () => {
    addNotice(t('tp_demo_notice'), 'patio', 'guidance', t('tp_demo_context'), {
      textKey: 'tp_demo_notice',
      contextKey: 'tp_demo_context',
    });
    drawInbox();
    message(t('tp_demo_toast'));
  });

  on('btn-teacher-clear-resolved', () => {
    const hasResolved = inbox.some((item) => item.status === 'resuelto');
    if (!hasResolved) return message(t('tp_no_resolved'));

    for (let i = inbox.length - 1; i >= 0; i--) {
      if (inbox[i].status === 'resuelto') inbox.splice(i, 1);
    }
    save('panel', inbox);
    drawInbox();
    message(t('tp_cleared_toast'));
  });

  drawInbox();
}
