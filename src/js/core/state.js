/**
 * Estado global de la sesión, historial de pantallas y colecciones de datos.
 */

import { put } from './dom.js';
import { read, save } from './storage.js';

export const pages = [];
export const words = [];

export const state = {
  role: 'alumno',
  mode: 'adaptado',
  branch: 'victima',
  feeling: '',
  cause: '',
  place: '',
};

export const uiState = {
  page: 'home',
  modal: '',
  opener: null,
  lastReport: '',
  lastSafeCode: '',
  filter: 'todos',
};

export const guidedReport = {
  sensations: [],
  routine: '',
  scenes: {},
};

const defaultInbox = [
  {
    id: 'SAFE-104',
    textKey: 'tp_seed_1_text',
    text: 'Modo Adaptado · Triste / Con miedo · Social (exclusión o burlas)',
    place: 'patio',
    contextKey: 'tp_seed_1_ctx',
    context: 'Alumno/a (Víctima)',
    recipient: 'tutor',
    status: 'pendiente',
    date: new Date(Date.now() - 1800000).toISOString(),
  },
  {
    id: 'SAFE-103',
    textKey: 'tp_seed_2_text',
    text: 'Aviso Anónimo por Voz: "En el cambio de clase varios compañeros han acorralado a un chico en el pasillo."',
    place: 'hallways',
    contextKey: 'tp_seed_2_ctx',
    context: 'Testigo Anónimo',
    recipient: 'guidance',
    status: 'pendiente',
    date: new Date(Date.now() - 5400000).toISOString(),
  },
  {
    id: 'SAFE-101',
    textKey: 'tp_seed_3_text',
    text: 'Aviso Familia: No quiere ir al colegio por las mañanas y dice que en el recreo siempre está solo.',
    place: 'patio',
    contextKey: 'tp_seed_3_ctx',
    context: 'Familia de Mateo (1.º ESO A)',
    source: 'family',
    routine: 'recreo',
    recipient: 'guidance',
    status: 'seguimiento',
    date: new Date(Date.now() - 86400000).toISOString(),
  },
];

const defaultDiary = [
  {
    textKey: 'diary_seed_1',
    text: 'En el recreo no me dejaron jugar y se rieron cuando pregunté por qué.',
    date: new Date(Date.now() - 86400000).toISOString().slice(0, 16),
    place: 'patio',
    level: '2',
  },
];

export const diary = (read('diario') || defaultDiary).filter((item) => {
  const age = Date.now() - new Date(item.date).getTime();
  return !Number.isFinite(age) || age < 30 * 24 * 60 * 60 * 1000;
});
export const inbox = (read('panel') || defaultInbox).filter((item) => {
  const age = Date.now() - new Date(item.date).getTime();
  return !Number.isFinite(age) || age < 30 * 24 * 60 * 60 * 1000;
});

save('diario', diary);
save('panel', inbox);

const SAFE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SAFE_CODE_LENGTH = 6;

export function generateSafeCode() {
  const chars = [];
  const bytes =
    typeof globalThis.crypto?.getRandomValues === 'function'
      ? globalThis.crypto.getRandomValues(new Uint8Array(SAFE_CODE_LENGTH))
      : null;
  for (let i = 0; i < SAFE_CODE_LENGTH; i++) {
    const idx = bytes
      ? bytes[i] % SAFE_CODE_ALPHABET.length
      : Math.floor(Math.random() * SAFE_CODE_ALPHABET.length);
    chars.push(SAFE_CODE_ALPHABET[idx]);
  }
  return `SAFE-${chars.join('')}`;
}

function getStaffToken(staffToken) {
  if (typeof staffToken === 'string' && staffToken.trim()) {
    return staffToken.trim();
  }
  try {
    return sessionStorage.getItem('contigo.staffToken') || '';
  } catch {
    return '';
  }
}

const pendingSyncQueue = Array.isArray(read('pendingSync')) ? read('pendingSync') : [];
const activeDeliveries = new Map();
const deliveryListeners = new Set();

