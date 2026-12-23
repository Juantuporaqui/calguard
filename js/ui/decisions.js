import {device,register,endpoint} from '../domain/mobileChief.js';
import {encrypt,decrypt} from '../persistence/crypto.js';
import {getGroupPassword} from '../domain/sharedCuadrante.js';
import {getState,Actions} from '../state/store.js';
import {ownProfile} from '../domain/fichas.js';
import {loadGroupCuadrante} from '../domain/groupCuadrante.js';
import {computeBalances} from '../domain/balances.js';
import {activeEvents,labels,summary,checkNext} from '../domain/decisions.js';
import {commitDecision} from '../domain/decisionSync.js';
import {formatDMY,todayISO} from '../domain/rules.js';
import {openSheet,promptDialog,confirmDialog} from './sheet.js';
import {esc} from './utils.js';

const who=()=>ownProfile(getState().profiles,getState().config.meProfileId)?.cuadranteName?.toUpperCase();
const name=s=>String(s||'').slice(0,1)+String(s||'').slice(1).toLowerCase();
const stamp=e=>new Date(e.at).toLocaleString('es-ES',{dateStyle:'short',timeStyle:'short'});
const accessToken=repo=>promptDialog({title:'Autorizar ajustes',type:'password',label:'Token exclusivo de '+repo,
  message:'Usa solo el permiso de contenido del repositorio de ajustes. No uses el token del administrador. No se guarda en CalGuard.'});
