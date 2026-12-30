// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { afterEach, expect, it, vi } from "vitest";
const h=vi.hoisted(()=>({auth:vi.fn(),db:vi.fn(),post:vi.fn(),get:vi.fn()}));
vi.mock("@/lib/hubOwnerAuth",()=>({verifyHubOwner:h.auth}));
vi.mock("@/lib/firebaseAdmin",()=>({getFirestore:h.db}));


import { GET,POST } from "./route";
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks();});
const origin="https://training-web-rho.vercel.app";
function arm(){
  for(const [k,v] of Object.entries({NEXT_PUBLIC_GARMIN_GUARDED_MANUAL:"true",GARMIN_GUARDED_MANUAL_RUNTIME:"owner-v1",
    GARMIN_GUARDED_MANUAL_OWNER_UID:"fixture",VERCEL:"1",VERCEL_ENV:"production"}))vi.stubEnv(k,v);
}
const req=(method:string,site?:string)=>new Request(origin+"/api/manual-activities/guarded",{method,headers:site?{origin:site}:{}});
it("collects the coordinated opt-ins; default and previews do not touch auth or storage",async()=>{
  vi.stubEnv("GARMIN_GUARDED_MANUAL_RUNTIME","");
  expect((await GET(req("GET"))).status).toBe(404);
  arm();vi.stubEnv("VERCEL_ENV","preview");
  expect((await POST(req("POST",origin))).status).toBe(404);
  expect(h.auth).not.toHaveBeenCalled();expect(h.db).not.toHaveBeenCalled();
});
it("cannot activate via legacy environment, even with all opt-ins",async()=>{
  arm();
  expect((await GET(req("GET"))).status).toBe(404);
  expect((await POST(req("POST",origin))).status).toBe(404);
  expect(h.db).not.toHaveBeenCalled();
  expect(h.auth).not.toHaveBeenCalled();
});
