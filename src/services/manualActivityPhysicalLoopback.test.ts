// @vitest-environment node
import {createManualActivityFirestoreRoute} from "@/app/api/manual-activities/guarded/routeComposition";
import { Firestore } from "@google-cloud/firestore";
import { expect,it,vi } from "vitest";
import { composeManualStandaloneFirestoreCreate } from "./manualStandaloneCreate.server";
import { createManualActivityFirestoreMediation } from "./manualActivityMediation.server";
vi.mock("@/lib/hubOwnerAuth",()=>({verifyHubOwner:async()=>({ok:true,uid:"synthetic-linked-manual"})}));

it.skipIf(process.env.TW_GARMIN_LOOPBACK_E2E!=="1")("atomically releases linked generated manual sources and refuses stale/invalid commands",async()=>{
  const host=process.env.FIRESTORE_EMULATOR_HOST;
  if(host!=="127.0.0.1:18743")throw Error("non-demo target");
  const sdk=new Firestore({projectId:"demo-garmin-retirement",databaseId:"(default)",host,ssl:false});
  const uid="synthetic-linked-manual", root="users/"+uid+"/", id="manual_f4137838-6438-49da-84ba-90c7de96838a";
  const workout=root+"healthWorkouts/"+id, plan=root+"plans/fixture", override=root+"workoutOverrides/"+id;
  const shoe=root+"shoeAssignments/manual", auto=root+"shoeAssignments/automatic";
  const exact = new Set([workout,plan,override,shoe,auto,"garminEnrollmentWriteGuards/"+uid,root+"performanceFeatures/"+id]);
  const collections=new Set([root+"plans",root+"halfMarathonRaces",root+"dismissedDuplicates"]);
  const docs=new WeakSet<object>(), queries=new WeakSet<object>(); let commits=0;
  try {
    expect(sdk.projectId).toBe("demo-garmin-retirement"); expect(sdk.databaseId).toBe("(default)");
    const shim={
      projectId:"demo-garmin-retirement",databaseId:"(default)",
      doc(path:string){expect(exact.has(path)).toBe(true); const r=sdk.doc(path);docs.add(r);return r;},
      collection(path:string){expect(collections.has(path)).toBe(true);return {limit(n:number){expect(n).toBe(101);const q=sdk.collection(path).limit(n);queries.add(q);return q;}}},
      async runTransaction<T>(run:(tx:unknown)=>Promise<T>,options:{maxAttempts:number}){
        expect(options).toEqual({maxAttempts:1});let staged=false;
        const result=await sdk.runTransaction(tx=>run({
          getAll:(...refs:Parameters<typeof tx.getAll>)=>{expect(refs.every(r=>docs.has(r))).toBe(true);return tx.getAll(...refs);},
          get:(q:FirebaseFirestore.Query)=>{expect(queries.has(q)).toBe(true);return tx.get(q);},
          create:(r:FirebaseFirestore.DocumentReference,data:FirebaseFirestore.DocumentData)=>{expect(docs.has(r)).toBe(true);staged=true;return tx.create(r,data);},
          set:(...args:unknown[])=>{expect(docs.has(args[0] as object)).toBe(true);staged=true;return Reflect.apply(tx.set,tx,args);},
          delete:(r:FirebaseFirestore.DocumentReference)=>{expect(docs.has(r)).toBe(true);staged=true;return tx.delete(r);},
          update:(...args:unknown[])=>{expect(docs.has(args[0] as object)).toBe(true);staged=true;return Reflect.apply(tx.update,tx,args);},
        }),options);
        if(staged)commits++;
        return result;
      }
    };
    const create=composeManualStandaloneFirestoreCreate(shim as unknown as Parameters<typeof composeManualStandaloneFirestoreCreate>[0],"America/New_York");
    const draft={kind:"outdoor_run",localDate:"2026-12-12",localTime:"11:00",durationSeconds:1800,distanceMiles:3,
      avgHeartRate:145,calories:null,title:"Original",notes:null} as const;
    const req=new Request("https://fixture.invalid");
    let called=0;
    const guarded=await createManualActivityFirestoreRoute({origin:req.url.slice(0,-1),expectedUid:uid,timeZone:"America/New_York",firestore:sdk,
      enabled:()=>true,verifyOwner:async()=>({ok:true,uid}),mediate:async(_,__,___,read,commit)=>{
        const key="generated"+(++called);await commit(key);return (await read(key))!.result;
      }});
    const post=(durationSeconds:number)=>guarded(new Request(req.url+"api/manual-activities/guarded",{method:"POST",headers:{origin:"https://fixture.invalid","content-type":"application/json"},body:JSON.stringify({
      action:"create",workoutId:"manual_e4137838-6438-49da-84ba-90c7de96838a",input:{...draft,durationSeconds}
    })}));
    expect((await post(-1)).status).toBe(409);expect(called).toBe(0);
    expect((await post(1800)).status).toBe(201);expect(called).toBe(1);
    await sdk.doc("garminEnrollmentWriteGuards/"+uid).create({workoutRef:"native-other"});
    expect(await create(req,{workoutId:id,input:draft})).toBe("created");
    expect(await create(req,{workoutId:id,input:draft})).toBe("held");
    await sdk.batch().create(sdk.doc(plan),{planType:"workout",weeks:[{entries:[{matchedWorkoutId:id,completed:true,completedAt:"prior",notes:"keep"},
       {matchedWorkoutId:"other",completed:true,notes:"keep too"}]}]})
      .create(sdk.doc(override),{isExcluded:false,distanceMilesOverride:3})
      .create(sdk.doc(shoe),{[id]:"synthetic-shoe",other:"keep"})
      .create(sdk.doc(auto),{assignments:{[id]:"synthetic-shoe",other:"keep"},removedAt:{[id]:"synthetic",other:"keep"}}).commit();
    const run=await createManualActivityFirestoreMediation(shim as unknown as Parameters<typeof createManualActivityFirestoreMediation>[0],"America/New_York");
    const snapshot=()=>sdk.getAll(...[workout,plan,override,shoe,auto].map(p=>sdk.doc(p)));
    const versions=(rows:Awaited<ReturnType<typeof snapshot>>)=>rows.map(s=>[s.updateTime?.seconds,s.updateTime?.nanoseconds,s.data()]);
    const toRevision=(t: FirebaseFirestore.Timestamp)=>new Date(t.seconds*1000).toISOString().slice(0,19)+"."+String(t.nanoseconds).padStart(9,"0")+"Z";
    const original=await snapshot();
    const originalRev=toRevision(original[0].updateTime!);
    expect(await run(req,{action:"edit",workoutId:id,expectedRevision:originalRev,input:{...draft,title:"Updated"}})).toBe("updated");
    expect(await run(req,{action:"edit",workoutId:id,expectedRevision:originalRev,input:{...draft,title:"Stale"}})).toBe("blocked");
    const before=await snapshot(), t=before[0].updateTime!;
    expect(before[0].data()?.customTitle).toBe("Updated");
    expect(before[1].data()).toEqual(original[1].data());
    const rev=new Date(t.seconds*1000).toISOString().slice(0,19)+"."+String(t.nanoseconds).padStart(9,"0")+"Z";
    const command={action:"delete" as const,workoutId:id,expectedRevision:rev};
    expect(await run(req,{...command,expectedRevision:"2026-12-12T16:00:00.000000001Z"})).toBe("blocked");
    expect(await run(req,{...command,workoutId:"invalid"})).toBe("blocked");
    expect(versions(await snapshot())).toEqual(versions(before));
    expect(commits).toBe(2);
    expect(await run(req,command)).toBe("deleted");
    const after=await snapshot();
    expect(after[0].exists).toBe(false);expect(after[2].exists).toBe(false);
    expect(after[1].data()?.weeks[0].entries).toEqual([{completed:false,notes:"keep"},{matchedWorkoutId:"other",completed:true,notes:"keep too"}]);
    expect(after[3].data()).toEqual({other:"keep"});
    expect(after[4].data()).toEqual({assignments:{other:"keep"},removedAt:{other:"keep"}});
    expect([after[1],after[3],after[4]].every(s=>s.updateTime!.isEqual(after[1].updateTime!))).toBe(true);
    expect(await run(req,command)).toBe("blocked");
    expect(versions(await snapshot())).toEqual(versions(after));
    expect(commits).toBe(3);
  } finally {await sdk.terminate();}
},15000);