export function getReportDelivery(code) {
  if (activeDeliveries.has(code)) return 'sending';
  if (pendingSyncQueue.some((item) => item.id === code)) return 'pending';
  if (inbox.some((item) => item.id === code && item.delivered === true)) return 'received';
  return null;
}

export function onReportDeliveryChange(listener) {
  deliveryListeners.add(listener);
  return () => deliveryListeners.delete(listener);
}

function notifyDeliveryChange(code) {
  const status = getReportDelivery(code);
  deliveryListeners.forEach((listener) => listener(code, status));
}

function enqueuePendingSync(item) {
  if (!item?.id) return;
  if (!pendingSyncQueue.some((entry) => entry.id === item.id)) {
    pendingSyncQueue.push(item);
    save('pendingSync', pendingSyncQueue);
  }
}

function removeFromPendingSync(id) {
  const idx = pendingSyncQueue.findIndex((entry) => entry.id === id);
  if (idx !== -1) {
    pendingSyncQueue.splice(idx, 1);
    save('pendingSync', pendingSyncQueue);
  }
}

export function getPendingSyncCount() {
  return pendingSyncQueue.length;
}

async function postReportToServer(item) {
  const anonymous = item.anonymous === true;
  const payload = anonymous ? {
    anonymous: true,
    id: item.id,
    text: item.text,
    place: item.place,
    recipient: item.recipient,
    priority: item.priority,
    ...(item.contactPreference && { contactPreference: item.contactPreference }),
  } : item;
  try {
    const response = await fetch('/api/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: globalThis.AbortSignal?.timeout?.(12000),
      ...(anonymous && { credentials: 'omit', referrerPolicy: 'no-referrer' }),
    });
    if (!response.ok) return false;
    const receipt = await response.json();
    return receipt?.ok === true && receipt.id === item.id;
  } catch {
    return false;
  }
}

function sendQueuedReport(item) {
  const active = activeDeliveries.get(item.id);
  if (active) return active;

  const delivery = Promise.resolve().then(async () => {
    const delivered = await postReportToServer(item);
    if (delivered) {
      const local = inbox.find((entry) => entry.id === item.id);
      if (local) {
        local.delivered = true;
        save('panel', inbox);
      }
      removeFromPendingSync(item.id);
    }
    activeDeliveries.delete(item.id);
    notifyDeliveryChange(item.id);
    return delivered;
  });
  activeDeliveries.set(item.id, delivery);
  notifyDeliveryChange(item.id);
  return delivery;
}

export async function syncPendingReports() {
  const snapshot = pendingSyncQueue.slice();
  for (const item of snapshot) {
    if (pendingSyncQueue.some((entry) => entry.id === item.id)) {
      await sendQueuedReport(item);
    }
  }
  return pendingSyncQueue.length;
}

export function retryReportDelivery(code) {
  const queued = pendingSyncQueue.find((item) => item.id === code);
  return queued ? sendQueuedReport(queued) : Promise.resolve(getReportDelivery(code) === 'received');
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('online', syncPendingReports);
  window.addEventListener('pageshow', () => {
    if (globalThis.navigator?.onLine !== false) syncPendingReports();
  });
}

export async function fetchServerReports(staffToken) {
  const token = getStaffToken(staffToken);
  const headers = { Accept: 'application/json' };
  if (token) headers['X-Staff-Token'] = token;

  try {
    const response = await fetch('/api/reports', { method: 'GET', headers });
    if (response.status === 200) {
      const data = await response.json().catch(() => ({}));
      const serverReports = Array.isArray(data?.reports) ? data.reports : [];
      for (const serverItem of serverReports) {
        if (!serverItem?.id) continue;
        const idx = inbox.findIndex((localItem) => localItem.id === serverItem.id);
        if (idx >= 0) {
          inbox[idx] = { ...inbox[idx], ...serverItem };
        } else {
          inbox.unshift(serverItem);
        }
      }
      save('panel', inbox);
      updateTeacherBadge();
      return { ok: true, status: 200, reports: serverReports };
    }
    return { ok: false, status: response.status, reports: [] };
  } catch {
    return { ok: false, status: 0, reports: [] };
  }
}

