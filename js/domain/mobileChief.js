import {get,put,STORES} from '../persistence/db.js';
import {bytesToBase64,base64ToBytes} from '../persistence/crypto.js';

export const endpoint='https://calguard-jefatura.calguard.workers.dev';
const slot='__chiefPasskey';
const hash=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
const encode=b=>bytesToBase64(new Uint8Array(b));
const url64=b=>encode(b).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
export async function device(){
  return (await get(STORES.CONFIG,slot))?.value;
}
export async function register(){
  if(!window.PublicKeyCredential)throw Error('Abre CalGuard en Safari o Chrome y activa el bloqueo de pantalla.');
  const c=await navigator.credentials.create({publicKey:{
    rp:{name:'CalGuard · Jefatura',id:location.hostname},
    user:{id:crypto.getRandomValues(new Uint8Array(32)),name:'Jefatura',displayName:'CalGuard · Jefatura'},
    challenge:crypto.getRandomValues(new Uint8Array(32)),
    pubKeyCredParams:[{type:'public-key',alg:-7}],
    authenticatorSelection:{userVerification:'required',authenticatorAttachment:'platform',residentKey:'preferred'},
    timeout:90000,attestation:'none'
  }});
  const data=new Uint8Array(c.response.getAuthenticatorData());
  if(!(data[32]&64)||!(data[32]&4))throw Error('No se pudo verificar el desbloqueo del teléfono.');
  const key=encode(data.slice(55+new DataView(data.buffer).getUint16(53)));
  const fingerprint=Array.from((await hash(key)).slice(0,10),b=>b.toString(16).padStart(2,'0')).join('');
  const value={id:encode(c.rawId),key,fingerprint};
  await put(STORES.CONFIG,{key:slot,value});
  return value;
}
export async function readMobile(link){
  if(!endpoint)throw Error('El servicio de Jefatura aún no está activado.');
  const r=await fetch(endpoint+'/v1/'+link.channel,{cache:'no-store',signal:AbortSignal.timeout(12000)});
  if(!r.ok)throw Error('No hay conexión con Jefatura. Se mantiene la última copia.');
  return r.json();
}
export async function sendMobile(link,seq,revision,cipher){
  const d=await device();
  if(!endpoint||!d||d.fingerprint!==link.fingerprint)throw Error('Vincula este móvil desde Jefatura antes de guardar.');
  const challenge=await hash(JSON.stringify(['calguard-v1',link.channel,seq,revision,cipher]));
  const assertion=await sign(d,challenge);
  const r=await fetch(endpoint+'/v1',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({channel:link.channel,seq,revision,key:d.key,cipher,assertion})});
  if(r.status===409)throw Error('Otra persona guardó antes. Actualiza el panel y revisa el saldo.');
  if(r.status===403)throw Error('Este móvil ya no está autorizado o hay cambios nuevos. Pulsa Actualizar.');
  if(!r.ok||(await r.json()).seq!==seq)throw Error('No se pudo confirmar el cambio. Pulsa Actualizar antes de repetirlo.');
}

export async function signMail(link,action){
  const d=await device();
  if(!d || d.fingerprint!==link.fingerprint)throw Error('Usa el móvil autorizado de Jefatura.');
  const challenge=await hash(JSON.stringify(['calguard-mail',action]));
  return {key:d.key,assertion:await sign(d,challenge)};
}
async function sign(d,challenge){
  const c=await navigator.credentials.get({publicKey:{challenge,userVerification:'required',timeout:90000,
    allowCredentials:[{type:'public-key',id:base64ToBytes(d.id)}]}});
  const a=c.response;
  return {id:c.id,rawId:url64(c.rawId),type:c.type,clientExtensionResults:c.getClientExtensionResults(),
    response:{clientDataJSON:url64(a.clientDataJSON),authenticatorData:url64(a.authenticatorData),signature:url64(a.signature),
      ...(a.userHandle?{userHandle:url64(a.userHandle)}:{})}};
}
