import type { interfaces, ResponseEnvelope } from 'ask-sdk-model';
import { describe, expect, it, vi } from 'vitest';
import type { DashboardData, StoveMode, StoveScreen } from '../src/contracts';
import { MockDashboardData } from '../src/services/mock';
import { MemoryCacheStore } from '../src/services/vps/cache-store';
import { CachedDashboardData } from '../src/services/vps/cached';
import { VpsClient } from '../src/services/vps/client';
import { buildSkill } from '../src/skill';
import { contractErrors, requestEnvelope, speech } from './helpers';

type RenderDocument = interfaces.alexa.presentation.apl.RenderDocumentDirective;
type OkStove = Extract<StoveScreen, { status: 'ok' }>;

const stoveOf = (envelope: ResponseEnvelope) =>
  (envelope.response.directives?.[0] as RenderDocument).datasources?.stove as StoveScreen;

/** Mock con las acciones espiadas. */
function spied() {
  const mock = new MockDashboardData();
  const data = Object.assign(Object.create(mock) as DashboardData, {
    setStovePower: vi.fn((on: boolean) => mock.setStovePower(on)),
    setStoveTarget: vi.fn((c: number) => mock.setStoveTarget(c)),
    setStoveFan: vi.fn((f: number, sp: number) => mock.setStoveFan(f, sp)),
    setStoveOffTimer: vi.fn((m: number) => mock.setStoveOffTimer(m)),
    setStoveMode: vi.fn((m: StoveMode) => mock.setStoveMode(m)),
  });
  return { data, skill: buildSkill(() => data) };
}
const tap = (skill: ReturnType<typeof buildSkill>, event: unknown[]) =>
  skill.invoke(requestEnvelope('Alexa.Presentation.APL.UserEvent', { event }));

describe('chimenea: handler', () => {
  it.each([
    [['stove.power', true, 'chimenea'], 'setStovePower', [true]],
    [['stove.power', false, 'chimenea'], 'setStovePower', [false]],
    [['stove.target', 22, 'chimenea'], 'setStoveTarget', [22]],
    [['stove.fan', 2, 4, 'chimenea'], 'setStoveFan', [2, 4]],
    [['stove.timer', 90, 'chimenea'], 'setStoveOffTimer', [90]],
    [['stove.timer', 0, 'chimenea'], 'setStoveOffTimer', [0]],
    [['stove.auto', true, 'chimenea'], 'setStoveMode', [{ auto: true }]],
    [['stove.standby', false, 'chimenea'], 'setStoveMode', [{ standby: false }]],
    [['stove.standbyMinutes', 15, 'chimenea'], 'setStoveMode', [{ standbyMinutes: 15 }]],
  ] as const)('%j llama a %s(%j) y repinta Chimenea', async (event, method, args) => {
    const { data, skill } = spied();
    const envelope = await tap(skill, [...event]);
    expect(data[method]).toHaveBeenCalledWith(...args);
    expect((envelope.response.directives?.[0] as RenderDocument).token).toBe('vistapp-chimenea');
    expect(contractErrors('stove', stoveOf(envelope))).toEqual([]);
  });

  it.each([
    [['stove.power', 'true', 'chimenea']],
    [['stove.power']],
    [['stove.target', '22', 'chimenea']],
    [['stove.target', 21.5, 'chimenea']],
    [['stove.fan', '1', 3, 'chimenea']],
    [['stove.fan', 1, 2.5, 'chimenea']],
    [['stove.fan', 1]],
    [['stove.timer', '30', 'chimenea']],
    [['stove.timer', 1.5, 'chimenea']],
    [['stove.auto', 'true', 'chimenea']],
    [['stove.standby', 1, 'chimenea']],
    [['stove.standbyMinutes', 7.5, 'chimenea']],
  ])('ignora argumentos inválidos %j', async (event) => {
    const { data, skill } = spied();
    const envelope = await tap(skill, event);
    expect(data.setStovePower).not.toHaveBeenCalled();
    expect(data.setStoveTarget).not.toHaveBeenCalled();
    expect(data.setStoveFan).not.toHaveBeenCalled();
    expect(data.setStoveOffTimer).not.toHaveBeenCalled();
    expect(data.setStoveMode).not.toHaveBeenCalled();
    expect(envelope.response.outputSpeech).toBeUndefined();
  });

  it('si el VPS falla, lo dice y repinta sin volver a esperarlo', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fail = () => Promise.reject(new Error('caída'));
    const data = Object.assign(Object.create(new MockDashboardData()) as DashboardData, { setStovePower: fail, getStove: vi.fn(fail) });
    const envelope = await tap(buildSkill(() => data), ['stove.power', false, 'chimenea']);
    expect(speech(envelope)).toContain('No he podido conectar con la chimenea.');
    expect(data.getStove).not.toHaveBeenCalled();
    expect(stoveOf(envelope).status).toBe('loading');
  });

  it('el mock recuerda el encendido en la sesión', async () => {
    const skill = buildSkill();
    let envelope = await tap(skill, ['stove.power', false, 'chimenea']);
    expect(stoveOf(envelope)).toMatchObject({ on: false, stateLabel: 'Apagada' });
    envelope = await skill.invoke(
      requestEnvelope('Alexa.Presentation.APL.UserEvent', { event: ['navigate', 'chimenea'], attributes: envelope.sessionAttributes }),
    );
    expect((stoveOf(envelope) as OkStove).on).toBe(false);
  });
});

