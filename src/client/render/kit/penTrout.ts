import * as THREE from 'three';
import { GeoBuilder, xf } from './builder';

type Point = [number, number, number];

/** Facing +Z. The narrow caudal peduncle, split tail and swept fins remain legible from above. */
export function penTrout() {
  const fish = new GeoBuilder();
  const facet = (a: Point, b: Point, c: Point, color: string) => {
    const surface = new THREE.BufferGeometry();
    surface.setAttribute('position', new THREE.Float32BufferAttribute([...a,...b,...c],3));
    surface.computeVertexNormals();
    fish.add(surface,color);
  };
  // z, half beam, half depth, vertical center, from the tail root to the snout.
  const stations = [
    [-.30,.016,.026,.004],[-.22,.032,.047,0],[-.11,.069,.092,.004],
    [.04,.085,.106,.006],[.16,.077,.089,.006],[.235,.059,.069,.003],[.31,.008,.020,-.006],
  ];
  const bands = ['#376c73','#5a8f92','#c49a86','#c9d8cd','#dbded1','#dbded1',
    '#c9d8cd','#c49a86','#5a8f92','#376c73'];
  const rings = stations.map(([z,w,h,center]) => bands.map((_,i): Point => {
    const angle = (i-.5)*Math.PI*2/bands.length;
    return [Math.sin(angle)*w,center+Math.cos(angle)*h,z];
  }));
  for (let j=1;j<rings.length;j++) for(let i=0;i<bands.length;i++) {
    const k=(i+1)%bands.length, a=rings[j-1][i], b=rings[j-1][k], c=rings[j][k], d=rings[j][i];
    const color=j===rings.length-1 && (i===2 || i===7) ? '#c4cfc0' : bands[i];
    facet(a,d,c,color); facet(a,c,b,color);
  }
  for (let i=0;i<bands.length;i++) {
    const k=(i+1)%bands.length;
    facet(rings[0][k],rings[0][i],[0,.004,-.303],'#687f80');
    facet(rings[6][i],rings[6][k],[0,-.006,.314],'#648287');
  }
  // Each lobe has a ridge so the tail catches light as it flexes.
  for (const sign of [-1,1]) {
    const root:Point=[0,.004,-.254], tip:Point=[0,sign*.12,-.43], notch:Point=[0,.003,-.351];
    const spur:Point=[0,sign*.081,-.394];
    for(const side of [-1,1]){
      const ridge:Point=[side*.014,.004+sign*.049,-.342];
      facet(root,tip,ridge,'#748b87'); facet(tip,spur,ridge,'#b39677');
      facet(spur,notch,ridge,'#94a193'); facet(notch,root,ridge,'#58797b');
    }
  }
  const dorsal:Point=[0,.18,-.101];
  facet([0,.107,.015],dorsal,[.014,.09,-.14],'#697f7a');
  facet([0,.107,.015],[-.014,.09,-.14],dorsal,'#788983');
  facet([0,.059,-.18],[0,.087,-.218],[0,.041,-.235],'#788c86');
  for(const side of [-1,1]) {
    facet([side*.070,.001,.144],[side*.165,-.053,-.018],[side*.070,-.025,.064],'#bb9c7f');
    facet([side*.032,-.068,-.04],[side*.081,-.102,-.12],[side*.037,-.059,-.103],'#9b9e8d');
    const spot=(x:number,y:number,z:number,r:number,color:string) =>
      fish.add(new THREE.SphereGeometry(1,8,6),color,xf(side*x,y,z,0,0,0,r*.54,r,r));
    spot(.064,.027,.214,.024,'#ecd39e');
    spot(.072,.029,.216,.016,'#233e48');
    spot(.078,.035,.221,.0055,'#fcf7d7');
    for(const [z,y,w] of [[-.13,.056,.05],[-.071,.077,.050],[-.024,.06,.065],[.034,.087,.045],[.082,.068,.064]]) {
      spot(w,y,z,.009,'#344f56');
    }
  }
  return fish.build();
}
