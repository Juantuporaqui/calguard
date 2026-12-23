import {getState} from '../state/store.js';
import {ownProfile} from '../domain/fichas.js';
import {canonicalPerson} from '../domain/groupCuadrante.js';
import {mailbox} from '../domain/mail.js';
import {formatDMY,todayISO} from '../domain/rules.js';
import {openSheet,confirmDialog} from './sheet.js';
import {esc} from './utils.js';

function me(){
  const s=getState();
  return canonicalPerson(ownProfile(s.profiles,s.config.meProfileId)?.cuadranteName,s.config.escalafonOrder);
}

export function mailButton(day=false){
  const s=getState();
  if(!s.decisionBook?.link?.fingerprint || !me() || me()===s.decisionBook.link.person)return '';
  if(day && canonicalPerson(s.activeProfile?.cuadranteName,s.config.escalafonOrder)!==me())return '';
  return '<button class="jd-notice" data-mail>Mensajes de Jefatura'+(day?' de este día':'')+' ›</button>';
}

export function bindMail(root,date){
  const button=root.querySelector('[data-mail]');
  if(!button)return;
  const person=me(), book=getState().decisionBook;
  button.onclick=()=>openMail(person,false,date);
  if(date)return;
  mailbox(book,person,false).then(async client=>{
    if(!client.linked)return;
    const {rows}=await client.read();
    const latest=new Map(rows.map(row=>[row.thread,row.kind]));
    const count=[...latest.values()].filter(kind=>kind!=='close').length;
    button.textContent='Mensajes de Jefatura · '+count+' pendientes ›';
  }).catch(()=>{button.textContent='Mensajes de Jefatura · Revisar conexión o código ›';});
}

function conversation(list,index,chief){
  const first=list[0], last=list.at(-1);
  const closed=last.kind==='close';
  const status=closed?'Resuelto':last.kind==='reply'?'Respuesta recibida · Pendiente de Jefatura':'Pendiente';
  return `<article class="jd-row">
    <strong>${esc(first.person)} · ${esc(first.date?formatDMY(first.date):'Fecha desconocida')}</strong>
    <small>${first.kind==='note'?'Nota':'Aclaración'} · ${status}</small>
    ${list.map(m=>`<p><b>${m.kind==='reply'?esc(first.person):'Jefatura'}</b> · <small>${new Date(m.created.replace(' ','T')+'Z').toLocaleString('es-ES')}</small></p>
      <p class="mail-text">${esc(m.text)}</p>`).join('')}
    ${closed?'':`<textarea maxlength="1000" rows="2" aria-label="Respuesta" placeholder="Escribe tu respuesta"></textarea>
      <button class="btn" data-reply="${index}">Responder</button>
      ${chief?'<button class="btn btn-primary" data-resolve="'+index+'">Marcar como resuelto</button>':''}`}
    </article>`;
}

