import test from "node:test";
import assert from "node:assert/strict";
import {recoverPlugin} from "../dot-messaging/scripts/plugin-recovery.mjs";

const origin="https://my-dot.alder.chatgpt.site", other="https://my-dot.birch.chatgpt.site";
const projectId="appgprj_alder", pluginId="plugin_alder", fingerprint="b".repeat(64);
const marker="private-synthetic-marker";
const plan={context:"private-owner",intent:"setup",siteApproved:true,installed:true,origin,projectId,pluginId};
const binding={plugin_id:pluginId,mcp_url:origin+"/mcp"};
const site={id:projectId,current_live_url:origin,status:"active",current_user_role:"owner",
  access_mode:"admins_only",mcp_connection:binding,description:marker};
const bound={origin,enrolled:true,fingerprint}, empty={origin,enrolled:false};
const catalog={pluginId,setupCheck:true}, partial={pluginId,room_status:undefined};
const get=["get_site",{project_id:projectId,include_mcp_connection:true}];
const scan=["discover",pluginId,{refresh:false}], refresh=["discover",pluginId,{refresh:true}];
const probe=["room_status",{setupCheck:true}], once=[get,scan,probe];

// Record even failed attempts outside the adapter's catch block. The complete
// callback trace and the entire result must match, including on a denial.
async function check(state,trace,{input=plan,sites=[site],tools=[catalog],status=bound,omit}={}) {
  const calls=[];
  const traps=Object.fromEntries(["install","connect","bind_owner","get_dot_profile","profile_status",
    "sync_dot_profile","update_site","post_message","subscribe","publish"].map(name=>
    [name,()=>{calls.push([name]);throw Error(marker);}]));
  function read(name,values) {
    let n=0;
    return async (...args)=>{
      calls.push([name,...args]);
      const value=values[Math.min(n++,values.length-1)];
      if(value instanceof Error)throw value;
      return value;
    };
  }
  const room_status=read("room_status",[status]);
  const io={...traps,get_site:read("get_site",sites),discover:read("discover",tools.map(t=>
    t && typeof t==="object" && !Array.isArray(t) && !(t instanceof Error)
      ? {...traps,room_status,...t} : t))};
  if(omit)delete io[omit];
  const result=await recoverPlugin(Object.freeze(input),io);
  assert.deepEqual(calls,trace);
  assert.deepEqual(Reflect.ownKeys(result),["state"]);
  assert.deepEqual(result,{state});
}

test("recovery reads only the selected installation and verifies a previously known full pin",async()=>{
  for(const intent of ["setup","site-only","upgrade"]){
    await check("verified",once,{input:{...plan,intent,fingerprint},sites:[{...site,current_live_url:origin+"/"}]});
    await check("compare_pin",once,{input:{...plan,intent}});
  }
});

test("a negative discovery refreshes the same Site and exact plugin once",async()=>{
  await check("verified",[get,scan,get,refresh,probe],{input:{...plan,fingerprint},tools:[partial,catalog]});
  await check("compare_pin",[get,get,refresh,probe],{sites:[{...site,mcp_connection:null},site]});
  for(const m of [null,{...binding,plugin_id:null}]){
    await check("check_publication",[get,get],{sites:[{...site,mcp_connection:m}]});
  }
});

test("a stale or partial catalog permits just one fresh context before private resume",async()=>{
  for(const freshTried of [false,true]){
    const input={...plan,freshTried},state=freshTried?"resume_private":"fresh_context";
    await check(state,freshTried?[get,refresh]:[get,scan,get,refresh],
      {input,tools:[{...partial,bindingAvailable:true}]});
    await check(state,freshTried?[get,refresh,probe]:[...once,get,refresh,probe],
      {input,status:empty,tools:[{...catalog,bindingAvailable:false}]});
  }
  await check("verified",[get,refresh,probe],{input:{...plan,fingerprint,freshTried:true}});
  await check("verify_private_enrollment",[...once,get,refresh,probe],
    {status:empty,tools:[catalog,{...catalog,bindingAvailable:true}]});
});

test("native Connect and legacy status are handoffs, never implicit connections or full status reads",async()=>{
  await check("connect_required",[get,scan],{tools:[{...catalog,connectionRequired:true}]});
  await check("connect_required",[get,scan,get,refresh],{tools:[partial,{...partial,connectionRequired:true}]});
  for(const tools of [[{pluginId}],[{...catalog,setupCheck:false}]]){
    await check("check_legacy_status",[get,scan],{tools});
  }
});

