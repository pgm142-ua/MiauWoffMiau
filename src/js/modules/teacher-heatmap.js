/**
 * Módulo de visualización interactiva del Mapa de Calor Docente (Contigo).
 * Incluye plano isométrico SVG 2.5D con pan/zoom, comparativa de barras,
 * matriz temporal 7×5, ficha de detalle de zona y registro de actuaciones preventivas.
 */

import { $, all, node, on, put, show, stamp, submit, value } from '../core/dom.js';
import { getLocale, t, translatePlace, translateRecipient, translateReportContact } from '../services/i18n.js';
import { message } from '../services/speech.js';
import {
  DAYS_OF_WEEK,
  SCHOOL_ZONES,
  TIME_SLOTS,
  addZoneAction,
  computeHeatmapModel,
  filterHeatmapReports,
  getTemporalCellKey,
  isCriticalReport,
  normalizePlaceId,
  normalizeStatus,
  projectIso,
  readZoneActions,
} from './heatmap-engine.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const ISO_ORIGIN_X = 330;
const ISO_ORIGIN_Y = 76;
const ISO_STEP_X = 30;
const ISO_STEP_Y = 15;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.5;
const ZOOM_STEP = 0.25;

// Coordenadas arquitectónicas coherentes para que el campus se lea como un colegio real
const CAMPUS_LAYOUT = Object.freeze({
  class: { col: 0.0, row: 0.0, w: 3.4, d: 2.3 },
  hallways: { col: 3.4, row: 0.4, w: 3.1, d: 1.6 },
  canteen: { col: 6.5, row: 0.1, w: 3.0, d: 2.2 },
  patio: { col: 0.2, row: 3.1, w: 4.0, d: 3.3 },
  entrance: { col: 4.7, row: 4.5, w: 2.2, d: 2.4 },
  digital: { col: 7.4, row: 3.6, w: 2.2, d: 2.5 },
});

const LEVEL_SYMBOLS = Object.freeze({
  none: '○',
  low: '●',
  medium: '◆',
  high: '▲',
  critical: '!',
});

const DAY_FALLBACKS = Object.freeze({
  mon: 'L',
  tue: 'M',
  wed: 'X',
  thu: 'J',
  fri: 'V',
  sat: 'S',
  sun: 'D',
});

const SLOT_FALLBACKS = Object.freeze({
  entry: 'Entrada (8:00–9:30)',
  morning: 'Mañana (9:30–11:30)',
  recess: 'Recreo (11:30–12:30)',
  lunch: 'Comedor (12:30–15:00)',
  afternoon: 'Tarde (15:00+)',
});

const ACTION_TYPE_KEYS = Object.freeze({
  guard: 'hm_action_guard',
  observe: 'hm_action_observe',
  guidance: 'hm_action_guidance',
  tea_calm: 'hm_action_tea_calm',
});

const state = {
  view: 'temporal',
  layer: 'incidencias',
  period: 'all',
  severity: 'todas',
  recipient: 'todos',
  scaleMode: 'fixed',
  metric: 'open',
  status: 'todos',
  selectedZoneId: null,
  highlightedZoneId: null,
  selectedTemporalKey: null,
  temporalDay: null,
  temporalWeekend: false,
  zoom: 1,
  tx: 0,
  ty: 0,
  lastReports: [],
  lastModel: null,
};

const callbacks = {
  onFilterZone: null,
  onRefresh: null,
  onStatusChange: null,
  onAddInternalNote: null,
};

let initialized = false;
let highlightTimer = null;
let dragMoved = false;

function tSafe(key, fallback, params = {}) {
  const translated = t(key, params);
  if (translated !== key) return translated;
  return String(fallback).replace(/\{(\w+)\}/g, (_, name) =>
    params[name] !== undefined && params[name] !== null ? String(params[name]) : ''
  );
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) {
      el.setAttribute(k, String(v));
    }
  }
  return el;
}

function pointsAttr(pts) {
  return pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
}

function iso(col, row) {
  return projectIso(col, row, ISO_ORIGIN_X, ISO_ORIGIN_Y, ISO_STEP_X, ISO_STEP_Y);
}

function prefersReducedMotion() {
  return (
    document.body.classList.contains('still') ||
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
  );
}

function getLevelLabel(level) {
  const fallbacks = {
    none: 'Sin avisos',
    low: 'Bajo',
    medium: 'Medio',
    high: 'Alto',
    critical: 'Crítico',
  };
  return tSafe(`hm_level_${level}`, fallbacks[level] || level);
}

function getZoneName(zoneOrId) {
  const id = typeof zoneOrId === 'string' ? normalizePlaceId(zoneOrId) : zoneOrId?.id;
  const zone = SCHOOL_ZONES.find((z) => z.id === id);
  if (!zone) return id || '';
  return tSafe(zone.i18nKey, zone.id);
}

function getZoneShortName(zone) {
  return tSafe(zone.shortKey, getZoneName(zone));
}

function getDayLabel(dayId) {
  return tSafe(`hm_day_${dayId}`, DAY_FALLBACKS[dayId] || dayId);
}

function getFullDayLabel(dayId) {
  const date = new Date(Date.UTC(2024, 0, 1 + DAYS_OF_WEEK.indexOf(dayId)));
  const locale = getLocale();
  const name = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(date);
  return name[0].toLocaleUpperCase(locale) + name.slice(1);
}

function getSlotLabel(slotId) {
  return tSafe(`hm_slot_${slotId}`, SLOT_FALLBACKS[slotId] || slotId);
}

function getTemporalSlot(slotId) {
  const label = getSlotLabel(slotId);
  const [, name, hours] = label.match(/^(.*?)\s*\(([^()]*)\)$/) || [null, label, ''];
  const clock = slotId === 'afternoon' ? t('hm_temporal_outside_school_hours') : hours;
  return state.temporalWeekend ? { name: clock || label, hours: '' } : { name, hours: clock };
}

function getTemporalSlotLabel(slotId) {
  const { name, hours } = getTemporalSlot(slotId);
  return hours ? `${name} (${hours})` : name;
}

function isShownTemporalDay(day) {
  return (day === 'sat' || day === 'sun') === state.temporalWeekend;
}

function getTemporalPeak(cells) {
  return cells.reduce((peak, cell) => {
    if (!isShownTemporalDay(cell.day) || !cell.count) return peak;
    if (!peak || cell.count > peak.count ||
        (cell.count === peak.count && cell.criticalCount > peak.criticalCount)) return cell;
    return peak;
  }, null);
}

function getActionTypeLabel(actionType) {
  const key = ACTION_TYPE_KEYS[actionType];
  if (!key) return actionType;
  return tSafe(key, actionType);
}

function formatResponseTime(minutes, hasData) {
  if (!hasData || minutes === null || minutes === undefined) {
    return tSafe('hm_kpi_response_no_data', 'Sin datos suficientes');
  }
  if (minutes < 60) {
    return tSafe('hm_kpi_minutes', '{min} min', { min: minutes });
  }
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  if (rem === 0) {
    return tSafe('hm_kpi_hours', '{hours} h', { hours });
  }
  return tSafe('hm_hours_min_fmt', '{hours} h {min} min', { hours, min: rem });
}

function getZoneDisplayValue(zone) {
  if (state.layer === 'profesorado') {
    return zone.actionsCount;
  }
  if (state.metric === 'responseTime') {
    return zone.hasResponseData ? formatResponseTime(zone.avgResponseMinutes, true) : '—';
  }
  return zone.metricValue;
}

function applyIsoTransform() {
  const scene = $('hm-iso-scene');
  if (scene) {
    scene.setAttribute(
      'transform',
      `translate(${state.tx.toFixed(1)} ${state.ty.toFixed(1)}) scale(${state.zoom.toFixed(3)})`
    );
  }
  put('hm-zoom-level', `${Math.round(state.zoom * 100)}%`);
}

function setZoom(nextZoom) {
  const clamped = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Number(nextZoom)));
  state.zoom = Math.round(clamped * 100) / 100;
  applyIsoTransform();
}

function resetIsoViewport() {
  state.zoom = 1;
  state.tx = 0;
  state.ty = 0;
  applyIsoTransform();
}

function syncControlStates() {
  $('hm-workspace').dataset.view = state.view;
  put('hm-legend-empty-symbol', state.view === 'temporal' ? '–' : LEVEL_SYMBOLS.none);
  all('[data-hm-view]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.hmView === state.view));
  });
  show('hm-view-iso', state.view === 'iso');
  show('hm-view-bars', state.view === 'bars');
  show('hm-view-temporal', state.view === 'temporal');

  all('[data-hm-layer]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.hmLayer === state.layer));
  });

  all('[data-hm-metric]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.hmMetric === state.metric));
  });

  all('[data-hm-quick-period]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.hmQuickPeriod === state.period));
  });

  const periodEl = $('hm-filter-period');
  if (periodEl && periodEl.value !== state.period) periodEl.value = state.period;
  const sevEl = $('hm-filter-severity');
  if (sevEl && sevEl.value !== state.severity) sevEl.value = state.severity;
  const recEl = $('hm-filter-recipient');
  if (recEl && recEl.value !== state.recipient) recEl.value = state.recipient;
  const scaleEl = $('hm-filter-scale');
  if (scaleEl && scaleEl.value !== state.scaleMode) scaleEl.value = state.scaleMode;

  const activeAdvancedCount =
    (state.layer !== 'incidencias' ? 1 : 0) +
    (state.severity !== 'todas' ? 1 : 0) +
    (state.recipient !== 'todos' ? 1 : 0) +
    (state.scaleMode !== 'fixed' ? 1 : 0) +
    (state.period === '30d' ? 1 : 0);
  put('hm-active-filters-badge', String(activeAdvancedCount));
  show('hm-active-filters-badge', activeAdvancedCount > 0);

  put(
    'hm-scale-note',
    state.scaleMode === 'relative'
      ? tSafe('hm_scale_note_relative', 'Escala relativa al máximo del periodo.')
      : tSafe('hm_scale_note_fixed', 'Escala fija de riesgo escolar.')
  );
}

