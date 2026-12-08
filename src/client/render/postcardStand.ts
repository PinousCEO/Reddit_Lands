import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Engine } from './Engine';
import { GeoBuilder, cyl, rbox, xf } from './kit/builder';
import type { postcardSite } from './harborSites';

function shopfront() {
  const page = document.createElement('canvas');
  page.width = 512;
  page.height = 400;
  const c = page.getContext('2d')!;
  c.fillStyle = '#1b6663';
  c.fillRect(0, 0, 512, 400);
  c.strokeStyle = '#dec387';
  c.lineWidth = 5;
  c.strokeRect(9, 9, 494, 382);
  c.fillStyle = '#fff5d7';
  c.textAlign = 'center';
  c.font = 'bold 54px Georgia';
  c.fillText('Postcards', 256, 74);
  function print(x: number, y: number, tilt: number, dusk: boolean) {
    c.save();
    c.translate(x, y);
    c.rotate(tilt);
    c.fillStyle = '#fff0d8';
    c.fillRect(-103, -77, 206, 155);
    c.fillStyle = dusk ? '#e8ad8d' : '#99cfc2';
    c.fillRect(-91, -66, 182, 120);
    c.fillStyle = dusk ? '#ffe6a5' : '#fff2c7';
    c.beginPath(); c.arc(49, -35, 14, 0, Math.PI * 2); c.fill();
    c.fillStyle = dusk ? '#777590' : '#608f80';
    c.beginPath(); c.moveTo(-91, 22); c.quadraticCurveTo(-35, -35, 2, 4);
    c.quadraticCurveTo(41, -25, 91, 11); c.lineTo(91, 54); c.lineTo(-91, 54); c.fill();
    c.fillStyle = dusk ? '#888fa6' : '#71b3b1'; c.fillRect(-91, 21, 182, 33);
    c.fillStyle = '#fff0d6'; c.fillRect(-60, 32, 44, 3); c.fillRect(28, 43, 32, 2);
    c.restore();
  }
  print(147, 196, -.105, false);
  print(352, 215, .095, true);
  c.fillStyle = '#efdcb4';
  c.fillRect(52, 317, 408, 4);
  c.font = 'italic 32px Georgia'; c.fillText('From the island', 256, 363);
  const map = new T.CanvasTexture(page);
  map.colorSpace = T.SRGBColorSpace;
  return map;
}

export function postcardStand(engine: Engine, site: ReturnType<typeof postcardSite>) {
  const geo = new GeoBuilder();
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: string) =>
    geo.add(rbox(w, h, d, .025, 2), color, xf(x, y, z));
  // A short continuation of the clubhouse jetty puts the camera beyond the parasol.
  if (site.terrace) {
    for (let i = 0; i < 8; i++)
      box(.187, .15, 1.83, (i - 3.5) * .195, -.08, 0, i % 3 ? '#c9a77e' : '#b99670');
    for (const z of [-.78, .78])
      geo.add(cyl(.065, .075, .85, 12), '#80674e', xf(-.66, -.39, z));
  }
  for (const side of [-1, 1]) {
    box(.072, .65, .08, side * .31, .325, 0, '#806449');
    box(.12, .045, .27, side * .31, .024, 0, '#826a56');
  }
  box(.83, .66, .18, 0, .69, 0, '#dcb780');
  box(.87, .055, .24, 0, .374, 0, '#997454');
  box(.86, .07, .24, 0, 1.026, 0, '#ecd7a8');
  // A seafoam bellows camera crowns the print rack. Its brass lens faces the street.
  box(.51, .29, .215, 0, 1.20, 0, '#397b78');
  box(.48, .044, .225, 0, 1.34, 0, '#e2c995');
  box(.135, .07, .12, -.115, 1.387, 0, '#476363');
  box(.075, .037, .073, .164, 1.375, .014, '#eaa873');
  for (const side of [-1, 1]) {
    geo.add(cyl(.115, .115, .06, 24), '#bb9960', xf(.03, 1.21, side * .129, Math.PI / 2));
    geo.add(cyl(.084, .084, .07, 24), '#374f57', xf(.03, 1.21, side * .158, Math.PI / 2));
    geo.add(cyl(.052, .052, .075, 20), '#85bfc1', xf(.03, 1.21, side * .163, Math.PI / 2));
  }
  const rack = new T.Mesh(geo.build(), new T.MeshStandardMaterial({ vertexColors: true, roughness: .78 }));
  rack.name = 'island-postcard-stand';
  rack.position.set(site.x, site.terrace ? .47 : engine.groundHeight(site.x, site.z), site.z);
  rack.rotation.y = site.terrace ? 0 : .32;
  rack.castShadow = rack.receiveShadow = true;
  const map = shopfront();
  const faces = new T.MeshStandardMaterial({ map, roughness: .85 });
  // Both printed faces are one mesh: a single draw call for the rack's signboard.
  const sides = [-1, 1].map(side =>
    new T.PlaneGeometry(.776, .607).rotateY(side < 0 ? Math.PI : 0).translate(0, .697, .092 * side));
  const faceGeometry = mergeGeometries(sides);
  sides.forEach(g => g.dispose());
  rack.add(new T.Mesh(faceGeometry, faces));
  engine.scene.add(rack);
  rack.updateMatrixWorld(true);
  const unregister = engine.registerActivityMesh(rack, 'photo');
  engine.renderer.shadowMap.needsUpdate = true;
  return () => {
    unregister();
    rack.removeFromParent();
    rack.geometry.dispose();
    rack.material.dispose();
    faceGeometry.dispose();
    faces.dispose();
    map.dispose();
    engine.renderer.shadowMap.needsUpdate = true;
  };
}