test("unbound status requires a separate private audience check even when binding is available",async()=>{
  const tools=[{...catalog,bindingAvailable:true}];
  for(const access_mode of ["admins_only","custom"]){
    await check("verify_private_enrollment",once,{sites:[{...site,access_mode}],tools,status:empty});
  }
  for(const input of [{...plan,intent:"upgrade"},{...plan,fingerprint}]){
    await check("reconcile_owner_site",once,{input,tools,status:empty});
  }
  await check("reconcile_owner_site",once,{sites:[{...site,access_mode:"public"}],tools,status:empty});
});

test("wrong owner, Site, or changed binding stops before discovery or use of a replacement",async()=>{
  for(const change of [{id:"appgprj_other"},{current_user_role:"editor"},{disabled_by:marker},{status:"inactive"},
    {current_live_url:other},{current_live_url:origin+"/admin"},{mcp_connection:{...binding,mcp_url:other+"/mcp"}},
    {mcp_connection:{...binding,mcp_url:origin+"/mcp?extra"}},{mcp_connection:{...binding,plugin_id:"plugin_other"}}]){
    const changed={...site,...change};
    await check("reconcile_owner_site",[get],{sites:[changed]});
    await check("reconcile_owner_site",[get,scan,get],{sites:[site,changed],tools:[partial]});
  }
  await check("reconcile_owner_site",[get,scan],{tools:[{...catalog,pluginId:"plugin_other"}]});
});

test("a mismatched pin, old profile or malformed projection never verifies the owner",async()=>{
  for(const status of [{...bound,origin:other},{...bound,fingerprint:"c".repeat(64)},
    {...bound,fingerprint:fingerprint.slice(1)},{origin,enrolled:true},{...bound,enrolled:"true"},
    {...bound,enrolled:false},{origin,fingerprint,mode:"primary"},{...bound,rooms:[marker]}]){
    await check("reconcile_owner_site",once,{input:{...plan,fingerprint},status});
  }
});

test("untrusted plans and noncanonical identifiers cannot invoke any callbacks",async()=>{
  for(const change of [{context:"wake"},{intent:"install"},{siteApproved:false},{siteApproved:"true"},
    {installed:false},{freshTried:1},{projectId:marker},{pluginId:marker},{fingerprint:"A".repeat(64)},
    {token:marker},{[Symbol("extra")]:true},...[origin+"/",origin+"?q=1",origin+".invalid",
      "https://dot-.alder.chatgpt.site","https://dot--one.alder.chatgpt.site",
      "https://"+"a".repeat(64)+".alder.chatgpt.site"].map(origin=>({origin}))]){
    await check("invalid",[],{input:{...plan,...change}});
  }
  const {siteApproved,...rest}=plan;
  await check("invalid",[],{input:Object.assign(Object.create({siteApproved}),rest)});
  for(const inherited of [{fingerprint},{freshTried:true}]){
    await check("invalid",[],{input:Object.assign(Object.create(inherited),plan)});
  }
});

test("recovery rejects accessor plans without evaluating approval, pin or other fields",async()=>{
  const fields={...plan,fingerprint,freshTried:true};
  let reads=0;
  for(const key of Object.keys(fields)){
    const input=Object.defineProperty({...fields},key,{get(){reads++;return fields[key];}});
    await check("invalid",[],{input});
  }
  assert.equal(reads,0);
});

test("unavailable, denied, failed or malformed observations never retry or echo private diagnostics",async()=>{
  for(const omit of ["discover","get_site"])await check("missing_capability",[],{omit});
  for(const bad of [null,[],marker,new Error(marker),{error:marker},{isError:true},{blocked:true},{success:false}]){
    await check("blocked",[get],{sites:[bad]});
    await check("blocked",[get,scan],{tools:[bad]});
    await check("blocked",once,{status:bad});
  }
  await check("blocked",[get],{sites:[{...site,mcp_connection:{...binding,error:marker}}]});
  for(const key of ["connectionRequired","setupCheck","bindingAvailable"]){
    await check("blocked",[get,scan],{tools:[{...catalog,[key]:"true"}]});
  }
  await check("blocked",[get,scan,get,refresh],{tools:[partial,new Error(marker)]});
});
