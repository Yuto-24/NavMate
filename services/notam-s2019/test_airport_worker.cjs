/* Local runtime integration test; all SWIM traffic is intercepted. */
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { resolve } = require("node:path");

// Use the repo's installed Miniflare, or explicitly select one already installed.
const { Miniflare, convertV4MiniflareOptions } = require(
  process.env.NAVMATE_MINIFLARE ?? "../msm-trigger/node_modules/miniflare",
);
const airportURL = "https://navmate.test/api/notam/airports/";
const fixture = execFileSync("python3", ["-c", "from test_s2019 import xml; print(xml(end='2612312100EST'))"], {
  cwd: __dirname, encoding: "utf8",
}).trim();
const route = airportURL + "RJFM.json";
const now = Date.parse("2026-12-06T12:07:00Z");
const tickMs = 15 * 60_000;
const hourMs = 3_600_000;
let loginTimes = [], searchTimes = [], parses = 0, sentScopes = [], incomingHeaders = [];
const parser = async (req) => {
  parses++;
  const body = await req.json();
  assert.equal("userId" in body.data.query, false);
  assert.equal(req.headers.get("cookie"), null);
  const json = execFileSync("python3", ["-c", [
    "import json,sys",
    "from airport_parser_core import parse_airport",
    "b=json.load(sys.stdin)",
    "print(json.dumps(parse_airport(b['data'], b['airport'], b['startUtc'], b['endUtc'])))",
  ].join("\n")], { cwd: __dirname, input: JSON.stringify(body), encoding: "utf8" });
  return new Response(json, { headers:{ "Content-Type": "application/json" } });
};
function runtime(dir, options={}) {
  const { enabled="1", limit="12", code=0, wrong=false, malformed=false, redirect=false, loginStatus=200, airports="RJFM,RJFS", rejectAirport } = options;
  return new Miniflare(convertV4MiniflareOptions({
    modules: [
      {type:"ESModule", path:"stage-entry.mjs", contents:`
        import worker from "./airport-worker.mjs";
        import {AirportNotam as ActualAirportNotam} from "./airport-worker.mjs";
        // Both the scheduled handler and Durable Object use the fixture clock.
        Date.now = () => ${now};
        export class AirportNotam extends ActualAirportNotam {
          async fetch(req) {
            if (req.method==="POST" && new URL(req.url).pathname==="/__local_reserve") {
              const tick=Number(new URL(req.url).searchParams.get("tick"));
              await this.ctx.storage.put("attempt:RJFM",{tick});
              return new Response(null,{status:204});
            }
            if (req.method==="POST" && new URL(req.url).pathname==="/__local_expire") {
              const key="snapshot:RJFM";
              const entry=await this.ctx.storage.get(key);
              if (!entry) return new Response(null,{status:404});
              await this.ctx.storage.put(key,{...entry,expiresAtUtc:new Date(Date.now()-1).toISOString()});
              return new Response(null,{status:204});
            }
            return super.fetch(req);
          }
        }
        export default {
          async fetch(req,env) {
            if (req.method==="POST" && new URL(req.url).pathname==="/__local_mock_tick") {
              const rejectAirport = ${JSON.stringify(rejectAirport ?? null)};
              let stubFailed = false;
              let dispatched = [];
              const testEnv = rejectAirport ? {...env, AIRPORT_NOTAM: {
                getByName(name) {
                  const actual = env.AIRPORT_NOTAM.getByName(name);
                  let poisoned = false;
                  return { async fetch(url, init) {
                    const airport = new URL(url).pathname.split("/")[2];
                    dispatched.push(airport);
                    if (poisoned || (!stubFailed && airport === rejectAirport)) {
                      stubFailed = poisoned = true;
                      throw new Error("local fixture: Durable Object RPC rejected");
                    }
                    return actual.fetch(url, init);
                  }};
                }
              }} : env;
              let status = 204;
              try { await worker.scheduled({scheduledTime: Number(new URL(req.url).searchParams.get("ts"))},testEnv); }
              catch { status = 503; }
              return new Response(null,{status,headers:{"X-Test-Dispatched":dispatched.join(",")}});
            }
            if (req.method==="POST" && ["/__local_expire","/__local_reserve"].includes(new URL(req.url).pathname)) {
              return env.AIRPORT_NOTAM.getByName("s2019-account").fetch(req);
            }
            return worker.fetch(req,env);
          },
        };`},
      { type:"ESModule", path:"airport-worker.mjs", contents:readFileSync(
        resolve(__dirname,"airport-worker.mjs"), "utf8",
      ).replace("../../data/reference/default/airports.csv", "./airports.csv") },
      { type:"Text",path:"airports.csv",contents:readFileSync(
        resolve(__dirname,"../../data/reference/default/airports.csv"),"utf8",
      ) },
      { type:"Text",path:"airport-extra-codes.csv",contents:readFileSync(
        resolve(__dirname,"airport-extra-codes.csv"),"utf8",
      ) },
    ],
    compatibilityDate:"2026-10-19", resourcePersistencePath:dir,
    bindings:{ NOTAM_AIRPORT_FEED_ENABLED:enabled, NOTAM_S2019_DAILY_LIMIT:limit,
      ACCOUNT_ID:"fixture-id", PASSWORD:"fixture-password-only",
      NOTAM_REFRESH_AIRPORTS:airports },
    durableObjects:{ AIRPORT_NOTAM:{ className:"AirportNotam", useSQLite:true } },
    serviceBindings:{ PARSER:parser },
    outboundService:async (req) => {
      const u = new URL(req.url);
      incomingHeaders.push([...req.headers.keys()]);
      if (u.href === "https://top.swim.mlit.go.jp/swim/webapi/login") {
        loginTimes.push(Date.now());
        assert.equal(req.method,"POST");
        assert.deepEqual(await req.json(),{id:"fixture-id",password:"fixture-password-only"});
        if (redirect) return new Response(null,{status:302,headers:{Location:"https://wrong.invalid"}});
        if (loginStatus !== 200) return new Response(null,{status:loginStatus});
        const h=new Headers({"Content-Type":"application/json"});
        h.append("Set-Cookie","MSMSI=fixture1; Secure");
        h.append("Set-Cookie","MSMAI=fixture2; Secure");
        return new Response(JSON.stringify({error_info:{error_code:0}}),{headers:h});
      }
      assert.equal(u.origin,"https://web.swim.mlit.go.jp");
      assert.equal(u.pathname,"/f2dnrq/web/search");
      assert.equal(req.headers.get("cookie"),"MSMSI=fixture1; MSMAI=fixture2");
      assert.equal(req.headers.has("authorization"),false);
      searchTimes.push(Date.now());
      const query=Object.fromEntries(u.searchParams);
      sentScopes.push({airport:query.location, start:query.validDatetimeStart, end:query.validDatetimeEnd});
      assert.equal(query.fir,undefined);
      const doc = malformed ? "<invalid" : fixture.replace(">ZZZZ<", ">" + query.location + "<");
      if (wrong) query.location="ZZZZ";
      return Response.json({query,error_info:{error_code:code},
        data:{totalCount:code===0?"1":"0",digitalNotam:code===0?[doc]:[]}});
    },
  }));
}
async function withRuntime(options, fn) {
  const dir=mkdtempSync(resolve(tmpdir(),"navmate-airport-test-"));
  let mf=runtime(dir,options);
  try {
    return await fn(mf, async (o)=> {
      await mf.dispose(); mf=runtime(dir,o); return mf;
    });
  } finally {
    await mf.dispose();
    rmSync(dir,{recursive:true,force:true});
  }
}
const tick = (mf, ts = now) => mf.dispatchFetch(
  "https://navmate.test/__local_mock_tick?ts=" + ts, {method:"POST"});
