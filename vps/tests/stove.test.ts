import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { contractErrors } from '../../skill/lambda/tests/helpers';
import { ConfigError, loadConfig } from '../src/config';
import { VpsDashboard } from '../src/dashboard';
import { createApi } from '../src/server';
import { MockHouse } from '../src/services/home/mock-house';
import { Edilkamin } from '../src/services/stove/edilkamin';
import type { Fetch } from '../src/http';
import { testConfig } from './helpers';

const MAC = 'aabbccddeeff';
const INFO = {
  status: {
    commands: { power: true },
    temperatures: { enviroment: 19.5 },
    state: { actual_power: 3, alarm_type: 0 },
    fans: { fan_1_speed: 3, fan_2_speed: 6, fan_3_speed: 1 },
    flags: { is_pellet_in_reserve: false },
  },
  nvm: { installer_parameters: { fans_number: 2 }, user_parameters: { enviroment_1_temperature: 21, is_standby_active: false } },
};
const withInfo = (patch: (i: typeof INFO) => void) => {
  const copy = structuredClone(INFO);
  patch(copy);
  return copy;
};

interface Call {
  method?: string;
  url: string;
  auth: string;
  body?: string;
}

/** fetch que responde con la lista de respuestas dadas, una por llamada, y apunta las llamadas. */
function scripted(...responses: Array<{ status?: number; body?: unknown }>) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      method: init?.method,
      url: String(input),
      auth: (init?.headers as Record<string, string>).authorization!,
      body: init?.body as string | undefined,
    });
    const { status = 200, body = {} } = responses[Math.min(calls.length - 1, responses.length - 1)]!;
    return new Response(JSON.stringify(body), { status });
  }) as Fetch;
  return Object.assign(fn, { calls });
}

const auth = () => {
  const renewals: boolean[] = [];
  return { renewals, idToken: async (renew = false) => (renewals.push(renew), renew ? 'id-nuevo' : 'id-viejo') };
};

describe('Edilkamin', () => {
  it('interpreta la información de la estufa', async () => {
    const fetchFn = scripted({ body: withInfo((i) => (i.status.state.alarm_type = 3)) });
    const stove = new Edilkamin(fetchFn, auth(), MAC);
    expect(await stove.status()).toEqual({
      on: true,
      standby: false,
      auto: false,
      standbyEnabled: false,
      standbyMinutes: 0,
      roomTemperature: 19.5,
      targetTemperature: 21,
      powerLevel: 3,
      pelletLow: false,
      alarm: 3,
      fans: [3, 6],
      offTimer: 0,
    });
    expect(fetchFn.calls[0]).toMatchObject({ method: 'GET', url: `https://the-mind-api.edilkamin.com/device/${MAC}/info`, auth: 'Bearer id-viejo' });
  });

  it('usa valores por defecto en campos opcionales y falla sin lo imprescindible', async () => {
    const minimal = { status: { commands: { power: false }, temperatures: { enviroment: 18 } } };
    expect(await new Edilkamin(scripted({ body: minimal }), auth(), MAC).status()).toMatchObject({ on: false, powerLevel: 0, alarm: 0, pelletLow: false });
    const fans = async (n?: number) => (await new Edilkamin(scripted({ body: withInfo((i) => ((i.nvm.installer_parameters as { fans_number?: number }).fans_number = n)) }), auth(), MAC).status()).fans;
    expect(await fans(0)).toEqual([]);
    expect(await fans(undefined)).toEqual([]);
    expect(await fans(2)).toEqual([3, 6]);
    expect(await fans(9)).toHaveLength(3);
    expect(minimal && (await new Edilkamin(scripted({ body: minimal }), auth(), MAC).status()).fans).toEqual([]);
    await expect(new Edilkamin(scripted({ body: { status: {} } }), auth(), MAC).status()).rejects.toThrow();
  });

  it('envía los comandos con el id token', async () => {
    const fetchFn = scripted({ body: {} });
    const stove = new Edilkamin(fetchFn, auth(), MAC);
    await stove.setPower(false);
    await stove.setTarget(22);
    await stove.setFan(2, 4);
    await stove.setOffTimer(90);
    await stove.setAuto(true);
    await stove.setStandby(false);
    await stove.setStandbyMinutes(10);
    expect(fetchFn.calls[0]).toMatchObject({ method: 'PUT', url: 'https://the-mind-api.edilkamin.com/mqtt/command', auth: 'Bearer id-viejo' });
    expect(JSON.parse(fetchFn.calls[0]!.body!)).toEqual({ mac_address: MAC, name: 'power', value: 0 });
    expect(JSON.parse(fetchFn.calls[1]!.body!)).toEqual({ mac_address: MAC, name: 'enviroment_1_temperature', value: 22 });
    expect(JSON.parse(fetchFn.calls[2]!.body!)).toEqual({ mac_address: MAC, name: 'fan_2_speed', value: 4 });
    expect(JSON.parse(fetchFn.calls[3]!.body!)).toEqual({ mac_address: MAC, name: 'easytimer', value: 90 });
    expect(JSON.parse(fetchFn.calls[4]!.body!)).toEqual({ mac_address: MAC, name: 'auto_mode', value: true });
    expect(JSON.parse(fetchFn.calls[5]!.body!)).toEqual({ mac_address: MAC, name: 'standby_mode', value: false });
    expect(JSON.parse(fetchFn.calls[6]!.body!)).toEqual({ mac_address: MAC, name: 'standby_time', value: 600 });
  });

  it('lee la consigna de los ventiladores y omite la sala si la estufa no la detecta', async () => {
    const status = (patch: (i: typeof INFO) => void) => new Edilkamin(scripted({ body: withInfo(patch) }), auth(), MAC).status();
    const s = await status((i) => {
      Object.assign(i.nvm.user_parameters, { fan_1_ventilation: 5, fan_2_ventilation: 2 });
      Object.assign(i.status.flags, { is_temperature_not_detectable: true });
      Object.assign(i.status.temperatures, { enviroment: 0, board: 31.4 });
    });
    expect(s).toMatchObject({ fans: [5, 2] });
    expect(s.roomTemperature).toBeUndefined();
    expect(await status(() => {})).toMatchObject({ roomTemperature: 19.5 });
  });

  it('renueva la sesión y reintenta una vez tras un 401', async () => {
    const fetchFn = scripted({ status: 401 }, { body: INFO });
    const session = auth();
    await new Edilkamin(fetchFn, session, MAC).status();
    expect(session.renewals).toEqual([false, true]);
    expect(fetchFn.calls.map((c) => c.auth)).toEqual(['Bearer id-viejo', 'Bearer id-nuevo']);
    await expect(new Edilkamin(scripted({ status: 401 }), auth(), MAC).status()).rejects.toThrow('401');
  });
});

