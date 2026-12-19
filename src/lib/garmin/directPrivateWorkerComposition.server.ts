import {createDirectMeteredStage} from "./directMeteredStage.server";
import {createDirectPrivateFirestore} from "./directPrivateFirestore.server";
import {createDirectStageObject} from "./directStageObject.server";
import {directPrivateStageTarget} from "./directPrivateExecution.server";
import type {DirectExecutionPin,DirectExecutor} from "./directCutoverGuard.server";

type Firestore=NonNullable<Parameters<typeof createDirectPrivateFirestore>[0]>;
type Stage=NonNullable<Parameters<typeof createDirectMeteredStage>[0]>;
type ObjectConfig=Parameters<typeof createDirectStageObject>[1];

type Config=Readonly<{
  approved:DirectExecutionPin;
  /** Approved server-only runtime authority. This is not a browser claim nor
   * a substitute for the independent cutover and budget signatures. */
  authorized:(pin:DirectExecutionPin,signal:AbortSignal)=>Promise<boolean>;
  firestore:Omit<Firestore,"ownerUid"|"stagePrivate"|"readPrivate">;
  meter:Omit<Stage,"storeFor"|"stageSealed">;
  object:ObjectConfig;
}>;

export function createDirectPrivateWorkerComposition(config?:Config):DirectExecutor {
  if(!config)return createDirectPrivateFirestore();
  if(typeof window!=="undefined")throw Error("Server-only direct worker");
  const {firestore,meter,object,authorized}=config;
  const approved=Object.freeze({...config.approved,command:Object.freeze({...config.approved.command})});
  const approvedBinding=directPrivateStageTarget(approved).binding;
  const artifact=createDirectStageObject(approved,object);
  const now=firestore.now??Date.now;
  const same=(pin:DirectExecutionPin,signal:AbortSignal)=>!signal.aborted&&now()<approved.deadline&&
    directPrivateStageTarget(pin).binding===approvedBinding;
  const stagePrivate=createDirectMeteredStage({...meter,now,stageSealed:(pin,bytes,seal,signal)=>{
    if(!same(pin,signal))return Promise.resolve(undefined);
    // This callback is closed over the durable meter's acknowledged seal.
    return artifact.stageSealed(pin,bytes,seal,signal);
  }});
  const worker=createDirectPrivateFirestore({...firestore,ownerUid:approved.command.ownerUid,
    stagePrivate,readPrivate:(exactObject,signal)=>artifact.readStage(exactObject,signal,approved)});
  const authorizedProof=new WeakSet<object>();
  return Object.freeze({
    async acquireOnce(pin,signal) {
      try{
        if(!same(pin,signal)||await authorized(approved,signal)!==true||!same(pin,signal))return;
        const proof=await worker.acquireOnce(pin,signal);
        if(!proof||!same(pin,signal))return;
        authorizedProof.add(proof);
        return proof;
      }catch{return;}
    },
    async publishOnce(pin,proof,signal) {
      try{
        if(!authorizedProof.delete(proof)||!same(pin,signal)||
          await authorized(approved,signal)!==true||!same(pin,signal))return {status:"review"} as const;
        return await worker.publishOnce(pin,proof,signal);
      }catch{return {status:"pending"} as const;}
    }
  } satisfies DirectExecutor);
}
