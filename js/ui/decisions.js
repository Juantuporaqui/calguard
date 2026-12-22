import {encrypt,decrypt} from '../persistence/crypto.js';
import {getGroupPassword} from '../domain/sharedCuadrante.js';
import {getState,Actions} from '../state/store.js';
import {ownProfile} from '../domain/fichas.js';
import {loadGroupCuadrante} from '../domain/groupCuadrante.js';
import {computeBalances} from '../domain/balances.js';
import {activeEvents,labels,summary,checkNext} from '../domain/decisions.js';
import {commitDecision,initChannel} from '../domain/decisionSync.js';
import {formatDMY,todayISO} from '../domain/rules.js';
import {openSheet,promptDialog,confirmDialog} from './sheet.js';
import {esc} from './utils.js';

const who=()=>ownProfile(getState().profiles,getState().config.meProfileId)?.cuadranteName?.toUpperCase();
const name=s=>String(s||'').slice(0,1)+String(s||'').slice(1).toLowerCase();
const stamp=e=>new Date(e.at).toLocaleString('es-ES',{dateStyle:'short',timeStyle:'short'});
const accessToken=repo=>promptDialog({title:'Autorizar ajustes',type:'password',label:'Token exclusivo de '+repo,
  message:'Usa solo el permiso de contenido del repositorio de ajustes. No uses el token del administrador. No se guarda en CalGuard.'});
function error(e){Actions.showToast(e.message||'No se pudo publicar.',{level:'error',duration:6500});}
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
  openSheet({title:'Acceso de edición',body:`
    <p class="sheet-hint">${admin?'Administración publica con la configuración habitual.':'Tu ficha permite consultar el equipo. Para editar hace falta un registro independiente vinculado.'}</p>
    ${link?`<p class="jd-row">${esc(name(link.person))} · ${esc(link.repo)}</p>`:`
    <ol class="jd-help"><li>Jefatura crea un repositorio público independiente en GitHub con README y rama main. Sin nombres ni datos del grupo.</li>
    <li>Crea un token limitado a ese repositorio con Contents de lectura y escritura. Inicializa aquí el registro cifrado.</li>
    <li>Administración comprueba el propietario, elige la persona y vincula el registro. Después, pulsa Actualizar.</li></ol>
    <label class="field">Repositorio de ajustes<input data-repo placeholder="usuario/repositorio" autocomplete="off"></label>
    ${admin?'<label class="field">Jefatura<select data-chief>'+chiefs.map(p=>'<option>'+esc(p)+'</option>').join('')+'</select></label>':''}
    <button class="btn" data-init>Inicializar registro independiente</button>`}
    <p class="sheet-hint">El contenido va cifrado con la contraseña del grupo. Solo la persona autorizada debe poder escribir en el registro. Cualquier miembro que conozca la clave puede leer los motivos.</p>`,
    footer:admin?`<button class="btn btn-primary" data-link>${link?'Desvincular y conservar historial':'Vincular Jefatura'}</button>`:'',
    onMount(root,close){
      const repo=()=>root.querySelector('[data-repo]').value.trim();
      root.querySelector('[data-init]')?.addEventListener('click',ev=>run(ev.currentTarget,async()=>{
        const id=repo(),token=await accessToken(id);
        if(!token)return;
        await initChannel(id,token.trim());
        Actions.showToast('Registro inicializado. Falta vincularlo en Administración.');
      }));
      root.querySelector('[data-link]')?.addEventListener('click',ev=>run(ev.currentTarget,async()=>{
        const next=link?null:{repo:repo(),person:root.querySelector('[data-chief]').value};
        if(!await confirmDialog({title:link?'Desvincular':'Vincular editor',message:link?'Se conservarán los cambios actuales y dejarán de recibirse otros nuevos.':'Quien escriba en '+next.repo+' podrá publicar ajustes como '+next.person+'. Verifica el propietario antes de continuar.'}))return;
        const updated=await commitDecision({link:next,admin,rev:book?.rev});
        Actions.setDecisions(updated); close(); Actions.showToast('Acceso actualizado. Vuelve a abrir Jefatura.');
      }));
    }});
}
function preview(a,e){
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
  if(!await confirmDialog({title:'Publicar para '+name(a.person),message:origin+formatDMY(e.date)+' · '+summary(e)+' · '+e.effect+'. Motivo visible en el grupo: '+e.reason,confirmLabel:'Publicar'})) return;
  const token=admin?null:await accessToken(book.link.repo);
  if(!admin&&!token)return;
  if(getState().locked)return;
  const result=await commitDecision({event:e,admin,token:token?.trim(),person,rev:a.rev});
  Actions.setDecisions(result);
  done();
  Actions.showToast('Ajuste publicado. El grupo lo recibirá al actualizar.',{duration:5000});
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
  const guards=a.guards.filter(g=>!g.cerrada&&g.used<g.total);
  const pending=guards.filter(g=>g.worked&&!g.prevYear).map(g=>g.dateISO);
  const kinds=['exempt','libres','ap','vacaciones','assign','close','review'];
  const disabled=k=>(k==='review'&&!a.issues?.length)||((k==='exempt'||k==='assign')&&!ch.length)||(k==='assign'&&!guards.length)||(k==='close'&&!pending.length);
  openSheet({title:name(a.person)+' · '+year,body:`<div class="jd-form">
    <label class="field">Intervención<select data-k>${kinds.map(k=>'<option value="'+k+'" '+(disabled(k)?'disabled':'')+'>'+labels[k]+'</option>').join('')}</select></label>
    <label class="field" data-box="review">Incidencia justificada<select data-issue>${a.issues.map(x=>'<option>'+esc(x)+'</option>').join('')}</select><small>Si cambian los datos del aviso, volverá a aparecer.</small></label>
    <label class="field" data-box="ch">Día libre<select data-ch>${options(ch)}</select></label>
    <label class="field" data-box="assign">Imputar a la guardia del<select data-guard>${options(guards.map(g=>g.dateISO))}</select></label>
    <label class="field" data-box="close">Guardia a cerrar<select data-close>${options(pending)}</select></label>
    <label class="field" data-box="date">Fecha de referencia<input data-date type="date" min="${first}" max="${last}" value="${today.startsWith(String(year))?today:first}"></label>
    <label class="field" data-box="amount">Días a sumar o restar<input data-amount type="number" step="0.5" min="-60" max="60" value="1"><small>Modifica el saldo anual al publicar. Los libres admiten medios días. Usa un valor negativo para descontar.</small></label>
    <label class="field">Motivo compartido<textarea data-reason maxlength="180" rows="2" placeholder="Indica el motivo sin datos sensibles"></textarea></label>
    <div class="jd-row" role="status" data-preview></div>
    <small>El Excel original se conserva. Los ajustes se aplican al grupo al sincronizar. El saldo mostrado no incluye anotaciones privadas.</small>
    </div>`,footer:'<button class="btn btn-primary" data-confirm>'+(admin||getState().decisionBook?.link?.person===who()?'Revisar y publicar':'Preparar propuesta cifrada')+'</button>',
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
