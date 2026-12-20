import { startOfDay } from '../../lib/time';
import { loadConfig } from './config';
import { VpsDashboard } from './dashboard';
import { ICloudCalendar } from './services/calendar/caldav';
import { MockHouse } from './services/home/mock-house';
import { CognitoAuth, Edilkamin } from './services/stove/edilkamin';
import { SystemStatus } from './services/system/status';
import { TomTom } from './services/traffic/tomtom';
import { MeteoAlarm } from './services/alerts/meteoalarm';
import { AirQualitySource } from './services/weather/air-quality';
import { OpenMeteo } from './services/weather/open-meteo';
import { createApi } from './server';

const config = loadConfig();
const dashboard = new VpsDashboard(config, {
  weather: config.home ? new OpenMeteo(fetch, config.home, config.timeZone) : undefined,
  air: config.home ? new AirQualitySource(fetch, config.home, config.timeZone) : undefined,
  alerts: config.alertsArea ? new MeteoAlarm(fetch, config.alertsArea) : undefined,
  tomtom: config.tomtomApiKey ? new TomTom(fetch, config.tomtomApiKey) : undefined,
  calendar: config.icloud ? new ICloudCalendar(config.icloud, (day) => startOfDay(day, config.timeZone)) : undefined,
  house: new MockHouse(),
  stove: config.edilkamin
    ? new Edilkamin(fetch, new CognitoAuth(config.edilkamin.username, config.edilkamin.password), config.edilkamin.mac)
    : undefined,
  system: new SystemStatus(config.status.sites, config.status.limits, config.status.diskPath, fetch, undefined, config.status.botsLog),
});

const enabled = [config.home && 'tiempo', config.tomtomApiKey && 'tráfico', config.icloud && 'calendario', config.edilkamin && 'chimenea'].filter(Boolean);
createApi(dashboard, config.apiKey).listen(config.port, config.host, () => {
  console.log(`Mi VistApp (VPS) escuchando en ${config.host}:${config.port} · fuentes: ${enabled.join(', ') || 'ninguna'}`);
  // El primer login SRP de Cognito tarda más que el plazo de un bloque en una Raspberry: se hace al arrancar
  // para que la primera vista de la chimenea ya tenga sesión y dato. getStove no lanza.
  if (config.edilkamin) void dashboard.getStove();
});