describe('Chimenea en el dashboard', () => {
  const dashboard = (stove: Edilkamin | undefined) => new VpsDashboard(testConfig(), { house: new MockHouse(), stove });

  it('compone la pantalla y cumple el contrato', async () => {
    const screen = await dashboard(new Edilkamin(scripted({ body: INFO }), auth(), MAC)).getStove();
    expect(screen).toMatchObject({ status: 'ok', stateLabel: 'Encendida · potencia 3', minTarget: 14, maxTarget: 26 });
    expect(contractErrors('stove', screen)).toEqual([]);
  });

  it('describe apagada, standby, alarma y reserva', async () => {
    const label = async (patch: (i: typeof INFO) => void) =>
      dashboard(new Edilkamin(scripted({ body: withInfo(patch) }), auth(), MAC)).getStove();
    expect(await label((i) => (i.status.commands.power = false))).toMatchObject({ stateLabel: 'Apagada' });
    const standby = (phase: number, stoveState: number, enabled = true) =>
      label((i) => {
        Object.assign(i.nvm.user_parameters, { is_standby_active: enabled, is_auto: true, standby_waiting_time: 600, operational_phase_saved: phase });
        Object.assign(i.status.state, { operational_phase: 2, stove_state: stoveState });
      });
    // Volcados reales: `status.state` se queda en 2/6; la fase buena es `operational_phase_saved`.
    expect(await standby(2, 6)).toMatchObject({ stateLabel: 'Encendida · potencia 3', auto: true, standbyEnabled: true, standbyMinutes: 10 });
    expect(await standby(4, 6)).toMatchObject({ stateLabel: 'En StandBy' });
    expect(await standby(0, 6)).toMatchObject({ stateLabel: 'En StandBy' });
    expect(await standby(2, 1)).toMatchObject({ stateLabel: 'En StandBy' });
    expect(await standby(0, 6, false)).toMatchObject({ stateLabel: 'Encendida · potencia 3' });
    expect(contractErrors('stove', await standby(0, 6))).toEqual([]);
    const alarm = await label((i) => {
      i.status.state.alarm_type = 3;
      i.status.flags.is_pellet_in_reserve = true;
    });
    expect(alarm).toMatchObject({ alarmLabel: 'Alarma A03', pelletLow: true });
    expect(contractErrors('stove', alarm)).toEqual([]);
  });

  it('empty sin fuente y error si falla', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const empty = await dashboard(undefined).getStove();
    expect(empty).toEqual({ status: 'empty', message: 'Chimenea sin configurar' });
    expect(contractErrors('stove', empty)).toEqual([]);
    const error = await dashboard(new Edilkamin(scripted({ status: 500 }), auth(), MAC)).getStove();
    expect(error).toEqual({ status: 'error', message: 'No se pudo conectar con la chimenea' });
    expect(contractErrors('stove', error)).toEqual([]);
  });

  it('limita y redondea el objetivo, e invalida el dato guardado', async () => {
    const fetchFn = scripted({ body: INFO });
    const data = dashboard(new Edilkamin(fetchFn, auth(), MAC));
    await data.getStove();
    await data.getStove(); // dentro del refresco: sin nueva lectura
    expect(fetchFn.calls).toHaveLength(1);
    await data.setStoveTarget(40);
    await data.setStoveTarget(3);
    await data.setStoveTarget(21.6);
    const sent = fetchFn.calls.slice(1).map((c) => JSON.parse(c.body!).value);
    expect(sent).toEqual([26, 14, 22]);
    await data.getStove();
    expect(fetchFn.calls).toHaveLength(5);
  });

  it('muestra ventiladores y limita su velocidad', async () => {
    const fetchFn = scripted({ body: INFO });
    const data = dashboard(new Edilkamin(fetchFn, auth(), MAC));
    const screen = await data.getStove();
    expect(screen).toMatchObject({ fans: [{ id: 1, label: 'Ventilador 1', speed: 3, speedLabel: '3 de 5', minSpeed: 1, maxSpeed: 5 }, { id: 2, speed: 6, speedLabel: 'Auto' }] });
    expect(contractErrors('stove', screen)).toEqual([]);
    await data.setStoveFan(1, 9);
    await data.setStoveFan(2, 0);
    await data.setStoveFan(2, 3.6);
    expect(fetchFn.calls.filter((c) => c.method === 'PUT').map((c) => JSON.parse(c.body!))).toEqual([
      { mac_address: MAC, name: 'fan_1_speed', value: 5 },
      { mac_address: MAC, name: 'fan_2_speed', value: 1 },
      { mac_address: MAC, name: 'fan_2_speed', value: 4 },
    ]);
    await expect(data.setStoveFan(3, 2)).rejects.toThrow('inexistente');
  });

  it('muestra el apagado programado solo si está activo y la estufa encendida, y lo limita', async () => {
    const timer = (active: boolean, time: number, on = true) =>
      withInfo((i) => {
        i.status.commands.power = on;
        Object.assign(i.status.flags, { is_easytimer_active: active });
        Object.assign(i.status, { easytimer: { time } });
      });
    const screen = async (info: unknown) => dashboard(new Edilkamin(scripted({ body: info }), auth(), MAC)).getStove();
    const active = await screen(timer(true, 90));
    expect(active).toMatchObject({ offTimerLabel: 'Se apaga en 1 h 30 min' });
    expect(contractErrors('stove', active)).toEqual([]);
    expect(await screen(timer(true, 30))).toMatchObject({ offTimerLabel: 'Se apaga en 30 min' });
    expect(await screen(timer(true, 120))).toMatchObject({ offTimerLabel: 'Se apaga en 2 h' });
    expect(await screen(timer(false, 90))).not.toHaveProperty('offTimerLabel');
    expect(await screen(timer(true, 90, false))).not.toHaveProperty('offTimerLabel');
    const fetchFn = scripted({ body: INFO });
    const data = dashboard(new Edilkamin(fetchFn, auth(), MAC));
    await data.setStoveOffTimer(1000);
    await data.setStoveOffTimer(-5);
    await data.setStoveOffTimer(30);
    expect(fetchFn.calls.map((c) => JSON.parse(c.body!).value)).toEqual([720, 0, 30]);
  });

  it('cambia AUTO y el StandBy, activa AUTO antes si hace falta y limita los minutos', async () => {
    const fetchFn = scripted({ body: INFO });
    const data = dashboard(new Edilkamin(fetchFn, auth(), MAC));
    await data.setStoveMode({ standby: true, standbyMinutes: 999 });
    await data.setStoveMode({ auto: false });
    await data.setStoveMode({ standbyMinutes: 1 });
    const commands = fetchFn.calls.filter((c) => c.method === 'PUT').map((c) => JSON.parse(c.body!) as { name: string; value: unknown });
    expect(commands.map(({ name, value }) => [name, value])).toEqual([
      ['standby_time', 3600],
      ['auto_mode', true],
      ['standby_mode', true],
      ['auto_mode', false],
      ['standby_mode', false],
      ['standby_time', 300],
    ]);
    await expect(data.setStoveMode({ auto: false, standby: true })).rejects.toThrow();
  });

  it('sin fuente, las órdenes fallan', async () => {
    await expect(dashboard(undefined).setStovePower(true)).rejects.toThrow();
    await expect(dashboard(undefined).setStoveTarget(20)).rejects.toThrow();
  });
});

