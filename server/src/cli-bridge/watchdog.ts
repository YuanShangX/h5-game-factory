import { spawn } from "node:child_process";

// A separate native Node process survives an abrupt Bridge exit. It owns no game
// prompt or credentials and only terminates the CLI tree when its Bridge PID dies.
const watchdogProgram = `
const {spawn}=require('node:child_process');
const owner=Number(process.argv[1]), child=Number(process.argv[2]), lifetime=Number(process.argv[3]);
const alive=(pid)=>{try{process.kill(pid,0);return true;}catch(error){return error.code==='EPERM';}};
let lastPulse=Date.now(),stopping=false;
process.stdin.on('data',()=>{lastPulse=Date.now();});
const stop=()=>{
  if(stopping)return;stopping=true;
  if(process.platform==='win32'){
    const killer=spawn('taskkill.exe',['/pid',String(child),'/T','/F'],{windowsHide:true,stdio:'ignore'});
    killer.on('error',()=>{try{process.kill(child,'SIGKILL');}catch{}process.exit(0);});
    killer.on('close',()=>process.exit(0));
  }else{try{process.kill(-child,'SIGKILL');}catch{try{process.kill(child,'SIGKILL');}catch{}}process.exit(0);}
};
process.stdin.on('end',()=>{if(alive(child))stop();else process.exit(0);});
const timer=setInterval(()=>{
  if(!alive(child)){clearInterval(timer);process.exit(0);}
  if(!alive(owner)||Date.now()-lastPulse>12000)stop();
},500);
setTimeout(()=>{clearInterval(timer);process.exit(0);},lifetime).unref();
`;

export function startOwnerWatchdog(childPid: number, lifetimeMs: number, ownerPid = process.pid) {
  const watchdog = spawn(process.execPath, ["-e", watchdogProgram, String(ownerPid), String(childPid), String(lifetimeMs)], {
    detached: true, windowsHide: true, shell: false, stdio: ["pipe", "ignore", "ignore"],
    env: { PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR },
  });
  const pulse = setInterval(() => { if (watchdog.stdin?.writable) watchdog.stdin.write("."); }, 2000);
  pulse.unref();
  watchdog.stdin?.on("error", () => { /* The supervised CLI has already exited. */ });
  watchdog.on("close", () => clearInterval(pulse));
  watchdog.on("error", (error) => console.error("CLI owner watchdog failed", error.message));
  watchdog.unref();
  return watchdog;
}