function error(e){Actions.showToast(e.name==='NotAllowedError'?'No se confirmó el desbloqueo. No se guardó nada.':e.name==='TypeError'?'No se pudo comprobar el cambio. Pulsa Actualizar antes de repetirlo.':e.message||'No se pudo publicar.',{level:'error',duration:6500});}
export function historyHTML(events=[],edit=false){
  if(!events.length)return edit?'':'<p class="sheet-hint">Sin intervenciones registradas.</p>';
  const active=new Set(activeEvents(events).map(e=>e.id));
  return '<div class="jd-history">'+[...events].reverse().map(e=>{
    const ref=events.find(x=>x.id===e.target);
    return `<article class="jd-row">
    <strong>${esc(name(e.person))} · ${esc(formatDMY(e.date))}</strong>
    <p>${esc(summary(e))}${ref?' · '+esc(summary(ref)):''}</p>
    ${e.issue?'<small>'+esc(e.issue)+'</small>':''}
    <small>${esc(e.reason)}</small>
    ${e.effect?'<p>'+esc(e.effect)+'</p>':''}
    <small>${e.proposedBy?'Propuesta de '+esc(name(e.proposedBy))+' · Aprobó ':''}${esc(name(e.author))} · ${esc(stamp(e))}${!active.has(e.id)&&e.kind!=='undo'?' · Revertido':''}</small>
    ${edit&&active.has(e.id)?'<button class="btn btn-sm" data-reverse="'+esc(e.id)+'">Revertir</button>':''}
    </article>`;
  }).join('')+'</div>';
}
export function noticeHTML(events=[]){
  const e=events.at(-1);
  if(!e)return '';
  let unread=true;
  try{unread=localStorage.getItem('jd-read-'+e.id)!=='1';}catch{}
  return `<button class="jd-notice" data-jd-notice><strong>${unread?'Nuevo · ':''}Jefatura · ${esc(name(e.proposedBy||e.author))}</strong>
    <span>${esc(summary(e))} · ${esc(formatDMY(e.date))}</span><small>Ver historial ›</small></button>`;
}
export function bindNotice(container,events){
  const b=container.querySelector('[data-jd-notice]');
  if(b)b.onclick=()=>{
    try{localStorage.setItem('jd-read-'+events.at(-1).id,'1');}catch{}
    b.querySelector('strong').textContent='Jefatura · '+name(events.at(-1).proposedBy||events.at(-1).author);
    openSheet({title:'Cambios de Jefatura',body:historyHTML(events)});
  };
}
async function run(button,fn){
  if(button.disabled)return;
  button.disabled=true;
  try{await fn();}catch(e){error(e);}finally{button.disabled=false;}
}
export async function openAccess(admin){
  const book=getState().decisionBook, link=book?.link;
  const chiefs=Object.entries((await loadGroupCuadrante())?.fichas||{}).filter(([,f])=>f.values?.jefatura===true).map(([p])=>p);
  const local=await device();
  const linked=link?.fingerprint && link.fingerprint===local?.fingerprint;
  const showCode=d=>'<p class="jd-row"><strong>'+esc(d.fingerprint.match(/.{4}/g).join(' ').toUpperCase())+'</strong>Enseña este código a Administración para que autorice tu móvil. Después pulsa Actualizar.</p>';
  openSheet({title:admin?'Autorizar móvil':'Mi móvil',body:`<div class="jd-form">
    ${!endpoint?'<p class="notice notice-warn">La publicación directa aún no está disponible. Puedes preparar una propuesta para Administración.</p>':''}
    ${admin?(link?'<p>Puede guardar cambios <strong>'+esc(name(link.person))+'</strong>. Si retiras el permiso se conservará el historial.</p>':
      '<label>Responsable<select data-chief>'+chiefs.map(p=>'<option>'+esc(p)+'</option>').join('')+'</select></label><label>Código que muestra su móvil<input data-code autocomplete="off" maxlength="28" placeholder="5 grupos de 4 caracteres"></label><p>Comprueba el código en persona antes de autorizar.</p>'):
      (linked?'<p class="jd-row">Móvil autorizado. Para guardar, confirma con tu huella, tu cara o el PIN del teléfono.</p>':
      '<p>Solo hace falta una vez. Identifícate con el desbloqueo habitual del teléfono.</p><div data-pair>'+(local?showCode(local):'')+'</div>')}
    </div>`,
    footer:admin?`<button class="btn btn-primary" data-link ${!link&&!endpoint?'disabled':''}>${link?'Retirar permiso':'Autorizar móvil'}</button>`:
      linked?'':`<button class="btn btn-primary" data-pair-btn>${local?'Crear otro código':'Vincular este móvil'}</button>`,
    onMount(root,close){
      root.querySelector('[data-pair-btn]')?.addEventListener('click',ev=>run(ev.currentTarget,async()=>{
        const d=await register();
        root.querySelector('[data-pair]').innerHTML=showCode(d);
        root.querySelector('[data-pair-btn]').hidden=true;
      }));
      root.querySelector('[data-link]')?.addEventListener('click',ev=>run(ev.currentTarget,async()=>{
        const next=link?null:{fingerprint:root.querySelector('[data-code]').value.replace(/\s/g,'').toLowerCase(),person:root.querySelector('[data-chief]').value};
        if(next&&!/^[a-f0-9]{20}$/.test(next.fingerprint))throw Error('Faltan caracteres. Copia los cinco grupos del móvil.');
        if(!await confirmDialog({title:link?'Retirar permiso':'Autorizar móvil',message:link?'Se conservarán los cambios ya recibidos.':'¿Permitir a '+name(next.person)+' guardar ajustes para el equipo?'}))return;
        const updated=await commitDecision({link:next,admin,rev:book?.rev});
        Actions.setDecisions(updated); close(); Actions.showToast('Permiso actualizado. Vuelve a abrir Jefatura.');
      }));
    }});
}
function preview(a,e){
  if(['ap','vacaciones'].includes(e.kind)){
    const prior=activeEvents(a.config.decisions).filter(x=>x.kind===e.kind&&x.date.startsWith(String(a.b.year)));
    e.base=a.b[e.kind].cupo-prior.reduce((n,x)=>n+x.amount,0);
  }
  checkNext(a.config.decisions,e);
  const next=computeBalances(a.days,a.ledger,{...a.config,decisions:[...a.config.decisions,e]},{today:a.b.today,year:a.b.year});
  const changes=[];
  for(const [key,text] of [['libres','Libres'],['ap','AP'],['vacaciones','Vacaciones']]){
    if(next[key].cupo<0)throw Error('El cupo no puede quedar por debajo de cero.');
    const before=a.b[key].disponibles, after=next[key].disponibles;
    if(before!==after) changes.push(text+' '+before+' → '+after);
  }
  return changes.join(' · ')||'Sin cambio en el saldo disponible';
}
async function send(a,e,admin,done){
  e.effect=preview(a,e);
  const person=who(),book=getState().decisionBook;
  if(!admin && (!person||person!==book?.link?.person)){
    if(!person || !(await loadGroupCuadrante())?.fichas?.[person]?.values?.jefatura)throw Error('Se necesita una ficha publicada de Jefatura.');
    const password=await getGroupPassword();
    if(!password)throw Error('Falta la contraseña del grupo.');
    const text='CG1.'+await encrypt(JSON.stringify({e,person,rev:a.rev||':'}),password);
    openSheet({title:'Propuesta para Administración',body:`<div class="jd-form">
      <p>${esc(summary(e))} · ${esc(e.effect)}</p>
      <p>Tu edición directa aún no está vinculada. Envía este código cifrado al administrador por un canal de confianza. Debe pegarlo en Jefatura → Importar propuesta. El saldo seguirá igual hasta que lo apruebe.</p>
      <textarea readonly rows="3" aria-label="Código cifrado">${esc(text)}</textarea></div>`,
      footer:'<button class="btn btn-primary" data-copy>Copiar código</button>',
      onMount(root){root.querySelector('[data-copy]').onclick=async()=>{
        try{await navigator.clipboard.writeText(text);Actions.showToast('Código copiado');}
        catch{root.querySelector('textarea').select();Actions.showToast('Copia el texto seleccionado.');}
      };}});
    return;
  }
  const origin=e.proposedBy?'Confirma por otro canal que '+name(e.proposedBy)+' envió la propuesta. La contraseña compartida no identifica al autor. ':'';
  if(!await confirmDialog({title:'Publicar para '+name(a.person),message:origin+formatDMY(e.date)+' · '+summary(e)+' · '+e.effect+'. Motivo visible en el grupo: '+e.reason,confirmLabel:'Guardar para todos'})) return;
  const token=admin||book.link.fingerprint?null:await accessToken(book.link.repo);
  if(!admin&&!book.link.fingerprint&&!token)return;
  if(getState().locked)return;
  const result=await commitDecision({event:e,admin,token:token?.trim(),person,rev:a.rev});
  Actions.setDecisions(result);
  done();
  Actions.showToast('Guardado. El equipo lo verá al actualizar.',{duration:5000});
}
export function bindHistory(root,a,admin,done){
  root.querySelectorAll('[data-reverse]').forEach(b=>b.onclick=()=>run(b,async()=>{
    const source=a.config.decisions.find(x=>x.id===b.dataset.reverse);
    const reason=await promptDialog({title:'Revertir '+summary(source),label:'Motivo de la reversión'});
    if(!reason?.trim())return;
    await send(a,{id:crypto.randomUUID(),kind:'undo',date:source.date,target:source.id,person:a.person,at:new Date().toISOString(),reason:reason.trim()},admin,done);
  }));
}
const options=dates=>dates.map(d=>'<option value="'+esc(d)+'">'+formatDMY(d)+'</option>').join('');
export function openDecision(a,admin,done){
  const year=a.b.year, today=todayISO(), first=year+'-01-01', last=year+'-12-31';
  const ch=[...new Set(a.ledger.filter(m=>m.kind==='DEBIT'&&m.category==='LIBRE'&&m.dateISO.startsWith(String(year))&&!(a.config.libresExentos||[]).includes(m.dateISO)).map(m=>m.dateISO))].sort();
  const assigned=new Set(activeEvents(a.config.decisions).filter(e=>['assign','exempt'].includes(e.kind)).map(e=>e.date));
  const available=ch.filter(d=>!assigned.has(d));
  const guards=a.guards.filter(g=>!g.cerrada&&g.used<g.total);
  const pending=guards.filter(g=>g.worked&&!g.prevYear).map(g=>g.dateISO);
  const kinds=['exempt','libres','ap','vacaciones','assign','close','review'];
  const disabled=k=>(k==='review'&&!a.issues?.length)||((k==='exempt'||k==='assign')&&!available.length)||(k==='assign'&&!guards.length)||(k==='close'&&!pending.length);
  openSheet({title:name(a.person)+' · '+year,body:`<div class="jd-form">
    <label class="field">¿Qué quieres hacer?<select data-k>${kinds.map(k=>'<option value="'+k+'" '+(disabled(k)?'disabled':'')+'>'+labels[k]+'</option>').join('')}</select></label>
    <label class="field" data-box="review">Incidencia justificada<select data-issue>${a.issues.map(x=>'<option>'+esc(x)+'</option>').join('')}</select><small>Si cambian los datos del aviso, volverá a aparecer.</small></label>
    <label class="field" data-box="ch">Día libre<select data-ch>${options(available)}</select></label>
    <label class="field" data-box="assign">Descontar de la guardia del<select data-guard>${options(guards.map(g=>g.dateISO))}</select></label>
    <label class="field" data-box="close">Guardia a cerrar<select data-close>${options(pending)}</select></label>
    <label class="field" data-box="date">Fecha de referencia<input data-date type="date" min="${first}" max="${last}" value="${today.startsWith(String(year))?today:first}"></label>
    <label class="field" data-box="amount">Días a sumar o restar<input data-amount type="number" step="0.5" min="-60" max="60" value="1"><small>Modifica el saldo anual al publicar. Los libres admiten medios días. Usa un valor negativo para descontar.</small></label>
    <label class="field">Motivo compartido<textarea data-reason required maxlength="180" rows="2" placeholder="Escribe el motivo para poder guardar"></textarea></label>
    <small>El grupo podrá leer este motivo. Evita datos privados.</small>
    <p class="sheet-hint" data-help></p><div class="jd-row" role="status" data-preview></div>
    <small>El saldo del equipo no incluye anotaciones personales.</small>
    </div>`,footer:'<button class="btn btn-primary" data-confirm>'+(admin||getState().decisionBook?.link?.person===who()?'Revisar y guardar':'Preparar propuesta cifrada')+'</button>',
    onMount(root,close){
      const field=k=>root.querySelector('[data-'+k+']'), value=k=>field(k).value;
      function build(){
        const kind=value('k'), isCH=['exempt','assign'].includes(kind), amount=['libres','ap','vacaciones'].includes(kind);
        const show={review:kind==='review',ch:isCH,assign:kind==='assign',close:kind==='close',date:!isCH&&kind!=='close',amount};
        root.querySelectorAll('[data-box]').forEach(b=>b.hidden=!show[b.dataset.box]);
        const date=value(isCH?'ch':kind==='close'?'close':'date');
        if(!date.startsWith(String(year)))throw Error('Elige una fecha del ejercicio.');
        return {id:crypto.randomUUID(),person:a.person,date,kind,reason:value('reason').trim(),at:new Date().toISOString(),
          ...(kind==='review'?{issue:value('issue')}:{}),
          ...(isCH?{note:a.days.find(d=>d.dateISO===date)?.tags.find(t=>t.type==='LIBRE')?.meta?.note||''}:{}),
          ...(amount?{amount:Number(value('amount'))}:{}),...(kind==='assign'?{guard:value('guard')}:{})};
      }
      function paint(){
        try{
          const e=build();
          field('help').textContent=({
            exempt:'El día seguirá libre y no gastará saldo.',
            libres:'Para regalar un día escribe 1. Para quitar medio día escribe −0,5.',
            ap:'El cambio afecta únicamente a los asuntos propios de '+year+'.',
            vacaciones:'El cambio afecta únicamente a las vacaciones de '+year+'.',
            assign:'El día se descontará de la guardia que elijas.',
            close:'Los días que queden por gastar de esta guardia dejarán de estar disponibles.',
            review:'El aviso se archivará sin cambiar los días.'
          })[e.kind];
          field('preview').textContent=preview(a,{...e,reason:e.reason||'Vista previa'});
          field('confirm').disabled=!e.reason;
        }catch(err){field('preview').textContent=err.message;field('confirm').disabled=true;}
      }
      root.addEventListener('input',paint);paint();
      field('confirm').onclick=ev=>run(ev.currentTarget,()=>send(a,build(),admin,()=>{close();done();}));
    }});
}

