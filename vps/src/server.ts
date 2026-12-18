import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { DashboardData } from '../../contracts/types';

const MAX_BODY = 4096;

function authorized(request: IncomingMessage, apiKey: string): boolean {
  const header = request.headers.authorization ?? '';
  const expected = Buffer.from(`Bearer ${apiKey}`);
  const received = Buffer.from(header);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new RangeError('Cuerpo demasiado grande');
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {};
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
}

/**
 * API del servicio de datos. Todas las rutas salvo /healthz exigen `Authorization: Bearer <clave>`.
 *   GET  /v1/home · /v1/calendar?offset=N[&day=D] · /v1/weather · /v1/house
 *   POST /v1/house/toggle {"id": "..."} · /v1/house/all-off
 *   GET  /v1/stove · POST /v1/stove/power {"on": boolean} · /v1/stove/target {"celsius": integer} · /v1/stove/fan {"fan": 1-3, "speed": integer}
 *        /v1/stove/timer {"minutes": integer, 0 lo quita}
 *        /v1/stove/mode {"auto"?: boolean, "standby"?: boolean, "standbyMinutes"?: integer}
 */
export function createApi(dashboard: DashboardData, apiKey: string) {
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const route = `${request.method} ${url.pathname}`;
    try {
      if (route === 'GET /healthz') return send(response, 200, { ok: true });
      if (!authorized(request, apiKey)) return send(response, 401, { error: 'unauthorized' });
      switch (route) {
        case 'GET /v1/home':
          return send(response, 200, await dashboard.getHome());
        case 'GET /v1/calendar': {
          const offset = Number(url.searchParams.get('offset') ?? 0);
          if (!Number.isInteger(offset) || Math.abs(offset) > 120) return send(response, 400, { error: 'offset' });
          const day = url.searchParams.has('day') ? Number(url.searchParams.get('day')) : undefined;
          if (day !== undefined && !(Number.isInteger(day) && day >= 1 && day <= 31)) return send(response, 400, { error: 'day' });
          return send(response, 200, await dashboard.getCalendar(offset, day));
        }
        case 'GET /v1/weather':
          return send(response, 200, await dashboard.getWeather());
        case 'GET /v1/house':
          return send(response, 200, await dashboard.getHouse());
        case 'POST /v1/house/toggle': {
          const { id } = await readJson(request);
          if (typeof id !== 'string' || id.length > 100) return send(response, 400, { error: 'id' });
          await dashboard.toggleDevice(id);
          return send(response, 200, { ok: true });
        }
        case 'POST /v1/house/all-off':
          await dashboard.turnAllOff();
          return send(response, 200, { ok: true });
        case 'GET /v1/stove':
          return send(response, 200, await dashboard.getStove());
        case 'POST /v1/stove/power': {
          const { on } = await readJson(request);
          if (typeof on !== 'boolean') return send(response, 400, { error: 'on' });
          await dashboard.setStovePower(on);
          return send(response, 200, { ok: true });
        }
        case 'POST /v1/stove/target': {
          const { celsius } = await readJson(request);
          if (typeof celsius !== 'number' || !Number.isInteger(celsius)) return send(response, 400, { error: 'celsius' });
          await dashboard.setStoveTarget(celsius);
          return send(response, 200, { ok: true });
        }
        case 'POST /v1/stove/fan': {
          const { fan, speed } = await readJson(request);
          if (typeof fan !== 'number' || !Number.isInteger(fan) || fan < 1 || fan > 3) return send(response, 400, { error: 'fan' });
          if (typeof speed !== 'number' || !Number.isInteger(speed)) return send(response, 400, { error: 'speed' });
          await dashboard.setStoveFan(fan, speed);
          return send(response, 200, { ok: true });
        }
        case 'POST /v1/stove/timer': {
          const { minutes } = await readJson(request);
          if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 0) return send(response, 400, { error: 'minutes' });
          await dashboard.setStoveOffTimer(minutes);
          return send(response, 200, { ok: true });
        }
        case 'POST /v1/stove/mode': {
          const { auto, standby, standbyMinutes } = await readJson(request);
          if (auto !== undefined && typeof auto !== 'boolean') return send(response, 400, { error: 'auto' });
          if (standby !== undefined && typeof standby !== 'boolean') return send(response, 400, { error: 'standby' });
          if (standbyMinutes !== undefined && (typeof standbyMinutes !== 'number' || !Number.isInteger(standbyMinutes))) {
            return send(response, 400, { error: 'standbyMinutes' });
          }
          if (auto === false && standby === true) return send(response, 400, { error: 'standby' });
          await dashboard.setStoveMode({ auto, standby, standbyMinutes });
          return send(response, 200, { ok: true });
        }
        default:
          return send(response, 404, { error: 'not_found' });
      }
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError) return send(response, 400, { error: 'body' });
      console.error('Error en', route, error instanceof Error ? error.name : 'Error');
      return send(response, 500, { error: 'internal' });
    }
  });
}