function renderKpis(model) {
  const { kpis } = model;

  const hottestCard = $('hm-kpi-hottest');
  if (hottestCard) {
    hottestCard.replaceChildren();
    const hz = kpis.hottestZone;
    const hzCount = hz ? (hz.total ?? hz.count ?? 0) : 0;
    hottestCard.classList.toggle('is-critical', Boolean(hz?.hasCritical));
    hottestCard.append(
      node('span', tSafe('hm_kpi_hottest', 'Zona más activa'), 'hm-kpi-label'),
      node('strong', hz ? getZoneName(hz.id) : tSafe('hm_kpi_hottest_none', 'Sin registros'), 'hm-kpi-value'),
      node(
        'small',
        hz
          ? tSafe('hm_kpi_hottest_sub', '{count} avisos', { count: hzCount })
          : tSafe('hm_kpi_all_clear', 'Centro en calma'),
        'hm-kpi-sub'
      )
    );
  }

  const criticalCard = $('hm-kpi-critical');
  if (criticalCard) {
    criticalCard.replaceChildren();
    criticalCard.classList.toggle('is-critical', kpis.criticalCount > 0);
    criticalCard.append(
      node('span', tSafe('hm_kpi_critical', 'Alertas críticas'), 'hm-kpi-label'),
      node('strong', String(kpis.criticalCount), 'hm-kpi-value'),
      node(
        'small',
        kpis.criticalCount > 0
          ? tSafe('hm_kpi_critical_sub', '{zones} zona(s) en prioridad crítica', {
              zones: kpis.criticalZones.length,
            })
          : tSafe('hm_kpi_critical_none', 'Ninguna en el período'),
        'hm-kpi-sub'
      )
    );
  }

  const responseCard = $('hm-kpi-response');
  if (responseCard) {
    responseCard.replaceChildren();
    responseCard.append(
      node('span', tSafe('hm_kpi_response', 'Tiempo hasta 1.ª atención'), 'hm-kpi-label'),
      node('strong', formatResponseTime(kpis.avgResponseMinutes, kpis.hasResponseData), 'hm-kpi-value'),
      node(
        'small',
        tSafe('hm_kpi_response_sub', '{open} abiertos · {actions} actuaciones', {
          open: kpis.openCount,
          actions: kpis.actionsCount,
        }),
        'hm-kpi-sub'
      )
    );
  }
}

function isoPt(col, row, z = 0) {
  const p = iso(col, row);
  return { x: p.x, y: p.y - z };
}

function addPoly(parent, pts, className, extra = {}) {
  const el = svgEl('polygon', {
    points: pointsAttr(pts),
    class: className,
    ...extra,
  });
  parent.append(el);
  return el;
}

function addIsoBox(parent, col, row, w, d, z0, z1, classes = {}) {
  const b0 = isoPt(col, row, z0);
  const b1 = isoPt(col + w, row, z0);
  const b2 = isoPt(col + w, row + d, z0);
  const b3 = isoPt(col, row + d, z0);
  const t0 = isoPt(col, row, z1);
  const t1 = isoPt(col + w, row, z1);
  const t2 = isoPt(col + w, row + d, z1);
  const t3 = isoPt(col, row + d, z1);

  if (classes.left) addPoly(parent, [b3, b2, t2, t3], classes.left);
  if (classes.right) addPoly(parent, [b1, b2, t2, t1], classes.right);
  if (classes.top) addPoly(parent, [t0, t1, t2, t3], classes.top);
}

function drawTree(parent, col, row, scale = 1) {
  const base = iso(col, row);
  const g = svgEl('g', { class: 'hm-iso-tree', 'aria-hidden': 'true' });
  g.append(
    svgEl('ellipse', {
      cx: base.x.toFixed(1),
      cy: (base.y + 1.5).toFixed(1),
      rx: (7 * scale).toFixed(1),
      ry: (3.5 * scale).toFixed(1),
      class: 'hm-iso-tree-shadow',
    }),
    svgEl('line', {
      x1: base.x.toFixed(1),
      y1: base.y.toFixed(1),
      x2: base.x.toFixed(1),
      y2: (base.y - 8 * scale).toFixed(1),
      class: 'hm-iso-tree-trunk',
    }),
    svgEl('circle', {
      cx: (base.x - 3 * scale).toFixed(1),
      cy: (base.y - 10 * scale).toFixed(1),
      r: (5.2 * scale).toFixed(1),
      class: 'hm-iso-tree-canopy-shade',
    }),
    svgEl('circle', {
      cx: (base.x + 2.5 * scale).toFixed(1),
      cy: (base.y - 11.5 * scale).toFixed(1),
      r: (5.5 * scale).toFixed(1),
      class: 'hm-iso-tree-canopy',
    }),
    svgEl('circle', {
      cx: base.x.toFixed(1),
      cy: (base.y - 14 * scale).toFixed(1),
      r: (5 * scale).toFixed(1),
      class: 'hm-iso-tree-canopy-light',
    })
  );
  parent.append(g);
}

function drawBench(parent, col, row, horizontal = true) {
  const w = horizontal ? 0.65 : 0.24;
  const d = horizontal ? 0.24 : 0.65;
  addIsoBox(parent, col, row, w, d, 0, 3.5, {
    left: 'hm-iso-bench-side',
    right: 'hm-iso-bench-side',
    top: 'hm-iso-bench',
  });
}

function drawFenceSegment(parent, cA, rA, cB, rB, height = 9) {
  const pA = isoPt(cA, rA, 0);
  const pB = isoPt(cB, rB, 0);
  const tA = isoPt(cA, rA, height);
  const tB = isoPt(cB, rB, height);
  addPoly(parent, [pA, pB, tB, tA], 'hm-iso-fence-wall');
  parent.append(
    svgEl('line', {
      x1: tA.x.toFixed(1),
      y1: tA.y.toFixed(1),
      x2: tB.x.toFixed(1),
      y2: tB.y.toFixed(1),
      class: 'hm-iso-fence-rail',
    })
  );
}

function drawCampusBase(scene) {
  const gBase = svgEl('g', { class: 'hm-iso-campus-base', 'aria-hidden': 'true' });

  // Asphalt street strip right outside the front fence (row 7.05..8.35)
  addPoly(
    gBase,
    [iso(-0.6, 7.05), iso(10.2, 7.05), iso(10.2, 8.35), iso(-0.6, 8.35)],
    'hm-iso-street'
  );
  // Sidewalk curb between street and school fence
  addPoly(
    gBase,
    [iso(-0.6, 6.85), iso(10.2, 6.85), iso(10.2, 7.25), iso(-0.6, 7.25)],
    'hm-iso-sidewalk'
  );
  // Crisp white zebra crosswalk (paso de cebra) leading straight to the school entrance gate!
  for (let i = 0; i < 5; i++) {
    const sc = 4.95 + i * 0.34;
    addPoly(
      gBase,
      [iso(sc, 7.38), iso(sc + 0.19, 7.38), iso(sc + 0.19, 8.15), iso(sc, 8.15)],
      'hm-iso-crosswalk'
    );
  }
  // Dashed street center line
  const stL = iso(0.0, 7.82);
  const stR = iso(4.4, 7.82);
  const stL2 = iso(7.2, 7.82);
  const stR2 = iso(9.8, 7.82);
  gBase.append(
    svgEl('line', { x1: stL.x.toFixed(1), y1: stL.y.toFixed(1), x2: stR.x.toFixed(1), y2: stR.y.toFixed(1), class: 'hm-iso-street-line' }),
    svgEl('line', { x1: stL2.x.toFixed(1), y1: stL2.y.toFixed(1), x2: stR2.x.toFixed(1), y2: stR2.y.toFixed(1), class: 'hm-iso-street-line' })
  );

  // Main campus green/yard slab with 3D edge thickness
  const c0 = iso(-0.6, -0.6);
  const c1 = iso(10.2, -0.6);
  const c2 = iso(10.2, 6.95);
  const c3 = iso(-0.6, 6.95);
  const depth = 9;
  const c1b = { x: c1.x, y: c1.y + depth };
  const c2b = { x: c2.x, y: c2.y + depth };
  const c3b = { x: c3.x, y: c3.y + depth };

  addPoly(gBase, [c3, c2, c2b, c3b], 'hm-iso-ground-edge-left');
  addPoly(gBase, [c1, c2, c2b, c1b], 'hm-iso-ground-edge-right');
  addPoly(gBase, [c0, c1, c2, c3], 'hm-iso-ground');

  // Paved courtyard walkways linking classrooms, hallway, canteen, patio, entrance & tech hub
  addPoly(gBase, [iso(-0.2, 2.35), iso(9.8, 2.35), iso(9.8, 3.05), iso(-0.2, 3.05)], 'hm-iso-path');
  addPoly(gBase, [iso(4.35, 2.0), iso(5.25, 2.0), iso(5.25, 4.65), iso(4.35, 4.65)], 'hm-iso-path');
  addPoly(gBase, [iso(6.85, 2.35), iso(7.45, 2.35), iso(7.45, 4.65), iso(6.85, 4.65)], 'hm-iso-path');

  // Back school perimeter fences (behind buildings)
  drawFenceSegment(gBase, -0.5, -0.5, 10.1, -0.5, 8);
  drawFenceSegment(gBase, -0.5, -0.5, -0.5, 6.85, 8);
  drawFenceSegment(gBase, 10.1, -0.5, 10.1, 6.85, 8);

  // Back perimeter greenery & trees
  drawTree(gBase, -0.25, -0.25, 0.95);
  drawTree(gBase, 9.8, -0.25, 0.95);
  drawTree(gBase, -0.25, 2.7, 0.9);
  drawTree(gBase, 9.85, 2.8, 0.9);

  scene.append(gBase);
}