describe('chimenea: voz', () => {
  it('"muéstrame la chimenea" pinta la pantalla', async () => {
    const envelope = await buildSkill().invoke(requestEnvelope('IntentRequest', { intent: 'ShowScreenIntent', slots: { pantalla: 'chimenea' } }));
    expect(contractErrors('stove', stoveOf(envelope))).toEqual([]);
  });

  // El sobre de prueba pone en `value` el id del slot; con null, un valor que no es un número.
  const target = (value: string | null) => requestEnvelope('IntentRequest', { intent: 'StoveTargetIntent', slots: { temperatura: value } });

  it('"pon la chimenea a 23 grados" cambia el objetivo', async () => {
    const { data, skill } = spied();
    const envelope = await skill.invoke(target('23'));
    expect(data.setStoveTarget).toHaveBeenCalledWith(23);
    expect(speech(envelope)).toContain('23 grados');
    expect((stoveOf(envelope) as OkStove).targetTemperature).toBe(23);
  });

  const mode = (accion: string | null, modo: string | null) =>
    requestEnvelope('IntentRequest', { intent: 'StoveModeIntent', slots: { accion, modo } });

  it.each([
    ['on', 'standby', { standby: true }, 'StandBy de la chimenea activado'],
    ['off', 'standby', { standby: false }, 'StandBy de la chimenea desactivado'],
    ['on', 'auto', { auto: true }, 'automático'],
    ['off', 'auto', { auto: false }, 'manual'],
  ])('"%s %s" llama a setStoveMode(%j)', async (accion, modo, expected, said) => {
    const { data, skill } = spied();
    const envelope = await skill.invoke(mode(accion, modo));
    expect(data.setStoveMode).toHaveBeenCalledWith(expected);
    expect(speech(envelope)).toContain(said);
    expect(contractErrors('stove', stoveOf(envelope))).toEqual([]);
  });

  it('activar el StandBy por voz deja también AUTO', async () => {
    const { skill } = spied();
    const envelope = await skill.invoke(mode('on', 'standby'));
    expect(stoveOf(envelope)).toMatchObject({ auto: true, standbyEnabled: true });
  });

  it('no actúa si no entiende el modo', async () => {
    const { data, skill } = spied();
    expect(speech(await skill.invoke(mode('on', null)))).toContain('No he entendido');
    expect(data.setStoveMode).not.toHaveBeenCalled();
  });

  it('no actúa si no entiende la temperatura', async () => {
    const { data, skill } = spied();
    expect(speech(await skill.invoke(target(null)))).toContain('No he entendido');
    expect(data.setStoveTarget).not.toHaveBeenCalled();
  });
});

