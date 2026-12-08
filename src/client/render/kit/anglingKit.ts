import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** A saltwater spinning reel. The foot clamps to a rod pointing along local +Z. */
export function spinningReel() {
  const alloy = new T.MeshStandardMaterial({ vertexColors: true, metalness: .26, roughness: .44 });
  const graphite = '#344854', nickel = '#d2dfe1', copper = '#f28b4f';
  const pieces: T.BufferGeometry[] = [];
  const v = (x: number, y: number, z: number) => new T.Vector3(x,y,z);
  function paint(geometry: T.BufferGeometry, color: string, x=0, y=0, z=0) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    if (g !== geometry) geometry.dispose();
    g.translate(x,y,z);
    const tint = new T.Color(color);
    const colors = new Float32Array(g.getAttribute('position').count * 3);
    for (let i=0; i<colors.length; i+=3) tint.toArray(colors, i);
    g.setAttribute('color', new T.BufferAttribute(colors,3));
    pieces.push(g);
  }
  function tube(points: T.Vector3[], radius: number, color: string) {
    paint(new T.TubeGeometry(new T.CatmullRomCurve3(points), 16, radius, 7, false),color);
  }
  function spool(z: number, length: number, back: number, front: number, color: string) {
    const geo = new T.CylinderGeometry(front,back,length,24).rotateX(Math.PI/2);
    paint(geo,color,0,-.071,z);
  }
  function finish(name: string) {
    const mesh = new T.Mesh(mergeGeometries(pieces),alloy);
    mesh.name = name;
    mesh.castShadow = true;
    pieces.forEach(g => g.dispose());
    pieces.length = 0;
    return mesh;
  }
  paint(new T.BoxGeometry(.022,.011,.079),graphite,0,-.010,0);
  tube([v(0,-.014,-.018),v(0,-.043,-.009),v(0,-.059,.011)],.009,nickel);
  const housing = new T.SphereGeometry(1,20,14).scale(.029,.034,.048);
  paint(housing,graphite,0,-.077,-.009);
  spool(.024,.020,.034,.040,nickel);
  spool(.042,.021,.036,.029,graphite);
  spool(.058,.024,.029,.031,'#7be0cb');
  spool(.074,.008,.038,.037,copper);
  spool(.082,.010,.026,.015,graphite);
  tube([v(-.034,-.071,.023),v(-.041,-.044,.046),v(-.026,-.039,.084),
    v(.016,-.042,.090),v(.039,-.058,.064),v(.035,-.071,.030)],.0035,nickel);
  const root = finish('spinning-reel');
  // Baked separately so the crank can turn as the player reels in a catch.
  tube([v(0,0,0),v(-.020,0,0),v(-.034,.005,-.020),v(-.040,.014,-.039)],.0055,nickel);
  paint(new T.SphereGeometry(1,12,8).scale(.018,.010,.011),graphite,-.048,.014,-.039);
  const crank = finish('reel-handle');
  crank.position.set(-.023,-.077,-.012);
  root.add(crank);
  return { root, crank };
}

/** Colour bands follow the shaped jersey sleeve into both the seated and casting poses. */
export function fishingSleeve(curve: T.CatmullRomCurve3, shirt: string) {
  const rings = 24, sides = 12;
  const geometry = new T.TubeGeometry(curve,rings,.038,sides,false);
  const colors = new Float32Array((rings+1)*(sides+1)*3);
  const dye = new T.Color();
  for (let i=0; i<=rings; i++) {
    const u=i/rings;
    dye.set(u < .18 ? '#ff744e' : u < .23 || (u > .73 && u < .81) ? '#f8eaca' : u > .88 ? '#294b5a' : shirt);
    for (let j=0; j<=sides; j++) dye.toArray(colors,3*(i*(sides+1)+j));
  }
  geometry.setAttribute('color',new T.BufferAttribute(colors,3));
  return geometry;
}
