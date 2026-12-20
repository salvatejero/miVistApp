import type {
  CalendarScreen,
  DepartureAlert,
  DepartureAlertState,
  Device,
  HomeScreen,
  HouseScreen,
  ServerStatus,
  StoveMode,
  StoveScreen,
  WeatherScreen,
} from '../../contracts';
import type { DashboardData } from '../dashboard';
import { deviceStateLabel, houseSummary, monthLabel, MONTHS, shortDateLabel, WEEKDAYS_SHORT } from '../../../../../lib/labels';
import type { CivilDate } from '../../../../../lib/month-grid';
import { addMonths, buildMonthGrid, daysInMonth } from '../../../../../lib/month-grid';
import alertAppear from '../../../../../contracts/fixtures/departure-alert-appear.json';
import alertLeaveNow from '../../../../../contracts/fixtures/departure-alert-leave-now.json';
import alertSoon from '../../../../../contracts/fixtures/departure-alert-soon.json';
import calendarFixture from '../../../../../contracts/fixtures/calendar.json';
import homeFixture from '../../../../../contracts/fixtures/home.json';
import houseFixture from '../../../../../contracts/fixtures/house.json';
import stoveFixture from '../../../../../contracts/fixtures/stove.json';
import weatherFixture from '../../../../../contracts/fixtures/weather.json';

/** Fecha de los fixtures: los datos de ejemplo son siempre del jueves 15 de octubre de 2026. */
const FIXTURE_TODAY: CivilDate = { year: 2026, month: 10, day: 15 };

const ALERTS: Record<DepartureAlertState, DepartureAlert> = {
  appear: alertAppear as DepartureAlert,
  soon: alertSoon as DepartureAlert,
  leave_now: alertLeaveNow as DepartureAlert,
};

/** Estado de los dispositivos de ejemplo, guardado en los atributos de sesión: `{ [id]: encendido }`. */
export type MockHouseState = Record<string, boolean>;

/** Lo que se ha cambiado de la estufa de ejemplo, guardado en los atributos de sesión. */
export interface MockStoveState {
  on?: boolean;
  target?: number;
  /** Velocidad de cada ventilador por id (como texto: los atributos de sesión son JSON). */
  fans?: Record<string, number>;
  /** Minutos del apagado programado; 0 o ausente = sin programar. */
  offTimer?: number;
  auto?: boolean;
  standby?: boolean;
  standbyMinutes?: number;
}

export interface MockOptions {
  /** Dónde se guarda el estado de la casa entre peticiones de la misma sesión. */
  houseState?: MockHouseState;
  /** Ídem para la estufa. */
  stoveState?: MockStoveState;
  /** Estado del aviso de salida que se muestra en Inicio; sin él, no hay aviso. */
  alert?: DepartureAlertState;
}

// JSON y no structuredClone: Node.js 16 (Alexa-hosted) no lo trae y los fixtures son JSON.
const clone = <T>(value: unknown): T => JSON.parse(JSON.stringify(value)) as T;

/** Datos de ejemplo de contracts/fixtures. Se sustituirán fuente a fuente en la Fase 3. */
export class MockDashboardData implements DashboardData {
  private readonly houseState: MockHouseState;
  private readonly stoveState: MockStoveState;
  private readonly alert: DepartureAlertState | undefined;

  constructor(options: MockOptions = {}) {
    this.houseState = options.houseState ?? {};
    this.stoveState = options.stoveState ?? {};
    this.alert = options.alert;
  }

  getHome(): Promise<HomeScreen> {
    const home = clone<HomeScreen>(homeFixture);
    if (home.house.status === 'ok') {
      const devices = this.devices();
      home.house.devices = home.house.devices.map((device) => devices.find((d) => d.id === device.id) ?? device);
    }
    home.departureAlert = this.alert ? clone<DepartureAlert>(ALERTS[this.alert]) : null;
    return Promise.resolve(home);
  }