function drawFrontPerimeter(scene) {
  const gFront = svgEl('g', { class: 'hm-iso-campus-front', 'aria-hidden': 'true' });
  // Front fence left & right of entrance opening (col 4.7..6.9 stays open for the school gate!)
  drawFenceSegment(gFront, -0.5, 6.85, 4.65, 6.85, 7);
  drawFenceSegment(gFront, 6.95, 6.85, 10.1, 6.85, 7);
  // Front trees framing the campus
  drawTree(gFront, -0.25, 6.55, 0.9);
  drawTree(gFront, 4.35, 6.6, 0.78);
  drawTree(gFront, 7.2, 6.6, 0.78);
  drawTree(gFront, 9.85, 6.55, 0.88);
  scene.append(gFront);
}

/**
 * 1) AULAS: Edificio escolar de dos plantas con tejado a dos aguas, ventanas de aula y reloj escolar.
 */
function drawClassroomsZone(g, zone, box) {
  const { col, row, w, d } = box;
  const wallH = 28 + Math.round((zone.heightPx || 8) * 0.25);
  const ridgeH = wallH + 14;

  // Ground shadow
  addPoly(
    g,
    [iso(col + 0.12, row + 0.12), iso(col + w + 0.14, row + 0.12), iso(col + w + 0.14, row + d + 0.14), iso(col + 0.12, row + d + 0.14)],
    'hm-iso-shadow'
  );

  // Main 2-story walls
  const b0 = isoPt(col, row, 0);
  const b1 = isoPt(col + w, row, 0);
  const b2 = isoPt(col + w, row + d, 0);
  const b3 = isoPt(col, row + d, 0);
  const t0 = isoPt(col, row, wallH);
  const t1 = isoPt(col + w, row, wallH);
  const t2 = isoPt(col + w, row + d, wallH);
  const t3 = isoPt(col, row + d, wallH);

  // Pitched roof ridge running lengthwise along col
  const rL = isoPt(col, row + d / 2, ridgeH);
  const rR = isoPt(col + w, row + d / 2, ridgeH);

  // Left (front-courtyard) wall & Right (gable) wall
  addPoly(g, [b3, b2, t2, t3], 'hm-face-left');
  addPoly(g, [b1, b2, t2, rR, t1], 'hm-face-right');

  // Sunlit classroom windows (2 floors x 3 bays on front-left façade)
  for (let floor = 0; floor < 2; floor++) {
    const zBot = floor === 0 ? 5 : 16;
    const zTop = zBot + 7;
    for (let bay = 0; bay < 3; bay++) {
      const wc = col + 0.35 + bay * 0.98;
      const wPoly = [
        isoPt(wc, row + d, zBot),
        isoPt(wc + 0.62, row + d, zBot),
        isoPt(wc + 0.62, row + d, zTop),
        isoPt(wc, row + d, zTop),
      ];
      addPoly(g, wPoly, 'hm-iso-window');
    }
  }

  // Classroom front doorway centered at ground floor
  addPoly(
    g,
    [isoPt(col + 1.48, row + d, 0), isoPt(col + 1.92, row + d, 0), isoPt(col + 1.92, row + d, 10), isoPt(col + 1.48, row + d, 10)],
    'hm-iso-door'
  );

  // Two pitched roof slopes (back-top & front-top)
  addPoly(g, [t0, t1, rR, rL], 'hm-roof-back');
  addPoly(g, [rL, rR, t2, t3], 'hm-face-top hm-roof-front');

  // School gable clock on the right-side gable peak (instant "schoolhouse" cue!)
  const clockCenter = isoPt(col + w, row + d / 2, wallH + 4.5);
  g.append(
    svgEl('circle', {
      cx: clockCenter.x.toFixed(1),
      cy: clockCenter.y.toFixed(1),
      r: '5',
      class: 'hm-iso-clock-face',
    }),
    svgEl('line', {
      x1: clockCenter.x.toFixed(1),
      y1: clockCenter.y.toFixed(1),
      x2: clockCenter.x.toFixed(1),
      y2: (clockCenter.y - 3.2).toFixed(1),
      class: 'hm-iso-clock-hand',
    }),
    svgEl('line', {
      x1: clockCenter.x.toFixed(1),
      y1: clockCenter.y.toFixed(1),
      x2: (clockCenter.x + 2.4).toFixed(1),
      y2: (clockCenter.y + 0.8).toFixed(1),
      class: 'hm-iso-clock-hand',
    })
  );

  // Mini roof chimney / school bell cupola at ridge center
  const bellBase = isoPt(col + w * 0.45, row + d / 2, ridgeH);
  g.append(
    svgEl('line', {
      x1: bellBase.x.toFixed(1),
      y1: bellBase.y.toFixed(1),
      x2: bellBase.x.toFixed(1),
      y2: (bellBase.y - 9).toFixed(1),
      class: 'hm-iso-flagpole',
    }),
    svgEl('polygon', {
      points: `${bellBase.x.toFixed(1)},${(bellBase.y - 9).toFixed(1)} ${(bellBase.x + 9).toFixed(1)},${(bellBase.y - 6.5).toFixed(1)} ${bellBase.x.toFixed(1)},${(bellBase.y - 4).toFixed(1)}`,
      class: 'hm-iso-flag',
    })
  );

  return { anchor: isoPt(col + w / 2, row + d / 2, ridgeH + 6) };
}

/**
 * 2) PASILLOS Y BAÑOS: Galería cubierta en corte abierto conectando Aulas y Comedor,
 *    con suelo embaldosado, fila de taquillas escolares y cabina de aseos (WC).
 */
function drawHallwaysZone(g, zone, box) {
  const { col, row, w, d } = box;
  const backH = 20 + Math.round((zone.heightPx || 8) * 0.2);
  const frontH = 5;

  // Ground shadow
  addPoly(
    g,
    [iso(col, row + 0.1), iso(col + w + 0.1, row + 0.1), iso(col + w + 0.1, row + d + 0.12), iso(col, row + d + 0.12)],
    'hm-iso-shadow'
  );

  // Back corridor wall (inside visible!)
  addPoly(
    g,
    [isoPt(col, row, 0), isoPt(col + w, row, 0), isoPt(col + w, row, backH), isoPt(col, row, backH)],
    'hm-face-right'
  );

  // Corridor tiled floor (heat-tinted top surface)
  addPoly(
    g,
    [iso(col, row), iso(col + w, row), iso(col + w, row + d), iso(col, row + d)],
    'hm-face-top hm-hall-floor'
  );

  // Tile floor perspective grid lines (makes it instantly read as an indoor hallway!)
  for (let i = 1; i <= 5; i++) {
    const gc = col + (w * i) / 6;
    const pA = iso(gc, row);
    const pB = iso(gc, row + d);
    g.append(
      svgEl('line', {
        x1: pA.x.toFixed(1),
        y1: pA.y.toFixed(1),
        x2: pB.x.toFixed(1),
        y2: pB.y.toFixed(1),
        class: 'hm-hall-tile-line',
      })
    );
  }
  const midA = iso(col, row + d / 2);
  const midB = iso(col + w, row + d / 2);
  g.append(
    svgEl('line', {
      x1: midA.x.toFixed(1),
      y1: midA.y.toFixed(1),
      x2: midB.x.toFixed(1),
      y2: midB.y.toFixed(1),
      class: 'hm-hall-tile-line',
    })
  );

  // Row of 5 school lockers (taquillas) along the back corridor wall!
  for (let i = 0; i < 5; i++) {
    const lc = col + 0.18 + i * 0.36;
    addIsoBox(g, lc, row + 0.06, 0.3, 0.24, 0, 14, {
      left: 'hm-iso-locker-front',
      right: 'hm-iso-locker-side',
      top: 'hm-iso-locker-top',
    });
  }

  // Restroom (Baños / WC) partitioned stalls at right end of hallway
  const wcCol = col + 2.15;
  addPoly(
    g,
    [iso(wcCol, row + 0.05), iso(col + w - 0.05, row + 0.05), iso(col + w - 0.05, row + d - 0.08), iso(wcCol, row + d - 0.08)],
    'hm-iso-wc-floor'
  );
  // Two WC stall partition walls + doors
  addIsoBox(g, wcCol + 0.05, row + 0.1, 0.08, 0.72, 0, 12, {
    left: 'hm-iso-wc-stall',
    right: 'hm-iso-wc-stall',
    top: 'hm-iso-wc-stall-top',
  });
  addIsoBox(g, wcCol + 0.48, row + 0.1, 0.08, 0.72, 0, 12, {
    left: 'hm-iso-wc-stall',
    right: 'hm-iso-wc-stall',
    top: 'hm-iso-wc-stall-top',
  });
  // Crisp tiny "WC" architectural sign on back wall above stalls
  const wcPos = isoPt(wcCol + 0.45, row + 0.08, backH - 4);
  const wcText = svgEl('text', {
    x: wcPos.x.toFixed(1),
    y: wcPos.y.toFixed(1),
    'text-anchor': 'middle',
    class: 'hm-iso-micro-sign',
  });
  wcText.textContent = 'WC';
  g.append(wcText);

  // Low front glass/parapet corridor wall so interior lockers & tiles stay 100% visible
  addPoly(
    g,
    [isoPt(col, row + d, 0), isoPt(col + w, row + d, 0), isoPt(col + w, row + d, frontH), isoPt(col, row + d, frontH)],
    'hm-face-left'
  );
  // Thin top cornice along back wall for crisp architectural finish
  addPoly(
    g,
    [isoPt(col, row, backH), isoPt(col + w, row, backH), isoPt(col + w, row + 0.18, backH), isoPt(col, row + 0.18, backH)],
    'hm-hall-cornice'
  );

  return { anchor: isoPt(col + w / 2, row + d / 2, backH + 5) };
}

/**
 * 3) COMEDOR: Pabellón abierto con mesas largas de comedor, bancos, barra de bandejas y toldo rayado.
 */
