import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "tests/artifacts/hermes-native");
const bundle = path.join(root, "plugins/hermes-model-studio/desktop/plugin.js");
assert.ok(fs.statSync(bundle).size > 1000, "Build the native plugin first.");
fs.mkdirSync(output, { recursive: true });
fs.copyFileSync(bundle, path.join(output, "plugin.js"));
fs.writeFileSync(path.join(output, "react.js"), "export const createElement=()=>null,useEffect=()=>{},useRef=()=>({current:null});\n");
fs.writeFileSync(path.join(output, "sdk.js"), `
export const COMPOSER_AREAS={top:'composer.top',middleware:'composer.middleware'},KEYBINDS_AREA='keybinds',MODEL_MENU_ROW_AREA='modelMenu.row',PALETTE_AREA='palette',TITLEBAR_AREAS={right:'titleBar.right'};
export const useComposerSession=()=>({sessionId:'browser-fixture'}),pluginSettingsHref=()=>'/settings',writeClipboardText=text=>navigator.clipboard.writeText(text),surfaceModelSwitchConfirm=async()=>false;
const atom=value=>({get:()=>value,listen:()=>()=>{}});
export const calls=[];
const settings={aaUsePro:false,universalReasoningEfforts:true,defaultProviderScope:'global',displayStyle:'slug',providerDiscoverOverrides:{}};
const models=[{id:'fixture-model',name:'Fixture model',providerID:'fixture',provider:'Synthetic provider',variants:['none','minimal','low','medium','high','xhigh','max'],selectionKey:'fixture',price:{input:2,output:6,currency:'USD',source:'Provider API'},limit:{context:128000,output:16000},metadata:{description:'Synthetic browser fixture; no provider requests.'},endpoint:{mode:'auto',effective:'responses',detected:'responses',source:'metadata',editable:true}}];
export const host={state:{focusedSessionOwner:atom({connectionId:'fixture',profile:'default'}),focusedSessionId:atom('browser-fixture'),activeSessionId:atom('browser-fixture'),focusedStoredSessionId:atom('browser-fixture'),connectionId:atom('fixture'),profile:atom('default'),cwd:atom('/synthetic/workspace')},profileRoutes:async()=>[{connectionId:'fixture',profile:'default',targetProfile:'default',mode:'remote'}],notify:value=>document.querySelector('#notice').textContent=value.message,navigate:()=>{},openWorkspace:()=>()=>{},requestProfile:async(route,method,params)=>{calls.push({route,method,params});if(method==='model.options')return{provider:'fixture',model:'fixture-model'};if(method==='config.get')return{value:'high'};if(method==='config.set')return{model:'fixture-model',provider:'fixture'};if(method==='plugin.model-studio.cancel')return{ok:true};if(method!=='plugin.model-studio.call')throw Error('Unexpected native request');const{method:operation,input}=params;switch(operation){case'catalog':return{models,providers:[{id:'fixture',name:'Synthetic provider',status:'Fixture only',limits:null}],updatedAt:new Date().toISOString(),usage:null};case'analysis':return{status:'Synthetic fixture',models:[]};case'providersList':return{providers:[{id:'fixture',name:'Synthetic provider',baseURL:'https://fixture.invalid/v1',package:'OpenAI compatible',scope:'global',authSource:'none',modelCount:1,discoveryMode:'auto',status:'Fixture only'}]};case'verificationList':return{records:{}};case'styleBankList':return{templates:[]};case'settingsGet':return{...settings};case'settingsUpdate':return Object.assign(settings,input);case'preferencesGet':return{favorites:[]};case'preferencesUpdate':return input;case'modelEndpointSet':models[0].endpoint={...models[0].endpoint,mode:input.mode,effective:input.mode==='chat-completions'?'chat-completions':'responses'};return{ok:true};default:throw Error('Fixture refuses '+operation)}}};
`);
fs.writeFileSync(path.join(output, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><title>Hermes Model Studio — synthetic browser check</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:14px system-ui;background:#141619;color:#f3f4f6;margin:20px;color-scheme:dark}button{cursor:pointer}#surface{height:80vh}</style><script type="importmap">{"imports":{"@hermes/plugin-sdk":"./sdk.js","react":"./react.js"}}</script></head><body><h1>Native Hermes Studio browser check</h1><p>Synthetic data. Model generation is refused.</p><button id="models">Open Studio</button> <button id="settings">Settings</button> <button id="side">Side panel</button><p id="notice" role="status"></p><div id="shell"></div><div id="surface"></div><script type="module">
import{createHermesStudio,mountHermesShell,mountHermesSurface}from'./plugin.js';import{calls}from'./sdk.js';
const cleanups=[];const ctx={onDispose:fn=>cleanups.push(fn),onEvent:()=>()=>{},rest:()=>Promise.reject(Error('Unexpected REST call')),register:()=>()=>{},os:{writeClipboard:()=>Promise.resolve(true)}};
const studio=createHermesStudio(ctx);mountHermesShell(document.querySelector('#shell'),studio);let unmount;
document.querySelector('#models').onclick=()=>studio.open();for(const surface of['settings','side'])document.querySelector('#'+surface).onclick=()=>{unmount?.();unmount=mountHermesSurface(document.querySelector('#surface'),studio,surface)};
window.fixture={studio,calls};window.addEventListener('pagehide',()=>cleanups.reverse().forEach(fn=>fn()));
</script></body></html>`);
console.log(output);
