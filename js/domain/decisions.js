/** Shared accounting decisions are an overlay. Never write into personal settings or original days. */
export const labels = Object.freeze({
  exempt: 'CH concedido sin descuento', libres: 'Ajuste de libres',
  ap: 'Ajuste de asuntos propios', vacaciones: 'Ajuste de vacaciones',
  assign: 'Asignación de CH a guardia', close: 'Cierre de guardia',
  review: 'Incidencia revisada', undo: 'Reversión'
});
export function validDate(s) {
  return typeof s === 'string' && /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
}
export function validate(e) {
  if (!e || !Object.hasOwn(labels,e.kind) || !validDate(e.date) ||
      typeof e.id !== 'string' || !/^[a-f0-9-]{36}$/.test(e.id) ||
      !Number.isFinite(Date.parse(e.at)) || typeof e.person !== 'string' || !e.person ||
      typeof e.reason !== 'string' || !e.reason.trim() || e.reason.length > 180 ||
      (e.kind === 'assign' && !validDate(e.guard)) ||
      (e.kind==='review' && (typeof e.issue!=='string'||!e.issue.trim())) ||
      (e.kind === 'undo' && typeof e.target !== 'string') ||
      (['libres','ap','vacaciones'].includes(e.kind) &&
        (!Number.isFinite(e.amount) || !Number.isInteger(e.amount*(e.kind==='libres'?2:1)) || !e.amount || Math.abs(e.amount)>60)))
    throw Error('Ajuste no válido. Revisa la fecha, la cantidad y el motivo.');
}
export function activeEvents(events = []) {
  const removed = new Set(events.filter(e=>e.kind==='undo').map(e=>e.target));
  return events.filter(e=>e.kind!=='undo' && !removed.has(e.id));
}
export function checkNext(events,e) {
  validate(e);
  const active = activeEvents(events);
  if (events.some(x=>x.id===e.id)) throw Error('Este cambio ya está registrado.');
  if(e.kind==='undo') {
    if (!active.some(x=>x.id===e.target && x.person===e.person && x.date===e.date))
      throw Error('El ajuste ya no está activo.');
    return;
  }
  const ch = k => ['exempt','assign'].includes(k);
  if(active.some(x=>x.person===e.person && x.date===e.date &&
    ((ch(x.kind)&&ch(e.kind)) || (x.kind===e.kind && (e.kind==='review'?x.issue===e.issue:x.amount===e.amount)))))
    throw Error('Ya hay una decisión equivalente para ese día. Revísala o reviértela primero.');
}
export function decisionsFor(events,person) {
  return (events || []).filter(e=>e.person===String(person||'').trim().toUpperCase());
}
export function adjustLedger(ledger,events) {
  const assignments = events.filter(e=>e.kind==='assign');
  if(!assignments.length) return ledger;
  return ledger.map(m=>{
    if(m.kind!=='DEBIT'||m.category!=='LIBRE') return m;
    const a=assignments.find(e=>e.date===m.dateISO);
    const g=a && ledger.find(c=>c.kind==='CREDIT'&&c.category==='GUARDIA'&&c.dateISO===a.guard);
    if(!g) return m;
    return {...m,sourceRef:g.sourceRef,sourceDate:g.dateISO,concepto:null,compartida:null,porNota:true};
  });
}
export function sharedExemptions(config) {
  return [...new Set([...(config.libresExentos||[]), ...activeEvents(config.decisions).filter(e=>e.kind==='exempt').map(e=>e.date)])];
}
export function summary(e) {
  return labels[e.kind]+(e.amount ? ' '+(e.amount>0?'+':'')+e.amount : '')+
    (e.kind==='assign'?' → '+e.guard.split('-').reverse().join('/'):'');
}
