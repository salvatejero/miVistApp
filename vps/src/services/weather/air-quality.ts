import type { Coordinates } from '../../config';
import type { Fetch } from '../../http';
import { getJson, SourceError } from '../../http';

/** Pólenes de la API de calidad del aire de Open-Meteo (granos/m³; null fuera de temporada) → nombre es-ES. */
const POLLENS = {
  grass_pollen: 'gramíneas',
  olive_pollen: 'olivo',
  birch_pollen: 'abedul',
  alder_pollen: 'aliso',
  mugwort_pollen: 'artemisa',
  ragweed_pollen: 'ambrosía',
} as const;

export interface AirQuality {
  /** Índice europeo (EAQI), 0 o más. */
  aqi?: number;
  /** El polen más abundante ahora, si hay. */
  pollen?: { name: string; grains: number };
}

export class AirQualitySource {
  constructor(
    private readonly fetchFn: Fetch,
    private readonly place: Coordinates,
    private readonly timeZone: string,
  ) {}

  async current(): Promise<AirQuality> {
    const params = new URLSearchParams({
      latitude: String(this.place.lat),
      longitude: String(this.place.lon),
      current: `european_aqi,${Object.keys(POLLENS)}`,
      timezone: this.timeZone,
    });
    const data = (await getJson(this.fetchFn, `https://air-quality-api.open-meteo.com/v1/air-quality?${params}`)) as {
      current?: Record<string, number | null>;
    } | null;
    if (!data?.current || typeof data.current !== 'object') throw new SourceError('Respuesta de calidad del aire inesperada');
    return toAirQuality(data.current);
  }
}

export function toAirQuality(current: Record<string, number | null | undefined>): AirQuality {
  const pollens = (Object.entries(POLLENS) as Array<[keyof typeof POLLENS, string]>)
    .map(([key, name]) => ({ name, grains: current[key] ?? 0 }))
    .sort((a, b) => b.grains - a.grains);
  const top = pollens[0];
  return {
    ...(typeof current.european_aqi === 'number' ? { aqi: current.european_aqi } : {}),
    // Por debajo de 1 grano/m³ es ruido, no polen.
    ...(top && top.grains >= 1 ? { pollen: top } : {}),
  };
}

/** Niveles del índice europeo de calidad del aire. */
export const airLabel = (aqi: number): string =>
  `Aire: ${aqi <= 20 ? 'bueno' : aqi <= 40 ? 'aceptable' : aqi <= 60 ? 'moderado' : aqi <= 80 ? 'malo' : aqi <= 100 ? 'muy malo' : 'extremadamente malo'}`;

// ponytail: umbrales genéricos para cualquier especie (granos/m³); las redes aerobiológicas usan una escala por especie.
export const pollenLabel = ({ name, grains }: { name: string; grains: number }): string =>
  `Polen: ${grains < 10 ? 'bajo' : grains < 50 ? 'medio' : grains < 200 ? 'alto' : 'muy alto'} (${name})`;

/** Escala de la OMS. */
export const uvLabel = (uv: number): string =>
  `UV ${Math.round(uv)} · ${uv < 3 ? 'bajo' : uv < 6 ? 'moderado' : uv < 8 ? 'alto' : uv < 11 ? 'muy alto' : 'extremo'}`;