function drawCanteenZone(g, zone, box) {
  const { col, row, w, d } = box;
  const backH = 24 + Math.round((zone.heightPx || 8) * 0.2);
  const frontH = 7;

  // Ground shadow
  addPoly(
    g,
    [iso(col + 0.08, row + 0.1), iso(col + w + 0.14, row + 0.1), iso(col + w + 0.14, row + d + 0.14), iso(col + 0.08, row + d + 0.14)],
    'hm-iso-shadow'
  );

  // Back walls (L-shape cutaway so interior dining tables are crystal clear)
  addPoly(
    g,
    [isoPt(col, row, 0), isoPt(col + w, row, 0), isoPt(col + w, row, backH), isoPt(col, row, backH)],
    'hm-face-right'
  );
  addPoly(
    g,
    [isoPt(col, row, 0), isoPt(col, row + d, 0), isoPt(col, row + d, backH * 0.72), isoPt(col, row, backH)],
    'hm-face-left'
  );

  // Cafeteria floor
  addPoly(
    g,
    [iso(col, row), iso(col + w, row), iso(col + w, row + d), iso(col, row + d)],
    'hm-face-top hm-canteen-floor'
  );

  // Food serving counter along back wall
  addIsoBox(g, col + 0.25, row + 0.15, w - 0.55, 0.36, 0, 7, {
    left: 'hm-iso-counter-side',
    right: 'hm-iso-counter-side',
    top: 'hm-iso-counter-top',
  });

  // 3 isometric dining tables + benches inside the cafeteria!
  for (let i = 0; i < 3; i++) {
    const tc = col + 0.32 + i * 0.88;
    // Benches flanking table
    addIsoBox(g, tc - 0.05, row + 0.8, 0.12, 0.95, 0, 3.2, {
      left: 'hm-iso-bench-side',
      right: 'hm-iso-bench-side',
      top: 'hm-iso-bench',
    });
    addIsoBox(g, tc + 0.49, row + 0.8, 0.12, 0.95, 0, 3.2, {
      left: 'hm-iso-bench-side',
      right: 'hm-iso-bench-side',
      top: 'hm-iso-bench',
    });
    // Dining table
    addIsoBox(g, tc + 0.09, row + 0.76, 0.38, 1.04, 2, 6.2, {
      left: 'hm-iso-table-side',
      right: 'hm-iso-table-side',
      top: 'hm-iso-table-top',
    });
  }

  // Low front wall + striped awning canopy (toldo de comedor)
  addPoly(
    g,
    [isoPt(col, row + d, 0), isoPt(col + w, row + d, 0), isoPt(col + w, row + d, frontH), isoPt(col, row + d, frontH)],
    'hm-face-left'
  );
  addPoly(
    g,
    [isoPt(col + w, row, 0), isoPt(col + w, row + d, 0), isoPt(col + w, row + d, frontH), isoPt(col + w, row, frontH)],
    'hm-face-right'
  );

  // Striped café awning over the front edge
  const stripes = 6;
  for (let i = 0; i < stripes; i++) {
    const ac0 = col + (w * i) / stripes;
    const ac1 = col + (w * (i + 1)) / stripes;
    addPoly(
      g,
      [
        isoPt(ac0, row + d - 0.18, frontH + 6),
        isoPt(ac1, row + d - 0.18, frontH + 6),
        isoPt(ac1, row + d + 0.24, frontH + 2.5),
        isoPt(ac0, row + d + 0.24, frontH + 2.5),
      ],
      i % 2 === 0 ? 'hm-iso-awning-a' : 'hm-iso-awning-b'
    );
  }

  // Simple plate + fork/knife emblem on back wall
  const emblem = isoPt(col + w * 0.5, row + 0.1, backH - 6);
  g.append(
    svgEl('circle', {
      cx: emblem.x.toFixed(1),
      cy: emblem.y.toFixed(1),
      r: '5',
      class: 'hm-iso-plate-icon',
    }),
    svgEl('circle', {
      cx: emblem.x.toFixed(1),
      cy: emblem.y.toFixed(1),
      r: '2.5',
      class: 'hm-iso-plate-inner',
    })
  );

  return { anchor: isoPt(col + w / 2, row + d / 2, backH + 5) };
}

/**
 * 4) PATIO / RECREO: Pista deportiva abierta al aire libre (plana, sin cubo que la tape),
 *    con líneas de baloncesto, dos canastas 3D, rayuela, bancos y Rincón de Calma.
 */
function drawPatioZone(g, zone, box) {
  const { col, row, w, d } = box;
  const kerbH = 3.5;

  // Low courtyard slab (keeps the entire playground open and readable!)
  addIsoBox(g, col, row, w, d, 0, kerbH, {
    left: 'hm-face-left',
    right: 'hm-face-right',
    top: 'hm-face-top hm-patio-surface',
  });

  // Inner sports court surface (basketball / multisport pitch)
  const cc = col + 0.45;
  const cr = row + 0.42;
  const cw = w - 0.9;
  const cd = d - 1.15;
  addPoly(
    g,
    [isoPt(cc, cr, kerbH), isoPt(cc + cw, cr, kerbH), isoPt(cc + cw, cr + cd, kerbH), isoPt(cc, cr + cd, kerbH)],
    'hm-iso-court'
  );

  // Halfway line + center circle
  const midTop = isoPt(cc + cw / 2, cr, kerbH);
  const midBot = isoPt(cc + cw / 2, cr + cd, kerbH);
  const midCtr = isoPt(cc + cw / 2, cr + cd / 2, kerbH);
  g.append(
    svgEl('line', {
      x1: midTop.x.toFixed(1),
      y1: midTop.y.toFixed(1),
      x2: midBot.x.toFixed(1),
      y2: midBot.y.toFixed(1),
      class: 'hm-iso-court-line',
    }),
    svgEl('ellipse', {
      cx: midCtr.x.toFixed(1),
      cy: midCtr.y.toFixed(1),
      rx: '14',
      ry: '7',
      class: 'hm-iso-court-circle',
    })
  );

  // Two 3D Basketball Hoops at left and right ends of the court!
  const drawHoop = (hc, hr) => {
    const base = isoPt(hc, hr, kerbH);
    const top = { x: base.x, y: base.y - 17 };
    g.append(
      svgEl('line', {
        x1: base.x.toFixed(1),
        y1: base.y.toFixed(1),
        x2: top.x.toFixed(1),
        y2: top.y.toFixed(1),
        class: 'hm-iso-hoop-pole',
      }),
      svgEl('rect', {
        x: (top.x - 5.5).toFixed(1),
        y: (top.y - 6).toFixed(1),
        width: '11',
        height: '7.5',
        rx: '1',
        class: 'hm-iso-hoop-board',
      }),
      svgEl('ellipse', {
        cx: top.x.toFixed(1),
        cy: (top.y + 1.8).toFixed(1),
        rx: '3.2',
        ry: '1.5',
        class: 'hm-iso-hoop-rim',
      })
    );
  };
  drawHoop(cc + 0.08, cr + cd / 2);
  drawHoop(cc + cw - 0.08, cr + cd / 2);

  // Chalk hopscotch (rayuela) in front playground strip
  for (let s = 0; s < 4; s++) {
    const hc = col + 0.65 + s * 0.34;
    const hr = row + d - 0.5;
    addPoly(
      g,
      [isoPt(hc, hr, kerbH), isoPt(hc + 0.28, hr, kerbH), isoPt(hc + 0.28, hr + 0.28, kerbH), isoPt(hc, hr + 0.28, kerbH)],
      'hm-iso-hopscotch'
    );
  }

  // Playground wooden benches + Rincón de Calma shaded pergola marker
  drawBench(g, col + 2.35, row + d - 0.45, true);
  const calmBase = isoPt(col + w - 0.42, row + 0.32, kerbH);
  g.append(
    svgEl('circle', {
      cx: calmBase.x.toFixed(1),
      cy: calmBase.y.toFixed(1),
      r: '6.5',
      class: 'hm-iso-calm-marker',
    })
  );

  // Vertical heat beacon column on patio corner when there are incidents (visual height cue!)
  const beaconH = zone.metricValue > 0 ? Math.max(10, Math.round((zone.heightPx || 12) * 0.7)) : 0;
  if (beaconH > 0) {
    addIsoBox(g, col + w - 0.52, row + d - 0.52, 0.38, 0.38, kerbH, kerbH + beaconH, {
      left: 'hm-heat-beacon-left',
      right: 'hm-heat-beacon-right',
      top: 'hm-heat-beacon-top',
    });
  }

  return { anchor: isoPt(col + w / 2, row + d / 2, kerbH + 16 + Math.round(beaconH * 0.35)) };
}

/**
 * 5) ENTRADA / SALIDA: Plaza de acceso conectada al paso de cebra, pilares de ladrillo,
 *    verja escolar abierta, marquesina de acceso y aparcabicis.
 */