describe('rutas de la chimenea', () => {
  const KEY = 'k'.repeat(40);
  it('sirve, ordena y valida', async () => {
    const data = { getStove: vi.fn(async () => ({ status: 'empty', message: 'x' })), setStovePower: vi.fn(async () => undefined), setStoveTarget: vi.fn(async () => undefined), setStoveFan: vi.fn(async () => undefined), setStoveOffTimer: vi.fn(async () => undefined), setStoveMode: vi.fn(async () => undefined) };
    const server = createApi(data as never, KEY);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = (path: string, method: string, body?: unknown) =>
      fetch(base + path, { method, headers: { authorization: `Bearer ${KEY}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    expect((await call('/v1/stove', 'GET')).status).toBe(200);
    expect((await call('/v1/stove/power', 'POST', { on: true })).status).toBe(200);
    expect(data.setStovePower).toHaveBeenCalledWith(true);
    expect((await call('/v1/stove/power', 'POST', { on: 'si' })).status).toBe(400);
    expect((await call('/v1/stove/target', 'POST', { celsius: 21 })).status).toBe(200);
    expect(data.setStoveTarget).toHaveBeenCalledWith(21);
    expect((await call('/v1/stove/target', 'POST', { celsius: 21.5 })).status).toBe(400);
    expect((await call('/v1/stove/target', 'POST', { celsius: '21' })).status).toBe(400);
    expect((await call('/v1/stove/fan', 'POST', { fan: 2, speed: 4 })).status).toBe(200);
    expect(data.setStoveFan).toHaveBeenCalledWith(2, 4);
    for (const body of [{ fan: 0, speed: 1 }, { fan: 4, speed: 1 }, { fan: 1.5, speed: 1 }, { fan: 1, speed: 1.5 }, { fan: '1', speed: 1 }, { fan: 1 }]) {
      expect((await call('/v1/stove/fan', 'POST', body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await call('/v1/stove/timer', 'POST', { minutes: 90 })).status).toBe(200);
    expect(data.setStoveOffTimer).toHaveBeenCalledWith(90);
    for (const body of [{ minutes: -30 }, { minutes: 1.5 }, { minutes: '30' }, {}]) {
      expect((await call('/v1/stove/timer', 'POST', body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await call('/v1/stove/mode', 'POST', { standby: true, standbyMinutes: 10 })).status).toBe(200);
    expect(data.setStoveMode).toHaveBeenCalledWith({ standby: true, standbyMinutes: 10 });
    for (const body of [{ auto: 'si' }, { standby: 1 }, { standbyMinutes: 1.5 }, { standbyMinutes: '10' }, { auto: false, standby: true }]) {
      expect((await call('/v1/stove/mode', 'POST', body)).status, JSON.stringify(body)).toBe(400);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});

describe('configuración de la chimenea', () => {
  const base = { VISTAPP_API_KEY: 'k'.repeat(40) };
  it('normaliza la MAC y solo activa con las tres variables', () => {
    const on = loadConfig({ ...base, EDILKAMIN_USERNAME: 'a@example.com', EDILKAMIN_PASSWORD: 'x', EDILKAMIN_MAC: 'AA:BB:CC:DD:EE:FF' });
    expect(on.edilkamin?.mac).toBe(MAC);
    expect(on.stoveTarget).toEqual({ min: 14, max: 26 });
    expect(on.refresh.stove).toBe(1);
    expect(loadConfig({ ...base, EDILKAMIN_USERNAME: 'a@example.com' }).edilkamin).toBeUndefined();
    expect(() => loadConfig({ ...base, EDILKAMIN_USERNAME: 'a', EDILKAMIN_PASSWORD: 'x', EDILKAMIN_MAC: 'zz' })).toThrow(ConfigError);
  });
});
