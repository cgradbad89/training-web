import type {ImportPin,PrivateImportStore,PrivateImportTransaction,Stamp} from "../../../tools/garmin-private-worker/durableImport.mts";
import type {AcquisitionBudgetRow} from "../../../tools/garmin-private-worker/durableImportBudget.mts";
import {acquisitionScope,validCompletedBudget} from "../../../tools/garmin-private-worker/acquisitionEvidence.mts";
import {firestoreRevisionInstant,millisecondInstant} from "./routineFirestoreTime.server";
import {createSingleAttemptWrite} from "../../../tools/garmin-private-worker/singleAttemptWrite.mts";
import {createDirectPrivateExecution,directPrivateStageTarget} from "./directPrivateExecution.server";
import type {DirectExecutionPin} from "./directCutoverGuard.server";

type ExecutionPorts=NonNullable<Parameters<typeof createDirectPrivateExecution>[0]>;
type Receipt=Parameters<ExecutionPorts["settleStageOnce"]>[1];
type Row=(Receipt|Readonly<{state:"reserved";binding:string;claim:string;proof:DirectExecutionPin}>) &
  Readonly<{budget?:AcquisitionBudgetRow;budgetCreatedFrom?:string}>;
const base="projects/malignant-metro/databases/training-garmin-private/documents";
const origin="https://firestore.googleapis.com/v1/";
const unavailable=()=>Error("Direct private claim unavailable");

type Ports=Readonly<{
  ownerUid:string;now?:()=>number;
  token:(signal:AbortSignal)=>Promise<string>;
  read:typeof fetch;
  // Test seam only; the default is the existing direct no-retry HTTPS sender.
  writeFixture?: (url:string,init:RequestInit)=>Promise<Response>;
  stagePrivate:(pin:DirectExecutionPin,signal:AbortSignal,budgetFor:(approval:ImportPin)=>PrivateImportStore)=>ReturnType<ExecutionPorts["stageOnce"]>;
  readPrivate:ExecutionPorts["readStage"];
}>;
async function reply(response:Response,signal:AbortSignal){
  const reader=response.body?.getReader();
  if(!reader)throw unavailable();
  const chunks:Uint8Array[]=[];
  let count=0;
  try{
    for(;;){
      const piece=await reader.read();
      signal.throwIfAborted();
      if(piece.done)break;
      count+=piece.value.byteLength;
      if(count>24000)throw unavailable();
      chunks.push(piece.value);
    }
    return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));
  }finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
}

