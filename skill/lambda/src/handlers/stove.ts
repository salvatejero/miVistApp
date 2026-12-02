import type { HandlerInput, RequestHandler } from 'ask-sdk-core';
import { getSlotValue } from 'ask-sdk-core';
import { respondWithScreen } from '../apl/respond';
import type { DashboardData, DashboardDataFactory } from '../services/dashboard';
import { isIntent, isUserEvent, userEventArguments } from './util';

const FAILED = 'No he podido conectar con la chimenea.';

/** Ejecuta la acción y repinta Chimenea; si el VPS falla, lo dice y no vuelve a esperarlo. */
async function actAndRespond(handlerInput: HandlerInput, data: DashboardData, action: (() => Promise<void>) | null, speech?: string) {
  let offline = false;
  try {
    await action?.();
  } catch (error) {
    console.error('No se pudo actuar sobre la chimenea:', error instanceof Error ? error.name : 'Error');
    speech = FAILED;
    offline = true;
  }
  return respondWithScreen(handlerInput, data, 'chimenea', { speech, progressive: true, offline });
}

/**
 * Botones de Chimenea: `stove.power` con true/false, `stove.target` con los °C enteros y
 * `stove.fan` con el id del ventilador y su velocidad, `stove.timer` con los minutos del apagado (0 lo quita)
 * y `stove.relax` con true/false.
 * Encender ya viene confirmado desde la pantalla. Argumentos inválidos: solo se repinta.
 */
export const stoveHandler = (dataFor: DashboardDataFactory): RequestHandler => ({
  canHandle: (handlerInput) => ['stove.power', 'stove.target', 'stove.fan', 'stove.timer', 'stove.relax'].some((name) => isUserEvent(handlerInput, name)),
  handle: (handlerInput) => {
    const [name, value, speed] = userEventArguments(handlerInput) ?? [];
    const data = dataFor(handlerInput);
    const action =
      name === 'stove.power' && typeof value === 'boolean'
        ? () => data.setStovePower(value)
        : name === 'stove.target' && Number.isInteger(value)
          ? () => data.setStoveTarget(value as number)
          : name === 'stove.fan' && Number.isInteger(value) && Number.isInteger(speed)
            ? () => data.setStoveFan(value as number, speed as number)
            : name === 'stove.timer' && Number.isInteger(value)
              ? () => data.setStoveOffTimer(value as number)
              : name === 'stove.relax' && typeof value === 'boolean'
                ? () => data.setStoveRelax(value)
                : null;
    return actAndRespond(handlerInput, data, action);
  },
});

/** "Pon la chimenea a 21 grados". Encender o apagar por voz no: encender exige confirmar en pantalla. */
export const stoveTargetIntentHandler = (dataFor: DashboardDataFactory): RequestHandler => ({
  canHandle: (handlerInput) => isIntent(handlerInput, 'StoveTargetIntent'),
  handle: (handlerInput) => {
    const value = getSlotValue(handlerInput.requestEnvelope, 'temperatura') ?? '';
    const celsius = Number(value);
    const data = dataFor(handlerInput);
    if (!/^\d{1,2}$/.test(value)) return actAndRespond(handlerInput, data, null, 'No he entendido la temperatura.');
    return actAndRespond(handlerInput, data, () => data.setStoveTarget(celsius), `Chimenea a ${celsius} grados.`);
  },
});
