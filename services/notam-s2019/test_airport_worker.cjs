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
const fixture = execFileSync("python3", ["-c", "from test_s2019 import xml; print(xml())"], {
  cwd: __dirname, encoding: "utf8",
}).trim();
const window = "?from=2026120607&to=2026120610";
const route = airportURL + "RJFM.json" + window;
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
  const { enabled="1", limit="12", code=0, wrong=false, malformed=false, redirect=false } = options;
  return new Miniflare(convertV4MiniflareOptions({
    modules: [
      { type:"ESModule", path:"airport-worker.mjs", contents:readFileSync(
        resolve(__dirname,"airport-worker.mjs"), "utf8",
      ).replace("../../data/reference/default/airports.csv", "./airports.csv") },
      { type:"Text",path:"airports.csv",contents:readFileSync(
        resolve(__dirname,"../../data/reference/default/airports.csv"),"utf8",
      ) },
    ],
    compatibilityDate:"2026-10-19", resourcePersistencePath:dir,
    bindings:{ NOTAM_AIRPORT_FEED_ENABLED:enabled, NOTAM_S2019_DAILY_LIMIT:limit,
      ACCOUNT_ID:"fixture-id", PASSWORD:"fixture-password-only" },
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
async function completed(mf, url, options) {
  for (let i=0;i<100;i++) {
    const a=await mf.dispatchFetch(url,options), body=await a.json();
    if (a.status!==202) return [a.status,body];
    await new Promise((ok)=>setTimeout(ok,50));
  }
  throw Error("Feed did not complete");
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
module.exports = { runtime };
if (require.main === module) (async()=>{
  await withRuntime({enabled:"0"},async mf=>{
    assert.equal((await completed(mf,route))[0],503);
    assert.equal(loginTimes.length,0);
  });
  await withRuntime({limit:""},async mf=>{
    assert.equal((await completed(mf,route))[0],503);
    assert.equal(loginTimes.length,0);
  });
  await withRuntime({limit:"2"},async (mf,restart)=>{
    for (const invalid of ["ZZZZ.json", "RJFM.json?from=2026023008&to=2026023009",
      "RJFM.json?from=2026120607&to=2026120810","RJFM.json?foo=bar"]) {
      assert.equal((await completed(mf,airportURL+invalid))[0],404);
    }
    assert.equal((await completed(mf,"https://navmate.test/api/notam/fir/RJJJ.json"))[0],404);
    assert.equal((await completed(mf,route,{method:"POST"}))[0],404);
    assert.equal(loginTimes.length,0);
    const requests=await Promise.all(Array.from({length:16},()=>mf.dispatchFetch(route,{
      headers:{Authorization:"Bearer never-forward",Cookie:"do-not-forward"},
    })));
    assert.ok(requests.every(r=>r.status===202&&r.headers.get("retry-after")==="3"));
    await Promise.all(requests.map(r=>r.json()));
    const [status,document]=await completed(mf,route);
    assert.equal(status,200);
    assert.equal(document.status,"complete");
    assert.equal(document.notices.length,1);
    assert.equal(document.notices[0].id,"N0001/26");
    assert.equal(document.notices[0].validity.startUtc,"2026-12-01T21:00:00.000Z");
    assert.deepEqual(document.coverage,{fromUtc:"2026-12-06T07:00:00.000Z",toUtc:"2026-12-06T10:00:00.000Z"});
    assert.deepEqual(sentScopes,[{airport:"RJFM",start:"202612060700",end:"202612061000"}]);
    assert.equal(parses,1);
    assert.ok(searchTimes[0]-loginTimes[0]>=950);
    assert.equal((await completed(mf,route))[0],200);
    assert.equal(loginTimes.length,1); assert.equal(searchTimes.length,1);
    const again=await restart({limit:"2"});
    assert.deepEqual(await completed(again,airportURL+"RJFU.json"+window),[429,{status:"limited"}]);
    assert.equal(loginTimes.length,1); assert.equal(searchTimes.length,1);
  });
  await withRuntime({},async mf=>{
    const [s,b]=await completed(mf,airportURL+"RJFU.json");
    assert.equal(s,200); assert.equal(b.notices.length,1);
    assert.equal(sentScopes.at(-1).airport,"RJFU");
    assert.equal(Date.parse(b.coverage.toUtc)-Date.parse(b.coverage.fromUtc),86_400_000);
  });
  for (const [opts,status,kind] of [
    [{code:14},429,"limited"],[{code:1},200,"complete"],[{wrong:true},503,"failed"],
    [{malformed:true},200,"partial"],[{redirect:true},503,"failed"],
  ]) await withRuntime(opts,async mf=>{
    const [s,b]=await completed(mf,route);
    assert.equal(s,status);assert.equal(b.status,kind);
    if(opts.code===1||opts.malformed)assert.deepEqual(b.notices,[]);
  });
  assert.ok(incomingHeaders.every(headers=>!headers.includes("authorization")));
  console.log("Airport Worker: disabled, missing quota, route/window validation, 16-way coalescing, real XML parser, persistent budget, another airport, empty vs limited, partial, scope mismatch and no redirect passed.");
})().catch((e)=>{console.error(e);process.exit(1)});