function drawEntranceZone(g, zone, box) {
  const { col, row, w, d } = box;
  const slabH = 3.5;

  // Paved access plaza (heat-tinted)
  addIsoBox(g, col, row, w, d, 0, slabH, {
    left: 'hm-face-left',
    right: 'hm-face-right',
    top: 'hm-face-top hm-entrance-plaza',
  });

  // Central tiled walkway strip from front gate into campus
  addPoly(
    g,
    [isoPt(col + 0.55, row + 0.1, slabH), isoPt(col + 1.65, row + 0.1, slabH), isoPt(col + 1.65, row + d, slabH), isoPt(col + 0.55, row + d, slabH)],
    'hm-iso-entry-carpet'
  );

  // Welcoming entrance portico canopy at back of plaza (towards school courtyard)
  const pCols = [
    [col + 0.45, row + 0.35],
    [col + 1.72, row + 0.35],
    [col + 0.45, row + 1.0],
    [col + 1.72, row + 1.0],
  ];
  for (const [pc, pr] of pCols) {
    const pb = isoPt(pc, pr, slabH);
    const pt = isoPt(pc, pr, slabH + 13);
    g.append(
      svgEl('line', {
        x1: pb.x.toFixed(1),
        y1: pb.y.toFixed(1),
        x2: pt.x.toFixed(1),
        y2: pt.y.toFixed(1),
        class: 'hm-iso-portico-post',
      })
    );
  }
  addIsoBox(g, col + 0.35, row + 0.25, 1.5, 0.85, slabH + 12, slabH + 15.5, {
    left: 'hm-face-left',
    right: 'hm-face-right',
    top: 'hm-iso-portico-roof',
  });

  // Two brick gate pillars + arched wrought-iron open double school gate at row + d
  const gateRow = row + d - 0.16;
  addIsoBox(g, col + 0.12, gateRow, 0.34, 0.28, slabH, slabH + 17, {
    left: 'hm-iso-pillar-left',
    right: 'hm-iso-pillar-right',
    top: 'hm-iso-pillar-top',
  });
  addIsoBox(g, col + w - 0.46, gateRow, 0.34, 0.28, slabH, slabH + 17, {
    left: 'hm-iso-pillar-left',
    right: 'hm-iso-pillar-right',
    top: 'hm-iso-pillar-top',
  });

  // Overhead school arch connecting the two gate pillars
  const archL = isoPt(col + 0.3, gateRow + 0.12, slabH + 16.5);
  const archR = isoPt(col + w - 0.3, gateRow + 0.12, slabH + 16.5);
  const archMidX = (archL.x + archR.x) / 2;
  const archMidY = (archL.y + archR.y) / 2 - 11;
  g.append(
    svgEl('path', {
      d: `M ${archL.x.toFixed(1)} ${archL.y.toFixed(1)} Q ${archMidX.toFixed(1)} ${archMidY.toFixed(1)} ${archR.x.toFixed(1)} ${archR.y.toFixed(1)}`,
      class: 'hm-iso-gate-arch',
    })
  );

  // Open iron gate leaves swinging inward
  const drawGateLeaf = (c1, r1, c2, r2) => {
    addPoly(
      g,
      [isoPt(c1, r1, slabH + 1), isoPt(c2, r2, slabH + 1), isoPt(c2, r2, slabH + 12), isoPt(c1, r1, slabH + 12)],
      'hm-iso-gate-leaf'
    );
  };
  drawGateLeaf(col + 0.46, gateRow + 0.12, col + 0.62, gateRow - 0.45);
  drawGateLeaf(col + w - 0.46, gateRow + 0.12, col + w - 0.62, gateRow - 0.45);

  // Bike rack (aparcabicis) with 3 hoops on the right side of the plaza
  for (let b = 0; b < 3; b++) {
    const bp = isoPt(col + w - 0.24, row + 1.35 + b * 0.24, slabH);
    g.append(
      svgEl('circle', {
        cx: bp.x.toFixed(1),
        cy: (bp.y - 2.5).toFixed(1),
        r: '2.6',
        class: 'hm-iso-bikerack',
      })
    );
  }

  return { anchor: isoPt(col + w / 2, row + d / 2, slabH + 22) };
}

/**
 * 6) ENTORNO DIGITAL / MÓVIL Y REDES: Aula informática acristalada con pantallas
 *    + smartphone isométrico flotante con ondas Wi-Fi y burbuja de chat.
 */
function drawDigitalZone(g, zone, box) {
  const { col, row, w, d } = box;
  const backH = 19 + Math.round((zone.heightPx || 8) * 0.2);
  const frontH = 6;

  // Ground shadow
  addPoly(
    g,
    [iso(col + 0.08, row + 0.1), iso(col + w + 0.12, row + 0.1), iso(col + w + 0.12, row + d + 0.12), iso(col + 0.08, row + d + 0.12)],
    'hm-iso-shadow'
  );

  // Tech lab cutaway walls + floor
  addPoly(
    g,
    [isoPt(col, row, 0), isoPt(col + w, row, 0), isoPt(col + w, row, backH), isoPt(col, row, backH)],
    'hm-face-right'
  );
  addPoly(
    g,
    [iso(col, row), iso(col + w, row), iso(col + w, row + d), iso(col, row + d)],
    'hm-face-top hm-digital-floor'
  );

  // 3 computer desks with glowing screens inside!
  for (let i = 0; i < 3; i++) {
    const dc = col + 0.28 + i * 0.58;
    addIsoBox(g, dc, row + 0.45, 0.42, 0.36, 0, 5, {
      left: 'hm-iso-table-side',
      right: 'hm-iso-table-side',
      top: 'hm-iso-table-top',
    });
    // Glowing monitor screen
    addPoly(
      g,
      [isoPt(dc + 0.06, row + 0.52, 5.5), isoPt(dc + 0.36, row + 0.52, 5.5), isoPt(dc + 0.36, row + 0.52, 11), isoPt(dc + 0.06, row + 0.52, 11)],
      'hm-iso-monitor'
    );
  }

  // Low front glass parapet
  addPoly(
    g,
    [isoPt(col, row + d, 0), isoPt(col + w, row + d, 0), isoPt(col + w, row + d, frontH), isoPt(col, row + d, frontH)],
    'hm-face-left'
  );
  addPoly(
    g,
    [isoPt(col + w, row, 0), isoPt(col + w, row + d, 0), isoPt(col + w, row + d, frontH), isoPt(col + w, row, frontH)],
    'hm-face-right'
  );

  // Floating unmistakable smartphone + Wi-Fi arcs above the tech lab!
  const phoneCenter = isoPt(col + w / 2, row + d * 0.58, backH + 7);
  const px = phoneCenter.x;
  const py = phoneCenter.y;
  g.append(
    // Wi-Fi concentric arcs above smartphone
    svgEl('path', {
      d: `M ${(px - 10).toFixed(1)} ${(py - 16).toFixed(1)} Q ${px.toFixed(1)} ${(py - 23).toFixed(1)} ${(px + 10).toFixed(1)} ${(py - 16).toFixed(1)}`,
      class: 'hm-iso-wifi-arc',
    }),
    svgEl('path', {
      d: `M ${(px - 6.5).toFixed(1)} ${(py - 12.5).toFixed(1)} Q ${px.toFixed(1)} ${(py - 17.5).toFixed(1)} ${(px + 6.5).toFixed(1)} ${(py - 12.5).toFixed(1)}`,
      class: 'hm-iso-wifi-arc',
    }),
    // Smartphone chassis + glowing screen + home bar
    svgEl('rect', {
      x: (px - 9).toFixed(1),
      y: (py - 9).toFixed(1),
      width: '18',
      height: '26',
      rx: '3.5',
      class: 'hm-iso-phone-body',
    }),
    svgEl('rect', {
      x: (px - 6.8).toFixed(1),
      y: (py - 5.5).toFixed(1),
      width: '13.6',
      height: '18.5',
      rx: '1.5',
      class: 'hm-iso-phone-screen',
    }),
    // Mini chat bubbles inside phone screen
    svgEl('rect', {
      x: (px - 5).toFixed(1),
      y: (py - 3).toFixed(1),
      width: '7.5',
      height: '3.5',
      rx: '1.5',
      class: 'hm-iso-chat-dot',
    }),
    svgEl('rect', {
      x: (px - 2).toFixed(1),
      y: (py + 2.5).toFixed(1),
      width: '7.5',
      height: '3.5',
      rx: '1.5',
      class: 'hm-iso-chat-dot-alt',
    })
  );

  return { anchor: { x: px, y: py - 24 } };
}

function renderIsoMap(model) {
  const scene = $('hm-iso-scene');
  if (!scene) return;
  scene.replaceChildren();

  drawCampusBase(scene);

  // Depth-sort zones back-to-front (painter's algorithm) using campus layout boxes
  const sortedZones = [...model.zones].sort((a, b) => {
    const ba = CAMPUS_LAYOUT[a.id] || a.iso;
    const bb = CAMPUS_LAYOUT[b.id] || b.iso;
    const depthA = ba.col + ba.w / 2 + (ba.row + ba.d / 2);
    const depthB = bb.col + bb.w / 2 + (bb.row + bb.d / 2);
    return depthA - depthB;
  });

  const zoneRenderers = {
    class: drawClassroomsZone,
    hallways: drawHallwaysZone,
    canteen: drawCanteenZone,
    patio: drawPatioZone,
    entrance: drawEntranceZone,
    digital: drawDigitalZone,
  };

  for (const zone of sortedZones) {
    const box = CAMPUS_LAYOUT[zone.id] || zone.iso;
    const { col, row, w, d } = box;

    const heatTier = Math.min(4, Math.max(0, zone.open || 0));
    const classes = ['hm-iso-building', `hm-zone-${zone.id}`, `is-${zone.level}`, `hm-heat-tier-${heatTier}`];
    if (state.selectedZoneId === zone.id) classes.push('is-selected');
    if (zone.hasCritical) classes.push('is-pulse');
    if (state.highlightedZoneId === zone.id) classes.push('is-highlighted');

    const g = svgEl('g', {
      class: classes.join(' '),
      'data-hm-zone': zone.id,
      'data-hm-open': String(zone.open || 0),
      role: 'button',
      tabindex: '0',
      'aria-pressed': String(state.selectedZoneId === zone.id),
      'aria-label': `${getZoneName(zone)} · ${getLevelLabel(zone.level)} (${getZoneDisplayValue(zone)})`,
    });

    const titleEl = svgEl('title');
    titleEl.textContent = `${getZoneName(zone)} · ${getLevelLabel(zone.level)} (${getZoneDisplayValue(zone)})`;
    g.append(titleEl);

    // Subtle heat footprint halo around the zone perimeter (highlights selected/critical clearly)
    const pad = 0.14;
    const footprint = [
      iso(col - pad, row - pad),
      iso(col + w + pad, row - pad),
      iso(col + w + pad, row + d + pad),
      iso(col - pad, row + d + pad),
    ];
    addPoly(g, footprint, 'hm-zone-footprint', { 'aria-hidden': 'true' });

    if (zone.hasCritical) {
      const ring = [
        iso(col - 0.22, row - 0.22),
        iso(col + w + 0.22, row - 0.22),
        iso(col + w + 0.22, row + d + 0.22),
        iso(col - 0.22, row + d + 0.22),
      ];
      addPoly(g, ring, 'hm-critical-ring', { 'aria-hidden': 'true' });
    }

    // Render zone-specific unmistakable school architecture!
    const drawFn = zoneRenderers[zone.id] || drawClassroomsZone;
    const { anchor } = drawFn(g, zone, box);

    // Compact floating status badge (symbol + short name + count, never color-only)
    const sym = LEVEL_SYMBOLS[zone.level] || '○';
    const shortName = getZoneShortName(zone);
    const valStr = String(getZoneDisplayValue(zone));
    const badgeLabel = `${sym} ${shortName} · ${valStr}`;
    const pillWidth = Math.max(74, Math.min(144, badgeLabel.length * 6.3 + 18));
    const pillX = anchor.x - pillWidth / 2;
    const pillY = anchor.y - 18;

    const labelGroup = svgEl('g', { class: 'hm-iso-label-group' });
    labelGroup.append(
      svgEl('rect', {
        x: pillX.toFixed(1),
        y: pillY.toFixed(1),
        width: pillWidth.toFixed(1),
        height: '20',
        rx: '10',
        class: `hm-building-badge is-${zone.level}`,
      })
    );
    const labelText = svgEl('text', {
      x: anchor.x.toFixed(1),
      y: (pillY + 13.5).toFixed(1),
      'text-anchor': 'middle',
      class: 'hm-building-label',
    });
    labelText.textContent = badgeLabel;
    labelGroup.append(labelText);
    g.append(labelGroup);

    g.addEventListener('click', (e) => {
      if (dragMoved) return;
      e.stopPropagation();
      selectZone(zone.id);
    });

    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectZone(zone.id);
      }
    });

    scene.append(g);
  }

  drawFrontPerimeter(scene);

  applyIsoTransform();
  renderZoneButtons(model);
}

