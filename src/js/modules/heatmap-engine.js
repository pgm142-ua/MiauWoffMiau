/**
 * Motor puro de analítica y proyección para el Mapa de Calor de Incidencias (Contigo).
 * Sin dependencias del DOM: utilizable en navegador (ES modules) y en Node.js (API / tests).
 */

const ZONE_ACTIONS_KEY = 'contigo.zoneActions';
const MAX_ZONE_ACTIONS = 200;
const MAX_ACTION_NOTE_LENGTH = 300;
const MS_PER_MINUTE = 60 * 1000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

const PERIOD_WINDOWS_MS = Object.freeze({
  '24h': 24 * MS_PER_HOUR,
  '7d': 7 * MS_PER_DAY,
  '30d': 30 * MS_PER_DAY,
  all: null,
});

const BULLYING_KEYWORDS_RE =
  /(acoso|burl|exclu|empuj|aisl|acorral|miedo|insult|se rien|dejan sol[oa]|bullying|harass|teas|hit|scared|social|physical|digital)/i;

const CANONICAL_RECIPIENTS = new Set(['tutor', 'guidance', 'director', 'teacher']);

export const SCHOOL_ZONES = Object.freeze([
  Object.freeze({
    id: 'class',
    i18nKey: 'place_class',
    shortKey: 'hm_zone_short_class',
    iso: Object.freeze({ col: 0, row: 0, w: 3, d: 2, building: 'classrooms' }),
    grid: Object.freeze({ x: 22, y: 22 }),
  }),
  Object.freeze({
    id: 'hallways',
    i18nKey: 'place_hallways',
    shortKey: 'hm_zone_short_hallways',
    iso: Object.freeze({ col: 3.6, row: 0.4, w: 2.6, d: 1.6, building: 'hallways' }),
    grid: Object.freeze({ x: 54, y: 24 }),
  }),
  Object.freeze({
    id: 'canteen',
    i18nKey: 'place_canteen',
    shortKey: 'hm_zone_short_canteen',
    iso: Object.freeze({ col: 6.8, row: 0.2, w: 2.6, d: 2, building: 'canteen' }),
    grid: Object.freeze({ x: 82, y: 28 }),
  }),
  Object.freeze({
    id: 'patio',
    i18nKey: 'place_patio',
    shortKey: 'hm_zone_short_patio',
    iso: Object.freeze({ col: 0.4, row: 3.4, w: 3.8, d: 2.6, building: 'patio' }),
    grid: Object.freeze({ x: 28, y: 66 }),
  }),
  Object.freeze({
    id: 'entrance',
    i18nKey: 'place_entrance',
    shortKey: 'hm_zone_short_entrance',
    iso: Object.freeze({ col: 4.8, row: 3.8, w: 2.4, d: 2.2, building: 'entrance' }),
    grid: Object.freeze({ x: 58, y: 74 }),
  }),
  Object.freeze({
    id: 'digital',
    i18nKey: 'place_digital',
    shortKey: 'hm_zone_short_digital',
    iso: Object.freeze({ col: 7.6, row: 3.6, w: 2.2, d: 2.0, building: 'digital' }),
    grid: Object.freeze({ x: 85, y: 68 }),
  }),
]);

const VALID_ZONE_IDS = new Set(SCHOOL_ZONES.map((z) => z.id));

export const DAYS_OF_WEEK = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);

export const TIME_SLOTS = Object.freeze([
  Object.freeze({ id: 'entry', startHour: 8, endHour: 9.5 }),
  Object.freeze({ id: 'morning', startHour: 9.5, endHour: 11.5 }),
  Object.freeze({ id: 'recess', startHour: 11.5, endHour: 12.5 }),
  Object.freeze({ id: 'lunch', startHour: 12.5, endHour: 15 }),
  Object.freeze({ id: 'afternoon', startHour: 15, endHour: 24 }),
]);

let memoryZoneActions = [];

