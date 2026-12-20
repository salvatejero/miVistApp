// Tipos TypeScript del contrato de datos, compartidos por la skill y el servicio del VPS.
// Reflejan contracts/schemas/*.schema.json; si cambias uno, cambia el otro (los tests validan
// los fixtures y las salidas de los servicios contra los esquemas).

export type SectionStatus = 'ok' | 'loading' | 'empty' | 'error';

/**
 * Bloque de pantalla que puede fallar sin romper el resto. Con `empty` o `error`, `message` es
 * obligatorio; con `loading`, la UI pinta el esqueleto del bloque. `notice` marca datos que no son
 * de ahora ("Sin conexión · actualizado a las 08:30", "Actualizando…").
 */
export type Section<T> =
  | ({ status: 'ok'; message?: string; notice?: string } & T)
  | { status: 'loading'; notice?: string }
  | { status: 'empty' | 'error'; message: string; notice?: string };

/** Hora local HH:mm (24 h). */
export type Time = string;

export type WeatherIcon = 'sun' | 'partly-cloudy' | 'cloud' | 'rain' | 'storm' | 'snow' | 'fog';

export interface RainBar {
  label: string;
  /** Altura relativa de la barra, 0–1. */
  intensity: number;
}

export type RainForecast = Section<{ summary: string; bars: RainBar[] }>;

export interface Departure {
  placeLabel: string;
  travelMinutes: number;
  leaveAt: Time;
}

export interface AgendaItem {
  id: string;
  kind: 'event' | 'reminder';
  title: string;
  timeLabel?: string;
  departure?: Departure;
}

export interface AgendaDay {
  title: string;
  dateLabel: string;
  items: AgendaItem[];
}

export type DepartureAlertState = 'appear' | 'soon' | 'leave_now';

export interface DepartureAlert {
  eventId: string;
  state: DepartureAlertState;
  eventTimeLabel: string;
  title: string;
  placeLabel: string;
  travelMinutes: number;
  trafficLabel?: string;
  leaveAt: Time;
  minutesToLeave: number;
  arriveAt: Time;
  /** Trayecto estimado: el último conocido, medido a esta hora, porque TomTom no responde. */
  estimatedAt?: Time;
}

export interface Device {
  id: string;
  name: string;
  kind: 'light' | 'plug' | 'blind';
  on: boolean;
  stateLabel: string;
}

/** Estado de la Raspberry que sirve los datos. Opcional en Inicio y Casa: un servidor viejo no lo envía. */
export type ServerStatus = Section<{
  state: 'ok' | 'warning';
  /** «Servidor correcto» o «Servidor: web X caída · 81 °C». */
  headline: string;
  /** Problemas en texto corto; vacío con `ok`. */
  problems: string[];
  /** «58 °C · Carga 12 % · Memoria 41 % · Disco 41 % · Encendido 12 d» */
  metricsLabel: string;
  /** «Webs: 2 activas»; ausente si no se vigila ninguna. */
  sitesLabel?: string;
  /** Visitas de bots de IA (solo Casa). Opcional; no genera avisos. */
  bots?: {
    /** «Bots IA · ayer 22 · 7 días 88» o «Bots IA · sin visitas en 7 días». */
    summary: string;
    /** «Amazonbot 41 · GPTBot 21 · ClaudeBot 7» */
    byBot?: string;
    /** «ejemplo.test 12 · otra.test 5»; ausente si el log no trae dominio. */
    bySite?: string;
  };
}>;

/** Aviso meteorológico oficial vigente (MeteoAlarm), ya en texto: la UI solo lo pinta. */
export interface WeatherWarning {
  level: 'yellow' | 'orange' | 'red';
  /** «Aviso naranja · Lluvias». */
  title: string;
  /** «Hoy, de 08:00 a 14:00». */
  timeLabel: string;
}

/** Avisos vigentes, del más grave al más leve. Con `empty` (sin avisos o sin zona configurada) la UI no pinta nada. */
export type WeatherWarnings = Section<{ items: WeatherWarning[] }>;

export interface HomeScreen {
  generatedAt: string;
  header: { dateLabel: string };
  weather: Section<{
    city: string;
    temperature: number;
    conditionLabel: string;
    icon: WeatherIcon;
    rainAlertLabel?: string;
    /** Próximos días empezando por hoy (franja de previsión de Inicio). */
    forecast?: WeatherDay[];
  }>;
  rainForecast: RainForecast;
  commute: Section<{ routeLabel: string; trafficLabel: string; durationMinutes: number; leaveAt: Time }>;
  agenda: Section<{ today: AgendaDay; tomorrow: AgendaDay }>;
  house: Section<{ devices: Device[] }>;
  departureAlert: DepartureAlert | null;
  /** Solo Inicio lo pinta, y únicamente con `state: 'warning'`. */
  server?: ServerStatus;

  /** Opcional: un servidor o una skill antiguos no lo conocen. */
  alerts?: WeatherWarnings;
}