const calls = () => [loginTimes.length,searchTimes.length];
(async () => {
  for (const [options,expected] of [
    [{enabled:"0"},204], [{limit:""},503], [{airports:""},503],
    [{airports:"RJFM,RJFM"},503], [{airports:"RJFM,ZZZZ"},503],
  ]) {
    await withRuntime(options, async mf => {
      assert.equal((await tick(mf)).status, expected);
      const result=await mf.dispatchFetch(route);
      assert.ok([404,503].includes(result.status));
      assert.deepEqual(calls(),[0,0]);
    });
  }
  await withRuntime({airports:"RJFC,RJFE,RJFG,RJFK,RJFM,RJFO,RJFS,RJFT,RJFU"}, async mf => {
    const enrolled = await mf.dispatchFetch(airportURL+"RJFU.json");
    const absent = await mf.dispatchFetch(airportURL+"RJOA.json");
    assert.equal(enrolled.status,503,"ninth enrolled airport has no snapshot yet, but is supported");
    assert.equal(absent.status,404,"valid but unconfigured airports remain excluded");
    assert.deepEqual(calls(),[0,0],"viewing does not trigger upstream calls");
  });
  await withRuntime({airports:"RJFM,RJFS,RJFU", rejectAirport:"RJFS", limit:"4"}, async mf => {
    const before = sentScopes.length;
    const result = await tick(mf);
    assert.equal(result.status,503,"a rejected airport still marks the tick incomplete");
    assert.equal(result.headers.get("X-Test-Dispatched"),"RJFM,RJFS,RJFU","dispatch each airport exactly once");
    assert.deepEqual(sentScopes.slice(before).map(s=>s.airport),["RJFM","RJFU"]);
    assert.equal((await mf.dispatchFetch(airportURL+"RJFU.json")).status,200);
    assert.equal((await mf.dispatchFetch(airportURL+"RJFS.json")).status,503);
    loginTimes=[]; searchTimes=[]; sentScopes=[]; incomingHeaders=[]; parses=0;
  });
  await withRuntime({airports:"RJFM"}, async (mf,restart) => {
    const reserve="https://navmate.test/__local_reserve?tick="+Math.floor(now / tickMs);
    assert.equal((await mf.dispatchFetch(reserve,{method:"POST"})).status,204);
    const restarted=await restart({airports:"RJFM"});
    assert.equal((await tick(restarted)).status,503);
    assert.equal((await restarted.dispatchFetch(route)).status,503);
    assert.deepEqual(calls(),[0,0]);
  });
  await withRuntime({limit:"4"}, async (mf,restart) => {
    const cold=await Promise.all(Array.from({length:20}, async () => {
      const r=await mf.dispatchFetch(route);
      return {status:r.status, body:await r.json()};
    }));
    assert.ok(cold.every(r=>r.status===503 && r.body.status==="failed"));
    const bucket=Math.floor(now / tickMs);
    const internal=new URL("/refresh/RJFM/"+bucket, route);
    assert.equal((await mf.dispatchFetch(internal, {method:"POST"})).status,404);
    // A stale tick is a no-op, and must not prevent the current tick from refreshing.
    assert.equal((await tick(mf, now - tickMs)).status,204,"stale tick succeeds");
    assert.deepEqual(calls(),[0,0],"stale tick makes no upstream calls");

    const refreshStarted=Date.now();
    assert.equal((await tick(mf)).status,204);
    assert.ok(loginTimes[0]-refreshStarted>=950);
    assert.deepEqual(calls(),[2,2]);
    assert.equal(parses,2);
    assert.deepEqual(sentScopes.map(s=>s.airport),["RJFM","RJFS"]);
    assert.ok(searchTimes[0]-loginTimes[0]>=950);
    const warm=await Promise.all(Array.from({length:20},async (_,i)=>{
      const r=await mf.dispatchFetch(i%2 ? route : airportURL+"RJFS.json",{
        headers:{Authorization:"Bearer never-forward",Cookie:"do-not-forward"},
      });
      return {status:r.status, body:await r.json()};
    }));
    const toRange = ms => new Date(ms).toISOString().slice(0,13).replace(/[-T]/g,"");
    for (const {status,body} of warm) {
      assert.equal(status,200);
      assert.equal(body.status,"complete");
      assert.equal(body.notices[0].id,"N0001/26");
      assert.equal(body.notices[0].validity.startUtc,"2026-12-01T21:00:00.000Z");
      assert.equal(Date.parse(body.coverage.toUtc)-Date.parse(body.coverage.fromUtc), 26*hourMs);
      const query=route+"?from="+toRange(Date.parse(body.coverage.fromUtc))+"&to="+toRange(Date.parse(body.coverage.toUtc));
      assert.equal((await mf.dispatchFetch(query)).status,200);
    }
    for (const invalid of ["ZZZZ.json", "RJFU.json", "RJFM.json?from=2026023008&to=2026023009",
      "RJFM.json?from=2026120607&to=2026120810","RJFM.json?foo=bar"]) {
      assert.equal((await mf.dispatchFetch(airportURL+invalid)).status,404);
    }
    const coverageEnd=Date.parse(warm[1].body.coverage.toUtc); // RJFM
    const outside=await mf.dispatchFetch(route+"?from="+toRange(coverageEnd+hourMs)+"&to="+toRange(coverageEnd+2*hourMs));
    assert.equal(outside.status,503);
    assert.deepEqual(await outside.json(),{status:"failed"});
    assert.equal((await mf.dispatchFetch("https://navmate.test/api/notam/fir/RJJJ.json")).status,404);
    const restarted=await restart({limit:"4"});
    assert.equal((await tick(restarted)).status,503);
    assert.equal((await restarted.dispatchFetch(route)).status,200);
    assert.equal((await restarted.dispatchFetch("https://navmate.test/__local_expire",{method:"POST"})).status,204);
    const expired=await restarted.dispatchFetch(route);
    assert.equal(expired.status,503);
    assert.deepEqual(await expired.json(),{status:"failed"});
    assert.deepEqual(calls(),[2,2]);
  });
  for (const [opts,status,kind] of [
    [{code:14},429,"limited"],[{loginStatus:403},403,"auth-required"],
    [{code:1},200,"complete"],[{wrong:true},503,"failed"],
    [{malformed:true},200,"partial"],[{redirect:true},503,"failed"],[{limit:"1"},429,"limited"],
  ]) await withRuntime({...opts,airports:"RJFM"},async mf=>{
    assert.equal((await tick(mf)).status,status===200 ? 204 : 503);
    const res=await mf.dispatchFetch(route);
    assert.equal(res.status,status);
    const body=await res.json();
    assert.equal(body.status,kind);
    if(opts.code===1||opts.malformed)assert.deepEqual(body.notices,[]);
  });
  await withRuntime({airports:"RJFM,RJCC",limit:"4"},async mf=>{
    const previousSearches=sentScopes.length;
    assert.equal((await tick(mf)).status,204);
    assert.deepEqual(sentScopes.slice(previousSearches).map(x=>x.airport),["RJFM","RJCC"]);
    assert.equal((await mf.dispatchFetch(airportURL+"RJCC.json")).status,200);
    assert.equal((await mf.dispatchFetch(airportURL+"RJCR.json")).status,404);
  });
  assert.ok(incomingHeaders.every(headers=>!headers.includes("authorization")));
  console.log("Airport Worker: scheduled-only refresh, persistent snapshots, duplicate and stale schedule, read isolation, range, real XML parser, caps, empty/partial/failure.");
})().catch(e=>{console.error(e);process.exitCode=1});
