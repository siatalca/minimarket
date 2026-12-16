// Cortes de red del navegador (M-063): no generan correo inmediato.
// Se registran en server/logs/cortes-red-AAAA-MM-DD.jsonl (una linea JSON por evento, dia de Chile)
// y se resumen en un solo correo diario con la cantidad por usuario y por hora del dia anterior.
// La regla de clasificacion es la del contrato docs/M-063-contrato.md (la misma que usa el frontend).

const fs = require('fs');
const path = require('path');

const NETWORK_ERROR_CATEGORY = 'Corte de red del cliente';
const LOG_FILE_PREFIX = 'cortes-red-';
const LOG_FILE_PATTERN = /^cortes-red-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const SUMMARY_MARKER_FILE = 'cortes-red-resumen-enviado.json';
const LOG_RETENTION_DAYS = 14;
// Tope por archivo diario: /api/error-report es publico y no debe poder llenar el disco.
const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024;
const SUMMARY_SEND_HOUR = 8;
const TIME_ZONE = 'America/Santiago';

const NETWORK_MESSAGE_PATTERNS = [
  'failed to fetch',
  'load failed',
  'networkerror',
  'network request failed',
  'aborterror',
  'the user aborted a request',
  'fetch is aborted',
];

function isNetworkMessage(text) {
  const normalized = String(text || '').toLowerCase();
  if (!normalized) return false;
  return NETWORK_MESSAGE_PATTERNS.some((pattern) => normalized.includes(pattern));
}

// true si el reporte es un corte de red del navegador (no debe mandar correo inmediato).
function isClientNetworkReport({ source, message, stack, kind, online } = {}) {
  const normalizedSource = String(source || '').trim().toLowerCase();
  // Un error del propio backend nunca es un corte de red del cliente.
  if (normalizedSource.startsWith('backend.')) return false;
  if (String(kind || '').trim().toLowerCase() === 'network') return true;
  if (online === false) return true;
  // Compatibilidad con el JS viejo en cache: no manda `kind`, se reconoce por el mensaje.
  if (normalizedSource.startsWith('frontend.')) {
    const firstStackLine = String(stack || '').split('\n')[0];
    return isNetworkMessage(message) || isNetworkMessage(firstStackLine);
  }
  return false;
}

function santiagoParts(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type)?.value || '';
  return {
    date: `${value('year')}-${value('month')}-${value('day')}`,
    hour: value('hour').padStart(2, '0'),
  };
}

