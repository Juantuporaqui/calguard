/**
 * @module domain/balances
 * Saldos anuales con contabilidad "al día". Cálculo puro, sin I/O.
 *
 * Reglas acordadas con el usuario (Policía Científica):
 *  - La contabilidad es ANUAL. Lo que se trae del año anterior se introduce a
 *    mano por año en config.carryovers[año] = { libres, ap, vacaciones, ... }.
 *  - GANAR: una guardia genera sus días cuando llega su lunes (la fecha del
 *    crédito). Antes cuenta como "por generar" y la guardia como planificada.
 *  - GASTAR: lo que se pide se descuenta YA aunque sea futuro (reservado), para
 *    no pedir de más. Vale para libres, asuntos propios y vacaciones.
 *  - Desde 2027, AP y vacaciones consumen primero el saldo pendiente, salvo nota.
 *  - FECHAS DE CORTE históricas (primerLibre / primerAP / primerVac): lo disfrutado antes
 *    de esa fecha pertenece al año anterior; se descuenta del arrastre y nunca
 *    del cupo ni de lo generado este año.
 *  - GUARDIA QUE CRUZA DE AÑO: cuenta en el año en que termina (su domingo).
 *    La del 29/12/2025 al 04/01/2026 suma sus libres a 2026.
 *  - CADUCIDAD DE LOS AP: los asuntos propios del año anterior se pueden
 *    disfrutar hasta una fecha (por defecto el 25 de marzo). Los AP hasta esa
 *    fecha gastan primero lo que se trae del año anterior; pasada la fecha, lo
 *    que quede del arrastre caduca.
 *  - ARRASTRE ESTIMADO: si no se ha indicado arrastre de libres, un libre ya
 *    disfrutado que ninguna guardia del año puede cubrir (todas las anteriores
 *    a él estaban agotadas) solo puede venir del año anterior: se cuenta como
 *    tal en vez de restarlo de lo generado este año, y el panel lo avisa.
 */

import {activeEvents,adjustLedger,sharedExemptions,officialDays,protectedQuota} from './decisions.js';
import { getWeekDates, isWeekend, todayISO } from './rules.js';
import { isWithinYearAfter, guardYear, movementYear, guardWeeksFromDays, hasFestivoRate, classifyIncWeeks, addDaysISO } from './reconcile.js';
import { eventItems, eventTitle, EVENT_KINDS } from './events.js';
import { summarizeComps } from './compensations.js';

/**
 * Arrastre manual del año anterior y fechas de corte, para un año.
 * @param {Object} config - configuración efectiva (global + perfil)
 * @param {number} year
 */
export function getCarryover(config, year) {
  const c = (config.carryovers && config.carryovers[String(year)]) || {};
  return {
    libres: toNumber(c.libres, 0),
    ap: toNumber(c.ap, 0),
    vacaciones: toNumber(c.vacaciones, 0),
    primerLibre: c.primerLibre || null,
    primerAP: c.primerAP || null,
    primerVac: c.primerVac || null,
    caducaAP: c.caducaAP || null,
    desde: c.desde || null
  };
}

/** Fecha hasta la que se pueden disfrutar los AP del año anterior (en `year`). */
export function apDeadline(config, year) {
  const own = getCarryover(config, year).caducaAP;
  if (own) return own;
  const mmdd = /^\d{2}-\d{2}$/.test(config.apPlazo || '') ? config.apPlazo : '03-25';
  return `${year}-${mmdd}`;
}