// A shared key protects the text, not the identity. Administration checks the sender
// and reconstructs the operation against the current roster before approving.
export async function importProposal(accounts,reload){
  const code=await promptDialog({title:'Importar propuesta',label:'Código cifrado recibido de Jefatura'});
  if(!code?.trim())return;
  try{
    if(!code.trim().startsWith('CG1.')||code.length>32000)throw Error('Código no válido.');
    const password=await getGroupPassword();
    if(!password)throw Error('Falta la contraseña del grupo.');
    const {e,person,rev}=JSON.parse(await decrypt(code.trim().slice(4),password));
    if(typeof person!=='string'||(await loadGroupCuadrante())?.fichas?.[person]?.values?.jefatura!==true)
      throw Error('La ficha no tiene Jefatura.');
    const year=Number(e.date.slice(0,4));
    if(!Number.isInteger(year)||year<2000||year>2099)throw Error('Ejercicio incorrecto.');
    const a=(await accounts({selectedYear:year,only:e.person}))?.find(x=>x.person===e.person);
    if(!a || (a.rev||':')!==rev)throw Error('La plantilla o el registro ha cambiado. Pide una nueva propuesta.');
    const event={id:e.id,kind:e.kind,person:a.person,date:e.date,reason:e.reason,proposedBy:person,at:new Date().toISOString()};
    if(['libres','ap','vacaciones'].includes(e.kind))event.amount=e.amount;
    if(e.kind==='undo'){
      const source=a.config.decisions.find(x=>x.id===e.target);
      if(!source)throw Error('Ajuste inexistente.');
      event.target=source.id;
      event.reason='Revertir '+summary(source)+' · '+e.reason;
    }
    if(e.kind==='review')event.issue=e.issue;
    if(['assign','exempt'].includes(e.kind)){
      const ch=a.days.find(d=>d.dateISO===e.date)?.tags.find(t=>t.type==='LIBRE');
      if(!ch || (ch.meta?.note||'')!==e.note)throw Error('El CH ha cambiado en el Excel.');
      event.note=e.note;
    }
    if(e.kind==='assign')event.guard=e.guard;
    if(['assign','close'].includes(e.kind)&&!a.guards.some(g=>g.dateISO===(event.guard||event.date)&&!g.cerrada&&g.used<g.total&&(event.kind!=='close'||g.worked)))
      throw Error('La guardia ya no está disponible.');
    await send(a,event,true,()=>reload(year));
  }catch(err){error(err);}
}
