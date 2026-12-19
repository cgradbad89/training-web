import {verify,type KeyObject} from "node:crypto";
import {createPrivateWorkoutProvider,type PrivateWorkoutProviderPin} from "./privateWorkoutProvider.server";
import {directPrivateStageTarget} from "./directPrivateExecution.server";
import type {DirectExecutionPin} from "./directCutoverGuard.server";
import type {createDirectPrivateFirestore} from "./directPrivateFirestore.server";
import {acquisitionScope} from "../../../tools/garmin-private-worker/acquisitionEvidence.mts";
import {createDurableImportBudget,durableProviderAuthorityDigest} from "../../../tools/garmin-private-worker/durableImportBudget.mts";
import type {ImportPin,PrivateImportStore} from "../../../tools/garmin-private-worker/durableImport.mts";

type Stage=NonNullable<Parameters<typeof createDirectPrivateFirestore>[0]>["stagePrivate"];
type BudgetGrant=Readonly<{importPin:ImportPin;provider:PrivateWorkoutProviderPin;signature:Uint8Array}>;
type Ports=Readonly<{
  authority:KeyObject;now?:()=>number;
  resolve:(pin:DirectExecutionPin,signal:AbortSignal)=>Promise<BudgetGrant|undefined>;
  // Adapt only a trusted exact direct claim -> admitted budget snapshot. A
  // legacy one-shot store is not a valid binding for the direct claim.
  storeFor?:(pin:DirectExecutionPin,grant:BudgetGrant)=>PrivateImportStore;
  provider:Parameters<typeof createPrivateWorkoutProvider>[1]["send"];
  secret:(signal:AbortSignal)=>Promise<string>;
  normalize:(metered:ReturnType<typeof createPrivateWorkoutProvider>, signal:AbortSignal)=>Promise<Uint8Array>;
  stageSealed:(pin:DirectExecutionPin,bytes:Uint8Array,seal:string,signal:AbortSignal)=>ReturnType<Stage>;
}>;
export function directBudgetApprovalBytes(pin:DirectExecutionPin,grant:Omit<BudgetGrant,"signature">){
  return Buffer.from(JSON.stringify(["training-web/direct-budget-v1",directPrivateStageTarget(pin).binding,
    acquisitionScope(grant.importPin),durableProviderAuthorityDigest(grant.provider),grant.provider.credentialDigest,
    grant.provider.keyExpiresAt]));
}

export function createDirectMeteredStage(ports?:Ports): (pin:DirectExecutionPin,signal:AbortSignal,budgetFor?: (approval:ImportPin)=>PrivateImportStore)=>ReturnType<Stage> {
  return async(pin,signal,physicalBudgetFor?: (approval:ImportPin)=>PrivateImportStore)=>{
    if(!ports||signal.aborted)return;
    try {
      const now=ports.now??Date.now;
      const grant=await ports.resolve(pin,signal);
      if(!grant||signal.aborted||now()>=pin.deadline)return;
      const {provider,importPin}=grant;
      const c=pin.command,a=provider.authority,profile=importPin.acquisition;
      if(ports.authority.type!=="public"||ports.authority.asymmetricKeyType!=="ed25519"||
        importPin.owner!==c.ownerUid||importPin.account!==c.accountLineage||importPin.workout!==c.activityId||
        importPin.command!==c.requestId||importPin.dispatch!==c.dispatchId||importPin.cutoff!==pin.deadline||
        a.policyVersion!==c.epoch||a.workerKey!==c.executionTarget||a.namespace!=="garmin-direct-private"||
        provider.discovery!==undefined||provider.maxAttempts!==4||!Number.isSafeInteger(provider.maxBytes)||
        provider.maxBytes<=0||provider.maxBytes>8*1024*1024||
        !profile||profile.steps.join(",")!=="associated,detail,fit,token"||
        !verify(null,directBudgetApprovalBytes(pin,grant),ports.authority,grant.signature))return;
      const store=physicalBudgetFor?.(importPin) ?? ports.storeFor?.(pin,grant);
      if(!store)return;
      const ledger=createDurableImportBudget({pin:importPin,expected:provider,store,now});
      const metered=createPrivateWorkoutProvider(provider,{now,ledger,readSecret:ports.secret,send:ports.provider});
      const compact=await ports.normalize(metered,signal);
      if(signal.aborted||now()>=pin.deadline||!await ledger.seal(compact,signal))return;
      const sealed=ledger.acknowledgedSeal(compact);
      if(!sealed||signal.aborted||now()>=pin.deadline)return;
      return ports.stageSealed(pin,compact,sealed,signal);
    }catch{return;}
  };
}