export function createDirectPrivateFirestore(config?:Ports){
  if(!config)return {...createDirectPrivateExecution(),readAuthorizedAcceptance:async()=>undefined};
  const {ownerUid,token,read,writeFixture,stagePrivate,readPrivate,now=Date.now}=config;
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(ownerUid))throw unavailable();
  const path=(p:DirectExecutionPin)=>{
    if(p.command.ownerUid!==ownerUid)throw unavailable();
    return base+"/garminDirectClaims/"+directPrivateStageTarget(p).claim;
  };
  const exact=(pin:DirectExecutionPin,row:Row)=>{
    const t=directPrivateStageTarget(pin);
    if(!row||!["reserved","held","prepared","accepted"].includes(row.state)||row.claim!==t.claim||row.binding!==t.binding||
      directPrivateStageTarget(row.proof).binding!==t.binding)throw unavailable();
    if(row.state!=="reserved"&&(row.bucket!==t.bucket||row.key!==t.key||!/^[1-9][0-9]{0,29}$/.test(row.generation)||
      !/^[a-f0-9]{64}$/.test(row.digest)))throw unavailable();
    return row;
  };
  const check=(p:DirectExecutionPin,s:AbortSignal)=>{
    const t=now();if(s.aborted||!Number.isSafeInteger(t)||t<=0||t>=p.deadline)throw unavailable();
  };
  async function get(p:DirectExecutionPin,s:AbortSignal,ongoing=true){
    const name=path(p);
    const auth=await token(s);
    if(ongoing)check(p,s);else s.throwIfAborted();
    const r=await read(origin+name,{headers:{authorization:"Bearer "+auth},signal:s,redirect:"error",cache:"no-store"});
    if(r.status===404){void r.body?.cancel().catch(()=>{});return null;}
    if(!r.ok)throw unavailable();
    const out=await reply(r,s);
    if(ongoing)check(p,s);else s.throwIfAborted();
    if(out?.name!==name||typeof out.updateTime!=="string"||firestoreRevisionInstant(out.updateTime)===undefined||
      typeof out.fields?.payload?.stringValue!=="string")throw unavailable();
    // A conflicting previously reserved binding fails closed; never treat as absent.
    return {created:out.createTime as string|undefined,revision:out.updateTime as string,row:exact(p,JSON.parse(out.fields.payload.stringValue))};
  }
  async function put(p:DirectExecutionPin,row:Row,rev:string|null,s:AbortSignal){
    const name=path(p);
    exact(p,row);
    const auth=await token(s);
    if(typeof auth!=="string"||!/^[A-Za-z0-9._~-]{1,8192}$/.test(auth))throw unavailable();
    const body=JSON.stringify({writes:[{update:{name,fields:{payload:{stringValue:JSON.stringify(row)}}},
      currentDocument:rev===null?{exists:false}:{updateTime:rev}}]});
    if(Buffer.byteLength(body)>24000)throw unavailable();
    const send=writeFixture??createSingleAttemptWrite(p.deadline,now);
    check(p,s);
    const response=await send(origin+base+":commit",{method:"POST",headers:{authorization:"Bearer "+auth,"content-type":"application/json"},
      signal:s,redirect:"error",cache:"no-store",body});
    if(!response.ok)throw unavailable();
    const value=await reply(response,s);
    const committed=firestoreRevisionInstant(value?.commitTime);
    const updated=firestoreRevisionInstant(value?.writeResults?.[0]?.updateTime);
    if(value?.writeResults?.length!==1||updated===undefined||committed===undefined||
      updated!==committed||committed>=millisecondInstant(p.deadline))throw unavailable();
    check(p,s);
  }
  const same=(a:Receipt,b:Receipt)=>a.binding===b.binding&&a.claim===b.claim&&a.generation===b.generation&&a.digest===b.digest;
  const confirmedSeals=new Map<string,string>();
  function sealed(p:DirectExecutionPin,row:Row,digest:string){
    const b=row.budget,c=p.command,expected=directPrivateStageTarget(p);
    return !!b && row.binding===expected.binding && row.claim===expected.claim && b.closed===true &&
      b.pin.owner===c.ownerUid && b.pin.account===c.accountLineage && b.pin.command===c.requestId &&
      b.pin.dispatch===c.dispatchId && b.pin.workout===c.activityId && b.pin.cutoff===p.deadline &&
      b.pin.acquisition?.authorityDigest===b.authorityDigest &&
      b.seal?.digest===digest && Number.isSafeInteger(b.seal?.bytes)&& b.seal!.bytes>0 && b.seal!.bytes<=512 &&
      validCompletedBudget(b.pin,b.attempts,b.bytes) && b.completed?.length===Object.keys(b.attempts).length &&
      Object.keys(b.attempts).every(key=>b.completed?.includes(key));
  }
  function accepted(pin:DirectExecutionPin, found:Awaited<ReturnType<typeof get>>) {
    if(found?.row.state!=="accepted"||found.row.acceptedAt!==undefined||!sealed(pin,found.row,found.row.digest))return;
    const at=firestoreRevisionInstant(found.revision), observed=now();
    if(at===undefined||!Number.isSafeInteger(observed)||observed<=0||
        at>=millisecondInstant(pin.deadline)||at>millisecondInstant(observed))return;
    return Object.freeze({...found.row,commitRevision:found.revision,acceptedAt:Number(at/BigInt(1_000_000))});
  }
  const executor=createDirectPrivateExecution({
    now,readStage:readPrivate,
    readReceipt:async(p,s)=>{
      const current=await get(p,s);
      if(current?.row.state==="reserved")throw unavailable();
      return current?.row.state==="accepted" ? accepted(p,current)??{...current.row,state:"held"} : current?.row;
    },
    async stageOnce(p,s){
      const t=directPrivateStageTarget(p);
      await put(p,{state:"reserved",claim:t.claim,binding:t.binding,proof:p},null,s);
      check(p,s);
      let lent=false;
      return stagePrivate(p,s,(approval)=>{
        if(lent || approval.owner!==p.command.ownerUid || approval.account!==p.command.accountLineage ||
          approval.workout!==p.command.activityId || approval.command!==p.command.requestId ||
          approval.dispatch!==p.command.dispatchId || approval.cutoff!==p.deadline || !approval.acquisition) throw unavailable();
        lent=true;
        let busy=false, held=false;
        const scope=acquisitionScope(approval);
        const toStamp=(date:unknown):Stamp=>{
          const n=firestoreRevisionInstant(date);
          if(n===undefined || n<BigInt(0)) throw unavailable();
          return {seconds:Number(n/BigInt(1_000_000_000)),nanoseconds:Number(n%BigInt(1_000_000_000))};
        };
        return {async run(owner,write,run,before,signal){
          if(held||busy||owner!==p.command.ownerUid||!signal||!s||s.aborted||signal.aborted||
            (write&&before!==p.deadline))throw unavailable();
          busy=true;
          try{
            const live=AbortSignal.any([s,signal]);
            const found=await get(p,live);
            if(!found||found.row.state!=="reserved")throw unavailable();
            const row=found.row;
            const created=toStamp(found.created);
            const updated=toStamp(found.revision);
            const unknown=()=>{throw unavailable();};
            let pending:AcquisitionBudgetRow|undefined;
            const stage=(value:AcquisitionBudgetRow,existing:boolean)=>{
              if(!write||pending||!!row.budget!==existing||acquisitionScope(value.pin)!==scope||
                value.authorityDigest!==approval.acquisition?.authorityDigest)throw unavailable();
              pending=value;
            };
            const tx:PrivateImportTransaction={
              readReceipt:async()=>({data:{pin:approval,state:"admitted"},create:created,update:created}),
              readDispatch:async()=>undefined,readWitness:async()=>undefined,
              readAcquisitionBudget:async()=>row.budget?{data:row.budget,create:toStamp(row.budgetCreatedFrom),update:updated}:undefined,
              createAcquisitionBudget:value=>stage(value,false),putAcquisitionBudget:value=>stage(value,true),
              createDispatch:unknown,createReceipt:unknown,putReceipt:unknown,createWitness:unknown,
            };
            const result=await run(tx);
            if(pending) {
              await put(p,{...row,budget:pending,budgetCreatedFrom:row.budgetCreatedFrom??found.created},found.revision,live);
              if(pending.closed && pending.seal)confirmedSeals.set(row.binding,pending.seal.digest);
            }
            check(p,live);
            return result;
          }catch(error){held=true;throw error;}finally{busy=false;}
        }};
      });
    },
    async settleStageOnce(p,receipt,s){
      const found=await get(p,s);
      if(found?.row.state!=="reserved"||!["prepared","held"].includes(receipt.state) ||
        confirmedSeals.get(found.row.binding)!==receipt.digest || !sealed(p,found.row,receipt.digest))return false;
      confirmedSeals.delete(found.row.binding);
      await put(p,{...receipt,...(found.row.budget?{budget:found.row.budget,budgetCreatedFrom:found.row.budgetCreatedFrom}:{})},found.revision,s);return true;
    },
    async publishPreparedOnce(p,receipt,s){
      const found=await get(p,s);
      if(found?.row.state!=="prepared"||!same(found.row,receipt)||!sealed(p,found.row,receipt.digest))throw unavailable();
      // This is only the private acceptance receipt. No shared consumer row.
      await put(p,{...found.row,state:"accepted"},found.revision,s);
    }
  } satisfies ExecutionPorts);
  return {...executor,async readAuthorizedAcceptance(pin:DirectExecutionPin,caller:AbortSignal) {
    try {
      const signal=AbortSignal.any([caller,AbortSignal.timeout(5000)]);
      return accepted(pin,await get(pin,signal,false));
    } catch { return; }
  }};
}