function toNumber(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Saldo de un cupo anual (AP o vacaciones) con arrastre y corte.
 * Sin arrastre ni fecha de corte indicados, lo YA disfrutado que excede el
 * cupo del año solo puede ser del año anterior (los primeros días del año):
 * se cuenta como tal (arrastre estimado) en vez de dejar el saldo en negativo.
 */
function quotaBalance({ cupo, arrastre, antes, disfrutados, planificados, pastDates = [], estimate = false, caduca = null, today = null, antesDates = [], futureDates = [], currentNotes = new Set() }) {
  const excess = Math.max(0, disfrutados + planificados - cupo);
  // only past days the previous year's allowance could still cover (until it expired)
  const coverable = [...pastDates].sort().filter(d => !currentNotes.has(d) && (!caduca || d <= caduca));
  const estimado = estimate ? Math.min(excess, disfrutados, coverable.length) : 0;
  const delCupo = disfrutados - estimado;
  const sobrante = Math.max(0, arrastre - antes);
  const caducado = Boolean(caduca && today && today > caduca);
  const arrastreRestante = caducado ? 0 : sobrante;
  return {
    cupo,
    arrastre: arrastre + estimado,
    delArrastre: antes + estimado, // disfrutados del año anterior (corte o estimado)
    arrastreRestante,
    caduca,                        // hasta cuándo vale el arrastre (AP)
    arrastreCaducado: caducado ? sobrante : 0,
    arrastreEstimado: estimado,
    estimadoFechas: coverable.slice(0, estimado),
    // qué días son de cada grupo (para enseñarlos al tocar la tarjeta)
    fechas: {
      anterior: [...antesDates, ...coverable.slice(0, estimado)].sort(),
      disfrutados: [...pastDates].sort().filter(d => !coverable.slice(0, estimado).includes(d)),
      pedidos: [...futureDates].sort()
    },
    disfrutados: delCupo,          // hasta hoy, contra el cupo del año
    planificados,                  // futuros: ya reservados
    disponibles: arrastreRestante + cupo - delCupo - planificados,
    asignados: delCupo + planificados
  };
}

/**
 * Saldos completos de un año.
 * @param {Array} days - Day records del perfil activo
 * @param {Array} ledger - movimientos del perfil activo
 * @param {Object} config - configuración efectiva
 * @param {{year?: number, today?: string}} [opts]
 */
export function computeBalances(days, ledger, config, opts = {}) {
  const today = opts.today || todayISO();
  const year = opts.year || Number(today.slice(0, 4));
  const y = String(year);
  const active = activeEvents(config.decisions);
  const changes = active.filter(e=>e.date.startsWith(y));
  const delta = k => changes.reduce((n,e)=>n+(e.kind===k ? e.amount : 0),0);
  ledger = adjustLedger(ledger,active);
  days = officialDays(days,config.decisions);
  const carry = getCarryover(config, year);
  const currentMonday = getWeekDates(today)[0];

  // ── Libres (ledger) ──
  let generados = 0, porGenerar = 0, ajustes = delta('libres');
  let libresAntes = 0, libresDisfrutados = 0, libresReservados = 0;
  const realWeeks = new Set();
  const plannedWeeks = new Set();
  let festivosHechos = 0, festivosPrevistos = 0;
  const yearCredits = [];
  const yearDebits = [];
  const reservadosFechas = [];
  const exentos = new Set(sharedExemptions(config));
  const concedidosFechas = [];
  const porConcepto = new Map();   // libres por otro motivo (juicio, elecciones…): no gastan guardias
  const prevDebits = [];           // libres de este año que compensan guardias del año anterior

  // Guards of the previous year imported from the cuadrante (with their days
  // off, also imported; or carried over by the sync): what they still owed on
  // 1 January is the automatic carry-over. Guards typed by hand don't count:
  // their days off may not be recorded.
  const yearStart = `${y}-01-01`;
  const prevCredits = ledger.filter(m => m.kind === 'CREDIT' && m.category === 'GUARDIA' && m.dateISO
    && (m.carry || m.origin === 'cuadrante') && movementYear(m) === year - 1);
  const debitOf = (d, c) => d.sourceRef === c.sourceRef && (d.sourceDate ? d.sourceDate === c.dateISO : isWithinYearAfter(c.dateISO, d.dateISO));
  const refersPrev = d => d.sourceRef && prevCredits.some(c => debitOf(d, c));

  // Carry-over: what the previous year's guards still owed, from the cuadrante
  // and its notes, whenever the cuadrante has them (it is the record of every
  // CH); the one typed by hand only without it (it was an estimate made before
  // the notes were read, and would contradict them); without either, an
  // estimate from the days no guard of this year can cover.
  const fromNotes = ledger.some(m => m.carry || m.porNota || m.concepto);
  const auto = prevCredits.length > 0 && fromNotes;
  const typedCarry = carry.libres > 0 || Boolean(carry.primerLibre);
  const manual = !auto && typedCarry;

  for (const m of ledger) {
    if (m.kind === 'DEBIT' && m.category === 'LIBRE' && m.concepto && m.dateISO?.startsWith(y) && !exentos.has(m.dateISO)) {
      if (!porConcepto.has(m.concepto)) porConcepto.set(m.concepto, []);
      porConcepto.get(m.concepto).push(m);
      continue;
    }
    if (m.kind === 'DEBIT' && m.category === 'LIBRE' && m.dateISO?.startsWith(y) && !exentos.has(m.dateISO) && refersPrev(m)) {
      prevDebits.push(m);
      continue;
    }
    if (!m.dateISO || movementYear(m) !== year) continue;
    const future = m.dateISO > today;

    if (m.kind === 'CREDIT' && m.category === 'GUARDIA') {
      if (m.festivo) {
        // festivo suelto (p. ej. la jefa): genera días pero no es una guardia
        if (future) { porGenerar += m.amount; festivosPrevistos++; } else { generados += m.amount; festivosHechos++; }
      } else if (future) { porGenerar += m.amount; plannedWeeks.add(m.dateISO); }
      else { generados += m.amount; realWeeks.add(m.dateISO); }
      yearCredits.push(m);
    } else if (m.kind === 'DEBIT' && m.category === 'LIBRE') {
      if (exentos.has(m.dateISO)) { concedidosFechas.push(m.dateISO); continue; }
      const n = Math.abs(m.amount);
      if (manual && carry.primerLibre && m.dateISO < carry.primerLibre) libresAntes += n;
      else {
        if (future) { libresReservados += n; reservadosFechas.push(m.dateISO); }
        else libresDisfrutados += n;
        yearDebits.push(m);
      }
    } else if (m.kind === 'ADJUST' || m.category === 'OTROS') {
      const signed = m.kind === 'DEBIT' ? -Math.abs(m.amount) : m.amount;
      if (signed >= 0 && future) continue; // lo que suma, solo al llegar
      ajustes += signed;
    }
  }

  const autoCarry = auto
    ? prevCredits.reduce((sum, c) => sum + Math.max(0, c.carry
      ? Number(c.carried) || 0
      : (c.amount || 0) - ledger.filter(d => d.kind === 'DEBIT' && d.category === 'LIBRE' && !d.concepto && d.dateISO < yearStart && !exentos.has(d.dateISO) && debitOf(d, c)).length), 0)
    : 0;
  const carryTotal = manual ? carry.libres : autoCarry;
  // days of the previous year's guards beyond what they owed (a guard paid
  // twice) come out of this year
  prevDebits.sort((a, b) => a.dateISO.localeCompare(b.dateISO));
  const room = Math.max(0, carryTotal - libresAntes);
  const prevCovered = prevDebits.slice(0, room);
  for (const m of prevDebits.slice(room)) {
    if (m.dateISO > today) { libresReservados++; reservadosFechas.push(m.dateISO); } else libresDisfrutados++;
    yearDebits.push(m);
  }
  libresAntes += prevCovered.length;
  const libresArrastreRestante = Math.max(0, carryTotal - libresAntes);

  // Arrastre estimado: libres ya disfrutados que no cubre ninguna guardia del año
  // (a day taken in advance against a guard still to be done is not one of them)
  const futureGuards = new Set(yearCredits.filter(c => c.dateISO > today).map(c => c.dateISO));
  const sinGuardia = (!manual && !auto)
    ? uncoveredPastDebits(yearCredits.filter(c => c.dateISO <= today), yearDebits.filter(d => !(d.sourceDate && futureGuards.has(d.sourceDate))), today)
    : [];
  const estimado = sinGuardia.length;

  const disfrutados = libresDisfrutados - estimado;
  // Compensations other than guards (juicios, elecciones…): what has been
  // granted and not yet taken adds to what can be requested
  const conceptDates = new Map();
  for (const m of ledger) {
    if (m.kind !== 'DEBIT' || m.category !== 'LIBRE' || !m.concepto || !m.dateISO || exentos.has(m.dateISO)) continue;
    if (m.dateISO < `${year - 1}-01-01` || m.dateISO > `${y}-12-31`) continue;
    if (!conceptDates.has(m.concepto)) conceptDates.set(m.concepto, []);
    conceptDates.get(m.concepto).push(m.dateISO);
  }
  const compensaciones = summarizeComps(config.compensaciones || [], conceptDates, year, today);
  const compPendientes = compensaciones.reduce((s, c) => s + c.pendientes, 0);
  const compPrevistos = compensaciones.reduce((s, c) => s + c.previstos, 0);
  // Per guard: days taken in advance against a guard still to be done are
  // covered by it (not by the guards already done), and days left on a guard
  // earlier than one already fully taken are closed (compensated in order)
  const tiles = guardTiles(ledger, year, config.diasPorGuardia ?? 5, today, [...exentos], active)
    .filter(t => !t.prevYear || auto);
  const adelantados = tiles.filter(t => !t.prevYear && !t.worked).reduce((sum, t) => sum + t.used, 0);
  const porGenerarLibres = tiles.filter(t => !t.prevYear && !t.worked).reduce((sum, t) => sum + Math.max(0, t.total - t.used), 0);
  const cerradasPrev = tiles.filter(t => t.prevYear && t.cerrada);
  const cerradasAnio = tiles.filter(t => !t.prevYear && t.cerrada);
  const cerradosPrev = cerradasPrev.reduce((sum, t) => sum + t.cerradosDias, 0);
  const arrastreAbierto = Math.max(0, libresArrastreRestante - cerradosPrev);
  const cerrados = cerradasAnio.reduce((sum, t) => sum + t.cerradosDias, 0) + Math.max(0, cerradosPrev - libresArrastreRestante);
  const disponibles = arrastreAbierto + generados + ajustes + compPendientes + adelantados - cerrados - disfrutados - libresReservados;
  const conceptos = [...porConcepto.entries()].map(([concepto, ms]) => ({
    concepto,
    fechas: ms.map(m => m.dateISO).sort(),
    compartidas: ms.filter(m => m.compartida).map(m => ({ fecha: m.dateISO, ...m.compartida }))
  }));
  const libres = {
    arrastre: carryTotal + estimado,
    delArrastre: libresAntes + estimado,
    arrastreRestante: arrastreAbierto,
    // de guardias del año anterior que ya no se deben (cerradas por orden)
    arrastreCerrado: libresArrastreRestante - arrastreAbierto,
    arrastreEstimado: estimado,
    arrastreAuto: auto,
    // carry typed by hand that is not used because the cuadrante gives it
    arrastreManualIgnorado: auto && typedCarry ? (Number(carry.libres) || 0) : null,
    delArrastreFechas: prevCovered.map(m => m.dateISO),
    porConcepto: conceptos,
    compensaciones,
    compPendientes,
    compPrevistos,
    // libres que no cubre ninguna guardia (con el arrastre ya conocido)
    sinCubrir: (manual || auto) ? yearDebits.filter(m => !m.sourceRef).map(m => m.dateISO).sort() : [],
    sinGuardia,
    generados,
    porGenerar,
    // what the guards still to be done will add (minus days already taken against them)
    porGenerarLibres,
    adelantados,
    // days left on guards earlier than one already fully taken: no longer owed
    cerrados,
    cerradas: [...cerradasPrev, ...cerradasAnio].map(t => ({ dateISO: t.dateISO, dias: t.cerradosDias, por: t.cerradaPor, prevYear: t.prevYear, festivo: t.festivo })),
    ajustes,
    disfrutados,
    reservados: libresReservados,
    reservadosFechas: reservadosFechas.sort(),
    // libres concedidos que no computan: los marcados en el calendario
    concedidosFechas: [...new Set([...(config.libresExentos || []).filter(d => d.startsWith(y)), ...concedidosFechas])].sort(),
    disponibles,
    porDisfrutar: disponibles + libresReservados
  };

  // ── AP, vacaciones y guardias (etiquetas de días) ──
  let apAntes = 0, apPasados = 0, apFuturos = 0;
  let vacAntes = 0, vacPasados = 0, vacFuturos = 0;
  const vacDates = [], apDates = [], apPastDates = [], vacPastDates = [];
  const apFutureDates = [], vacAntesDates = [], vacFutureDates = [];
  const planTagWeeks = new Set();
  // "AP 2025, 3º" / "día 22 vac 2025" in the Excel note: that day is of the previous year
  const apNoted = new Set();
  const vacNoted = new Set();
  const apCurrent = new Set(), vacCurrent = new Set();
  for (const d of days) {
    if (!d.dateISO?.startsWith(y)) continue;
    for (const t of (d.tags || [])) {
      const origin = Number(t.meta?.noteYear);
      if (origin === year && t.type === 'AP') apCurrent.add(d.dateISO);
      if (origin === year && t.type === 'VACACIONES') vacCurrent.add(d.dateISO);
      if (!origin || origin >= year) continue;
      if (t.type === 'AP') apNoted.add(d.dateISO);
      if (t.type === 'VACACIONES' && !(config.excludeWeekendsVacation && isWeekend(d.dateISO))) vacNoted.add(d.dateISO);
    }
  }

  for (const d of days) {
    if (!d.dateISO) continue;
    const inYear = d.dateISO.startsWith(y);
    // late December of the previous year can hold days of a guard that ends in this one
    if (!inYear && !d.dateISO.startsWith(`${year - 1}-12`)) continue;
    for (const t of (d.tags || [])) {
      if (!inYear && t.type !== 'GUARDIA_REAL' && t.type !== 'GUARDIA_PLAN') continue;
      if (t.type === 'AP') {
        apDates.push(d.dateISO);
      } else if (t.type === 'VACACIONES') {
        if (config.excludeWeekendsVacation && isWeekend(d.dateISO)) continue;
        vacDates.push(d.dateISO);
      } else if (t.type === 'GUARDIA_PLAN') {
        const monday = getWeekDates(d.dateISO)[0];
        if (guardYear(monday) === year && monday >= currentMonday) planTagWeeks.add(monday);
      }
    }
  }

  // Semanas de guardia desde las etiquetas (un festivo pegado no es otra guardia)
  // (a weekend day done for someone else — a swap — is not a guard of one's own)
  const ownGuardDays = days.map(d => (d.tags || []).some(t => t.meta?.cambio)
    ? { ...d, tags: d.tags.filter(t => !(t.type === 'GUARDIA_REAL' && t.meta?.cambio)) } : d);
  for (const monday of guardWeeksFromDays(ownGuardDays, { separateIsolated: hasFestivoRate(config) })) {
    if (guardYear(monday) !== year) continue;
    if (monday <= today) realWeeks.add(monday); else plannedWeeks.add(monday);
  }

  // Reserve explicit prior-year requests before assigning undated ones.
  // Keep historical cutoffs for balances closed before the 2027 transition.
  function allocate(dates, previous, current, amount, cutoff, deadline) {
    const assigned = new Set(previous);
    for (const iso of dates) {
      if (current.has(iso)) continue;
      if (year < 2027 && cutoff) {
        if (iso < cutoff) assigned.add(iso);
      } else if (assigned.size < amount && (!deadline || iso <= deadline)) {
        assigned.add(iso);
      }
    }
    return assigned;
  }
  const vacSorted = [...new Set(vacDates)].sort();
  const vacDelArrastre = allocate(vacSorted, vacNoted, vacCurrent, carry.vacaciones, carry.primerVac);
  for (const iso of vacSorted) {
    if (vacDelArrastre.has(iso)) { vacAntes++; vacAntesDates.push(iso); }
    else if (iso > today) { vacFuturos++; vacFutureDates.push(iso); }
    else { vacPasados++; vacPastDates.push(iso); }
  }
  const caducaAP = apDeadline(config, year);
  const apSorted = [...new Set(apDates)].sort();
  const apDelArrastre = allocate(apSorted, apNoted, apCurrent, carry.ap, carry.primerAP, caducaAP);
  for (const iso of apSorted) {
    if (apDelArrastre.has(iso)) apAntes++;
    else if (iso > today) { apFuturos++; apFutureDates.push(iso); }
    else { apPasados++; apPastDates.push(iso); }
  }

  for (const w of planTagWeeks) if (!realWeeks.has(w)) plannedWeeks.add(w);
  for (const w of realWeeks) plannedWeeks.delete(w);

  return {
    year,
    today,
    libres,
    ap: quotaBalance({
      cupo: protectedQuota(config,'ap',year,toNumber(config.asuntosAnuales,8)),
      arrastre: Math.max(apNoted.size, carry.ap),
      antes: apAntes,
      disfrutados: apPasados,
      planificados: apFuturos,
      pastDates: apPastDates,
      estimate: !delta('ap') && year < 2027 && carry.ap === 0 && !carry.primerAP && !apNoted.size,
      currentNotes: apCurrent,
      caduca: caducaAP,
      today,
      antesDates: [...apDelArrastre],
      futureDates: apFutureDates
    }),
    vacaciones: quotaBalance({
      cupo: protectedQuota(config,'vacaciones',year,toNumber(config.vacacionesAnuales,25)),
      arrastre: Math.max(vacNoted.size, carry.vacaciones),
      antes: vacAntes,
      disfrutados: vacPasados,
      planificados: vacFuturos,
      pastDates: vacPastDates,
      estimate: !delta('vacaciones') && year < 2027 && carry.vacaciones === 0 && !carry.primerVac && !vacNoted.size,
      currentNotes: vacCurrent,
      antesDates: vacAntesDates,
      futureDates: vacFutureDates
    }),
    guardias: {
      realizadas: realWeeks.size,
      planificadas: plannedWeeks.size,
      festivos: festivosHechos,
      festivosPrevistos,
      proximas: [...plannedWeeks].sort()
    }
  };
}

/**
 * Libres ya disfrutados (fecha ≤ hoy) que ninguna guardia del año puede
 * cubrir: se reparte cada libre, por orden de fecha, a la guardia más antigua
 * con saldo cuyo lunes no sea posterior al libre (mismo criterio que la
 * importación). Los que sobran solo pueden venir del año anterior.
 * @returns {string[]} fechas
 */
function uncoveredPastDebits(credits, debits, today) {
  const slots = credits
    .map(c => ({ date: c.dateISO, left: Math.abs(c.amount) || 0 }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const out = [];
  for (const d of [...debits].sort((a, b) => a.dateISO.localeCompare(b.dateISO))) {
    for (let i = 0; i < Math.abs(d.amount || 1); i++) {
      const slot = slots.find(c => c.left > 0 && c.date <= d.dateISO);
      if (slot) slot.left--;
      else if (d.dateISO <= today) out.push(d.dateISO);
    }
  }
  return out;
}

/**
 * Contadores "planos" (compatibilidad con la UI y exportaciones existentes).
 * Los saldos negativos se muestran como 0 aquí; el panel usa el saldo real.
 * @param {ReturnType<typeof computeBalances>} b
 */
export function countersFromBalances(b) {
  return {
    libresAcumulados: Math.max(0, b.libres.disponibles),
    libresGastados: b.libres.disfrutados + b.libres.reservados + b.libres.delArrastre,
    asuntosPropios: Math.max(0, b.ap.disponibles),
    vacaciones: Math.max(0, b.vacaciones.disponibles),
    guardiasRealizadas: b.guardias.realizadas,
    guardiasPlanificadas: b.guardias.planificadas
  };
}

/**
 * Contadores de un año (API histórica).
 * @param {Array} days
 * @param {Array} ledger
 * @param {Object} config
 * @param {number} [year]
 * @param {string} [today]
 */
export function calculateCounters(days, ledger, config, year, today) {
  const t = today || todayISO();
  return countersFromBalances(computeBalances(days, ledger, config, { year: year || Number(t.slice(0, 4)), today: t }));
}

const EVENT_LABELS = {
  GUARDIA_REAL: 'Guardia',
  GUARDIA_PLAN: 'Guardia prevista',
  LIBRE: 'Libre',
  VACACIONES: 'Vacaciones',
  AP: 'Asunto propio',
  JUICIO: 'Juicio',
  FORMACION: 'Formación',
  BAJA: 'Baja / A. familiar'
};

function daysBetween(aISO, bISO) {
  return Math.round((new Date(bISO + 'T12:00:00') - new Date(aISO + 'T12:00:00')) / 86400000);
}

/**
 * Próximos eventos agrupados en tramos (p. ej. "Vacaciones 3–28 ago").
 * Días seguidos del mismo tipo (con huecos de fin de semana) forman un tramo.
 * @param {Array} days
 * @param {string} [today]
 * @param {{limit?: number}} [opts]
 * @returns {Array<{type:string,label:string,start:string,end:string,count:number,inDays:number}>}
 */
export function upcomingEvents(days, today = todayISO(), opts = {}) {
  const limit = opts.limit || 6;
  const byType = new Map();
  for (const d of days) {
    if (!d.dateISO || d.dateISO < today) continue;
    for (const t of (d.tags || [])) {
      if (!EVENT_LABELS[t.type] || t.type === 'GUARDIA_REAL' || t.type === 'GUARDIA_PLAN') continue;
      if (!byType.has(t.type)) byType.set(t.type, []);
      byType.get(t.type).push(d.dateISO);
    }
  }

  const events = [];
  // Guards: always the whole week (Mon–Sun), stretched over a holiday stuck to
  // it — not just the days marked INC. With a rate for isolated holidays
  // (opts.separateFestivos) those show as single days.
  const { guard, isolated, attached } = classifyIncWeeks(days);
  const ranges = new Map();
  const weekRange = m => ({ start: m, end: addDaysISO(m, 6) });
  for (const m of guard) ranges.set(m, weekRange(m));
  if (!opts.separateFestivos) for (const m of isolated.keys()) ranges.set(m, weekRange(m));
  for (const a of attached.values()) {
    const r = ranges.get(a.to);
    if (!r) continue;
    if (a.dates[0] < r.start) r.start = a.dates[0];
    if (a.dates[a.dates.length - 1] > r.end) r.end = a.dates[a.dates.length - 1];
  }
  const planWeeks = new Set();
  for (const d of days) {
    if ((d.tags || []).some(t => t.type === 'GUARDIA_PLAN')) planWeeks.add(getWeekDates(d.dateISO)[0]);
  }
  for (const m of planWeeks) if (!ranges.has(m)) ranges.set(m, { ...weekRange(m), plan: true });
  for (const r of ranges.values()) {
    if (r.end < today) continue;
    events.push({
      type: r.plan ? 'GUARDIA_PLAN' : 'GUARDIA_REAL', label: r.plan ? 'Guardia prevista' : 'Guardia',
      start: r.start, end: r.end, count: 0, semana: true, inDays: daysBetween(today, r.start)
    });
  }
  if (opts.separateFestivos) {
    for (const dates of isolated.values()) {
      for (const d of dates) {
        if (d >= today) events.push({ type: 'GUARDIA_REAL', label: 'Festivo (INC)', start: d, end: d, count: 1, inDays: daysBetween(today, d) });
      }
    }
  }
  // Special events (juicio, tiro…): one entry each, with its own title
  for (const d of days) {
    if (!d.dateISO || d.dateISO < today) continue;
    for (const ev of eventItems(d.tags || [])) {
      events.push({
        type: 'EVENTO', kind: EVENT_KINDS[ev.kind] ? ev.kind : 'OTRO', label: eventTitle(ev), hora: ev.hora || '',
        lugar: ev.lugar || '', start: d.dateISO, end: d.dateISO, count: 1, inDays: daysBetween(today, d.dateISO)
      });
    }
  }
  for (const [type, dates] of byType) {
    const sorted = [...new Set(dates)].sort();
    let start = sorted[0], end = sorted[0], count = 1;
    for (let i = 1; i <= sorted.length; i++) {
      const cur = sorted[i];
      if (cur && daysBetween(end, cur) <= 3) { end = cur; count++; continue; }
      events.push({ type, label: EVENT_LABELS[type], start, end, count, inDays: daysBetween(today, start) });
      start = end = cur; count = 1;
    }
  }
  return events.sort((a, b) => a.start.localeCompare(b.start)).slice(0, limit);
}

/**
 * Days are compensated in order: once a guard has had all its days taken, an
 * earlier guard can no longer be asked for. What it still shows was taken
 * without being written down, or is no longer owed: it is closed.
 * (Days already requested against a guard stay with it.)
 * @param {Array} tiles - sorted by date, as built by guardTiles()
 * @returns {Array} the same tiles, with `cerrada` and `cerradosDias`
 */
export function orderTiles(tiles) {
  const full = tiles.filter(t => t.enjoyed >= t.total).map(t => t.dateISO).sort();
  const lastFull = full[full.length - 1] || null;
  for (const t of tiles) {
    const left = t.total - t.used;
    t.cerrada = Boolean(lastFull && t.dateISO < lastFull && t.worked && left > 0);
    t.cerradosDias = t.cerrada ? left : 0;
    // the first later guard that was taken whole
    t.cerradaPor = t.cerrada ? full.find(d => d > t.dateISO) : null;
  }
  return tiles;
}

/**
 * Every guard of the year (and last year's ones carried over), with what was
 * taken from each and the order closure applied.
 */
function guardTiles(ledger, year, daysPerGuard = 5, today = todayISO(), exentos = [], active = []) {
  const y = String(year);
  const skip = new Set(exentos);
  const debits = ledger.filter(m => m.kind === 'DEBIT' && m.category === 'LIBRE' && m.sourceRef && !m.concepto && !skip.has(m.dateISO));
  // the "G.dd/mm" ref has no year: a day off belongs to the guard it was
  // planned against (sourceDate) or, for older records, the one within the year before it
  const of = m => debits.filter(d => d.sourceRef === m.sourceRef && (d.sourceDate ? d.sourceDate === m.dateISO : isWithinYearAfter(m.dateISO, d.dateISO)));
  const tile = (m, prevYear) => {
    const mine = of(m);
    // a guard carried over from last year: days used before 1 January
    const usedBefore = prevYear
      ? (m.carry ? Math.max(0, (m.amount || daysPerGuard) - (Number(m.carried) || 0)) : mine.filter(d => d.dateISO < `${y}-01-01`).length)
      : 0;
    const thisYear = prevYear ? mine.filter(d => d.dateISO >= `${y}-01-01`) : mine;
    const pedidos = thisYear.filter(d => d.dateISO > today).map(d => d.dateISO).sort();
    const disfrutados = thisYear.filter(d => d.dateISO <= today).map(d => d.dateISO).sort();
    const used = usedBefore + thisYear.length;
    return {
      ref: m.sourceRef,
      dateISO: m.dateISO,
      total: m.amount || daysPerGuard,
      used,
      enjoyed: used - pedidos.length,          // ya disfrutados
      requested: pedidos.length,               // pedidos para más adelante
      requestedDates: pedidos,
      enjoyedDates: disfrutados,
      usedBefore,                              // del año anterior, antes del 1 de enero
      festivo: Boolean(m.festivo),
      prevYear,
      excede: used > (m.amount || daysPerGuard),
      worked: m.dateISO <= today
    };
  };
  const credits = ledger.filter(m => m.kind === 'CREDIT' && m.category === 'GUARDIA' && m.dateISO);
  const prev = credits
    .filter(m => (m.carry || m.origin === 'cuadrante') && movementYear(m) === Number(y) - 1)
    .map(m => tile(m, true));
  const tiles = orderTiles([
    ...prev,
    ...credits.filter(m => movementYear(m) === Number(y)).map(m => tile(m, false))
  ].sort((a, b) => a.dateISO.localeCompare(b.dateISO)));
  for(const t of tiles) {
    if(t.worked && !t.cerrada && t.used<t.total && active.some(e=>e.kind==='close'&&e.date===t.dateISO)){
      t.cerrada=true;
      t.byChief=true;
      t.cerradosDias=t.total-t.used;
    }
  }
  return tiles;
}

/**
 * Guardias de un año con su consumo, en orden cronológico.
 * Las del año anterior solo si aún se usan este año o les quedan días sin cerrar.
 * @param {Array} ledger
 * @param {number} year
 * @param {number} daysPerGuard
 * @param {string} [today]
 */
export function guardsOfYear(ledger, year, daysPerGuard = 5, today = todayISO(), exentos = [], decisions = []) {
  const active=activeEvents(decisions);
  return guardTiles(adjustLedger(ledger,active), year, daysPerGuard, today, sharedExemptions({libresExentos:exentos,decisions}),active)
    .filter(t => !t.prevYear || t.requested + t.enjoyedDates.length > 0 || (t.used < t.total && !t.cerrada));
}
