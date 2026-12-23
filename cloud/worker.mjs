import { verifyAuthenticationResponse } from '@simplewebauthn/server';
const site='https://juantuporaqui.github.io';
const source='https://api.github.com/repos/Juantuporaqui/calguard/contents/data/jefatura.enc.json?ref=main';
const headers={'Access-Control-Allow-Origin':site,'Access-Control-Allow-Headers':'Content-Type',
  'Access-Control-Allow-Methods':'GET,POST,OPTIONS','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const reply=(data,status=200)=>Response.json(data,{status,headers});
const bytes=s=>Uint8Array.from(atob(s),x=>x.charCodeAt(0));
const hash=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
const url64=b=>btoa(String.fromCharCode(...b)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
export async function publish(data,db,loadPermit){
  const {channel,seq,key,cipher,assertion,revision}=data;
  if(!/^[a-f0-9-]{36}$/.test(channel)||!Number.isSafeInteger(seq)||seq<1||!Number.isSafeInteger(revision)||
     typeof key!=='string'||key.length>2000||typeof cipher!=='string'||cipher.length>900000||
     !/^[a-zA-Z0-9+/]+=*$/.test(cipher))return reply({},400);
  const challenge=url64(await hash(JSON.stringify(['calguard-v1',channel,seq,revision,cipher])));
  if(!await authorized(key,assertion,challenge,channel,revision,loadPermit))return reply({},403);
  // D1 serializes this single insert. Old challenges cannot overwrite or skip a revision.
  const result=await db.prepare('INSERT INTO history(channel,seq,cipher) SELECT ?1,?2,?3 WHERE ?2=1+(SELECT COALESCE(MAX(seq),0) FROM history WHERE channel=?1)').bind(channel,seq,cipher).run();
  return result.meta.changes===1?reply({seq}):reply({},409);
}
async function authorized(key,assertion,challenge,channel,revision,loadPermit){
  try{
    const auth=await verifyAuthenticationResponse({response:assertion,expectedChallenge:challenge,
      expectedOrigin:site,expectedRPID:new URL(site).hostname,requireUserVerification:true,
      credential:{id:assertion.id,publicKey:bytes(key),counter:0}});
    if(!auth.verified)return false;
  }catch{return false;}
  const fingerprint=Array.from((await hash(key)).slice(0,10),b=>b.toString(16).padStart(2,'0')).join('');
  const permit=await loadPermit();
  return permit && permit.channel===channel && permit.fingerprint===fingerprint && permit.revision===revision;
}
async function permit(){
  const r=await fetch(source,{headers:{'User-Agent':'CalGuard','Accept':'application/vnd.github.raw+json','Cache-Control':'no-cache'},cache:'no-store'});
  if(!r.ok)throw Error('authority unavailable');
  return (await r.json()).permit;
}
export default {async fetch(request,env){
  const url=new URL(request.url);
  if(request.method==='OPTIONS')return new Response(null,{headers});
  if(request.method==='GET' && url.pathname==='/health'){
    await env.DB.prepare('SELECT seq FROM history LIMIT 1').first();
    return reply({version:1});
  }
  if(request.headers.get('Origin')!==site)return reply({},403);
  try{
    if(request.method==='GET' && /^\/v1\/[a-f0-9-]{36}$/.test(url.pathname)){
      return reply(await env.DB.prepare('SELECT seq,cipher FROM history WHERE channel=? ORDER BY seq DESC LIMIT 1').bind(url.pathname.slice(4)).first()||{seq:0});
    }
    if(request.method==='POST' && url.pathname==='/mail' && request.headers.get('Content-Type')==='application/json'){
      if(Number(request.headers.get('Content-Length')||Infinity)>24000)return reply({},413);
      return await mail(await request.json(),env.DB,permit);
    }
    if(request.method==='POST' && url.pathname==='/v1' && request.headers.get('Content-Type')==='application/json'){
      if(Number(request.headers.get('Content-Length')||Infinity)>920000)return reply({},413);
      return await publish(await request.json(),env.DB,permit);
    }
    return reply({},404);
  }catch{return reply({},503);}
}};

export async function mail({action,key,assertion,secret},db,loadPermit){
  const {channel,box,kind,thread,seq,cipher,revision,at}=action;
  if(!/^[a-f0-9-]{36}$/.test(channel) || typeof box!=='string' ||
      (box!=='' && !/^[a-f0-9]{64}$/.test(box)))return reply({},400);
  const member=kind==='reply'||kind==='inbox';
  if(member){
    if(!box || typeof secret!=='string' || !await db.prepare(
      'SELECT 1 FROM mailboxes WHERE channel=? AND box=? AND secret=?'
    ).bind(channel,box,secret).first())return reply({},403);
  }else{
    if(!Number.isSafeInteger(at)||Math.abs(Date.now()-at)>180000)return reply({},403);
    const challenge=url64(await hash(JSON.stringify(['calguard-mail',action])));
    if(!await authorized(key,assertion,challenge,channel,revision,loadPermit))return reply({},403);
  }
  if(kind==='read'||kind==='inbox'){
    return inbox(db,channel,box,member);
  }
  if(!box)return reply({},400);
  if(kind==='rotate'){
    const result=await db.prepare('UPDATE mailboxes SET secret=? WHERE channel=? AND box=? AND secret=?')
      .bind(crypto.randomUUID(),channel,box,action.previous).run();
    return result.meta.changes?inbox(db,channel,!member && action.all?'':box,member):reply({},409);
  }
  const first=kind==='note'||kind==='question';
  if(!/^[a-f0-9-]{36}$/.test(thread)||!Number.isSafeInteger(seq)||seq<1||
     typeof cipher!=='string'||!cipher.length||cipher.length>12000||
     first!==(seq===1)||(!first&&!['follow','reply','close'].includes(kind)))return reply({},400);
  if(first){
    await db.prepare('INSERT OR IGNORE INTO mailboxes(channel,box,secret) VALUES(?,?,?)')
      .bind(channel,box,crypto.randomUUID()).run();
  }
  // Check the previous turn, closure and any code rotation in the same write.
  const result=await db.prepare(`INSERT INTO messages(channel,box,thread,seq,kind,cipher)
    SELECT ?1,?2,?3,?4,?5,?6 WHERE
    (?5!='reply' OR EXISTS(SELECT 1 FROM mailboxes WHERE channel=?1 AND box=?2 AND secret=?7))
    AND ?4=1+(SELECT COALESCE(MAX(seq),0) FROM messages WHERE channel=?1 AND box=?2 AND thread=?3)
    AND NOT EXISTS(SELECT 1 FROM messages WHERE channel=?1 AND box=?2 AND thread=?3 AND kind='close')`)
    .bind(channel,box,thread,seq,kind,cipher,member?secret:null).run();
  return result.meta.changes?inbox(db,channel,!member && action.all?'':box,member):reply({},409);
}

async function inbox(db,channel,box,member){
    const rows=await db.prepare(`SELECT box,thread,seq,kind,cipher,created FROM messages
      WHERE channel=? AND (?='' OR box=?) ORDER BY rowid`).bind(channel,box,box).all();
    const codes=member?[]:(await db.prepare(
      "SELECT box,secret FROM mailboxes WHERE channel=? AND (?='' OR box=?)"
    ).bind(channel,box,box).all()).results;
    return reply({rows:rows.results,codes});
}
