import * as T from 'three';
import { recordAquarium } from './recordAquarium';
import type { FishingRecord } from '../../shared/world/fishing';
import { GeoBuilder, xf } from './kit/builder';

const BRASS = '#d89b47';

export function fishingMonument() {
  const root = new T.Group();
  root.name = 'island-fishing-record';
  const stone = new GeoBuilder();
  function terrace(side: number, cut: number, bottom: number, top: number, color: string, yaw = 0) {
    const a = side / 2, b = a-cut;
    const outline = new T.Shape([[-b,-a],[b,-a],[a,-b],[a,b],[b,a],[-b,a],[-a,b],[-a,-b]]
      .map(([x,z]) => new T.Vector2(x,z)));
    const block = new T.ExtrudeGeometry(outline, {depth:top-bottom, bevelEnabled:false});
    stone.add(block.rotateX(-Math.PI/2),color,xf(0,bottom,0,0,yaw),{shade:[.85,1.05]});
  }
  const yaw = Math.PI*.21;
  terrace(5,.62,-1.26,.22,'#bba88d');
  terrace(4.78,.57,.22,.39,'#ebd8b5');
  terrace(3.83,.51,.39,.56,'#356262',yaw);
  terrace(3.57,.23,.56,1.77,'#486963',yaw);
  terrace(3.70,.42,1.77,1.82,BRASS,yaw);
  terrace(3.80,.47,1.82,1.92,'#ebdbbb',yaw);
  const base = new T.Mesh(stone.build(),new T.MeshStandardMaterial({ vertexColors:true, roughness:.84 }));
  base.castShadow = base.receiveShadow = true;
  root.add(base);
  const award = new T.Group();
  award.rotation.y = yaw;
  const aquarium = recordAquarium();
  award.add(aquarium.root);
  root.add(award);

  const canvas = document.createElement('canvas');
  canvas.width = 1152;
  canvas.height = 420;
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  const inscription = new T.MeshBasicMaterial({map:texture});
  const tablet = new T.PlaneGeometry(3.06,1.12);
  for (const [i, side] of ['front','right','back','left'].entries()) {
    const face = new T.Mesh(tablet, inscription);
    const angle = i*Math.PI/2;
    face.rotation.y = angle;
    face.position.set(1.80*Math.sin(angle),1.165,1.80*Math.cos(angle));
    face.name = 'record-tablet-'+side;
    award.add(face);
  }

  let inscriptionKey: string | undefined;
  function record(best: FishingRecord | null) {
    const key = JSON.stringify(best);
    if (key === inscriptionKey) return;
    inscriptionKey = key;
    root.userData.record = best;
    aquarium.display(best);
    const c = canvas.getContext('2d')!;
    c.fillStyle = '#143f45';
    c.fillRect(0,0,canvas.width,canvas.height);
    c.strokeStyle = '#d4ae71';
    c.lineWidth = 7;
    c.strokeRect(7,7,1138,406);
    c.lineWidth = 2;
    c.strokeRect(19,19,1114,382);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    function center(s: string, y: number, size: number, family: string, color: string) {
      c.font = 'bold '+size+'px '+family;
      const width = c.measureText(s).width;
      const fitted = width > 1030 ? Math.floor(size*1030/width) : size;
      c.font = 'bold '+fitted+'px '+family;
      c.fillStyle = color;
      c.fillText(s,576,y);
      return fitted;
    }
    center('ISLAND FISHING RECORD',77,43,'Georgia','#eed09b');
    const nameSize = center(best ? 'u/'+best.name : 'First catch awaits',200,126,'Georgia','#fff6df');
    c.fillStyle = '#c39e65';
    c.fillRect(365,284,422,3);
    center(best ? best.species+'   ·   '+best.cm+' cm' : 'Land a fish to set the record',341,Math.min(52,Math.floor(.8*nameSize)),'Georgia','#f0d6ab');
    texture.needsUpdate = true;
  }
  record(null);
  return {
    root, record, frame: aquarium.frame,
    dispose() {
      root.removeFromParent();
      aquarium.dispose();
      const geometries = new Set<T.BufferGeometry>();
      const materials = new Set<T.Material>();
      root.traverse(object => {
        if (!(object instanceof T.Mesh)) return;
        geometries.add(object.geometry);
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
      });
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      texture.dispose();
    },
  };
}
