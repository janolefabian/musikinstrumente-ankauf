import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
const source = await readFile(new URL("../public/js/lead-wizard.js",import.meta.url),"utf8");

class Element {
  constructor(){this.children=[];this.nodes=new Map();this.style={};this.dataset={};this.classList={toggle(){}};this.parentElement={setAttribute(){}};this.listeners={};this.isConnected=true;}
  querySelector(s){if(!this.nodes.has(s))this.nodes.set(s,new Element());return this.nodes.get(s);}
  querySelectorAll(){return [];}
  set innerHTML(html){this.html=html;this.nodes.clear();}
  get firstChild(){return this.children[0];}
  appendChild(n){this.children.push(n);}
  removeChild(n){this.children.splice(this.children.indexOf(n),1);}
  setAttribute(){} focus(){} hasAttribute(){return false;}
  addEventListener(name,fn){this.listeners[name]=fn;}
}
function setup({response={ok:true,message:"Instrument erkennbar.",detected_type:"double_bass",intake_decision:"review"},fail=false,dark=false,privacy=false}={}){
  const root=new Element(),intro=new Element(),events=[],requests=[],timers=new Map();let seq=0;
  root.dataset.apiBase="https://api.test";
  const sandbox={URL,URLSearchParams,FormData,Blob,File,crypto,AbortController,performance,console,
    navigator:{doNotTrack:privacy?"1":"0"},location:{search:"",origin:"https://site.test"},
    sessionStorage:{getItem(){return null;},setItem(){},removeItem(){}},
    window:{innerWidth:390,addEventListener(){}},requestAnimationFrame:fn=>fn(),
    setTimeout(fn,ms){timers.set(++seq,{fn,ms});return seq;},clearTimeout(id){timers.delete(id);},
    createImageBitmap:async()=>({width:1200,height:1600,close(){}}),
    document:{referrer:"",querySelector:s=>s==="[data-lead-wizard]"?root:intro,createElement(tag){
      const e=new Element();if(tag==="canvas"){
        e.getContext=()=>({drawImage(){},getImageData(){return {data:Uint8Array.from({length:64*64*4},(_,i)=>dark?0:i%8<4?70:220)};}});
        e.toBlob=fn=>fn(new Blob(["image"],{type:"image/jpeg"}));
      }return e;
    }},
    fetch:async(url,options)=>{
      if(url.endsWith("/api/funnel")){events.push(JSON.parse(options.body).event);return Response.json({ok:true});}
      requests.push(options);if(fail)throw new Error("offline");return Response.json(response);
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(source.replace(/\}\)\(\);\s*$/,"globalThis.wizardTest={state,chooseType,handlePhoto,flow,contactScreen};})();"),sandbox);
  const api=sandbox.wizardTest;
  const photo=()=>api.handlePhoto(new File(["test"],"test.jpg",{type:"image/jpeg"}),api.flow()[0]);
  return {api,root,events,requests,photo,timers,stage:root.querySelector("[data-wizard-stage]")};
}

test("guitar selection stops before upload/contact; other and unknown require a photograph",()=>{
  const s=setup();s.api.chooseType("guitar");assert.equal(s.api.state.step,"not-buying");assert.equal(s.requests.length,0);
  for(const type of ["other","unknown","double_bass","bow","strings","estate"]){s.api.chooseType(type);assert.equal(s.api.state.step,"photos");s.api.contactScreen();assert.equal(s.api.state.step,"photos");}
  assert.ok(s.events.includes("intake_declined_selected"));
});

test("photo category exclusion saves no lead, offers correction and retains no accepted photo",async()=>{
  const s=setup({response:{ok:false,message:"Anderes Motiv.",detected_type:"ukulele",intake_decision:"not_buying"}});
  s.api.chooseType("other");await s.photo();
  assert.equal(s.api.state.step,"not-buying");assert.equal(s.api.state.photos.length,0);
  assert.equal(s.requests[0].body.get("mode"),"intake");assert.ok(s.requests[0].signal);
  assert.ok(s.events.includes("intake_declined_photo"));
  const button=s.stage.querySelector("[data-intake-correction]").children[0];button.onclick();
  assert.equal(s.api.state.step,"contact");assert.equal(s.api.state.photos.length,1);
  assert.ok(s.events.includes("intake_correction"));
});

test("quality warnings need only one continue action, replacement does not duplicate photos",async()=>{
  const s=setup({dark:true,response:{ok:false,message:"Sehr dunkel.",detected_type:"double_bass",intake_decision:"review"}});
  s.api.chooseType("double_bass");await s.photo();await s.photo();
  assert.equal(s.api.state.photos.length,1);
  const actions=s.stage.querySelector("[data-quality]").children[1].children;
  assert.equal(actions.length,1);assert.match(actions[0].textContent,/trotzdem/);
  actions[0].listeners.click();assert.equal(s.api.state.step,"contact");
  assert.ok(s.events.includes("photo_warning_overridden"));
});

test("check outages retain the mandatory photo and privacy signals suppress all analytics",async()=>{
  const s=setup({fail:true,privacy:true});s.api.chooseType("bow");await s.photo();
  assert.equal(s.api.state.photos.length,1);assert.equal(s.events.length,0);assert.equal(s.timers.size,0);
  const quality=s.stage.querySelector("[data-quality]");assert.match(quality.children[0].textContent,/nicht erreichbar/);
  quality.children[1].children[0].listeners.click();assert.equal(s.api.state.step,"contact");
});