function stripDiacritics(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function parseTimestamp(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value.trim());
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function getTimeSlotId(date) {
  const hour = date.getHours() + date.getMinutes() / 60;
  if (hour < 8) return 'afternoon';
  for (const slot of TIME_SLOTS) {
    if (hour >= slot.startHour && hour < slot.endHour) {
      return slot.id;
    }
  }
  return 'afternoon';
}

export function getTemporalCellKey(report) {
  const timestamp = parseTimestamp(report.createdAt || report.date);
  if (timestamp === null) return null;
  const date = new Date(timestamp);
  return `${DAYS_OF_WEEK[(date.getDay() + 6) % 7]}:${getTimeSlotId(date)}`;
}

function getSafeStorage() {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}

export function projectIso(col, row, originX = 320, originY = 76, stepX = 34, stepY = 17) {
  const c = Number(col ?? 0);
  const r = Number(row ?? 0);
  const ox = Number(originX ?? 320);
  const oy = Number(originY ?? 76);
  const sx = Number(stepX ?? 34);
  const sy = Number(stepY ?? 17);
  return {
    x: ox + (c - r) * sx,
    y: oy + (c + r) * sy,
  };
}

export function normalizePlaceId(rawPlace) {
  const normalized = stripDiacritics(rawPlace);
  if (!normalized) return 'patio';
  if (VALID_ZONE_IDS.has(normalized)) return normalized;

  if (
    normalized.includes('digital') ||
    normalized.includes('movil') ||
    normalized.includes('redes') ||
    normalized.includes('internet') ||
    normalized.includes('online') ||
    normalized.includes('whatsapp') ||
    normalized.includes('phone') ||
    normalized.includes('xarxes') ||
    normalized.includes('reseaux') ||
    normalized.includes('handy')
  ) {
    return 'digital';
  }

  if (
    normalized.includes('comedor') ||
    normalized.includes('canteen') ||
    normalized.includes('cantina') ||
    normalized.includes('cafeteria') ||
    normalized.includes('lunchroom') ||
    normalized.includes('mensa') ||
    normalized.includes('menjador') ||
    normalized.includes('refeitorio')
  ) {
    return 'canteen';
  }

  if (
    normalized.includes('pasillo') ||
    normalized.includes('bano') ||
    normalized.includes('aseo') ||
    normalized.includes('hallway') ||
    normalized.includes('corridor') ||
    normalized.includes('bathroom') ||
    normalized.includes('restroom') ||
    normalized.includes('toilet') ||
    normalized.includes('couloir') ||
    normalized.includes('flur') ||
    normalized.includes('corredor')
  ) {
    return 'hallways';
  }

  if (
    normalized.includes('entrada') ||
    normalized.includes('salida') ||
    normalized.includes('entrance') ||
    normalized.includes('exit') ||
    normalized.includes('puerta') ||
    normalized.includes('acceso') ||
    normalized.includes('gate') ||
    normalized.includes('entree') ||
    normalized.includes('eingang') ||
    normalized.includes('portao')
  ) {
    return 'entrance';
  }

  if (
    normalized.includes('clase') ||
    normalized.includes('aula') ||
    normalized.includes('class') ||
    normalized.includes('unterricht')
  ) {
    return 'class';
  }

  if (
    normalized.includes('patio') ||
    normalized.includes('recreo') ||
    normalized.includes('pati') ||
    normalized.includes('playground') ||
    normalized.includes('recess') ||
    normalized.includes('cour') ||
    normalized.includes('schulhof') ||
    normalized.includes('recreio')
  ) {
    return 'patio';
  }

  return 'patio';
}

export function normalizeStatus(rawStatus) {
  const normalized = stripDiacritics(rawStatus);
  if (normalized === 'nuevo' || normalized === 'pendiente') return 'pendiente';
  if (normalized === 'en_revision' || normalized === 'en revision' || normalized === 'seguimiento') {
    return 'seguimiento';
  }
  if (normalized === 'resuelto') return 'resuelto';
  return 'pendiente';
}

function extractRecipientRoles(rawRecipient) {
  const normalized = stripDiacritics(rawRecipient);
  if (!normalized) return ['guidance'];
  if (CANONICAL_RECIPIENTS.has(normalized)) return [normalized];

  if (normalized === 'guidance_tutor') return ['guidance', 'tutor'];
  if (normalized === 'tutor_guidance') return ['tutor', 'guidance'];
  if (normalized === 'teacher_tutor') return ['teacher', 'tutor'];

  const roles = [];
  const addRole = (role) => {
    if (!roles.includes(role)) roles.push(role);
  };

  const parts = normalized.split(/[_/&,+\-|]+|\by\b|\band\b|\be\b|\bet\b|\bund\b/g);
  for (const part of parts) {
    const token = part.trim();
    if (!token) continue;
    if (token.includes('guidance') || token.includes('orienta') || token.includes('bienestar')) {
      addRole('guidance');
    }
    if (token.includes('tutor')) {
      addRole('tutor');
    }
    if (
      token.includes('director') ||
      token.includes('direccion') ||
      token.includes('direccio') ||
      token.includes('convivencia')
    ) {
      addRole('director');
    }
    if (token.includes('teacher') || token.includes('docent') || token.includes('profesor')) {
      addRole('teacher');
    }
  }

  return roles.length ? roles : ['guidance'];
}

export function normalizeRecipient(rawRecipient) {
  return extractRecipientRoles(rawRecipient)[0];
}

function matchesRecipientFilter(rawRecipient, filterRecipient) {
  if (!filterRecipient || filterRecipient === 'todos') return true;
  const targetRoles = extractRecipientRoles(filterRecipient);
  const reportRoles = extractRecipientRoles(rawRecipient);
  return targetRoles.some((role) => reportRoles.includes(role));
}

export function isCriticalReport(report) {
  return Boolean(report?.priority === 'critica' || report?.alertLevel === 'high');
}

export function getBullyingCategory(report) {
  if (report?.structuredHelp === true) return 'unexplained';
  if (isCriticalReport(report)) return 'high_alert';
  if (report?.source === 'daily-story') return 'reported';

  const textBlob = stripDiacritics(`${report?.text || ''} ${report?.textKey || ''}`);
  if (textBlob && BULLYING_KEYWORDS_RE.test(textBlob)) {
    return 'reported';
  }
  return 'general';
}

export function classifyLayerMatch(report, layer = 'incidencias') {
  if (layer === 'bullying') {
    return getBullyingCategory(report) !== 'general';
  }
  if (layer === 'profesorado') {
    return true;
  }
  return true;
}

export function computeResponseMinutes(report, nowMs = Date.now()) {
  const createdMs = parseTimestamp(report?.createdAt || report?.date);
  if (createdMs === null) {
    return { minutes: null, state: 'no_data' };
  }

  const history = Array.isArray(report?.statusHistory) ? report.statusHistory : [];
  let earliestRespMs = null;

  for (const entry of history) {
    if (!entry || typeof entry !== 'object') continue;
    const st = normalizeStatus(entry.status);
    if (st !== 'seguimiento' && st !== 'resuelto') continue;
    const entryMs = parseTimestamp(entry.at || entry.date);
    if (entryMs === null || entryMs < createdMs) continue;
    if (earliestRespMs === null || entryMs < earliestRespMs) {
      earliestRespMs = entryMs;
    }
  }

  if (earliestRespMs !== null) {
    return {
      minutes: Math.max(0, Math.round((earliestRespMs - createdMs) / MS_PER_MINUTE)),
      state: 'responded',
    };
  }

  if (normalizeStatus(report?.status) === 'pendiente') {
    const safeNow = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
    return {
      minutes: Math.max(0, Math.round((safeNow - createdMs) / MS_PER_MINUTE)),
      state: 'waiting',
    };
  }

  return { minutes: null, state: 'no_data' };
}

function resolveLevel({ total, hasCritical, metricValue, relativeRatio, metric, scaleMode }) {
  if (total === 0) return 'none';
  if (hasCritical) return 'critical';
  if (metricValue <= 0) return 'none';

  if (scaleMode === 'relative') {
    if (relativeRatio < 0.33) return 'low';
    if (relativeRatio < 0.66) return 'medium';
    return 'high';
  }

  if (metric === 'responseTime') {
    if (metricValue <= 30) return 'low';
    if (metricValue <= 120) return 'medium';
    return 'high';
  }

  if (metricValue <= 1) return 'low';
  if (metricValue <= 3) return 'medium';
  return 'high';
}

function resolveTemporalLevel(count, criticalCount, maxCellCount, scaleMode) {
  if (count === 0) return 'none';
  if (criticalCount > 0) return 'critical';
  if (scaleMode === 'relative' && maxCellCount > 0) {
    const ratio = count / maxCellCount;
    if (ratio < 0.33) return 'low';
    if (ratio < 0.66) return 'medium';
    return 'high';
  }
  if (count <= 1) return 'low';
  if (count <= 3) return 'medium';
  return 'high';
}

function matchesSeverityFilter(report, severity) {
  if (!severity || severity === 'todas') return true;
  const normalized = stripDiacritics(severity);
  if (normalized === 'critica' || normalized === 'critical' || normalized === 'high') {
    return isCriticalReport(report);
  }
  if (normalized === 'normal') {
    return !isCriticalReport(report);
  }
  return true;
}

export function filterHeatmapReports(reports, { period, status, severity, recipient, layer, nowMs }) {
  const windowMs = PERIOD_WINDOWS_MS[period] ?? null;
  return reports.filter((report) => {
    if (!report || typeof report !== 'object') return false;
    if (windowMs !== null) {
      const timestamp = parseTimestamp(report.createdAt || report.date);
      if (timestamp === null || nowMs - timestamp > windowMs) return false;
    }
    if (status !== 'todos' && normalizeStatus(report.status) !== normalizeStatus(status)) return false;
    return matchesSeverityFilter(report, severity) &&
      matchesRecipientFilter(report.recipient, recipient) &&
      classifyLayerMatch(report, layer);
  });
}

export function computeHeatmapModel(reports = [], options = {}, zoneActions = []) {
  const safeReports = Array.isArray(reports) ? reports.filter((r) => r && typeof r === 'object') : [];
  const safeActions = Array.isArray(zoneActions)
    ? zoneActions.filter((a) => a && typeof a === 'object')
    : [];

  const nowMs =
    typeof options?.nowMs === 'number' && Number.isFinite(options.nowMs)
      ? options.nowMs
      : Date.now();
  const period = Object.prototype.hasOwnProperty.call(PERIOD_WINDOWS_MS, options?.period)
    ? options.period
    : 'all';
  const layer =
    options?.layer === 'bullying' || options?.layer === 'profesorado'
      ? options.layer
      : 'incidencias';
  const status = options?.status || 'todos';
  const severity = options?.severity || 'todas';
  const recipient = options?.recipient || 'todos';
  const metric = ['open', 'total', 'critical', 'responseTime'].includes(options?.metric)
    ? options.metric
    : 'open';
  const scaleMode = options?.scaleMode === 'relative' ? 'relative' : 'fixed';

  const filtered = filterHeatmapReports(safeReports, { period, status, severity, recipient, layer, nowMs });

  const actionsByZone = new Map(SCHOOL_ZONES.map((z) => [z.id, []]));
  for (const action of safeActions) {
    const zId = normalizePlaceId(action.zoneId);
    actionsByZone.get(zId)?.push(action);
  }
  for (const list of actionsByZone.values()) {
    list.sort((a, b) => (parseTimestamp(b.createdAt) ?? 0) - (parseTimestamp(a.createdAt) ?? 0));
  }

  const reportsByZone = new Map(SCHOOL_ZONES.map((z) => [z.id, []]));
  for (const report of filtered) {
    const zId = normalizePlaceId(report.place);
    reportsByZone.get(zId)?.push(report);
  }

  const allResponseMinutes = [];

  const rawZones = SCHOOL_ZONES.map((zone) => {
    const zoneReports = reportsByZone.get(zone.id) || [];
    const zActions = actionsByZone.get(zone.id) || [];

    let pending = 0;
    let tracking = 0;
    let resolved = 0;
    let critical = 0;
    let openCritical = 0;
    let structuredHelpCount = 0;
    let bullyingReportedCount = 0;
    let bullyingHighAlertCount = 0;

    const recipients = { tutor: 0, guidance: 0, director: 0, teacher: 0 };
    const slotCounts = new Map(TIME_SLOTS.map((s) => [s.id, 0]));
    const zoneResponseMinutes = [];

    for (const report of zoneReports) {
      const st = normalizeStatus(report.status);
      if (st === 'pendiente') pending += 1;
      else if (st === 'seguimiento') tracking += 1;
      else if (st === 'resuelto') resolved += 1;

      if (isCriticalReport(report)) {
        critical += 1;
        if (st !== 'resuelto') openCritical += 1;
      }

      const bullyingCat = getBullyingCategory(report);
      if (bullyingCat === 'unexplained') structuredHelpCount += 1;
      else if (bullyingCat === 'high_alert') bullyingHighAlertCount += 1;
      else if (bullyingCat === 'reported') bullyingReportedCount += 1;

      for (const role of extractRecipientRoles(report.recipient)) {
        if (Object.prototype.hasOwnProperty.call(recipients, role)) {
          recipients[role] += 1;
        }
      }

      const resp = computeResponseMinutes(report, nowMs);
      if (resp.minutes !== null) {
        zoneResponseMinutes.push(resp.minutes);
        allResponseMinutes.push(resp.minutes);
      }

      const ts = parseTimestamp(report.createdAt || report.date);
      if (ts !== null) {
        const slotId = getTimeSlotId(new Date(ts));
        slotCounts.set(slotId, (slotCounts.get(slotId) || 0) + 1);
      }
    }

    const total = zoneReports.length;
    const open = pending + tracking;
    const useOpenCritical = status !== 'resuelto' && metric !== 'total';
    const hasCritical = useOpenCritical ? openCritical > 0 : critical > 0;
    const hasResponseData = zoneResponseMinutes.length > 0;
    const avgResponseMinutes = hasResponseData
      ? Math.round(
          zoneResponseMinutes.reduce((acc, v) => acc + v, 0) / zoneResponseMinutes.length
        )
      : null;

    let metricValue = open;
    if (metric === 'total') metricValue = total;
    else if (metric === 'critical') metricValue = useOpenCritical ? openCritical : critical;
    else if (metric === 'responseTime') metricValue = avgResponseMinutes ?? 0;

    let peakSlot = null;
    let peakSlotCount = 0;
    for (const slot of TIME_SLOTS) {
      const count = slotCounts.get(slot.id) || 0;
      if (count > peakSlotCount) {
        peakSlotCount = count;
        peakSlot = slot.id;
      }
    }

    return {
      id: zone.id,
      i18nKey: zone.i18nKey,
      shortKey: zone.shortKey,
      iso: zone.iso,
      grid: zone.grid,
      total,
      open,
      pending,
      tracking,
      resolved,
      critical,
      openCritical,
      hasCritical,
      structuredHelpCount,
      bullyingReportedCount,
      bullyingHighAlertCount,
      avgResponseMinutes,
      hasResponseData,
      recipients,
      metricValue,
      peakSlot,
      actionsCount: zActions.length,
      recentActions: zActions.slice(0, 5),
      hasData: total > 0,
    };
  });

  const maxMetricValue = rawZones.reduce((max, z) => (z.metricValue > max ? z.metricValue : max), 0);

  const zones = rawZones.map((z) => {
    const relativeRatio =
      maxMetricValue > 0 ? Number((z.metricValue / maxMetricValue).toFixed(4)) : 0;
    const intensity = Math.round(relativeRatio * 100);
    const level = resolveLevel({
      total: z.total,
      hasCritical: z.hasCritical,
      metricValue: z.metricValue,
      relativeRatio,
      metric,
      scaleMode,
    });
    const heightUnits =
      z.metricValue <= 0 || maxMetricValue <= 0
        ? 0.4
        : Number((0.6 + 1.6 * (z.metricValue / maxMetricValue)).toFixed(2));
    const heightPx = Math.round(heightUnits * 20);

    return {
      ...z,
      relativeRatio,
      intensity,
      level,
      heightUnits,
      heightPx,
    };
  });

  const bars = [...zones]
    .sort((a, b) => {
      if (b.metricValue !== a.metricValue) return b.metricValue - a.metricValue;
      if (b.critical !== a.critical) return b.critical - a.critical;
      if (b.total !== a.total) return b.total - a.total;
      return a.id.localeCompare(b.id);
    })
    .map((z) => ({
      ...z,
      percentWidth: z.metricValue <= 0 ? 0 : Math.max(4, Math.round(z.relativeRatio * 100)),
    }));

  // 7x5 temporal matrix
  const cellMap = new Map();
  const cells = [];
  for (const day of DAYS_OF_WEEK) {
    for (const slot of TIME_SLOTS) {
      const cell = {
        day,
        slot: slot.id,
        count: 0,
        criticalCount: 0,
        level: 'none',
        intensity: 0,
        zones: {},
        isRepeatedPattern: false,
      };
      cellMap.set(`${day}:${slot.id}`, cell);
      cells.push(cell);
    }
  }

  for (const report of filtered) {
    const cell = cellMap.get(getTemporalCellKey(report));
    if (!cell) continue;

    cell.count += 1;
    if (isCriticalReport(report)) cell.criticalCount += 1;
    const zId = normalizePlaceId(report.place);
    cell.zones[zId] = (cell.zones[zId] || 0) + 1;
  }

  const maxCellCount = cells.reduce((max, c) => (c.count > max ? c.count : max), 0);
  let peakCell = null;
  let repeatPatternsCount = 0;

  for (const cell of cells) {
    cell.intensity = maxCellCount > 0 ? Math.round((cell.count / maxCellCount) * 100) : 0;
    cell.level = resolveTemporalLevel(cell.count, cell.criticalCount, maxCellCount, scaleMode);
    cell.isRepeatedPattern = cell.count >= 2;
    if (cell.isRepeatedPattern) repeatPatternsCount += 1;

    if (
      cell.count > 0 &&
      (!peakCell ||
        cell.count > peakCell.count ||
        (cell.count === peakCell.count && cell.criticalCount > peakCell.criticalCount))
    ) {
      peakCell = cell;
    }
  }

  const hottestZone =
    [...zones]
      .filter((z) => z.total > 0)
      .sort((a, b) => {
        if (b.total !== a.total) return b.total - a.total;
        if (b.critical !== a.critical) return b.critical - a.critical;
        if (b.open !== a.open) return b.open - a.open;
        return a.id.localeCompare(b.id);
      })[0] || null;

  const criticalCount = filtered.filter((r) => isCriticalReport(r)).length;
  const openCriticalCount = zones.reduce((acc, z) => acc + z.openCritical, 0);
  const criticalZones = zones.filter((z) => z.hasCritical).map((z) => z.id);
  const hasResponseData = allResponseMinutes.length > 0;
  const avgResponseMinutes = hasResponseData
    ? Math.round(allResponseMinutes.reduce((acc, v) => acc + v, 0) / allResponseMinutes.length)
    : null;
  const openCount = zones.reduce((acc, z) => acc + z.open, 0);

  return {
    zones,
    bars,
    temporal: {
      cells,
      days: DAYS_OF_WEEK,
      slots: TIME_SLOTS,
      maxCellCount,
      peakCell,
      repeatPatternsCount,
    },
    kpis: {
      hottestZone,
      criticalCount,
      openCriticalCount,
      criticalZones,
      avgResponseMinutes,
      hasResponseData,
      openCount,
      totalFiltered: filtered.length,
      actionsCount: safeActions.length,
    },
    meta: {
      totalReports: safeReports.length,
      filteredReports: filtered.length,
      period,
      layer,
      status,
      severity,
      recipient,
      metric,
      scaleMode,
      maxMetricValue,
      generatedAt: new Date(nowMs).toISOString(),
    },
  };
}

export function readZoneActions() {
  const storage = getSafeStorage();
  if (!storage) {
    return memoryZoneActions.map((item) => ({ ...item }));
  }
  try {
    const raw = storage.getItem(ZONE_ACTIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({ ...item }));
  } catch {
    return memoryZoneActions.map((item) => ({ ...item }));
  }
}

function writeZoneActions(list) {
  const trimmed = list.slice(0, MAX_ZONE_ACTIONS);
  memoryZoneActions = trimmed.map((item) => ({ ...item }));
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(ZONE_ACTIONS_KEY, JSON.stringify(trimmed));
  } catch {
    // Fallback already stored in memoryZoneActions
  }
}