function renderZoneButtons(model) {
  const container = $('hm-zone-buttons');
  if (!container) return;
  container.replaceChildren();

  for (const zone of model.zones) {
    const isSelected = state.selectedZoneId === zone.id;
    const btn = node(
      'button',
      '',
      `hm-zone-btn is-${zone.level}${isSelected ? ' is-selected' : ''}`
    );
    btn.type = 'button';
    btn.dataset.hmZone = zone.id;
    btn.setAttribute('aria-pressed', String(isSelected));

    const sym = node('span', LEVEL_SYMBOLS[zone.level] || '○', `hm-zone-dot is-${zone.level}`);
    sym.setAttribute('aria-hidden', 'true');
    const nameEl = node('span', getZoneShortName(zone), 'hm-zone-name');
    const countEl = node('span', String(getZoneDisplayValue(zone)), 'hm-zone-count');

    btn.append(sym, nameEl, countEl);
    btn.addEventListener('click', () => selectZone(zone.id));
    container.append(btn);
  }
}

function renderBarsView(model) {
  const list = $('hm-bars-list');
  if (!list) return;
  list.replaceChildren();

  for (const bar of model.bars) {
    const isSelected = state.selectedZoneId === bar.id;
    const li = node('li', '', 'hm-bar-item');
    const btn = node(
      'button',
      '',
      `hm-bar-btn is-${bar.level}${isSelected ? ' is-selected' : ''}`
    );
    btn.type = 'button';
    btn.dataset.hmZone = bar.id;
    btn.setAttribute('aria-pressed', String(isSelected));

    const topRow = node('span', '', 'hm-bar-head');
    const titleWrap = node('span', '', 'hm-bar-title-wrap');
    const sym = node('span', LEVEL_SYMBOLS[bar.level] || '○', `hm-level-dot is-${bar.level}`);
    sym.setAttribute('aria-hidden', 'true');
    titleWrap.append(
      sym,
      node('strong', getZoneName(bar), 'hm-bar-zone'),
      node('span', getLevelLabel(bar.level), `hm-level-pill is-${bar.level}`)
    );

    const valText =
      state.metric === 'responseTime'
        ? formatResponseTime(bar.avgResponseMinutes, bar.hasResponseData)
        : String(bar.metricValue);
    topRow.append(titleWrap, node('span', valText, 'hm-bar-value'));

    const track = node('span', '', 'hm-bar-track');
    track.setAttribute('aria-hidden', 'true');
    const fill = node('span', '', `hm-bar-fill is-${bar.level}`);
    fill.style.width = `${bar.percentWidth}%`;
    track.append(fill);

    btn.append(topRow, track);
    btn.addEventListener('click', () => selectZone(bar.id));
    li.append(btn);
    list.append(li);
  }
}

function syncTemporalDay() {
  const day = state.temporalDay || getTemporalPeak(state.lastModel.temporal.cells)?.day ||
    DAYS_OF_WEEK.find(isShownTemporalDay);
  $('hm-temporal-day').value = day;
  for (const cell of all('#hm-temporal-grid [data-day]')) {
    cell.classList.toggle('is-current-day', cell.dataset.day === day);
  }
}

function renderTemporalSelection() {
  for (const button of all('#hm-temporal-grid [data-temporal-key]')) {
    button.setAttribute('aria-pressed', String(button.dataset.temporalKey === state.selectedTemporalKey));
  }

  const { cells } = state.lastModel.temporal;
  const peakCell = getTemporalPeak(cells);
  const cell = cells.find((item) => `${item.day}:${item.slot}` === state.selectedTemporalKey);
  let summary = t('hm_temporal_empty');
  if (cell) {
    const zones = Object.entries(cell.zones)
      .sort((a, b) => b[1] - a[1])
      .map(([id, count]) => `${getZoneName(id)} (${count})`)
      .join(', ');
    summary = t('hm_temporal_cell_summary', {
      day: getFullDayLabel(cell.day), slot: getTemporalSlotLabel(cell.slot), count: cell.count, zones,
    });
  } else if (peakCell) {
    summary = t('hm_temporal_peak', {
      day: getFullDayLabel(peakCell.day), slot: getTemporalSlotLabel(peakCell.slot), count: peakCell.count,
    });
  }
  put('hm-temporal-summary', summary);
  show('btn-hm-view-time-reports', Boolean(cell));
}

function renderTemporalView(model) {
  const container = $('hm-temporal-grid');
  if (!container) return;

  const { temporal } = model;
  const shownDays = DAYS_OF_WEEK.filter(isShownTemporalDay);
  const focusKey = document.activeElement?.dataset.temporalKey;
  const cells = new Map(temporal.cells.map((cell) => [`${cell.day}:${cell.slot}`, cell]));
  const totals = new Map(DAYS_OF_WEEK.map((day) => [day, 0]));
  const dayNames = new Map(DAYS_OF_WEEK.map((day) => [day, getFullDayLabel(day)]));
  for (const cell of temporal.cells) totals.set(cell.day, totals.get(cell.day) + cell.count);
  const weekendTotal = totals.get('sat') + totals.get('sun');
  put('btn-hm-weekend', t(weekendTotal ? 'hm_temporal_weekend_count' : 'hm_temporal_weekend', { count: weekendTotal }));
  $('btn-hm-weekdays').setAttribute('aria-pressed', String(!state.temporalWeekend));
  $('btn-hm-weekend').setAttribute('aria-pressed', String(state.temporalWeekend));
  put('hm-temporal-total', t('hm_temporal_total', {
    count: shownDays.reduce((sum, day) => sum + totals.get(day), 0),
  }));

  if (!cells.get(state.selectedTemporalKey)?.count) state.selectedTemporalKey = null;
  const daySelect = $('hm-temporal-day');
  daySelect.replaceChildren(...shownDays.map((day) => {
    const option = node('option', dayNames.get(day));
    option.value = day;
    return option;
  }));

  const table = node('table', '', 'hm-temporal-table');
  table.append(node('caption', t('hm_temporal_caption'), 'sr-only'));
  const header = table.createTHead().insertRow();
  const corner = node('th', t('hm_temporal_slot_col'), 'hm-temp-slot-head');
  corner.scope = 'col';
  header.append(corner);

  for (const day of shownDays) {
    const th = node('th', '', 'hm-temp-day-head');
    th.scope = 'col';
    th.dataset.day = day;
    const name = node('abbr', getDayLabel(day));
    name.title = dayNames.get(day);
    name.setAttribute('aria-label', name.title);
    th.append(name);
    if (totals.get(day)) th.append(node('span', String(totals.get(day)), 'hm-temp-day-total'));
    header.append(th);
  }

  const body = table.createTBody();
  for (const slot of TIME_SLOTS) {
    const row = body.insertRow();
    const rowHead = node('th', '', 'hm-temp-slot-head');
    rowHead.scope = 'row';
    const { name, hours } = getTemporalSlot(slot.id);
    rowHead.append(node('span', name));
    if (hours) rowHead.append(node('small', hours, 'hm-temp-hours'));
    row.append(rowHead);

    for (const day of shownDays) {
      const key = `${day}:${slot.id}`;
      const cell = cells.get(key);
      const td = row.insertCell();
      td.dataset.day = day;
      if (!cell.count) {
        const dash = node('span', '–', 'hm-temp-empty');
        dash.setAttribute('aria-hidden', 'true');
        td.append(dash, node('span', '0', 'sr-only'));
        continue;
      }

      const button = node('button', String(cell.count), `hm-temp-cell is-${cell.level}`);
      button.type = 'button';
      button.dataset.temporalKey = key;
      const description = t('hm_temporal_cell_aria', {
        day: dayNames.get(day), slot: getTemporalSlotLabel(slot.id), count: cell.count,
      });
      button.setAttribute('aria-label', `${description} · ${getLevelLabel(cell.level)}`);
      const signal = node('span', LEVEL_SYMBOLS[cell.level], 'hm-temp-signal');
      signal.setAttribute('aria-hidden', 'true');
      button.append(signal);
      button.addEventListener('click', () => {
        state.selectedTemporalKey = state.selectedTemporalKey === key ? null : key;
        state.temporalDay = day;
        syncTemporalDay();
        renderTemporalSelection();
        renderDetailPanel(state.lastModel);
      });
      td.append(button);
    }
  }

  container.replaceChildren(table);
  syncTemporalDay();
  renderTemporalSelection();
  if (focusKey) container.querySelector(`[data-temporal-key="${focusKey}"]`)?.focus({ preventScroll: true });
}

