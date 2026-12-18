import type { CognitoUserSession } from 'amazon-cognito-identity-js';
import { AuthenticationDetails, CognitoRefreshToken, CognitoUser, CognitoUserPool } from 'amazon-cognito-identity-js';
import type { Fetch } from '../../http';
import { SOURCE_TIMEOUT_MS, SourceError } from '../../http';

/** API en la nube de Edilkamin (no oficial, la usa su app). Constantes públicas, como en la librería Python `edilkamin`. */
const API = 'https://the-mind-api.edilkamin.com/';
const USER_POOL_ID = 'eu-central-1_BYmQ2VBlo';
const CLIENT_ID = '7sc1qltkqobo3ddqsk4542dg2h';

export interface StoveStatus {
  on: boolean;
  /** Parada por el StandBy: encendida, pero sin fuego hasta que la sala baje del objetivo. */
  standby: boolean;
  auto: boolean;
  /** Función StandBy activada. */
  standbyEnabled: boolean;
  /** Espera por encima del objetivo antes de apagarse. */
  standbyMinutes: number;
  /** Ausente si la estufa no la detecta (`is_temperature_not_detectable`: el mando no la manda). */
  roomTemperature?: number;
  targetTemperature: number;
  powerLevel: number;
  pelletLow: boolean;
  /** Código de alarma; 0 = sin alarma. */
  alarm: number;
  /** Velocidad de cada ventilador; el índice 0 es el ventilador 1. */
  fans: number[];
  /** Minutos que faltan para el apagado programado (Easy Timer); 0 = sin programar. */
  offTimer: number;
}

/** Da el id_token de la sesión. Con `renew`, descarta el que tenga y consigue uno nuevo. */
export interface StoveAuth {
  idToken(renew?: boolean): Promise<string>;
}

/** Sesión de Cognito con SRP (USER_PASSWORD_AUTH no está habilitado). Cachea y renueva con el refresh token. */
export class CognitoAuth implements StoveAuth {
  private readonly pool = new CognitoUserPool({ UserPoolId: USER_POOL_ID, ClientId: CLIENT_ID });
  private user?: CognitoUser;
  private refreshToken?: string;
  private token?: { value: string; expiresAt: number };

  constructor(
    private readonly username: string,
    private readonly password: string,
    private readonly now: () => number = Date.now,
  ) {}

  async idToken(renew = false): Promise<string> {
    // Un minuto de margen para no mandar un token a punto de caducar.
    if (!renew && this.token && this.token.expiresAt - 60_000 > this.now()) return this.token.value;
    const session = await this.refresh().catch(() => this.login());
    this.token = { value: session.getIdToken().getJwtToken(), expiresAt: session.getIdToken().getExpiration() * 1000 };
    return this.token.value;
  }

  private refresh() {
    const user = this.user;
    if (!user || !this.refreshToken) return Promise.reject(new SourceError('Sin sesión'));
    return new Promise<CognitoUserSession>((resolve, reject) =>
      user.refreshSession(new CognitoRefreshToken({ RefreshToken: this.refreshToken! }), (error, session) =>
        error ? reject(error) : resolve(session),
      ),
    );
  }

  private login() {
    const user = new CognitoUser({ Username: this.username, Pool: this.pool });
    return new Promise<CognitoUserSession>((resolve, reject) =>
      user.authenticateUser(new AuthenticationDetails({ Username: this.username, Password: this.password }), {
        onSuccess: (session) => {
          this.user = user;
          this.refreshToken = session.getRefreshToken().getToken();
          resolve(session);
        },
        onFailure: reject,
      }),
    );
  }
}

/** Lee y gobierna una estufa Edilkamin. Ni la MAC ni los tokens se registran. */
export class Edilkamin {
  constructor(
    private readonly fetchFn: Fetch,
    private readonly auth: StoveAuth,
    private readonly mac: string,
  ) {}