export function addZoneAction({ zoneId, actionType, note = '' } = {}) {
  const entry = {
    id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    zoneId: normalizePlaceId(zoneId),
    actionType: typeof actionType === 'string' && actionType.trim() ? actionType.trim().slice(0, 60) : 'supervision',
    note: typeof note === 'string' ? note.trim().slice(0, MAX_ACTION_NOTE_LENGTH) : '',
    createdAt: new Date().toISOString(),
  };

  const current = readZoneActions();
  current.unshift(entry);
  writeZoneActions(current);
  return { ...entry };
}

export function clearZoneActions() {
  memoryZoneActions = [];
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.removeItem(ZONE_ACTIONS_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

function sanitizeZoneForApi(zone) {
  if (!zone || typeof zone !== 'object') return null;
  const { recentActions, ...rest } = zone;
  return {
    ...rest,
    recentActions: Array.isArray(recentActions)
      ? recentActions.map((action) => ({
          id: action.id || '',
          zoneId: normalizePlaceId(action.zoneId),
          actionType: action.actionType || 'supervision',
          createdAt: action.createdAt || '',
        }))
      : [],
  };
}

export function toAnonymizedApiPayload(model) {
  const safeModel = model && typeof model === 'object' ? model : computeHeatmapModel([]);
  return {
    meta: { ...safeModel.meta },
    kpis: {
      ...safeModel.kpis,
      hottestZone: sanitizeZoneForApi(safeModel.kpis?.hottestZone),
      criticalZones: Array.isArray(safeModel.kpis?.criticalZones)
        ? [...safeModel.kpis.criticalZones]
        : [],
    },
    zones: Array.isArray(safeModel.zones) ? safeModel.zones.map(sanitizeZoneForApi) : [],
    bars: Array.isArray(safeModel.bars) ? safeModel.bars.map(sanitizeZoneForApi) : [],
    temporal: {
      ...safeModel.temporal,
      cells: Array.isArray(safeModel.temporal?.cells)
        ? safeModel.temporal.cells.map((cell) => ({
            ...cell,
            zones: { ...(cell.zones || {}) },
          }))
        : [],
      peakCell: safeModel.temporal?.peakCell
        ? {
            ...safeModel.temporal.peakCell,
            zones: { ...(safeModel.temporal.peakCell.zones || {}) },
          }
        : null,
    },
  };
}
