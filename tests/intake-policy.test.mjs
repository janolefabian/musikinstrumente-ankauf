import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import worker from "../worker/src/index.js";
import { intakeDecision } from "../worker/src/intake-policy.js";
import { createD1Mock, createR2Mock } from "./helpers/d1-mock.mjs";
const schema = await readFile(new URL("../worker/schema/schema.sql", import.meta.url), "utf8");
const origin = "https://musikinstrument-ankauf.de";
const image = () => new File([new Uint8Array([255,216,255,224,0,1,2,3])], "test.jpg", {type:"image/jpeg"});
const base = {issue_code:"none", message:"Instrument erkennbar.", detected_type:"guitar", category_confidence:"high", contains_target:false};

test("only clearly excluded categories can be declined, never uncertain value or condition", () => {
  for (const detected_type of ["guitar","ukulele","synthesizer","other"]) {
    assert.equal(intakeDecision({...base, detected_type}), "not_buying");
    for (const extra of [{category_confidence:"uncertain"}, {contains_target:true}, {issue_code:"extreme_blur"}, {issue_code:"not_visible"}, {issue_code:"severe_crop"}])
      assert.equal(intakeDecision({...base, detected_type, ...extra}), "review");
    assert.equal(intakeDecision({...base, detected_type}, {estate:true}), "review");
  }
  for (const detected_type of ["double_bass","bow","violin","viola","cello","mixed","uncertain"])
    assert.equal(intakeDecision({...base, detected_type}), "review");
  assert.equal(intakeDecision({...base, contains_target:"false"}), null);
  assert.equal(intakeDecision({...base, category_confidence:"99%"}), null);
});

test("intake API uses constrained output, bounded requests and no lead/photo storage", async () => {
  const original = globalThis.fetch;
  const env = {LEADS:createD1Mock(schema), PHOTOS:createR2Mock(), OPENAI_API_KEY:"test-key", ALLOWED_ORIGIN:origin};
  let answer = {...base};
  globalThis.fetch = async (_, options) => {
    const body = JSON.parse(options.body);
    assert.ok(options.signal);
    assert.ok(body.text.format.schema.required.includes("contains_target"));
    assert.match(body.input[0].content[0].text, /Keine Wertschätzung/);
    return Response.json({output:[{content:[{type:"output_text",text:JSON.stringify(answer)}]}]});
  };
  const invoke = async (type = "other") => {
    const fd = new FormData(); fd.set("image",image()); fd.set("mode","intake"); fd.set("instrument_type",type);
    return worker.fetch(new Request("https://api.test/api/photo-check",{method:"POST",headers:{Origin:origin},body:fd}),env,{});
  };
  try {
    assert.equal((await (await invoke()).json()).intake_decision,"not_buying");
    assert.equal((await (await invoke("estate")).json()).intake_decision,"review");
    answer = {...base,contains_target:true};
    assert.equal((await (await invoke()).json()).intake_decision,"review");
    answer = {...base,category_confidence:"probably"};
    assert.equal((await invoke()).status,502);
    globalThis.fetch = async () => { throw new DOMException("timeout","TimeoutError"); };
    const timedOut = await invoke();
    assert.equal(timedOut.status,503);
    assert.equal((await timedOut.json()).error,"photo_check_timeout");
    assert.equal(env.LEADS.database.prepare("SELECT COUNT(*) n FROM leads").get().n,0);
    assert.equal(env.PHOTOS.objects.size,0);
  } finally { globalThis.fetch = original; env.LEADS.close(); }
});

test("new main enquiries require photos and reject explicitly excluded guitar category", async () => {
  const env = {LEADS:createD1Mock(schema), PHOTOS:createR2Mock(), ALLOWED_ORIGIN:origin};
  try {
    for (const [type,photo,status,error] of [["double_bass",false,400,"first_photo_required"],["guitar",true,422,"instrument_not_purchased"]]) {
      const body = new FormData();
      body.set("meta",JSON.stringify({type,data:{email:"test@example.invalid"},consent:{accepted:true,version:"2026-08-24",at:new Date().toISOString()},photoMeta:photo?[{kind:"front",label:"Foto"}]:[]}));
      if(photo) body.set("photo_0",image());
      const r=await worker.fetch(new Request("https://api.test/api/leads",{method:"POST",headers:{Origin:origin,"Idempotency-Key":crypto.randomUUID()},body}),env,{});
      assert.equal(r.status,status); assert.equal((await r.json()).error,error);
    }
    assert.equal(env.LEADS.database.prepare("SELECT COUNT(*) n FROM leads").get().n,0);
    assert.equal(env.LEADS.database.prepare("SELECT COUNT(*) n FROM email_notification_outbox").get().n,0);
  } finally {env.LEADS.close();}
});