export function openMail(person='',chief=true,date=''){
  const book=getState().decisionBook;
  const title=chief?(person?'Mensajes · '+person:'Mensajes de la plantilla'):'Jefatura · '+(date?formatDMY(date):person);
  openSheet({title,body:`<div class="jd-form">
    <div data-status role="status" tabindex="-1"></div>
    <div data-content class="jd-form"></div>
    <button class="btn" data-refresh>Actualizar</button></div>`,
    onMount(root){
      const find=q=>root.querySelector(q);
      const content=find('[data-content]'),status=find('[data-status]');
      let client,busy=false;
      async function run(fn){
        if(busy)return;
        busy=true;
        status.textContent='Un momento…';
        content.inert=true;
        try{
          await fn();
          status.textContent='';
        }catch(e){
          status.textContent=e.name==='NotAllowedError'?'Desbloqueo cancelado.':
            e instanceof TypeError || e.name==='TimeoutError'?'Comprueba la conexión y pulsa Actualizar antes de repetir.':e.message;
          status.focus();
        }finally{
          busy=false;
          content.inert=false;
        }
      }
      async function show({rows,codes}){
        const lists=(await client.threads(rows)).filter(list=>!date||list[0].date===date);
        const pending=lists.filter(list=>list.at(-1).kind!=='close').length;
        const code=codes.find(c=>c.box===client.box)?.secret;
        content.innerHTML=`
          ${chief&&person?`<label>Día del cuadrante<input type="date" data-date value="${todayISO()}" required></label>
            <label>Mensaje para ${esc(person)}<textarea data-text maxlength="1000" rows="3" placeholder="¿A qué guardia corresponde este libre?"></textarea></label>
            <button class="btn btn-primary" data-question>Pedir aclaración</button>
            <button class="btn" data-note>Dejar una nota</button>
            ${code?`<details><summary>Código personal de ${esc(person)}</summary>
              <p>Envíalo solo a ${esc(person)} por privado. Se pega una vez en Mensajes de Jefatura.</p>
              <input readonly value="${esc(code)}" aria-label="Código personal">
              <button class="btn" data-copy>Copiar código</button>
              <button class="btn" data-rotate>Cambiar código</button></details>`:
            '<small>Al enviar el primer mensaje aparecerá el código personal. Compártelo con este compañero.</small>'}`:
          !chief?'<button class="btn btn-sm" data-change>Introducir otro código</button>':''}
          <strong>${pending} pendientes · ${lists.length-pending} resueltos</strong>
          ${lists.map((list,i)=>conversation(list,i,chief)).join('')}`;
        find('[data-change]')?.addEventListener('click',pair);
        const copy=find('[data-copy]');
        if(copy)copy.onclick=()=>run(async()=>{
          await navigator.clipboard.writeText(code);
          copy.textContent='Copiado';
        });
        if(code)find('[data-rotate]').onclick=()=>run(async()=>{
          if(await confirmDialog({title:'Cambiar código',message:'El código anterior dejará de funcionar. Pasa el nuevo a '+person+'.'}))await show(await client.rotate(code));
        });
        for(const kind of ['question','note']){
          find('[data-'+kind+']')?.addEventListener('click',()=>run(async()=>{
            const day=find('[data-date]'),text=find('[data-text]').value.trim();
            if(!day.checkValidity()||!text)throw Error('Elige el día y escribe el mensaje.');
            await show(await client.send(kind,text,day.value));
            const details=find('details');
            if(!code && details)details.open=true;
          }));
        }
        for(const button of root.querySelectorAll('[data-reply],[data-resolve]')){
          button.onclick=()=>run(async()=>{
            const close=button.hasAttribute('data-resolve');
            const last=lists[button.dataset.resolve??button.dataset.reply].at(-1);
            const text=button.parentElement.querySelector('textarea').value.trim();
            if(close){
              if(!await confirmDialog({title:'¿Marcar como resuelto?',message:'Se cerrará la conversación del '+formatDMY(last.date)+' de '+last.person+'.'+(text?' Se enviará también el texto escrito.':'')}))return;
            }else if(!text)throw Error('Escribe la respuesta.');
            await show(await client.send(close?'close':chief?'follow':'reply',text||'Resuelto por Jefatura.',last.date,last));
          });
        }
      }
      function pair(){
        content.innerHTML='<label>Pega el código personal que te ha dado Jefatura<input data-secret autocomplete="off"></label><button class="btn btn-primary" data-enter>Abrir mis mensajes</button>';
        find('[data-enter]').onclick=()=>run(async()=>show(await client.read(find('[data-secret]').value.trim())));
      }
      function refresh(){
        return run(async()=>{
          if(!book?.link?.fingerprint)throw Error('Primero autoriza el móvil en Jefatura.');
          client=await mailbox(book,person,chief);
          if(!chief&&!client.linked)return pair();
          if(!chief && !content.children.length)pair();
          await show(await client.read());
        });
      }
      find('[data-refresh]').onclick=refresh;
      refresh();
    }
  });
}
