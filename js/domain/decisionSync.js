// The administrator controls the register and the optional, isolated writer.
// Separate GitHub Contents files with compare-and-swap. No retry over a newer revision.
import {readMobile,sendMobile} from './mobileChief.js';
import {encrypt,decrypt,bytesToBase64,base64ToBytes} from '../persistence/crypto.js';
import {get,put,STORES} from '../persistence/db.js';
import {getGroupPassword,getPublishSettings,guessRepo} from './sharedCuadrante.js';
import {loadGroupCuadrante} from './groupCuadrante.js';
import {validate,checkNext} from './decisions.js';

const key='__decisionCache1';
const encoder=new TextEncoder(), decoder=new TextDecoder();
const path='data/jefatura.enc.json';
const conflict='Hay cambios recientes. Actualiza y vuelve a comprobar el saldo.';
const empty=()=>({version:1,events:[],link:null});
export const validRepo=s=>typeof s==='string' && /^[a-z\d][a-z\d-]{0,38}\/[a-z\d][a-z\d._-]{0,99}$/i.test(s);
function home(){
  const {owner,repo}=guessRepo();
  if(!owner||!repo) throw Error('Abre CalGuard desde su dirección publicada.');
  return owner+'/'+repo;
}
async function api(repo,{token,body,branch='main'}={}){
  if(!validRepo(repo)) throw Error('Repositorio no válido.');
  const url='https://api.github.com/repos/'+repo+'/contents/'+path;
  const r=await fetch(url+(body?'':'?ref='+encodeURIComponent(branch)),{
    cache:'no-store',redirect:'error',method:body?'PUT':'GET',
    headers:{Accept:'application/vnd.github+json',...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify({...body,branch})}:{})
  });
  if(!body && r.status===404) return null;
  if(!r.ok) throw Error([409,422].includes(r.status)?conflict:'GitHub no aceptó la operación ('+r.status+'). Comprueba la conexión y los permisos.');
  return r.json();
}
async function read(repo,password,opts){
  const row=await api(repo,opts);
  if(!row) return {doc:empty(),sha:null};
  if(!row.content) throw Error('Registro incompleto.');
  const cipher=decoder.decode(base64ToBytes(row.content));
  return {doc:await decode(cipher,password),sha:row.sha,cipher};
}
async function decode(cipher,password){
  const d=JSON.parse(await decrypt(cipher.startsWith('{')?JSON.parse(cipher).cipher:cipher,password));
  if(d.version!==1||!Array.isArray(d.events)) throw Error('Registro de Jefatura incompatible.');
  d.events.forEach(validate);
  return d;
}
async function write(repo,password,token,doc,sha){
  if(!token) throw Error('Falta la autorización de escritura.');
  const inner=await encrypt(JSON.stringify(doc),password);
  const cipher=doc.link?.fingerprint?JSON.stringify({permit:{channel:doc.link.channel,fingerprint:doc.link.fingerprint,revision:doc.revision},cipher:inner}):inner;
  if(cipher.length>950000) throw Error('El historial requiere archivo antes de continuar.');
  const check=await decode(cipher,password);
  if(JSON.stringify(doc)!==JSON.stringify(check)) throw Error('No se pudo verificar el cifrado.');
  const r=await api(repo,{token,body:{message:'Actualiza registro cifrado',content:bytesToBase64(encoder.encode(cipher)),...(sha?{sha}:{})}});
  return {doc,sha:r.content.sha,cipher};
}
async function readChannel(link,password){
  if(!link)return null;
  if(!link.fingerprint)return read(link.repo,password);
  const {seq,cipher}=await readMobile(link);
  const doc=seq?await decode(cipher,password):{...empty(),channel:link.channel};
  if(doc.events.length!==seq)throw Error('Faltan decisiones. Actualiza el panel.');
  return {doc,sha:String(seq)};
}
function combine(root,remote){
  const {link}=root.doc;
  const rows=[...root.doc.events];
  if(link){
    if(!remote?.sha || remote.doc.channel!==link.channel) throw Error('No se pudo validar el registro vinculado.');
    for(const e of remote.doc.events){
      if(e.author!==link.person || e.kind==='undo'&&!remote.doc.events.some(x=>x.id===e.target&&x.kind!=='undo'&&x.person===e.person)) throw Error('Autor o reversión no válidos.');
      rows.push(e);
    }
  }
  return {events:rows.sort((a,b)=>a.at.localeCompare(b.at)),link,rev:[root.sha,remote?.sha].join(':')};
}
let pending=Promise.resolve();
function serial(fn){const job=pending.then(fn);pending=job.catch(()=>{});return job;}
async function remember(root,remote,password){
  const result=combine(root,remote);
  result.rootVersion=root.doc.revision;
  const value=await encrypt(JSON.stringify(result),password);
  await put(STORES.CONFIG,{key,value});
  return result;
}
export async function savedDecisions(){
  const password=await getGroupPassword(), raw=(await get(STORES.CONFIG,key))?.value;
  return raw&&password?JSON.parse(await decrypt(raw,password)):null;
}
export function receiveDecisions(){
  return serial(async()=>{
    const password=await getGroupPassword();
    if(!password) return null;
    const r=await fetch('./'+path+'?t='+Date.now(),{cache:'no-store'});
    if(r.status===404) {
      if((await get(STORES.CONFIG,key))?.value) throw Error('No se encuentra el registro.');
      return null;
    }
    if(!r.ok) throw Error('Sin conexión con Jefatura.');
    const cipher=await r.text();
    const doc=await decode(cipher,password);
    const cached=await savedDecisions().catch(()=>null);
    if(cached && (cached.rootVersion||0)>doc.revision) return cached;
    if(doc.link && !(await loadGroupCuadrante())?.fichas?.[doc.link.person]?.values?.jefatura)
      throw Error('Desvincula el acceso de edición anterior.');
    const remote=await readChannel(doc.link,password);
    const result=combine({doc,sha:doc.revision},remote);
    result.rootVersion=doc.revision;
    if(cached && result.rev===cached.rev) return cached;
    if(cached?.events.some(e=>!result.events.some(x=>x.id===e.id && JSON.stringify(x)===JSON.stringify(e)))) throw Error('Registro incompleto. Se conserva la última copia.');
    await put(STORES.CONFIG,{key,value:await encrypt(JSON.stringify(result),password)});
    return result;
  });
}
export async function initChannel(repo,token){
  const password=await getGroupPassword();
  if(!password||!validRepo(repo)||repo.toLowerCase()===home().toLowerCase()) throw Error('Usa un repositorio público independiente y la contraseña del grupo.');
  if((await read(repo,password)).sha) throw Error('Ese registro ya existe. El administrador puede vincularlo.');
  await write(repo,password,token,{...empty(),channel:crypto.randomUUID()},null);
}
export function commitDecision({event,admin,token,person,link,rev}){
  return serial(async()=>{
    const pass=await getGroupPassword(), repo=home();
    if(!pass) throw Error('Falta la contraseña del grupo.');
    const cfg=admin?await getPublishSettings():null;
    if(admin && (!cfg?.token || (cfg.owner+'/'+cfg.repo).toLowerCase()!==repo.toLowerCase() || (cfg.branch||'main')!=='main')) throw Error('Desbloquea la publicación del administrador en la rama main.');
    let root=await read(repo,pass,{token:cfg?.token});
    const d=root.doc;
    let remote=await readChannel(d.link,pass);
    const now=combine({doc:d,sha:d.revision},remote);
    if((rev||':')!==now.rev) throw Error(conflict);
    const cached=await savedDecisions();
    if(cached && cached.rev!==now.rev) throw Error(conflict);
    const isChief=async p=>(await loadGroupCuadrante())?.fichas?.[p]?.values?.jefatura===true;
    if(link!==undefined){
      if(!admin) throw Error('Solo el administrador puede vincular.');
      if(link?.fingerprint){
        if(d.link || !/^[a-f0-9]{20}$/.test(link.fingerprint)||!await isChief(link.person)) throw Error('Revisa el código del móvil y el permiso de Jefatura.');
        d.link={person:link.person,fingerprint:link.fingerprint,channel:crypto.randomUUID()};
        remote=await readChannel(d.link,pass);
      }else if(link){
        if(d.link || !validRepo(link.repo)||link.repo.toLowerCase()===repo.toLowerCase()||!await isChief(link.person)) throw Error('Comprueba el repositorio y la ficha de Jefatura.');
        remote=await read(link.repo,pass);
        if(!remote.sha||!remote.doc.channel||remote.doc.events.length) throw Error('Vincula un registro vacío inicializado por Jefatura.');
        d.link={...link,channel:remote.doc.channel};
      }else{
        d.events=now.events;
        d.link=null;
        remote=null;
      }
    }else{
      if(!admin && (!person||(!d.link?.fingerprint&&!token)||d.link?.person!==person||!await isChief(person))) throw Error('Jefatura sin vincular o sin permiso.');
      const e={...event,author:admin?'Administración':person};
      checkNext(now.events,e);
      if(!admin && e.kind==='undo'&&!remote.doc.events.some(x=>x.id===e.target)) throw Error('Solo Administración puede revertir este ajuste.');
      (admin?d:remote.doc).events.push(e);
    }
    if(admin){
      d.revision=(d.revision||0)+1;
      root=await write(repo,pass,cfg.token,d,root.sha);
    }else if(d.link.fingerprint){
      const seq=Number(remote.sha)+1;
      const cipher=await encrypt(JSON.stringify(remote.doc),pass);
      if(cipher.length>900000)throw Error('Pide al administrador que archive el historial.');
      await sendMobile(d.link,seq,d.revision,cipher);
      remote.sha=String(seq);
    }else remote=await write(d.link.repo,pass,token,remote.doc,remote.sha);
    return remember({doc:d,sha:d.revision},remote,pass);
  });
}