describe('chimenea: fuentes de datos', () => {
  it('el mock cumple el contrato, enciende y apaga y limita el objetivo', async () => {
    const mock = new MockDashboardData({ stoveState: {} });
    expect(contractErrors('stove', await mock.getStove())).toEqual([]);
    await mock.setStovePower(false);
    await mock.setStoveTarget(99);
    let stove = (await mock.getStove()) as OkStove;
    expect(stove).toMatchObject({ on: false, stateLabel: 'Apagada', targetTemperature: stove.maxTarget });
    await mock.setStovePower(true);
    await mock.setStoveTarget(0);
    stove = (await mock.getStove()) as OkStove;
    expect(stove).toMatchObject({ on: true, stateLabel: 'Encendida · potencia 3', targetTemperature: stove.minTarget });
    expect(contractErrors('stove', stove)).toEqual([]);
  });

  it('el mock cambia AUTO, el StandBy y sus minutos dentro de su rango', async () => {
    const mock = new MockDashboardData({ stoveState: {} });
    await mock.setStoveMode({ auto: false });
    expect(await mock.getStove()).toMatchObject({ auto: false, standbyEnabled: false });
    await mock.setStoveMode({ standby: true, standbyMinutes: 999 });
    const stove = (await mock.getStove()) as OkStove;
    expect(stove).toMatchObject({ auto: true, standbyEnabled: true, standbyMinutes: stove.maxStandbyMinutes });
    await expect(mock.setStoveMode({ auto: false, standby: true })).rejects.toThrow();
    expect(contractErrors('stove', stove)).toEqual([]);
  });

  it('el mock cambia la velocidad de cada ventilador dentro de su rango y rechaza los que no existen', async () => {
    const mock = new MockDashboardData({ stoveState: {} });
    await mock.setStoveFan(1, 4);
    await mock.setStoveFan(2, 99);
    const stove = (await mock.getStove()) as OkStove;
    expect(stove.fans.map((f) => [f.id, f.speed, f.speedLabel])).toEqual([
      [1, 4, '4 de 5'],
      [2, 5, '5 de 5'],
    ]);
    expect(contractErrors('stove', stove)).toEqual([]);
    await expect(mock.setStoveFan(3, 2)).rejects.toThrow('Ventilador desconocido');
  });

  it('un ventilador que no existe se trata como fallo de conexión', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const envelope = await tap(buildSkill(), ['stove.fan', 3, 2, 'chimenea']);
    expect(speech(envelope)).toContain('No he podido conectar con la chimenea.');
  });

  it('el cliente usa las rutas del VPS', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push([String(url), init]);
      return new Response('{"status":"ok"}', { status: 200 });
    }) as typeof fetch;
    const client = new VpsClient('https://vps.example.com', 'clave', 2000, fetchFn);
    await client.getStove();
    await client.setStovePower(true);
    await client.setStoveTarget(21);
    await client.setStoveFan(2, 4);
    await client.setStoveOffTimer(60);
    await client.setStoveMode({ standby: true });
    expect(calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
      ['https://vps.example.com/v1/stove', undefined, undefined],
      ['https://vps.example.com/v1/stove/power', 'POST', '{"on":true}'],
      ['https://vps.example.com/v1/stove/target', 'POST', '{"celsius":21}'],
      ['https://vps.example.com/v1/stove/fan', 'POST', '{"fan":2,"speed":4}'],
      ['https://vps.example.com/v1/stove/timer', 'POST', '{"minutes":60}'],
      ['https://vps.example.com/v1/stove/mode', 'POST', '{"standby":true}'],
    ]);
  });

  it('la caché guarda la chimenea y, sin VPS, la pinta con el aviso; las acciones van directas', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const mock = new MockDashboardData();
    const state = { down: false };
    const remote = Object.assign(Object.create(mock) as DashboardData, {
      getStove: () => (state.down ? Promise.reject(new Error('timeout')) : mock.getStove()),
      setStoveTarget: vi.fn(() => Promise.reject(new Error('timeout'))),
      setStoveFan: vi.fn(() => Promise.resolve()),
    });
    const data = new CachedDashboardData(remote, new MemoryCacheStore(), 'Europe/Madrid', () => Date.parse('2026-10-15T06:30:00Z'));
    await data.getStove();
    state.down = true;
    const stove = await data.getStove();
    expect(stove).toMatchObject({ status: 'ok', notice: 'Sin conexión · actualizado a las 08:30' });
    expect(contractErrors('stove', stove)).toEqual([]);
    await expect(data.setStoveTarget(20)).rejects.toThrow('timeout');
    expect(remote.setStoveTarget).toHaveBeenCalledWith(20);
    await data.setStoveFan(1, 3);
    expect(remote.setStoveFan).toHaveBeenCalledWith(1, 3);
    const empty = new CachedDashboardData(remote, new MemoryCacheStore(), 'Europe/Madrid');
    expect(await empty.getStove()).toEqual({ status: 'error', message: 'Sin conexión con el servidor' });
  });
});
