import { describe, expect, it } from 'vitest';
import { currentWarnings, MeteoAlarm, toWarnings } from '../src/services/alerts/meteoalarm';
import { AirQualitySource, airLabel, pollenLabel, toAirQuality, uvLabel } from '../src/services/weather/air-quality';
import { moonPhase } from '../src/services/weather/sky';
import { airQualityResponse, fakeFetch, meteoAlarmFeed, TZ } from './helpers';

// Jueves 15/10/2026 a las 08:15 en Madrid.
const NOW = new Date('2026-10-15T06:15:00Z');

describe('aire, polen y UV', () => {
  it('traduce la respuesta y elige el polen más abundante', async () => {
    const fetch = fakeFetch(() => ({ body: airQualityResponse() }));
    const air = await new AirQualitySource(fetch, { lat: 40, lon: -3 }, TZ).current();
    expect(fetch.urls[0]).toContain('air-quality-api.open-meteo.com');
    expect(air).toEqual({ aqi: 35, pollen: { name: 'olivo', grains: 120.5 } });
    expect(airLabel(35)).toBe('Aire: aceptable');
    expect(airLabel(10)).toBe('Aire: bueno');
    expect(pollenLabel(air.pollen!)).toBe('Polen: alto (olivo)');
    expect(uvLabel(7.4)).toBe('UV 7 · alto');
  });

  it('sin polen (todo null o casi cero) no hay polen', () => {
    expect(toAirQuality({ european_aqi: 12, grass_pollen: null, olive_pollen: 0.3 })).toEqual({ aqi: 12 });
  });
});

describe('fase lunar', () => {
  it('acierta fechas conocidas', () => {
    expect(moonPhase({ year: 2000, month: 1, day: 6 })).toBe('Luna nueva');
    expect(moonPhase({ year: 2024, month: 4, day: 8 })).toBe('Luna nueva');
    expect(moonPhase({ year: 2024, month: 4, day: 15 })).toBe('Cuarto creciente');
    expect(moonPhase({ year: 2024, month: 4, day: 23 })).toBe('Luna llena');
    expect(moonPhase({ year: 2024, month: 4, day: 30 })).toBe('Cuarto menguante');
  });
});

describe('avisos de MeteoAlarm', () => {
  it('filtra por zona (nombre o código), sin verdes, y descarta caducados al componer', () => {
    const feed = meteoAlarmFeed().warnings;
    expect(toWarnings(feed, 'zona de ejemplo')).toHaveLength(3); // amarillo, naranja y el caducado; sin el verde ni la otra zona
    expect(toWarnings(feed, 'ES999')).toHaveLength(3);
    expect(toWarnings(feed, 'Zona inexistente')).toEqual([]);
    expect(currentWarnings(toWarnings(feed, 'ES999'), NOW, TZ)).toEqual([
      { level: 'orange', title: 'Aviso naranja · Viento', timeLabel: 'Hasta las 20:00' },
      { level: 'yellow', title: 'Aviso amarillo · Lluvias', timeLabel: 'Hoy, de 10:00 a 14:00' },
    ]);
  });

  it('lee el feed y falla si la forma no es la esperada', async () => {
    const ok = await new MeteoAlarm(fakeFetch(() => ({ body: meteoAlarmFeed() })), 'ES999').warnings();
    expect(ok).toHaveLength(3);
    await expect(new MeteoAlarm(fakeFetch(() => ({ body: { nada: 1 } })), 'ES999').warnings()).rejects.toThrow('inesperada');
  });
});