function previousCalendarDate(isoDate) {
  const [y, m, d] = String(isoDate).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

function shortText(value, maxLen) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function pathOnly(rawUrl) {
  const cleaned = String(rawUrl || '').trim();
  if (!cleaned) return '';
  try {
    return new URL(cleaned, 'http://local').pathname || '';
  } catch (_) {
    return cleaned.split(/[?#]/)[0];
  }
}

// Linea de registro sin datos sensibles: sin stack, sin IP, sin parametros de la URL.
function buildNetworkLogEntry(payload = {}, now = new Date()) {
  const { date, hour } = santiagoParts(now);
  let online = null;
  if (payload.online === true) online = true;
  if (payload.online === false) online = false;
  return {
    ts: now.toISOString(),
    fecha: date,
    hora: hour,
    categoria: NETWORK_ERROR_CATEGORY,
    usuario: shortText(payload.user, 40),
    caja: shortText(payload.caja, 20),
    ruta: shortText(pathOnly(payload.url), 200),
    metodo: shortText(payload.method, 12).toUpperCase(),
    mensaje: shortText(payload.message, 200),
    user_agent: shortText(payload.user_agent, 160),
    online,
  };
}

function logFileName(isoDate) {
  return `${LOG_FILE_PREFIX}${isoDate}.jsonl`;
}

function parseLogLines(text) {
  const entries = [];
  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entry = JSON.parse(trimmed);
      if (entry && typeof entry === 'object') entries.push(entry);
    } catch (_) {
      // linea incompleta o danada: se ignora
    }
  }
  return entries;
}

function countBy(entries, keyFn) {
  const counts = new Map();
  for (const entry of entries) {
    const key = keyFn(entry);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

// Cantidad de cortes por usuario (de mayor a menor) y por hora de Chile (en orden de hora).
function summarizeNetworkEntries(entries = []) {
  const byUser = [...countBy(entries, (e) => shortText(e.usuario, 40) || '(sin usuario)')]
    .map(([user, count]) => ({ user, count }))
    .sort((a, b) => b.count - a.count || a.user.localeCompare(b.user));
  const byHour = [...countBy(entries, (e) => (/^\d{2}$/.test(String(e.hora)) ? String(e.hora) : '??'))]
    .map(([hour, count]) => ({ hour, count }))
    .sort((a, b) => a.hour.localeCompare(b.hour));
  return { total: entries.length, byUser, byHour };
}

function buildDailySummaryEmail(isoDate, summary) {
  const subject = `[RESUMEN][${NETWORK_ERROR_CATEGORY}] ${isoDate}: ${summary.total} corte(s)`;
  const lines = [
    'Resumen diario de cortes de red del cliente - Minimarket',
    '',
    `Dia (hora de Chile): ${isoDate}`,
    `Total de cortes: ${summary.total}`,
    '',
    'Son fallas de conexion del equipo o telefono (wifi o datos), no errores del servidor.',
    'No se envian al instante; el detalle queda en server/logs/' + logFileName(isoDate) + '.',
    '',
    'Por usuario:',
    ...summary.byUser.map((row) => `- ${row.user}: ${row.count}`),
    '',
    'Por hora:',
    ...summary.byHour.map((row) => `- ${row.hour}:00-${row.hour}:59: ${row.count}`),
  ];
  return { subject, text: lines.join('\n') };
}

function createClientNetworkErrorLog({
  logDir,
  send,
  now = () => new Date(),
  fsApi = fs.promises,
  retentionDays = LOG_RETENTION_DAYS,
  sendHour = SUMMARY_SEND_HOUR,
  onError = () => {},
  maxFileBytes = MAX_LOG_FILE_BYTES,
} = {}) {
  if (!logDir) throw new Error('logDir es obligatorio');
  let writeQueue = Promise.resolve();
  let summaryInProgress = false;

  async function ensureDir() {
    await fsApi.mkdir(logDir, { recursive: true });
  }

  // Agrega un evento al archivo del dia; las escrituras van en cola para no mezclar lineas.
  function record(payload) {
    const entry = buildNetworkLogEntry(payload, now());
    const file = path.join(logDir, logFileName(entry.fecha));
    writeQueue = writeQueue
      .catch(() => {})
      .then(async () => {
        await ensureDir();
        try {
          const stat = await fsApi.stat(file);
          if (stat.size >= maxFileBytes) return;
        } catch (error) {
          if (!error || error.code !== 'ENOENT') throw error;
        }
        await fsApi.appendFile(file, `${JSON.stringify(entry)}\n`, 'utf8');
      })
      .catch((error) => onError(error));
    return writeQueue.then(() => entry);
  }

  async function readEntries(isoDate) {
    try {
      const text = await fsApi.readFile(path.join(logDir, logFileName(isoDate)), 'utf8');
      return parseLogLines(text);
    } catch (error) {
      if (error && error.code === 'ENOENT') return [];
      throw error;
    }
  }

  async function readMarker() {
    try {
      const data = JSON.parse(await fsApi.readFile(path.join(logDir, SUMMARY_MARKER_FILE), 'utf8'));
      return typeof data?.ultimo_dia_resumido === 'string' ? data.ultimo_dia_resumido : '';
    } catch (_) {
      return '';
    }
  }

  async function writeMarker(isoDate) {
    await ensureDir();
    const content = JSON.stringify({ ultimo_dia_resumido: isoDate, actualizado: now().toISOString() });
    await fsApi.writeFile(path.join(logDir, SUMMARY_MARKER_FILE), `${content}\n`, 'utf8');
  }

  // Borra solo los archivos cortes-red-AAAA-MM-DD.jsonl con mas de `retentionDays` dias.
  async function rotate() {
    let names;
    try {
      names = await fsApi.readdir(logDir);
    } catch (error) {
      if (error && error.code === 'ENOENT') return [];
      throw error;
    }
    const today = santiagoParts(now()).date;
    let cutoff = today;
    for (let i = 0; i < retentionDays; i += 1) cutoff = previousCalendarDate(cutoff);
    const removed = [];
    for (const name of names) {
      const match = LOG_FILE_PATTERN.exec(name);
      if (!match || match[1] >= cutoff) continue;
      await fsApi.unlink(path.join(logDir, name));
      removed.push(name);
    }
    return removed;
  }

  // Envia el resumen del dia anterior una sola vez, despues de la hora `sendHour` de Chile.
  // Devuelve 'sent', 'empty', 'already', 'early', 'busy' o 'not-sent'.
  async function checkDailySummary() {
    if (summaryInProgress) return 'busy';
    summaryInProgress = true;
    try {
      const { date: today, hour } = santiagoParts(now());
      if (Number(hour) < sendHour) return 'early';
      const yesterday = previousCalendarDate(today);
      const lastDone = await readMarker();
      if (lastDone && lastDone >= yesterday) return 'already';
      await writeQueue.catch(() => {});
      const entries = await readEntries(yesterday);
      if (!entries.length) {
        await writeMarker(yesterday);
        return 'empty';
      }
      const { subject, text } = buildDailySummaryEmail(yesterday, summarizeNetworkEntries(entries));
      const sent = await send(subject, text);
      if (!sent) return 'not-sent';
      await writeMarker(yesterday);
      return 'sent';
    } finally {
      summaryInProgress = false;
    }
  }

  async function tick() {
    try {
      await rotate();
    } catch (error) {
      onError(error);
    }
    try {
      return await checkDailySummary();
    } catch (error) {
      onError(error);
      return 'error';
    }
  }

  function startScheduler(intervalMs = 20 * 60 * 1000) {
    const first = setTimeout(tick, 30000);
    first.unref?.();
    const timer = setInterval(tick, intervalMs);
    timer.unref?.();
    return timer;
  }

  return { record, readEntries, rotate, checkDailySummary, tick, startScheduler };
}

module.exports = {
  NETWORK_ERROR_CATEGORY,
  SUMMARY_MARKER_FILE,
  isNetworkMessage,
  isClientNetworkReport,
  buildNetworkLogEntry,
  summarizeNetworkEntries,
  buildDailySummaryEmail,
  previousCalendarDate,
  santiagoParts,
  logFileName,
  createClientNetworkErrorLog,
};
