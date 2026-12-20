const SYNODIC_DAYS = 29.530588853;
/** Luna nueva conocida: 6 de enero de 2000, 18:14 UTC. */
const NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);
const PHASES = ['Luna nueva', 'Luna creciente', 'Cuarto creciente', 'Gibosa creciente', 'Luna llena', 'Gibosa menguante', 'Cuarto menguante', 'Luna menguante'];

/** Fase lunar del día civil (a mediodía UTC), con el periodo sinódico medio: error de horas, de sobra para 8 fases. */
export function moonPhase({ year, month, day }: { year: number; month: number; day: number }): string {
  const age = (((Date.UTC(year, month - 1, day, 12) - NEW_MOON) / 86_400_000) % SYNODIC_DAYS + SYNODIC_DAYS) % SYNODIC_DAYS;
  return PHASES[Math.round((age / SYNODIC_DAYS) * 8) % 8]!;
}
