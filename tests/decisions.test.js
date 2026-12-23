import {test} from 'node:test';
import assert from 'node:assert/strict';
import {computeBalances,guardsOfYear} from '../js/domain/balances.js';
import {activeEvents,adjustLedger,checkNext,decisionsFor,validate} from '../js/domain/decisions.js';
import {validRepo} from '../js/domain/decisionSync.js';
import {historyHTML} from '../js/ui/decisions.js';

const event=(kind,x={})=>({id:crypto.randomUUID(),date:'2027-01-21',at:'2027-01-22T11:00:00Z',person:'A',kind,reason:'Refuerzo',author:'B',...x});
const guard=(dateISO,sourceRef)=>({kind:'CREDIT',category:'GUARDIA',amount:5,dateISO,sourceRef});
const ledger=[guard('2027-01-04','a'),guard('2027-01-11','b'),{kind:'DEBIT',category:'LIBRE',dateISO:'2027-01-21',amount:-1,sourceRef:'a',sourceDate:'2027-01-04'}];
const calc=decisions=>computeBalances([],ledger,{decisions},{today:'2027-01-25'});
const undo=e=>event('undo',{target:e.id,date:e.date});
test('CH exento se aplica una sola vez, incluso al volver a importar, y se revierte sin alterar el origen',()=>{
 const old=structuredClone(ledger),e=event('exempt');
 assert.equal(calc([]).libres.disponibles,9);
 assert.equal(calc([e]).libres.disponibles,10);
 assert.equal(calc([e]).libres.disponibles,10);
 assert.deepEqual(calc([e,undo(e)]),calc([]));
 assert.deepEqual(ledger,old);
 assert.throws(()=>checkNext([e],event('assign',{guard:'2027-01-11'})));
 assert.throws(()=>checkNext([e,undo(e)],undo(e)));
});
test('cambio de guardia conserva el total y los movimientos originales',()=>{
 const e=event('assign',{guard:'2027-01-11'});
 const rows=guardsOfYear(ledger,2027,5,'2027-01-25',[],[e]);
 assert.deepEqual(rows.map(g=>g.used),[0,1]);
 assert.equal(calc([e]).libres.disponibles,9);
 assert.equal(ledger[2].sourceRef,'a');
 assert.equal(adjustLedger(ledger,[event('assign',{guard:'2027-01-18'})])[2],ledger[2]);
});
test('cierre solo descuenta pendientes y permite reversión',()=>{
 const e=event('close',{date:'2027-01-04'});
 assert.equal(calc([e]).libres.cerrados,4);
 assert.equal(calc([e]).libres.disponibles,5);
 assert.equal(calc([e,undo(e)]).libres.disponibles,9);
});
test('los ajustes se separan por persona y ejercicio, incluidos medios libres',()=>{
 const entries=[event('libres',{amount:0.5}),event('ap',{amount:1}),event('vacaciones',{amount:-1}),event('libres',{date:'2026-01-01',amount:1}),event('libres',{person:'B',amount:5})];
 entries.forEach(validate);
 const b=calc(decisionsFor(entries,'a'));
 assert.equal(b.libres.disponibles,9.5);assert.equal(b.ap.disponibles,9);assert.equal(b.vacaciones.disponibles,24);
 assert.throws(()=>checkNext(entries,event('ap',{amount:1})));
});
test('un ajuste anual respeta el arrastre y las notas del Excel',()=>{
 const days=['04','05'].map((dd,i)=>({dateISO:'2027-01-'+dd,tags:[{type:'AP',meta:{noteYear:i?2026:2027}}]}));
 const b=computeBalances(days,[],{carryovers:{2027:{ap:1}},decisions:[event('ap',{amount:1})]},{today:'2027-01-10'});
 assert.deepEqual(b.ap.fechas.anterior,['2027-01-05']);assert.equal(b.ap.disponibles,8);
});
test('revisiones y reversiones sin efectos contables y sin HTML incrustado',()=>{
 const e=event('review',{reason:'<img src=x>',issue:'<b>aviso</b>'});
 assert.deepEqual(calc([e]),calc([]));assert.deepEqual(activeEvents([e,undo(e)]),[]);
 assert.doesNotMatch(historyHTML([e]),/<img|<b>aviso/);
});
test('validación de cantidades, fechas y destinos',()=>{
 for(const x of [{amount:0},{amount:.5},{amount:100},{amount:1,date:'2027-02-29'},{amount:1,reason:' '}])assert.throws(()=>validate(event('ap',x)));
 assert.equal(validRepo('alguien/registro'),true);
 for(const s of ['../registro','https://example.com/abc','a/x/y','a/a?b']) assert.equal(validRepo(s),false);
});

import {officialDays,protectedDates,sharedExemptions} from '../js/domain/decisions.js';
test('un CH protegido prevalece sobre un Excel nuevo sin destruir el turno ni las notas personales',()=>{
  const grant=event('exempt');
  const raw=[{dateISO:grant.date,tags:[{type:'AP'},{type:'EVENTO',meta:{text:'Privado'}}]}];
  const before=structuredClone(raw);
  assert.deepEqual(officialDays(raw,[grant])[0].tags.map(t=>t.type),['EVENTO','LIBRE']);
  assert.equal(officialDays([],[grant])[0].dateISO,grant.date);
  assert.deepEqual(raw,before);
  assert.equal(computeBalances(raw,ledger,{decisions:[grant]},{today:'2027-01-30'}).ap.disponibles,8);
  assert.deepEqual(officialDays(raw,[grant,undo(grant)]),before);
  assert.equal(protectedDates([grant,undo(grant)]).size,0);
});
test('la asignación oficial gana a la exención personal y se conserva si se borra el CH de Excel',()=>{
  const a=event('assign',{guard:'2027-01-11'});
  const config={decisions:[a],libresExentos:[a.date]};
  assert.deepEqual(sharedExemptions(config),[]);
  assert.equal(computeBalances([],ledger.slice(0,2),config,{today:'2027-01-30'}).libres.disponibles,9);
  assert.equal(protectedDates([a]).has('2027-01-17'),true);
  assert.equal(protectedDates([a]).has('2027-01-18'),false);
});
test('cambiar el cupo personal no modifica el fijado por Jefatura y revertir recupera el original',()=>{
  for(const [kind,key] of [['ap','asuntosAnuales'],['vacaciones','vacacionesAnuales']]){
    const e=event(kind,{amount:2,base:10});
    const get=decisions=>computeBalances([],[],{[key]:20,decisions},{today:'2027-01-30'})[kind].cupo;
    assert.equal(get([e]),12);
    assert.equal(get([e,undo(e)]),20);
  }
});
