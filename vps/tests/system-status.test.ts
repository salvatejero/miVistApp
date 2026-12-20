import { describe, expect, it } from 'vitest';
import { contractErrors } from '../../skill/lambda/tests/helpers';
import { VpsDashboard } from '../src/dashboard';
import { loadConfig } from '../src/config';
import { MockHouse } from '../src/services/home/mock-house';
import type { SystemReader } from '../src/services/system/status';
import { DEFAULT_LIMITS, memAvailable, parseSites, SystemStatus } from '../src/services/system/status';
import { fakeFetch, testConfig } from './helpers';

const reader = (overrides: Partial<SystemReader> = {}): SystemReader => ({
  cpuTemperature: async () => 58_000 / 1000,
  loadAverage: () => 0.4,
  cpus: () => 4,
  totalMemory: () => 1000,
  freeMemory: async () => 600,
  uptime: () => 12 * 86400 + 5,
  disk: async () => ({ total: 100, free: 59 }),
  ...overrides,
});

const sites = [
  { name: 'uno', url: 'https://uno.ejemplo.test' },
  { name: 'dos', url: 'https://dos.ejemplo.test' },
];

/** fetch que responde con el estado dado a cada URL (0 = no responde). */
const statusFetch = (byHost: Record<string, number>) =>
  (async (input: string | URL | Request) => {
    const status = byHost[new URL(String(input)).hostname] ?? 200;
    if (status === 0) throw new Error('timeout');
    return new Response(null, { status });
  }) as typeof fetch;

const make = (r: SystemReader, f = statusFetch({}), s = sites) => new SystemStatus(s, DEFAULT_LIMITS, '/', f, r);

describe('estado del servidor', () => {
  it('todo en orden: etiquetas es-ES y estado ok', async () => {
    expect(await make(reader()).status()).toEqual({
      state: 'ok',
      headline: 'Servidor correcto',
      problems: [],
      metricsLabel: '58 °C · Carga 10 % · Memoria 40 % · Disco 41 % · Encendido 12 d',
      sitesLabel: 'Webs: 2 activas',
    });
  });

  it('sin sensor de temperatura el campo falta y no hay error; sin webs no se comprueban', async () => {
    const fetchFn = fakeFetch(() => ({ body: {} }));
    const status = await new SystemStatus([], DEFAULT_LIMITS, '/', fetchFn, reader({ cpuTemperature: async () => undefined })).status();
    expect(status.metricsLabel).not.toContain('°C');
    expect(status.sitesLabel).toBeUndefined();
    expect(fetchFn.urls).toEqual([]);
  });

  it('avisa de web caída (5xx o sin respuesta), temperatura, disco y memoria', async () => {
    const status = await make(
      reader({ cpuTemperature: async () => 81, disk: async () => ({ total: 100, free: 5 }), freeMemory: async () => 50 }),
      statusFetch({ 'uno.ejemplo.test': 503, 'dos.ejemplo.test': 0 }),
    ).status();
    expect(status.state).toBe('warning');
    expect(status.problems).toEqual(['web uno caída', 'web dos caída', '81 °C', 'disco al 95 %', 'memoria al 95 %']);
    expect(status.headline).toBe('Servidor: web uno caída · web dos caída · 81 °C · disco al 95 % · memoria al 95 %');
    expect(status.sitesLabel).toBe('Webs: 0 de 2 activas');
  });

  it('un 4xx no cuenta como caída y el umbral de temperatura es ajustable', async () => {
    const hot = new SystemStatus(sites, { ...DEFAULT_LIMITS, temperature: 60 }, '/', statusFetch({ 'uno.ejemplo.test': 404 }), reader({ cpuTemperature: async () => 65 }));
    expect((await hot.status()).problems).toEqual(['65 °C']);
  });

  it('lee webs y umbrales del entorno', () => {
    expect(parseSites('uno=https://uno.ejemplo.test, dos = http://dos.ejemplo.test,roto,x=ftp://a')).toEqual([
      { name: 'uno', url: 'https://uno.ejemplo.test' },
      { name: 'dos', url: 'http://dos.ejemplo.test' },
    ]);
    const config = loadConfig({ VISTAPP_API_KEY: 'k'.repeat(32), STATUS_SITES: 'uno=https://uno.ejemplo.test', STATUS_MAX_TEMP: '70' });
    expect(config.status.sites).toHaveLength(1);
    expect(config.status.limits).toEqual({ temperature: 70, disk: 90, memory: 90 });
    expect(config.status.diskPath).toBe('/');
  });

  it('Inicio y Casa llevan la sección y cumplen el contrato; sin fuente no hay sección', async () => {
    const withSystem = new VpsDashboard(testConfig(), { house: new MockHouse(), system: make(reader({ cpuTemperature: async () => 90 })) });
    const home = await withSystem.getHome();
    expect(home.server).toMatchObject({ status: 'ok', state: 'warning', headline: 'Servidor: 90 °C' });
    expect(contractErrors('home', home)).toEqual([]);
    const house = await withSystem.getHouse();
    expect(house.status === 'ok' && house.server?.status).toBe('ok');
    expect(contractErrors('house', house)).toEqual([]);

    const without = new VpsDashboard(testConfig(), { house: new MockHouse() });
    expect('server' in (await without.getHome())).toBe(false);
  });

  it('usa MemAvailable de /proc/meminfo y no MemFree', () => {
    const meminfo = 'MemTotal:        948000 kB\nMemFree:          40000 kB\nMemAvailable:    600000 kB\nCached:          500000 kB\n';
    expect(memAvailable(meminfo)).toBe(600000 * 1024);
    expect(memAvailable('MemTotal: 1 kB\n')).toBeUndefined();
  });
});
