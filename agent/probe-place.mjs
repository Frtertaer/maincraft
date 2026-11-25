import { EventEmitter } from "events";
import { Vec3 } from "vec3";
const { executeAction } = await import("/workspace/maincraft/agent/src/actions.js");
const world = new Map();
const NKey = (x,y,z)=>`${x},${y},${z}`;
world.set(NKey(0,65,3),"netherrack");
const items=[{name:"netherrack",count:64}];
const bot=Object.assign(new EventEmitter(),{
  entity:{position:new Vec3(0.5,67.25,3.5),yaw:0,pitch:0,onGround:true,velocity:new Vec3(0,0,0),metadata:[0],eyeHeight:1.62},
  entities:{},health:20,food:20,oxygenLevel:20,
  game:{dimension:"the_nether"},
  inventory:{items:()=>items.slice(),slots:new Array(46).fill(null)},
  heldItem:null,
  blockAt(p){const n=world.get(NKey(Math.floor(p.x),Math.floor(p.y),Math.floor(p.z)))||"air";return {name:n,position:new Vec3(Math.floor(p.x),Math.floor(p.y),Math.floor(p.z)),boundingBox:/^(air|cave_air|void_air)$/.test(n)?"empty":"block",diggable:true,canHarvest:()=>true,type:n==="air"?0:1};},
  findBlock:()=>null,findBlocks:()=>[],
  pathfinder:{goal:null,setGoal(){},setMovements(){},isBuilding:()=>false},
  setControlState(){},clearControlStates(){},activateItem(){},deactivateItem(){},
  equip:async(it)=>{bot.heldItem=it;return it;},
  placeBlock:async(ref,face)=>{console.log("placeBlock called",JSON.stringify(ref.position),JSON.stringify(face));world.set(NKey(ref.position.x+face.x,ref.position.y+face.y,ref.position.z+face.z),"netherrack");},
  lookAt:async()=>{},look:async()=>{},consume:async()=>{},
  dig:async()=>{},digTime:()=>100,attack:async()=>{},waitForTicks:async()=>{},chat(){},
});
const r=await executeAction(bot,{type:"place",item:"netherrack",x:0,y:66,z:3,face:"top"},null);
console.log("result:",JSON.stringify(r));
console.log("cell:",bot.blockAt(new Vec3(0,66,3)).name);
