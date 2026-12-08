import { useEffect, useState } from 'react';
import * as T from 'three';
import type { IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { businessOwnerId } from '../../shared/world/land';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import { isPhotoFrame, type Postcard } from '../../shared/world/postcards';
import { getKitModel } from '../render/objects/objectRenderer';
import { PHOTO_FRAME_PICTURE } from '../render/kit/propKit';
import { useGame } from '../state/store';
import { harborApi } from './harborApi';

/** Loads the print pinned to a frame once it comes into view, then hands its texture to `show`. */
function whenInView(group: T.Object3D, id: string, version: string, show: (texture: T.Texture) => void) {
  const e = window.__engine!;
  const ac = new AbortController();
  let texture: T.Texture | undefined,
    last = -Infinity,
    loading = false,
    done = false;
  const off = e.addFrameListener(() => {
    if (done || loading || performance.now() - last < 1100) return;
    last = performance.now();
    const p = group.getWorldPosition(new T.Vector3()).project(e.rig.camera);
    if (Math.abs(p.x) > 1.05 || Math.abs(p.y) > 1.05) return;
    loading = true;
    harborApi<{ card: Postcard | null }>('shop-postcard/' + encodeURIComponent(id), undefined, ac.signal)
      .then(async (result) => {
        if (ac.signal.aborted) return;
        if (!result.card || result.card.id !== version) {
          done = true;
          return;
        }
        const img = new Image();
        img.src = result.card.image;
        await img.decode();
        if (ac.signal.aborted) return;
        texture = new T.Texture(img);
        texture.colorSpace = T.SRGBColorSpace;
        texture.anisotropy = 4;
        texture.needsUpdate = true;
        show(texture);
        done = true;
      })
      .catch(() => {})
      .finally(() => {
        loading = false;
      });
  });
  return () => {
    ac.abort();
    off();
    texture?.dispose();
  };
}

/** The print itself, laid on the mat of a photo frame's easel. */
function FramePhoto({ object, version, w, h }: { object: PlacedObject; version: string; w: number; h: number }) {
  const { id, x, z, rot, scale } = object;
  useEffect(() => {
    const e = window.__engine;
    if (!e) return;
    const wx = x - w / 2,
      wz = z - h / 2;
    const group = new T.Group();
    group.name = 'postcard-photo-' + id;
    group.position.set(wx, e.groundHeight(wx, wz) - 0.015, wz);
    group.rotation.y = rot;
    group.scale.setScalar(scale);
    const { y, z: depth, lean, front, width, height } = PHOTO_FRAME_PICTURE;
    const easel = new T.Group();
    easel.position.set(0, y, depth);
    easel.rotation.x = lean;
    group.add(easel);
    e.scene.add(group);
    group.updateMatrixWorld(true);
    const stop = whenInView(group, id, version, (texture) => {
      // Lit like the island, with a little of its own light so the print still reads in the shade and at dusk.
      const print = new T.Mesh(
        new T.PlaneGeometry(width, height),
        new T.MeshStandardMaterial({ map: texture, emissiveMap: texture, emissive: '#ffffff', emissiveIntensity: 0.28, roughness: 0.62 })
      );
      print.position.z = front;
      print.userData.card = version;
      easel.add(print);
      e.renderer.shadowMap.needsUpdate = true;
    });
    return () => {
      stop();
      group.removeFromParent();
      group.traverse((o) => {
        if (o instanceof T.Mesh) {
          o.geometry.dispose();
          o.material.dispose();
        }
      });
    };
  }, [id, x, z, rot, scale, w, h, version]);
  return null;
}

function ShopFrame({ object, version, w, h }: { object: PlacedObject; version: string; w: number; h: number }) {
  const { id, x, z, rot, assetId, scale, floors } = object;
  useEffect(() => {
    const e = window.__engine,
      def = getBuiltinAsset(assetId);
    if (!e || !def) return;
    const group = new T.Group();
    group.name = 'postcard-frame-' + id;
    const bounds = getKitModel(assetId, floors)?.body.boundingBox;
    const side = Math.min(0.7, def.footprint[0] * 0.28) * scale;
    // The painted awning can overhang the plot. Stand the print beyond its actual model.
    const front = (bounds?.max.z ?? def.footprint[1] / 2) * scale + 0.16;
    group.position.set(
      x - w / 2 + side * Math.cos(rot) + front * Math.sin(rot),
      0,
      z - h / 2 - side * Math.sin(rot) + front * Math.cos(rot)
    );
    group.position.y = (def.onWater ? 0 : e.groundHeight(group.position.x, group.position.z)) + 0.52;
    group.rotation.y = rot;
    group.updateMatrixWorld(true);
    const stop = whenInView(group, id, version, (texture) => {
      const plank = new T.Mesh(new T.BoxGeometry(0.78, 0.61, 0.062), new T.MeshStandardMaterial({ color: '#ead5a9' }));
      const post = new T.Mesh(new T.BoxGeometry(0.08, 0.52, 0.073), new T.MeshStandardMaterial({ color: '#9b754e' }));
      post.position.y = -0.33;
      const print = new T.Mesh(new T.PlaneGeometry(0.7, 0.466), new T.MeshBasicMaterial({ map: texture }));
      print.position.set(0, 0.025, 0.033);
      group.add(post, plank, print);
      e.scene.add(group);
    });
    return () => {
      stop();
      group.removeFromParent();
      group.traverse((o) => {
        if (o instanceof T.Mesh) {
          o.geometry.dispose();
          o.material.dispose();
        }
      });
    };
  }, [id, x, z, rot, assetId, scale, floors, w, h, version]);
  return null;
}
export function PostcardWalls({ island }: { island: IslandDTO }) {
  const [walls, setWalls] = useState<Record<string, string>>({});
  const places = useGame((s) => s.economy?.places);
  useEffect(() => {
    const ac = new AbortController();
    let latest = 0;
    async function refresh() {
      const seq = ++latest;
      try {
        const result = await harborApi<{ walls: Record<string, string> }>('postcard-walls', undefined, ac.signal);
        if (!ac.signal.aborted && seq === latest) setWalls(result.walls);
      } catch {
        /* Retry on the next visit or poll. */
      }
    }
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 30000);
    window.addEventListener('lands-postcard-wall', refresh);
    return () => {
      ac.abort();
      clearInterval(timer);
      window.removeEventListener('lands-postcard-wall', refresh);
    };
  }, [island.id]);
  return (
    <>
      {Object.entries(walls).map(([id, version]) => {
        const object = island.objects.find((o) => o.id === id);
        if (!object || getBuiltinAsset(object.assetId)?.hidden) return null;
        const owner = businessOwnerId(
          object,
          places?.find((p) => p.objectId === id)?.operatorId,
          island.claims ?? []
        );
        if (owner && isPhotoFrame(object.assetId))
          return <FramePhoto key={id + ':' + owner} object={object} version={version} w={island.grid.w} h={island.grid.h} />;
        return owner ? (
          <ShopFrame
            key={id + ':' + owner}
            object={object}
            version={version}
            w={island.grid.w}
            h={island.grid.h}
          />
        ) : null;
      })}
    </>
  );
}
