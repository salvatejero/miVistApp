import { readFile, statfs } from 'node:fs/promises';
import * as os from 'node:os';
import type { Fetch } from '../../http';

export interface StatusSite {
  name: string;
  url: string;
}

export interface StatusLimits {
  /** °C a partir de los que avisa. */
  temperature: number;
  /** % de disco usado a partir del que avisa. */
  disk: number;
  /** % de memoria usada a partir del que avisa. */
  memory: number;
}

export const DEFAULT_LIMITS: StatusLimits = { temperature: 75, disk: 90, memory: 90 };

/** Tiempo máximo de cada web: la consulta entera entra en el plazo del bloque de la skill. */
const SITE_TIMEOUT_MS = 2500;

export interface ServerStatus {
  state: 'ok' | 'warning';
  headline: string;
  problems: string[];
  metricsLabel: string;
  sitesLabel?: string;
}

/** Lecturas del sistema; los tests inyectan las suyas. */
export interface SystemReader {
  /** Milígrados de la CPU; undefined si el equipo no la expone (Mac, tests). */
  cpuTemperature(): Promise<number | undefined>;
  loadAverage(): number;
  cpus(): number;
  totalMemory(): number;
  freeMemory(): number;
  uptime(): number;
  disk(path: string): Promise<{ total: number; free: number }>;
}

export const nodeReader: SystemReader = {
  cpuTemperature: async () => {
    try {
      const milli = Number(await readFile('/sys/class/thermal/thermal_zone0/temp', 'utf8'));
      return Number.isFinite(milli) ? milli / 1000 : undefined;
    } catch {
      return undefined;
    }
  },
  loadAverage: () => os.loadavg()[0]!,
  cpus: () => os.cpus().length || 1,
  totalMemory: os.totalmem,
  freeMemory: os.freemem,
  uptime: os.uptime,
  disk: async (path) => {
    const s = await statfs(path);
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  },
};

/** «NOMBRE=https://url,otro=https://url». Las entradas mal formadas se ignoran. */
export function parseSites(raw: string | undefined): StatusSite[] {
  return (raw ?? '')
    .split(',')
    .map((entry) => {
      const i = entry.indexOf('=');
      return { name: entry.slice(0, i).trim(), url: entry.slice(i + 1).trim() };
    })
    .filter((site) => site.name && /^https?:\/\//.test(site.url));
}

const uptimeLabel = (seconds: number): string => {
  const days = Math.floor(seconds / 86400);
  if (days >= 1) return `Encendido ${days} d`;
  const hours = Math.floor(seconds / 3600);
  return hours >= 1 ? `Encendido ${hours} h` : `Encendido ${Math.floor(seconds / 60)} min`;
};

/** Una web está caída si no responde a tiempo o da 5xx; cualquier otra respuesta cuenta como viva. */
async function siteUp(fetchFn: Fetch, url: string): Promise<boolean> {
  try {
    const response = await fetchFn(url, { method: 'HEAD', signal: AbortSignal.timeout(SITE_TIMEOUT_MS) });
    return response.status < 500;
  } catch {
    return false;
  }
}

export class SystemStatus {
  constructor(
    private readonly sites: StatusSite[],
    private readonly limits: StatusLimits,
    private readonly diskPath: string,
    private readonly fetchFn: Fetch,
    private readonly reader: SystemReader = nodeReader,
  ) {}

  async status(): Promise<ServerStatus> {
    const r = this.reader;
    const [temperature, disk, up] = await Promise.all([
      r.cpuTemperature(),
      r.disk(this.diskPath).catch(() => undefined),
      Promise.all(this.sites.map((site) => siteUp(this.fetchFn, site.url))),
    ]);
    const memory = Math.round((1 - r.freeMemory() / r.totalMemory()) * 100);
    const diskUsed = disk && Math.round((1 - disk.free / disk.total) * 100);
    const metrics = [
      ...(temperature === undefined ? [] : [`${Math.round(temperature)} °C`]),
      `Carga ${Math.round((r.loadAverage() / r.cpus()) * 100)} %`,
      `Memoria ${memory} %`,
      ...(diskUsed === undefined ? [] : [`Disco ${diskUsed} %`]),
      uptimeLabel(r.uptime()),
    ];
    const down = this.sites.filter((_, i) => !up[i]).map((site) => site.name);
    const problems = [
      ...down.map((name) => `web ${name} caída`),
      ...(temperature !== undefined && temperature >= this.limits.temperature ? [`${Math.round(temperature)} °C`] : []),
      ...(diskUsed !== undefined && diskUsed >= this.limits.disk ? [`disco al ${diskUsed} %`] : []),
      ...(memory >= this.limits.memory ? [`memoria al ${memory} %`] : []),
    ];
    return {
      state: problems.length ? 'warning' : 'ok',
      headline: problems.length ? `Servidor: ${problems.join(' · ')}` : 'Servidor correcto',
      problems,
      metricsLabel: metrics.join(' · '),
      ...(this.sites.length
        ? { sitesLabel: down.length ? `Webs: ${this.sites.length - down.length} de ${this.sites.length} activas` : `Webs: ${this.sites.length} activas` }
        : {}),
    };
  }
}