export async function verifyStaffToken(staffToken) {
  const token = getStaffToken(staffToken);
  const headers = { Accept: 'application/json' };
  if (token) headers['X-Staff-Token'] = token;

  try {
    const response = await fetch('/api/reports', { method: 'GET', headers });
    if (response.status === 200) {
      const data = await response.json().catch(() => ({}));
      const reports = Array.isArray(data?.reports) ? data.reports : [];
      return { ok: true, mode: 'server', reports };
    }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, status: response.status };
    }
    return { ok: false, offline: true };
  } catch {
    return { ok: false, offline: true };
  }
}

export async function updateReportStatus(id, status, note = '', staffToken) {
  const normalizedId = String(id || '').trim().toUpperCase();
  const nowIso = new Date().toISOString();
  const target = inbox.find((item) => String(item.id || '').toUpperCase() === normalizedId);
  if (target) {
    target.status = status;
    target.updatedAt = nowIso;
    target.statusHistory = Array.isArray(target.statusHistory) ? target.statusHistory : [];
    target.statusHistory.push({ status, at: nowIso, note });
    save('panel', inbox);
  }

  const token = getStaffToken(staffToken);
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (token) headers['X-Staff-Token'] = token;

  try {
    const response = await fetch('/api/reports', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ id: normalizedId, status, note }),
    });
    return { ok: response.ok, status: response.status };
  } catch {
    return { ok: false, offline: true };
  }
}

export async function clearResolvedReports(staffToken) {
  for (let i = inbox.length - 1; i >= 0; i--) {
    if (inbox[i].status === 'resuelto') {
      inbox.splice(i, 1);
    }
  }
  save('panel', inbox);
  updateTeacherBadge();

  const token = getStaffToken(staffToken);
  const headers = { Accept: 'application/json' };
  if (token) headers['X-Staff-Token'] = token;

  try {
    const response = await fetch('/api/reports', {
      method: 'DELETE',
      headers,
    });
    return { ok: response.ok, status: response.status };
  } catch {
    return { ok: false, offline: true };
  }
}

export function updateTeacherBadge() {
  put('home-teacher-count', inbox.length);
}

function createNotice(
  text,
  place = 'patio',
  recipient = 'guidance',
  context = '',
  extra = {}
) {
  let code = generateSafeCode();
  while (inbox.some((item) => item.id === code)) {
    code = generateSafeCode();
  }
  const nowIso = new Date().toISOString();
  const item = {
    id: code,
    text,
    place,
    context,
    recipient,
    status: 'pendiente',
    priority: extra.priority || 'normal',
    createdAt: nowIso,
    statusHistory: [],
    date: nowIso,
    ...extra,
  };
  inbox.unshift(item);
  uiState.lastSafeCode = item.id;
  save('panel', inbox);
  updateTeacherBadge();
  return item;
}

export function startNotice(text, place, recipient, context, extra) {
  const item = createNotice(text, place, recipient, context, extra);
  enqueuePendingSync({ ...item });
  return { code: item.id, delivery: retryReportDelivery(item.id) };
}

export function addNotice(text, place, recipient, context, extra) {
  return startNotice(text, place, recipient, context, extra).code;
}

export function startAnonymousNotice(text, place, recipient, priority, contactPreference) {
  return startNotice(text, place, recipient, '', {
    anonymous: true,
    contextKey: 'chat_anon_context',
    priority,
    ...(contactPreference && { contactPreference }),
  });
}

export async function addAnonymousNotice(text, place, recipient, priority) {
  const { code, delivery } = startAnonymousNotice(text, place, recipient, priority);
  return { code, delivered: await delivery };
}