function renderCriticalBanner(model) {
  const openCrit = model.kpis.openCriticalCount ?? model.kpis.criticalCount ?? 0;
  const hasBanner = openCrit > 0 && model.kpis.criticalZones.length > 0;
  show('hm-critical-banner', hasBanner);
  if (!hasBanner) return;

  const zoneNames = model.kpis.criticalZones.map((id) => getZoneName(id)).join(', ');
  put(
    'hm-critical-banner-text',
    tSafe('hm_critical_banner_text', '{count} alerta(s) crítica(s) sin resolver en: {zones}.', {
      count: openCrit,
      zones: zoneNames,
    })
  );
}

function getZoneAlarmsList(selectedZoneId, temporalKey) {
  const filters = state.lastModel.meta;
  const q = ($('teacher-search-input')?.value || '').trim().toLowerCase();

  const reports = filterHeatmapReports(state.lastReports, { ...filters, nowMs: Date.parse(filters.generatedAt) });
  const matching = reports.filter((item) => {
    if (selectedZoneId && normalizePlaceId(item.place) !== selectedZoneId) return false;
    if (temporalKey && getTemporalCellKey(item) !== temporalKey) return false;
    if (q) {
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
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  const statusRank = { pendiente: 0, seguimiento: 1, resuelto: 2 };
  return matching.sort((a, b) => {
    const aSt = normalizeStatus(a.status);
    const bSt = normalizeStatus(b.status);
    const aOpenCrit = isCriticalReport(a) && aSt !== 'resuelto' ? 0 : 1;
    const bOpenCrit = isCriticalReport(b) && bSt !== 'resuelto' ? 0 : 1;
    if (aOpenCrit !== bOpenCrit) return aOpenCrit - bOpenCrit;
    if (statusRank[aSt] !== statusRank[bSt]) return statusRank[aSt] - statusRank[bSt];
    return Date.parse(b.date || b.createdAt || 0) - Date.parse(a.date || a.createdAt || 0);
  });
}

function renderZoneAlarms(selectedZoneId, temporalKey) {
  const list = $('hm-zone-alarms-list');
  if (!list) return 0;
  list.replaceChildren();

  const alarms = getZoneAlarmsList(selectedZoneId, temporalKey);
  const locale = getLocale();

  if (!alarms.length) {
    list.append(
      node(
        'li',
        temporalKey ? t('hm_temporal_empty')
          : selectedZoneId ? t('hm_zone_alarms_empty') : t('hm_all_alarms_clear'),
        'hm-alarm-empty'
      )
    );
    return 0;
  }

  for (const item of alarms) {
    const st = normalizeStatus(item.status);
    const isCrit = isCriticalReport(item);
    const placeId = normalizePlaceId(item.place);
    const li = node(
      'li',
      '',
      `hm-alarm-card is-status-${st}${isCrit && st !== 'resuelto' ? ' is-critical' : ''}`
    );

    const head = node('div', '', 'hm-alarm-head');
    head.append(node('strong', item.id || 'SAFE', 'hm-alarm-code'));
    if (isCrit) head.append(node('span', t('hm_level_critical'), 'hm-level-pill is-critical'));
    head.append(
      node(
        'span',
        st === 'pendiente'
          ? tSafe('tp_filter_pending', 'Pendientes')
          : st === 'seguimiento'
            ? tSafe('tp_filter_tracking', 'En seguimiento')
            : tSafe('tp_filter_resolved', 'Resueltos'),
        `hm-alarm-status is-${st}`
      )
    );
    li.append(head);

    if (!selectedZoneId) {
      const zoneChip = node('button', translatePlace(placeId), 'hm-alarm-zone-chip');
      zoneChip.type = 'button';
      zoneChip.addEventListener('click', () => selectZone(placeId));
      li.append(zoneChip);
    }

    const meta = node(
      'small',
      `${translateRecipient(item.recipient)} · ${stamp(item.date || item.createdAt, locale)}`,
      'hm-alarm-meta'
    );
    const bodyText = item.textKey ? t(item.textKey) : item.text;
    const body = node('p', bodyText, 'hm-alarm-text');
    li.append(meta);
    const contact = translateReportContact(item.contactPreference);
    if (contact) li.append(node('strong', contact, 'info-banner'));
    li.append(body);

    if (item.structuredHelp) {
      li.append(
        node(
          'p',
          tSafe('tp_structured_help_guide', 'Acoger sin interrogar con "¿por qué?".'),
          'hm-alarm-tea-tip'
        )
      );
    }

    const notes = Array.isArray(item.internalNotes) ? item.internalNotes : [];
    if (notes.length) {
      const latestNote = notes[notes.length - 1];
      li.append(
        node(
          'small',
          `${tSafe('hm_internal_note_prefix', 'Nota docente:')} ${latestNote.text}`,
          'hm-alarm-internal-note'
        )
      );
    }

    const actions = node('div', '', 'hm-alarm-actions');
    if (st === 'pendiente') {
      const trackBtn = node('button', tSafe('hm_btn_start_tracking', 'Seguimiento'), 'btn btn-soft hm-alarm-btn');
      trackBtn.type = 'button';
      trackBtn.addEventListener('click', async () => {
        await callbacks.onStatusChange?.(item.id, 'seguimiento');
      });
      actions.append(trackBtn);
    }
    if (st !== 'resuelto') {
      const resolveBtn = node('button', tSafe('hm_btn_mark_resolved', 'Resolver'), 'btn btn-primary hm-alarm-btn');
      resolveBtn.type = 'button';
      resolveBtn.addEventListener('click', async () => {
        await callbacks.onStatusChange?.(item.id, 'resuelto');
      });
      actions.append(resolveBtn);
    } else {
      const reopenBtn = node('button', tSafe('hm_btn_reopen', 'Reabrir'), 'btn btn-ghost hm-alarm-btn');
      reopenBtn.type = 'button';
      reopenBtn.addEventListener('click', async () => {
        await callbacks.onStatusChange?.(item.id, 'pendiente');
      });
      actions.append(reopenBtn);
    }
    li.append(actions);

    const noteDetails = node('details', '', 'hm-alarm-note-drawer');
    noteDetails.append(node('summary', tSafe('hm_btn_add_note', '+ Nota interna')));
    const noteForm = node('form', '', 'hm-alarm-note-form');
    const noteInput = node('input', '', 'form-control hm-alarm-note-input');
    noteInput.type = 'text';
    noteInput.maxLength = 180;
    noteInput.placeholder = tSafe('hm_internal_note_ph', 'Añadir nota privada del equipo docente...');
    noteInput.setAttribute('aria-label', tSafe('hm_btn_add_note', '+ Nota interna'));
    const saveBtn = node('button', tSafe('hm_btn_save_note', 'Guardar'), 'btn btn-soft hm-alarm-btn');
    saveBtn.type = 'submit';
    noteForm.append(noteInput, saveBtn);
    noteForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = noteInput.value.trim();
      if (!text) return;
      await callbacks.onAddInternalNote?.(item.id, text);
    });
    noteDetails.append(noteForm);
    li.append(noteDetails);

    list.append(li);
  }
  return alarms.length;
}

function renderDetailPanel(model) {
  const temporalView = state.view === 'temporal';
  const temporalKey = temporalView ? state.selectedTemporalKey : null;
  const zone = state.selectedZoneId && !temporalKey
    ? model.zones.find((z) => z.id === state.selectedZoneId) || null
    : null;

  show('hm-detail-empty', !zone && !temporalView);
  show('hm-detail-content', Boolean(zone));
  show('btn-hm-detail-close', Boolean(zone || temporalKey));
  $('btn-hm-detail-close').setAttribute('aria-label', t(temporalKey ? 'hm_temporal_clear' : 'hm_detail_close'));
  const visibleCount = renderZoneAlarms(zone?.id, temporalKey);

  if (temporalKey) {
    const [day, slot] = temporalKey.split(':');
    put('hm-detail-title', `${getFullDayLabel(day)} · ${getTemporalSlotLabel(slot)}`);
    $('hm-detail-badges').replaceChildren();
    return;
  }

  if (!zone) {
    put('hm-detail-title', tSafe('hm_detail_title_all_open', 'Alertas abiertas del centro'));
    const badges = $('hm-detail-badges');
    if (badges) {
      badges.replaceChildren();
      badges.append(
        node(
          'span',
          t('hm_kpi_hottest_sub', { count: visibleCount }),
          `hm-level-pill is-${visibleCount > 0 ? 'medium' : 'none'}`
        )
      );
    }
    return;
  }

  put('hm-detail-title', getZoneName(zone));

  const badges = $('hm-detail-badges');
  if (badges) {
    badges.replaceChildren();
    badges.append(
      node(
        'span',
        `${LEVEL_SYMBOLS[zone.level] || '○'} ${getLevelLabel(zone.level)}`,
        `hm-level-pill is-${zone.level}`
      )
    );
    if (zone.hasCritical) {
      badges.append(
        node(
          'span',
          tSafe('hm_detail_badge_critical', '! Prioridad crítica ({count})', {
            count: zone.openCritical ?? zone.critical,
          }),
          'hm-level-pill is-critical'
        )
      );
    }
    if (zone.structuredHelpCount > 0) {
      badges.append(
        node(
          'span',
          tSafe('hm_detail_badge_structured', 'Malestar sin causa: {count}', {
            count: zone.structuredHelpCount,
          }),
          'hm-level-pill is-medium'
        )
      );
    }
  }

  show('hm-detail-zero-notice', !zone.hasData);

  const metricsEl = $('hm-detail-metrics');
  if (metricsEl) {
    metricsEl.replaceChildren();
    const pairs = [
      [
        tSafe('hm_detail_open_total', 'Abiertos / Total'),
        `${zone.open} / ${zone.total} (${tSafe('tp_status_pending', 'Pendiente')}: ${zone.pending}, ${tSafe('tp_status_tracking', 'En seguimiento')}: ${zone.tracking}, ${tSafe('tp_status_resolved', 'Resuelto')}: ${zone.resolved})`,
      ],
      [tSafe('hm_detail_stat_critical', 'Críticos'), String(zone.critical)],
      [
        tSafe('hm_detail_bullying', 'Acoso / Alerta alta'),
        String(zone.bullyingReportedCount + zone.bullyingHighAlertCount + zone.structuredHelpCount),
      ],
      [
        tSafe('hm_detail_stat_response', '1.ª atención'),
        formatResponseTime(zone.avgResponseMinutes, zone.hasResponseData),
      ],
      [
        tSafe('hm_detail_peak_slot', 'Franja pico'),
        zone.peakSlot ? getSlotLabel(zone.peakSlot) : tSafe('hm_kpi_response_no_data', 'Sin datos suficientes'),
      ],
      [tSafe('hm_detail_actions_count', 'Actuaciones registradas'), String(zone.actionsCount)],
    ];

    for (const [label, val] of pairs) {
      const stat = node('div', '', 'hm-detail-stat');
      stat.append(node('dt', label), node('dd', val));
      metricsEl.append(stat);
    }
  }

  const actionsList = $('hm-detail-actions-list');
  if (actionsList) {
    actionsList.replaceChildren();
    const locale = getLocale();
    if (!zone.recentActions.length) {
      actionsList.append(
        node(
          'li',
          tSafe('hm_actions_empty', 'Aún no hay actuaciones registradas en esta zona.'),
          'hm-action-empty'
        )
      );
    } else {
      for (const act of zone.recentActions) {
        const li = node('li', '', 'hm-action-item');
        li.append(node('strong', getActionTypeLabel(act.actionType)));
        if (act.note) li.append(node('p', act.note, 'hm-action-note'));
        if (act.createdAt) li.append(node('small', stamp(act.createdAt, locale), 'hm-action-time'));
        actionsList.append(li);
      }
    }
  }
}

function renderTextSummary(model) {
  const summaryParts = model.zones
    .filter((z) => z.total > 0)
    .sort((a, b) => b.total - a.total)
    .map((z) => t('tp_hotspot_entry', { place: getZoneName(z), count: z.total }));

  put('teacher-hotspot-bars', summaryParts.join('  |  ') || t('tp_hotspot_empty'));
}

function selectZone(zoneId) {
  state.selectedZoneId = normalizePlaceId(zoneId);
  state.selectedTemporalKey = null;
  put('hm-action-feedback', '');
  if (state.lastModel) {
    renderIsoMap(state.lastModel);
    renderBarsView(state.lastModel);
    renderTemporalSelection();
    renderDetailPanel(state.lastModel);
  }
}

function recomputeAndRender() {
  syncControlStates();
  const zoneActions = readZoneActions();
  const model = computeHeatmapModel(
    state.lastReports,
    {
      period: state.period,
      layer: state.layer,
      status: state.status,
      severity: state.severity,
      recipient: state.recipient,
      metric: state.metric,
      scaleMode: state.scaleMode,
    },
    zoneActions
  );
  state.lastModel = model;

  renderCriticalBanner(model);
  renderKpis(model);
  renderIsoMap(model);
  renderBarsView(model);
  renderTemporalView(model);
  renderDetailPanel(model);
  renderTextSummary(model);
}

function initPanAndZoom() {
  const viewport = $('hm-iso-viewport');
  if (!viewport) return;

  let dragging = false;
  let activePointerId = null;
  let startX = 0;
  let startY = 0;
  let originTx = 0;
  let originTy = 0;

  viewport.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    dragging = true;
    dragMoved = false;
    activePointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    originTx = state.tx;
    originTy = state.ty;
  });

  viewport.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== activePointerId) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!dragMoved && Math.hypot(dx, dy) > 8) {
      dragMoved = true;
      viewport.setPointerCapture?.(e.pointerId);
      viewport.classList.add('is-dragging');
    }
    if (!dragMoved) return;

    const svg = $('hm-iso-svg');
    const rect = svg?.getBoundingClientRect();
    const scaleX = rect && rect.width > 0 ? 720 / rect.width : 1;
    const scaleY = rect && rect.height > 0 ? 420 / rect.height : 1;
    state.tx = Math.max(-280, Math.min(280, originTx + dx * scaleX));
    state.ty = Math.max(-180, Math.min(180, originTy + dy * scaleY));
    applyIsoTransform();
  });

  const endDrag = (e) => {
    if (!dragging || (activePointerId !== null && e.pointerId !== activePointerId)) return;
    dragging = false;
    activePointerId = null;
    viewport.classList.remove('is-dragging');
    if (dragMoved) {
      setTimeout(() => {
        dragMoved = false;
      }, 0);
    }
  };

  viewport.addEventListener('pointerup', endDrag);
  viewport.addEventListener('pointercancel', endDrag);

  viewport.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.15 : -0.15;
      setZoom(state.zoom + delta);
    },
    { passive: false }
  );

  on('btn-hm-zoom-in', () => setZoom(state.zoom + ZOOM_STEP));
  on('btn-hm-zoom-out', () => setZoom(state.zoom - ZOOM_STEP));
  on('btn-hm-fit', resetIsoViewport);
}

