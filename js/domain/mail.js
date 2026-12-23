import {endpoint,signMail} from './mobileChief.js';
import {getGroupPassword} from './sharedCuadrante.js';
import {deriveKey,bytesToBase64,base64ToBytes} from '../persistence/crypto.js';
import {get,put,STORES} from '../persistence/db.js';

const encoder=new TextEncoder();
function params(iv,{box,thread,seq,kind}){
  return {name:'AES-GCM',iv,additionalData:encoder.encode(JSON.stringify([box,thread,seq,kind]))};
}

export async function mailbox(book,person,chief){
  const {link,rootVersion}=book;
  const channel=link.channel;
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(channel+':'+person));
  const box=person?Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join(''):'';
  const slot='__mail_'+box;
  let secret=chief?null:(await get(STORES.CONFIG,slot))?.value;
  let key;
  async function mailKey(){
    if(!key){
      const password=await getGroupPassword();
      if(!password)throw Error('Falta la contraseña del grupo.');
      key=await deriveKey(password,encoder.encode('calguard-mail:'+channel));
    }
    return key;
  }
  async function request(fields,code=secret){
    const action={channel,box,revision:rootVersion,at:Date.now(),...fields};
    const auth=chief?await signMail(link,action):{secret:code};
    const r=await fetch(endpoint+'/mail',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action,...auth}),signal:AbortSignal.timeout(15000)});
    if(r.status===403)throw Error(chief?'Actualiza Jefatura y comprueba la autorización del móvil.':'Comprueba el código personal con Jefatura.');
    if(r.status===409)throw Error('La conversación ha cambiado. Copia tu texto y pulsa Actualizar.');
    if(!r.ok)throw Error('No se pudo confirmar la operación. Pulsa Actualizar.');
    return r.json();
  }
  async function read(code){
    const result=await request({kind:chief?'read':'inbox'},code);
    if(code && !chief){
      await put(STORES.CONFIG,{key:slot,value:code});
      secret=code;
    }
    return result;
  }
  async function send(kind,text,date,last){
    const thread=last?.thread||crypto.randomUUID();
    const seq=(last?.seq||0)+1;
    const target=last?.box||box;
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const data=encoder.encode(JSON.stringify({date,text,person:last?.person||person}));
    const encrypted=await crypto.subtle.encrypt(params(iv,{box:target,thread,seq,kind}),await mailKey(),data);
    const cipher=bytesToBase64(new Uint8Array([...iv,...new Uint8Array(encrypted)]));
    return request({kind,thread,seq,cipher,box:target,all:!box});
  }
  return {box,linked:!!secret,read,send,threads:async rows=>threads(rows,await mailKey()),rotate:previous=>request({kind:'rotate',previous})};
}

async function threads(rows,key){
  const groups=new Map();
  for(const row of rows){
    const id=row.box+row.thread;
    if(!groups.has(id))groups.set(id,[]);
    const list=groups.get(id);
    let message;
    try{
      const bytes=base64ToBytes(row.cipher);
      const data=await crypto.subtle.decrypt(params(bytes.slice(0,12),row),key,bytes.slice(12));
      message=JSON.parse(new TextDecoder().decode(data));
      if(typeof message.text!=='string')throw Error();
    }catch{
      message={text:'No se pudo leer este mensaje.',date:'',person:'Desconocido'};
    }
    const {date,person}=list[0]||message;
    list.push({...row,date,text:message.text,person});
  }
  return [...groups.values()].reverse().sort((a,b)=>Number(a.at(-1).kind==='close')-Number(b.at(-1).kind==='close'));
}
