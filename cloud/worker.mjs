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
  try{
    const auth=await verifyAuthenticationResponse({response:assertion,expectedChallenge:challenge,
      expectedOrigin:site,expectedRPID:new URL(site).hostname,requireUserVerification:true,
      credential:{id:assertion.id,publicKey:bytes(key),counter:0}});
    if(!auth.verified)return reply({},403);
  }catch{return reply({},403);}
  const fingerprint=Array.from((await hash(key)).slice(0,10),b=>b.toString(16).padStart(2,'0')).join('');
  const permit=await loadPermit();
  if(!permit||permit.channel!==channel||permit.fingerprint!==fingerprint||permit.revision!==revision)return reply({},403);
  // D1 serializes this single insert. Old challenges cannot overwrite or skip a revision.
  const result=await db.prepare('INSERT INTO history(channel,seq,cipher) SELECT ?1,?2,?3 WHERE ?2=1+(SELECT COALESCE(MAX(seq),0) FROM history WHERE channel=?1)').bind(channel,seq,cipher).run();
  return result.meta.changes===1?reply({seq}):reply({},409);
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
    if(request.method==='POST' && url.pathname==='/v1' && request.headers.get('Content-Type')==='application/json'){
      if(Number(request.headers.get('Content-Length')||Infinity)>920000)return reply({},413);
      return await publish(await request.json(),env.DB,permit);
    }
    return reply({},404);
  }catch{return reply({},503);}
}};