export interface CalendarCell {
  day: number;
  inMonth: boolean;
  isToday: boolean;
  /** Día cuyos eventos muestra el panel lateral. */
  isSelected: boolean;
  hasEvents: boolean;
}

export type CalendarScreen = Section<{
  monthLabel: string;
  weekdayLabels: string[];
  cells: CalendarCell[];
  selectedDay: AgendaDay;
}>;

export interface WeatherDay {
  name: string;
  dateLabel: string;
  isToday: boolean;
  icon: WeatherIcon;
  maxTemp: number;
  minTemp: number;
  rainProbability: number;
}

export type WeatherScreen = Section<{
  city: string;
  days: WeatherDay[];
  hourlyRain: RainForecast;
  /** Opcionales: cada bloque puede faltar sin afectar al resto. */
  air?: Section<{ airLabel?: string; pollenLabel?: string; uvLabel?: string }>;
  /** «Amanecer 08:33 · Atardecer 17:51» y «Luna creciente». */
  sky?: { sunLabel: string; moonLabel: string };
  alerts?: WeatherWarnings;
}>;

export type HouseScreen = Section<{ summary: string; devices: Device[]; server?: ServerStatus }>;

/** Estufa de pellet (pantalla Chimenea). */
export type StoveScreen = Section<{
  on: boolean;
  /** Encendida · potencia 3, Apagada, En StandBy… */
  stateLabel: string;
  /** °C de la sala; la mide el mando de la estufa. Ausente si la estufa no la detecta. */
  roomTemperature?: number;
  /** °C objetivo, entero. */
  targetTemperature: number;
  /** Límites del objetivo para los botones −/+. */
  minTarget: number;
  maxTarget: number;
  /** Potencia actual, 1–5. */
  powerLevel: number;
  /** Pellet en reserva. */
  pelletLow: boolean;
  /** Modo AUTO: la estufa ajusta la potencia según la sala. */
  auto: boolean;
  /** Función StandBy activada (exige AUTO): se apaga al pasar el objetivo y vuelve a encender al bajar. */
  standbyEnabled: boolean;
  /** Minutos que espera por encima del objetivo antes de apagarse, y sus límites para los botones −/+. */
  standbyMinutes: number;
  minStandbyMinutes: number;
  maxStandbyMinutes: number;
  /** «Alarma A03»; sin alarma, ausente. */
  alarmLabel?: string;
  /** «Se apaga en 1 h 30 min»; sin apagado programado, ausente. */
  offTimerLabel?: string;
  /** Ventiladores de la estufa; puede ir vacío. */
  fans: StoveFan[];
}>;

export interface StoveMode {
  auto?: boolean;
  standby?: boolean;
  standbyMinutes?: number;
}

export interface StoveFan {
  /** 1–3, el número de ventilador de la estufa. */
  id: number;
  /** Ventilador 1 */
  label: string;
  speed: number;
  /** 3 de 5 */
  speedLabel: string;
  /** Límites para los botones −/+. */
  minSpeed: number;
  maxSpeed: number;
}

/**
 * Lo que la skill necesita para pintar cada pantalla y actuar sobre la casa. Lo implementan los
 * datos de ejemplo, el servicio del VPS y el cliente de la skill que habla con él.
 * Los fallos de una fuente no lanzan: devuelven el bloque con `status: "error"`.
 */
export interface DashboardData {
  getHome(): Promise<HomeScreen>;
  /** `monthOffset`: 0 es el mes actual, -1 el anterior, 1 el siguiente… */
  /** `day`: día del mes cuyos eventos se muestran; por defecto, hoy en el mes actual y el 1 en los demás. */
  getCalendar(monthOffset: number, day?: number): Promise<CalendarScreen>;
  getWeather(): Promise<WeatherScreen>;
  getHouse(): Promise<HouseScreen>;
  toggleDevice(id: string): Promise<void>;
  turnAllOff(): Promise<void>;
  getStove(): Promise<StoveScreen>;
  setStovePower(on: boolean): Promise<void>;
  /** °C entero; quien lo implementa lo limita a [minTarget, maxTarget]. */
  setStoveTarget(celsius: number): Promise<void>;
  /** Velocidad entera; quien lo implementa la limita a [minSpeed, maxSpeed] y rechaza ventiladores que no existen. */
  setStoveFan(fanId: number, speed: number): Promise<void>;
  /** Apaga la estufa dentro de `minutes`; 0 quita el apagado programado. Quien lo implementa lo limita a [0, 720]. */
  setStoveOffTimer(minutes: number): Promise<void>;
  /**
   * Cambia el modo AUTO, el StandBy o sus minutos de espera; lo que no venga no se toca. La estufa solo
   * admite el StandBy en AUTO: activar el StandBy activa AUTO y quitar AUTO quita el StandBy. Quien lo
   * implementa limita los minutos a [minStandbyMinutes, maxStandbyMinutes].
   */
  setStoveMode(mode: StoveMode): Promise<void>;
}