  getCalendar(monthOffset: number, day?: number): Promise<CalendarScreen> {
    const fixture = clone<CalendarScreen>(calendarFixture);
    if (monthOffset === 0 && (day === undefined || day === FIXTURE_TODAY.day)) return Promise.resolve(fixture);
    const { year, month } = addMonths(FIXTURE_TODAY.year, FIXTURE_TODAY.month, monthOffset);
    const selected = day !== undefined && day >= 1 && day <= daysInMonth(year, month) ? day : 1;
    // Fuera de hoy, los datos de ejemplo no tienen eventos: se conservan los puntos del mes actual.
    const cells =
      monthOffset === 0 && fixture.status === 'ok'
        ? fixture.cells.map((c) => ({ ...c, isSelected: c.inMonth && c.day === selected }))
        : buildMonthGrid(year, month, FIXTURE_TODAY, new Set(), selected);
    return Promise.resolve({
      status: 'ok',
      monthLabel: monthLabel(year, month),
      weekdayLabels: [...WEEKDAYS_SHORT],
      cells,
      selectedDay: { title: `${selected} ${MONTHS[month - 1]?.slice(0, 3)}`, dateLabel: shortDateLabel(year, month, selected), items: [] },
    });
  }

  getWeather(): Promise<WeatherScreen> {
    return Promise.resolve(clone<WeatherScreen>(weatherFixture));
  }

  getHouse(): Promise<HouseScreen> {
    const devices = this.devices();
    const { server } = houseFixture as { server?: ServerStatus };
    return Promise.resolve({ status: 'ok', summary: houseSummary(devices), devices, ...(server ? { server: clone<ServerStatus>(server) } : {}) });
  }

  toggleDevice(id: string): Promise<void> {
    const device = this.devices().find((d) => d.id === id);
    if (device) this.houseState[id] = !device.on;
    return Promise.resolve();
  }

  turnAllOff(): Promise<void> {
    for (const device of this.devices()) this.houseState[device.id] = false;
    return Promise.resolve();
  }

  getStove(): Promise<StoveScreen> {
    const stove = clone<StoveScreen>(stoveFixture);
    if (stove.status !== 'ok') return Promise.resolve(stove);
    const on = this.stoveState.on ?? stove.on;
    return Promise.resolve({
      ...stove,
      on,
      stateLabel: on ? `Encendida · potencia ${stove.powerLevel}` : 'Apagada',
      targetTemperature: this.stoveState.target ?? stove.targetTemperature,
      auto: this.stoveState.auto ?? stove.auto,
      standbyEnabled: this.stoveState.standby ?? stove.standbyEnabled,
      standbyMinutes: this.stoveState.standbyMinutes ?? stove.standbyMinutes,
      ...(on && this.stoveState.offTimer ? { offTimerLabel: `Se apaga en ${this.stoveState.offTimer} min` } : {}),
      fans: stove.fans.map((fan) => {
        const speed = this.stoveState.fans?.[fan.id] ?? fan.speed;
        return { ...fan, speed, speedLabel: `${speed} de ${fan.maxSpeed}` };
      }),
    });
  }

  setStovePower(on: boolean): Promise<void> {
    this.stoveState.on = on;
    return Promise.resolve();
  }

  async setStoveTarget(celsius: number): Promise<void> {
    const stove = await this.getStove();
    if (stove.status === 'ok') this.stoveState.target = Math.min(stove.maxTarget, Math.max(stove.minTarget, Math.round(celsius)));
  }

  async setStoveFan(fanId: number, speed: number): Promise<void> {
    const stove = await this.getStove();
    const fan = stove.status === 'ok' ? stove.fans.find((f) => f.id === fanId) : undefined;
    if (!fan) throw new Error(`Ventilador desconocido: ${fanId}`);
    this.stoveState.fans = { ...this.stoveState.fans, [fanId]: Math.min(fan.maxSpeed, Math.max(fan.minSpeed, Math.round(speed))) };
  }

  setStoveOffTimer(minutes: number): Promise<void> {
    this.stoveState.offTimer = Math.min(720, Math.max(0, Math.round(minutes)));
    return Promise.resolve();
  }

  async setStoveMode({ auto, standby, standbyMinutes }: StoveMode): Promise<void> {
    const stove = await this.getStove();
    if (stove.status !== 'ok') return;
    if (auto === false && standby === true) throw new Error('El StandBy exige AUTO');
    if (standbyMinutes !== undefined) {
      this.stoveState.standbyMinutes = Math.min(stove.maxStandbyMinutes, Math.max(stove.minStandbyMinutes, Math.round(standbyMinutes)));
    }
    if (auto !== undefined || standby === true) this.stoveState.auto = auto ?? true;
    if (standby !== undefined || auto === false) this.stoveState.standby = standby ?? false;
  }

  private devices(): Device[] {
    const house = clone<HouseScreen>(houseFixture);
    if (house.status !== 'ok') return [];
    return house.devices.map((device) => {
      const on = this.houseState[device.id] ?? device.on;
      return { ...device, on, stateLabel: deviceStateLabel(device.kind, on) };
    });
  }
}
