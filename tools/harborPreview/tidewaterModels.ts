import { DEFAULT_PALETTE, sanitizeBlueprint, type Blueprint } from '../../src/shared/assets/blueprint';
import type { Prim } from '../../src/shared/assets/recipe';

type Point = Prim['pos'];
function part(shape: Prim['shape'], pos: Point, size: Point, color: string, rot?: Point): Prim {
  return { shape, pos, size, color, ...(rot && {rot}) };
}
const timber = '#ad7957', teak = '#d9a779', rope = '#eee2be', steel = '#365e63';

export function netPen(): Prim[] {
  // An open collar with a service pontoon. The retaining net hangs down from the rim.
  const rim = [[-.98,-.73],[.98,-.73],[1.36,-.4],[1.36,.4],[.98,.73],[-.98,.73],[-1.36,.4],[-1.36,-.4]];
  const tube = (points:number[][], radius:number, color:string):Prim => ({
    shape:'tube',pos:[0,0,0],size:[2.9,.32,1.8],points,radius,color,
  });
  const parts: Prim[] = [];
  // Two half-loops meet under the floats. Each has its own handline and rope net.
  for(const start of [0,4]){
    const edge=Array.from({length:5},(_,i)=>rim[(i+start)%rim.length]);
    const rimAt=(y:number)=>edge.map(([x,z])=>[x,y,z]);
    parts.push(tube(rimAt(.072),.054,steel),tube(rimAt(.254),.014,rope));
    for(const stagger of [0,1]){
      const mesh:number[][]=[];
      for(let j=0;j<4;j++){
        const [x,z]=edge[j], [ex,ez]=edge[j+1];
        for(let k=0;k<3;k++) mesh.push([x+(ex-x)*k/3,(j+k+stagger)%2 ? .197 : .02,z+(ez-z)*k/3]);
      }
      mesh.push([edge[4][0],stagger ? .197 : .02,edge[4][1]]);
      parts.push(tube(mesh,.008,'#61918c'));
    }
  }
  for(const [i,[x,z]] of rim.entries()){
    parts.push(part('cylinder',[x,.154,z],[.041,.23,.041],steel));
    if(i%2===0) parts.push(part('sphere',[x,.084,z],[.145,.105,.17],i%4===0?'#ec9d61':'#e2c792'));
  }
  parts.push(part('box',[0,.124,-.83],[1.80,.10,.29],timber));
  for(let i=0;i<8;i++) parts.push(part('box',[(i-3.5)*.216,.187,-.83],[.208,.04,.31],i%3===1?'#c38a64':teak));
  for(const x of [-.67,-.35]) parts.push(part('box',[x,.285,-.84],[.045,.21,.16],steel));
  parts.push(part('cylinder',[-.51,.38,-.84],[.17,.31,.17],'#bc9371',[0,0,90]));
  for(const x of [-.68,-.34]) parts.push(part('cylinder',[x,.38,-.84],[.23,.027,.23],steel,[0,0,90]));
  parts.push(part('box',[.59,.274,-.82],[.29,.15,.20],'#9dbbb1'),part('box',[.59,.358,-.82],[.32,.035,.22],rope));
  return parts;
}

export function tideglassLodge(): Blueprint {
  const details: Prim[] = [];
  // Exposed piles and an open veranda keep the water visible under the rooms.
  for(const x of [-1.08,1.08]) for(const z of [-.76,.78])
    details.push(part('cylinder',[x,.17,z],[.13,.75,.13], '#856247'));
  details.push(part('box',[0,.54,0],[2.47,.13,1.86],timber),
    part('box',[0,.615,0],[2.50,.042,1.89],teak),
    part('box',[.85,.555,-1.19],[.48,.094,.59],teak));
  for(const x of [-1.14,.15,1.14]) details.push(part('cylinder',[x,.795,.85],[.055,.36,.055],rope));
  details.push(part('box',[-.49,.96,.85],[1.35,.052,.054],rope),
    part('box',[.84,.94,.85],[.65,.045,.052],rope),
    part('box',[-.49,.80,.85],[1.32,.026,.034],rope));
  // A small landing steps down to the water under the break in the rail.
  for(let i=0;i<3;i++) details.push(part('box',[.35,.47-i*.115,.96+i*.16],[.42,.09,.21],teak));
  for(const x of [-.99,-.15]) details.push(part('box',[x,.99,.58],[.042,.72,.042],rope));
  details.push(part('box',[-.57,1.345,.41],[1.02,.063,.45],'#f3cb7e',[-8,0,0]),
    part('box',[-.57,1.30,.64],[1.04,.105,.035],'#bc7451'));
  for(const x of [-1.06,1.07]) {
    details.push(part('cylinder',[x,.95,.70],[.06,.65,.06],steel),
      {...part('sphere',[x,1.3,.70],[.15,.17,.15],'#ffd893'),glow:true});
  }

  details.push(part('torus',[.87,.83,.895],[.22,.046,.22],'#df835a'),
    part('box',[.80,.68,.39],[.32,.078,.34],'#5a898b'),
    part('box',[.80,.78,.26],[.32,.25,.056],'#9ac8b8',[-14,0,0]));
  return sanitizeBlueprint({
    version:1, footprint:[3,3],
    palette:{...DEFAULT_PALETTE, wall:'#e7c397',wall2:'#93c3b6',wood:'#865b47',trim:'#fff1cf',
      roof:'#397e80',roof2:'#bd7955',accent:'#bc7654'},
    volumes:[
      {shape:'box',pos:[-.55,-.29],size:[1.13,1.20],elevation:.63,height:.86,wall:'wall',
        roof:{type:'gable',ridge:'z',height:.67,overhang:.115,color:'roof'},timber:true,
        door:{side:'s',style:'arched',color:'wood'},windows:{sides:['e','w','n'],rows:1,perRow:2,shutters:true}},
      {shape:'box',pos:[.61,-.28],size:[.91,.97],elevation:.63,height:.67,wall:'wall2',
        roof:{type:'hip',height:.42,overhang:.095,color:'roof2'},
        windows:{sides:['s','e','n'],rows:1,perRow:1,shutters:true}},
      {shape:'box',pos:[-.46,-.14],size:[.42,.42],elevation:1.75,height:.34,wall:'wall2',
        roof:{type:'gable',ridge:'x',height:.20,overhang:.055,color:'roof2'},
        windows:{sides:['e'],rows:1,perRow:1}},
    ],details,
  } satisfies Blueprint, true);
}
