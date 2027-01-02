'use strict';
function stableVersion(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/.test(value)) throw new Error('Expected a stable version: major.minor.patch[.build]');
  const parts=value.split('.').map(Number);
  if(!parts.every(Number.isSafeInteger))throw new Error('Version exceeds supported range');
  return parts;
}
function versionAtLeast(actual, minimum) {
  const a=stableVersion(actual),b=stableVersion(minimum);
  for(let i=0;i<Math.max(a.length,b.length);i++)if((a[i]||0)!==(b[i]||0))return (a[i]||0)>(b[i]||0);
  return true;
}
const MIN_VERSION_KEYS = ['minWorkBabbyVersion', 'minWorkDaddyVersion'];
/** 新键优先，旧键（5.2.0.25 及更早分发的任务/包）继续识别；两键同时出现时都必须合法，以新键为准。 */
function minRequiredVersion(requires) {
  if(!requires||typeof requires!=='object')return undefined;
  for(const key of MIN_VERSION_KEYS)if(Object.prototype.hasOwnProperty.call(requires,key))return requires[key];
  return undefined;
}
function validateRequirements(requires) {
  if(!requires||typeof requires!=='object'||Array.isArray(requires))throw new Error('requires must be an object');
  const allowed=new Set([...MIN_VERSION_KEYS,'taskSchemaVersion','capabilities','profiles','platforms']);
  for(const key of Object.keys(requires))if(!allowed.has(key)&&!/^x-[a-z0-9][a-z0-9.-]*$/.test(key))throw new Error('Unsupported requirement: '+key);
  const present=MIN_VERSION_KEYS.filter(key=>Object.prototype.hasOwnProperty.call(requires,key));
  // 至少声明一个最低版本字段，保持旧版必填语义；同时出现时两键都必须通过校验。
  if(!present.length)stableVersion(undefined);
  for(const key of present)stableVersion(requires[key]);
  if(!Number.isSafeInteger(requires.taskSchemaVersion)||requires.taskSchemaVersion<1)throw new Error('Invalid taskSchemaVersion');
  for(const key of ['capabilities','profiles','platforms']){
    const value=requires[key];
    if(key!=='capabilities'&&value==null)continue;
    if(!Array.isArray(value)||value.length>100||value.some(v=>typeof v!=='string'||!v.trim()||v.length>200))throw new Error('Invalid requirement: '+key);
  }
  return requires;
}
function assessRequirements(requires, runtime, actualCapabilities=[]) {
  const issues=[];
  if(requires){
    validateRequirements(requires);
    const minVersion=minRequiredVersion(requires);
    if(!runtime.version||!versionAtLeast(runtime.version,minVersion))issues.push({code:'workbabby_version',required:minVersion});
    if(![1,2,3].includes(requires.taskSchemaVersion))issues.push({code:'unsupported_task_schema'});
    if(requires.profiles&&!requires.profiles.includes(runtime.profileId))issues.push({code:'profile',allowed:requires.profiles});
    if(requires.platforms&&!requires.platforms.includes(runtime.platform))issues.push({code:'platform',allowed:requires.platforms});
  }
  const available=new Set(runtime.capabilities||[]);
  for(const capability of new Set([...(requires&&requires.capabilities||[]),...actualCapabilities]))if(!available.has(capability))issues.push({code:'capability',capability});
  return issues;
}
module.exports={stableVersion,versionAtLeast,validateRequirements,assessRequirements,minRequiredVersion};