export function focusZoneOnMap(zoneId) {
  state.view = 'iso';
  state.selectedZoneId = normalizePlaceId(zoneId);
  recomputeAndRender();
  $('teacher-heatmap-section')?.scrollIntoView({
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    block: 'start',
  });
}

export function initTeacherHeatmap({ onFilterZone, onRefresh, onStatusChange, onAddInternalNote } = {}) {
  callbacks.onFilterZone = typeof onFilterZone === 'function' ? onFilterZone : null;
  callbacks.onRefresh = typeof onRefresh === 'function' ? onRefresh : null;
  callbacks.onStatusChange = typeof onStatusChange === 'function' ? onStatusChange : null;
  callbacks.onAddInternalNote = typeof onAddInternalNote === 'function' ? onAddInternalNote : null;

  if (initialized) return;
  initialized = true;

  on('btn-hm-focus-critical', () => {
    const critZone = state.lastModel?.kpis?.criticalZones?.[0];
    if (critZone) {
      focusZoneOnMap(critZone);
    }
  });

  all('[data-hm-quick-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.hmQuickPeriod;
      if (!next || next === state.period) return;
      state.period = next;
      recomputeAndRender();
    });
  });

  all('[data-hm-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.hmView;
      if (!next || next === state.view) return;
      state.view = next;
      recomputeAndRender();
    });
  });

  $('hm-temporal-day').addEventListener('change', (event) => {
    state.temporalDay = event.target.value;
    if (state.selectedTemporalKey?.split(':')[0] !== state.temporalDay) state.selectedTemporalKey = null;
    syncTemporalDay();
    renderTemporalSelection();
    renderDetailPanel(state.lastModel);
  });

  [['btn-hm-weekdays', false], ['btn-hm-weekend', true]].forEach(([id, weekend]) => {
    on(id, () => {
      if (state.temporalWeekend === weekend) return;
      state.temporalWeekend = weekend;
      state.temporalDay = null;
      state.selectedTemporalKey = null;
      renderTemporalView(state.lastModel);
      renderDetailPanel(state.lastModel);
    });
  });

  on('btn-hm-view-time-reports', () => {
    $('hm-detail-title').focus({ preventScroll: true });
    $('hm-detail-panel').scrollIntoView({
      block: 'start',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  });

  all('[data-hm-layer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.hmLayer;
      if (!next || next === state.layer) return;
      state.layer = next;
      recomputeAndRender();
    });
  });

  all('[data-hm-metric]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.hmMetric;
      if (!next || next === state.metric) return;
      state.metric = next;
      recomputeAndRender();
    });
  });

  $('hm-filter-period')?.addEventListener('change', (e) => {
    state.period = e.target.value || 'all';
    recomputeAndRender();
  });

  $('hm-filter-severity')?.addEventListener('change', (e) => {
    state.severity = e.target.value || 'todas';
    recomputeAndRender();
  });

  $('hm-filter-recipient')?.addEventListener('change', (e) => {
    state.recipient = e.target.value || 'todos';
    recomputeAndRender();
  });

  $('hm-filter-scale')?.addEventListener('change', (e) => {
    state.scaleMode = e.target.value === 'relative' ? 'relative' : 'fixed';
    recomputeAndRender();
  });

  on('btn-hm-refresh', async () => {
    if (callbacks.onRefresh) {
      await callbacks.onRefresh();
    } else {
      recomputeAndRender();
    }
  });

  on('btn-hm-detail-close', () => {
    if (state.view === 'temporal' && state.selectedTemporalKey) {
      const key = state.selectedTemporalKey;
      state.selectedTemporalKey = null;
      renderTemporalSelection();
      renderDetailPanel(state.lastModel);
      document.querySelector(`[data-temporal-key="${key}"]`)?.focus();
      return;
    }
    state.selectedZoneId = null;
    put('hm-action-feedback', '');
    if (state.lastModel) {
      renderIsoMap(state.lastModel);
      renderBarsView(state.lastModel);
      renderDetailPanel(state.lastModel);
    }
  });

  on('btn-hm-filter-inbox', () => {
    if (!state.selectedZoneId) return;
    callbacks.onFilterZone?.(state.selectedZoneId);
    const inboxList = $('teacher-inbox-list');
    inboxList?.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start',
    });
  });

  submit('form-hm-action', () => {
    if (!state.selectedZoneId) return;
    const actionType = value('hm-action-type') || 'guard';
    const note = value('hm-action-note');
    addZoneAction({ zoneId: state.selectedZoneId, actionType, note });

    const noteEl = $('hm-action-note');
    if (noteEl) noteEl.value = '';

    const feedback = tSafe('hm_action_applied', 'Actuación preventiva registrada en esta zona.');
    put('hm-action-feedback', feedback);
    message(feedback);

    state.highlightedZoneId = state.selectedZoneId;
    clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => {
      state.highlightedZoneId = null;
      if (state.lastModel) renderIsoMap(state.lastModel);
    }, 3000);

    recomputeAndRender();
  });

  initPanAndZoom();
}

export function renderTeacherHeatmap(reports = [], currentStatusFilter = 'todos') {
  state.lastReports = Array.isArray(reports) ? reports : [];
  state.status = currentStatusFilter || 'todos';
  recomputeAndRender();
}
