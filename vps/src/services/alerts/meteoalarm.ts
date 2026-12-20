import type { WeatherWarning } from '../../../../contracts/types';
import { WEEKDAYS_SHORT, weekdayIndex } from '../../../../lib/labels';
import { hhmm, nextDay, sameDay, zoned } from '../../../../lib/time';
import type { Fetch } from '../../http';
import { getJson, SourceError } from '../../http';

const FEED = 'https://feeds.meteoalarm.org/api/v1/warnings/feeds-spain';
/** El feed de España pesa unos 2,5 MB: tarda más que una fuente normal. */
const FEED_TIMEOUT_MS = 8000;

/** Aviso del feed ya reducido a lo que se pinta (nivel 2 amarillo, 3 naranja, 4 rojo). */
export interface RawWarning {
  level: 2 | 3 | 4;
  type: number;
  onset: Date;
  expires: Date;
}

/** `awareness_type` de MeteoAlarm → fenómeno. */
const PHENOMENA: Record<number, string> = {
  1: 'Viento',
  2: 'Nieve y hielo',
  3: 'Tormentas',
  4: 'Niebla',
  5: 'Temperaturas máximas',
  6: 'Temperaturas mínimas',
  7: 'Fenómenos costeros',
  8: 'Incendios forestales',
  9: 'Aludes',
  10: 'Lluvias',
  11: 'Inundaciones',
  12: 'Lluvias e inundaciones',
};
const LEVELS = { 2: ['yellow', 'amarillo'], 3: ['orange', 'naranja'], 4: ['red', 'rojo'] } as const;

interface Info {
  language?: string;
  onset?: string;
  expires?: string;
  area?: Array<{ areaDesc?: string; geocode?: Array<{ value?: string; valueName?: string }> }>;
  parameter?: Array<{ value?: string; valueName?: string }>;
}

const norm = (s: string): string => s.trim().toLowerCase();

/** Avisos de la zona (nombre del área o código EMMA_ID, sin distinguir mayúsculas), sin los verdes. Caducados incluidos: se filtran al componer. */
export class MeteoAlarm {
  constructor(
    private readonly fetchFn: Fetch,
    private readonly area: string,
  ) {}

  async warnings(): Promise<RawWarning[]> {
    const data = (await getJson(this.fetchFn, FEED, FEED_TIMEOUT_MS)) as { warnings?: Array<{ alert?: { info?: Info[] } }> } | null;
    if (!Array.isArray(data?.warnings)) throw new SourceError('Respuesta de MeteoAlarm inesperada');
    return toWarnings(data.warnings, this.area);
  }
}

export function toWarnings(feed: Array<{ alert?: { info?: Info[] } }>, area: string): RawWarning[] {
  const wanted = norm(area);
  const found = new Map<string, RawWarning>();
  for (const { alert } of feed) {
    const info = alert?.info?.find((i) => i.language?.startsWith('es')) ?? alert?.info?.[0];
    if (!info?.onset || !info.expires) continue;
    const inArea = info.area?.some((a) => norm(a.areaDesc ?? '') === wanted || a.geocode?.some((g) => g.valueName === 'EMMA_ID' && norm(g.value ?? '') === wanted));
    const param = (name: string) => Number(info.parameter?.find((p) => p.valueName === name)?.value?.split(';')[0]);
    const level = param('awareness_level');
    const type = param('awareness_type');
    if (!inArea || (level !== 2 && level !== 3 && level !== 4) || !(type in PHENOMENA)) continue;
    const warning = { level, type, onset: new Date(info.onset), expires: new Date(info.expires) } as RawWarning;
    if (Number.isNaN(warning.onset.getTime()) || Number.isNaN(warning.expires.getTime())) continue;
    found.set(`${level}${type}${info.onset}${info.expires}`, warning); // una zona puede repetirse en varios mensajes
  }
  return [...found.values()];
}

/** Avisos vigentes ahora o que empiezan en menos de 24 h, del más grave al más leve. */
export function currentWarnings(raw: RawWarning[], now: Date, timeZone: string): WeatherWarning[] {
  const today = zoned(now, timeZone);
  const dayLabel = (date: Date): string => {
    const d = zoned(date, timeZone);
    if (sameDay(d, today)) return 'Hoy';
    if (sameDay(d, nextDay(today))) return 'Mañana';
    return `${WEEKDAYS_SHORT[weekdayIndex(d.year, d.month, d.day)]} ${d.day}`;
  };
  return raw
    .filter((w) => w.expires > now && w.onset.getTime() < now.getTime() + 24 * 3_600_000)
    .sort((a, b) => b.level - a.level || a.onset.getTime() - b.onset.getTime())
    .map((w) => {
      const [level, name] = LEVELS[w.level];
      const from = hhmm(w.onset, timeZone);
      const to = hhmm(w.expires, timeZone);
      const sameDayEnd = sameDay(zoned(w.onset, timeZone), zoned(w.expires, timeZone));
      const timeLabel =
        w.onset <= now
          ? `Hasta ${sameDay(zoned(w.expires, timeZone), today) ? '' : `${dayLabel(w.expires).toLowerCase()} `}las ${to}`
          : sameDayEnd
            ? `${dayLabel(w.onset)}, de ${from} a ${to}`
            : `${dayLabel(w.onset)} ${from} – ${dayLabel(w.expires)} ${to}`;
      return { level, title: `Aviso ${name} · ${PHENOMENA[w.type]}`, timeLabel };
    });
}