  async status(): Promise<StoveStatus> {
    const info = (await this.call('GET', `device/${this.mac}/info`)) as Info;
    const power = info.status?.commands?.power;
    // Sin mando, «enviroment» llega a 0 y la estufa avisa con este flag; «board» es la placa, no la sala.
    const room = info.status?.flags?.is_temperature_not_detectable === true ? undefined : info.status?.temperatures?.enviroment;
    if (typeof power !== 'boolean') throw new SourceError('Respuesta de la estufa inesperada');
    const user = info.nvm?.user_parameters;
    const standbyEnabled = user?.is_standby_active === true;
    const state = info.status?.state;
    const savedPhase = user?.operational_phase_saved;
    const phase = typeof savedPhase === 'number' ? savedPhase : (state?.operational_phase ?? 2);
    return {
      on: power,
      // Volcados reales del 18 dic 2026: parada por el StandBy, `status.state` seguía en fase 2 / estado 6 y
      // `power` en true; solo `operational_phase_saved` siguió la fase (2 quemando, 4 enfriando, 0 apagada).
      standby: power && standbyEnabled && (state?.stove_state === 1 || PARKED_PHASES.includes(phase)),
      auto: user?.is_auto === true,
      standbyEnabled,
      // La estufa lo guarda en segundos (600 = los 10 min del mando), aunque edilkamin.js diga minutos.
      standbyMinutes: Math.round(Math.max(0, Number(user?.standby_waiting_time) || 0) / 60),
      ...(typeof room === 'number' ? { roomTemperature: room } : {}),
      targetTemperature: info.nvm?.user_parameters?.enviroment_1_temperature ?? 0,
      powerLevel: info.status?.state?.actual_power ?? 0,
      pelletLow: info.status?.flags?.is_pellet_in_reserve === true,
      alarm: info.status?.state?.alarm_type ?? 0,
      fans: Array.from({ length: Math.min(MAX_FANS, Math.max(0, info.nvm?.installer_parameters?.fans_number ?? 0)) }, (_, i) => fanSpeed(info, i + 1)),
      offTimer: info.status?.flags?.is_easytimer_active === true ? Math.max(0, info.status?.easytimer?.time ?? 0) : 0,
    };
  }

  async setPower(on: boolean): Promise<void> {
    await this.command('power', on ? 1 : 0);
  }

  /** `celsius` ya viene entero y dentro de límites. */
  async setTarget(celsius: number): Promise<void> {
    await this.command('enviroment_1_temperature', celsius); // «enviroment» mal escrito: así es la API
  }

  /** `id` de 1 a 3 y `speed` ya validados. */
  async setFan(id: number, speed: number): Promise<void> {
    await this.command(`fan_${id}_speed`, speed);
  }

  /** Easy Timer de la estufa: se apaga sola a los `minutes`; 0 lo quita. `minutes` ya validado. */
  async setOffTimer(minutes: number): Promise<void> {
    await this.command('easytimer', minutes);
  }

  async setAuto(on: boolean): Promise<void> {
    await this.command('auto_mode', on);
  }

  /** La estufa solo admite el StandBy en AUTO: quien llama lo activa antes. */
  async setStandby(on: boolean): Promise<void> {
    await this.command('standby_mode', on);
  }

  /** `minutes` ya validado. ponytail: que la orden vaya en segundos, como la lectura, está sin probar. */
  async setStandbyMinutes(minutes: number): Promise<void> {
    await this.command('standby_time', minutes * 60);
  }

  private async command(name: string, value: number | boolean): Promise<void> {
    await this.call('PUT', 'mqtt/command', { mac_address: this.mac, name, value });
  }

  /** Si el token ha caducado (401), renueva la sesión una vez y reintenta. */
  private async call(method: 'GET' | 'PUT', path: string, body?: unknown): Promise<unknown> {
    for (const renew of [false, true]) {
      const response = await this.fetchFn(API + path, {
        method,
        signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${await this.auth.idToken(renew)}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (response.status === 401 && !renew) continue;
      if (!response.ok) throw new SourceError(`HTTP ${response.status}`);
      return response.json().catch(() => ({}));
    }
    throw new SourceError('HTTP 401');
  }
}

/** Fases sin fuego (`operational_phase`): apagada, apagándose, enfriando y limpieza final. */
const PARKED_PHASES = [0, 3, 4, 5];

/** La API admite hasta 3 ventiladores. */
export const MAX_FANS = 3;

interface Info {
  status?: {
    commands?: { power?: boolean };
    temperatures?: { enviroment?: number };
    state?: { actual_power?: number; alarm_type?: number; operational_phase?: number; stove_state?: number };
    flags?: { is_pellet_in_reserve?: boolean; is_easytimer_active?: boolean; is_temperature_not_detectable?: boolean };
    easytimer?: { time?: number };
    fans?: Record<string, number | undefined>;
  };
  nvm?: {
    installer_parameters?: { fans_number?: number };
    user_parameters?: { enviroment_1_temperature?: number; is_standby_active?: boolean } & Record<string, number | boolean | undefined>;
  };
}

/** La consigna (`fan_N_ventilation`), como edilkamin.js; `status.fans` es la velocidad real y no refleja lo pedido. */
const fanSpeed = (info: Info, id: number): number => {
  const set = info.nvm?.user_parameters?.[`fan_${id}_ventilation`];
  return typeof set === 'number' ? set : (info.status?.fans?.[`fan_${id}_speed`] ?? 0);
};

/** «Alarma A03». */
/** «Se apaga en 1 h 30 min». */
export const offTimerLabel = (minutes: number): string => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `Se apaga en ${[h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ')}`;
};

export const alarmLabel = (code: number): string => `Alarma A${String(code).padStart(2, '0')}`;
