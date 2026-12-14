// Draws the set's props, marks and (optionally) their sockets, and lets you drag a prop across the floor.
// The data lives in studio/set.js / props.js; this only mirrors it into the three.js scene.
import * as THREE from 'three';
import { PROP_CATALOG, listTargets } from './props.js';

const SOCKET_COLORS = { seat: 0xf0b34a, entry: 0x4fe3c1, surface: 0x8ab4ff, hand: 0xff7aa8, screen: 0xc79bff, mark: 0xffffff };

function geometryFor(part) {
  if (part.shape === 'sphere') return new THREE.SphereGeometry(part.size[0], 20, 14);
  if (part.shape === 'cylinder') return new THREE.CylinderGeometry(part.size[0], part.size[1], part.size[2], 20);
  return new THREE.BoxGeometry(...part.size);
}

const textures = new Map();
/** A texture by url, loaded once. `onLoad` runs when it is ready (a failed load leaves the plain colour). */
function textureFor(url, onLoad) {
  if (!textures.has(url)) {
    const entry = { texture: null, waiting: [] };
    textures.set(url, entry);
    new THREE.TextureLoader().load(url, (texture) => { texture.colorSpace = THREE.SRGBColorSpace; entry.texture = texture; entry.waiting.forEach((fn) => fn(texture)); entry.waiting = []; }, undefined, () => { entry.failed = true; });
  }
  const entry = textures.get(url);
  if (entry.texture) return entry.texture;
  if (!entry.failed) entry.waiting.push(onLoad);
  return null;
}

export class PropLayer {
  /** @param view StageView  @param options { onMove(id, [x, z]) -> void, onPick(id) } */
  constructor(view, { onMove = () => {}, onPick = () => {}, onMovePoint = () => {} } = {}) {
    this.onMovePoint = onMovePoint;
    this.handles = [];
    this.view = view;
    this.onMove = onMove;
    this.onPick = onPick;
    this.group = new THREE.Group(); this.group.name = 'props';
    this.helpers = new THREE.Group(); this.helpers.name = 'prop-helpers';   // marks and sockets: a viewport aid, not part of the picture
    view.scene.add(this.group, this.helpers);
    view.overlayNodes = [...(view.overlayNodes || []), this.helpers];
    this.showSockets = false;
    this.selected = null;
    this.nodes = new Map();
    this.#drag();
  }

  /** Rebuild from a set. Props are a handful of boxes: rebuilding is cheaper than diffing. */
  sync(set) {
    this.lastSet = set;
    for (const node of [...this.group.children, ...this.helpers.children]) {
      node.removeFromParent();
      node.traverse((child) => { child.geometry?.dispose(); child.material?.dispose?.(); });
    }
    this.nodes.clear();
    for (const prop of set.props) {
      const entry = PROP_CATALOG[prop.type];
      const root = new THREE.Group();
      root.name = prop.id; root.userData.propId = prop.id;
      root.position.fromArray(prop.position);
      root.rotation.y = (prop.yaw * Math.PI) / 180;
      root.scale.setScalar(prop.scale);
      for (const part of entry.parts) {
        const material = new THREE.MeshStandardMaterial({ color: part.color || prop.color, roughness: 0.8, metalness: 0.05 });
        if (part.screen && prop.image) {
          const map = textureFor(prop.image, () => this.sync(this.lastSet));
          if (map) { material.map = map; material.color.set(0xffffff); material.emissive.set(0xffffff); material.emissiveMap = map; material.emissiveIntensity = 0.6; }
        }
        const mesh = new THREE.Mesh(geometryFor(part), material);
        mesh.position.fromArray(part.at);
        mesh.userData.propId = prop.id;
        root.add(mesh);
      }
      if (prop.id === this.selected) {
        const box = new THREE.Box3();
        for (const part of entry.parts) {
          const half = part.shape === 'sphere' ? [part.size[0], part.size[0], part.size[0]] : part.shape === 'cylinder' ? [Math.max(part.size[0], part.size[1]), part.size[2] / 2, Math.max(part.size[0], part.size[1])] : part.size.map((n) => n / 2);
          box.expandByPoint(new THREE.Vector3(part.at[0] - half[0], part.at[1] - half[1], part.at[2] - half[2]));
          box.expandByPoint(new THREE.Vector3(part.at[0] + half[0], part.at[1] + half[1], part.at[2] + half[2]));
        }
        root.add(new THREE.Box3Helper(box, 0xf0b34a));
      }
      this.group.add(root);
      this.nodes.set(prop.id, root);
    }
    this.#backdrop(set.backdrop);
    this.#paths(set.paths);
    for (const mark of set.marks) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.1, 0.14, 32), new THREE.MeshBasicMaterial({ color: SOCKET_COLORS.mark, side: THREE.DoubleSide, transparent: true, opacity: 0.8 }));
      ring.rotation.x = -Math.PI / 2; ring.position.set(mark.position[0], 0.004, mark.position[2]);
      const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.12, 8), new THREE.MeshBasicMaterial({ color: SOCKET_COLORS.mark }));
      arrow.rotation.x = Math.PI / 2; arrow.rotation.z = (mark.yaw * Math.PI) / 180; arrow.position.set(mark.position[0], 0.01, mark.position[2]);
      this.helpers.add(ring, arrow);
    }
    this.#sockets(set);
  }

  /**
   * Put props where a bake or a live performance has them: `states` is a Map prop id -> { hand: 'l'|'r' } (in a hand) or
   * { position: [x, y, z], yaw } (put down somewhere); any prop not in it is where the set says. `hands` gives the two
   * hand bones; the carried prop's grip socket goes to the hand.
   */
  follow(states, hands) {
    const set = this.lastSet;
    if (!set) return;
    for (const prop of set.props) {
      const node = this.nodes.get(prop.id);
      if (!node) continue;
      const state = states?.get(prop.id);
      const grip = PROP_CATALOG[prop.type].sockets.find((socket) => socket.kind === 'hand');
      if (state?.hand && hands?.[state.hand] && grip) {
        const bone = hands[state.hand];
        bone.updateWorldMatrix(true, false);
        bone.getWorldPosition(this.#point);
        const offset = new THREE.Vector3(grip.at[0], grip.at[1], grip.at[2]).multiplyScalar(prop.scale);
        node.position.copy(this.#point).sub(offset);                      // the prop keeps its own turn; its grip socket sits in the hand
        node.rotation.y = (prop.yaw * Math.PI) / 180;
        continue;
      }
      if (state?.position) { node.position.fromArray(state.position); node.rotation.y = (state.yaw * Math.PI) / 180; continue; }
      node.position.fromArray(prop.position); node.rotation.y = (prop.yaw * Math.PI) / 180;
    }
  }

  #point = new THREE.Vector3();

  /** A flat picture well behind the stage, always facing the viewer's side; it ignores fog and lights. */
  #backdrop(backdrop) {
    if (this.backdropMesh) { this.backdropMesh.removeFromParent(); this.backdropMesh.geometry.dispose(); this.backdropMesh.material.dispose(); this.backdropMesh = null; }
    if (!backdrop) return;
    const map = textureFor(backdrop.image, () => this.sync(this.lastSet));
    if (!map) return;
    const height = 7; const width = height * (map.image?.width && map.image?.height ? map.image.width / map.image.height : 16 / 9);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), new THREE.MeshBasicMaterial({ map, fog: false, depthWrite: false }));
    mesh.position.set(0, height / 2 - 0.4, -7); mesh.renderOrder = -10; mesh.name = 'backdrop';
    this.group.add(mesh);
    this.backdropMesh = mesh;
  }

  /** Each path as a line on the floor with a handle at every point (the handles are what you drag). */
  #paths(paths) {
    this.handles = [];
    for (const path of paths) {
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(path.points.map(([x, z]) => new THREE.Vector3(x, 0.012, z))), new THREE.LineBasicMaterial({ color: 0x8ab4ff, depthTest: false }));
      line.renderOrder = 11;
      this.helpers.add(line);
      path.points.forEach(([x, z], index) => {
        const handle = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 8), new THREE.MeshBasicMaterial({ color: index === 0 ? 0x4fe3c1 : index === path.points.length - 1 ? 0xf0b34a : 0x8ab4ff, depthTest: false }));
        handle.position.set(x, 0.03, z); handle.renderOrder = 12;
        handle.userData = { pathId: path.id, index };
        this.helpers.add(handle); this.handles.push(handle);
      });
    }
  }

  #sockets(set) {
    if (!this.showSockets) return;
    for (const target of listTargets(set).filter((item) => item.kind !== 'mark' && item.kind !== 'center')) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), new THREE.MeshBasicMaterial({ color: SOCKET_COLORS[target.kind] ?? 0xffffff, depthTest: false }));
      dot.position.fromArray(target.position); dot.renderOrder = 12;
      const a = (target.yaw * Math.PI) / 180;
      const tip = new THREE.Vector3(target.position[0] + Math.sin(a) * 0.14, target.position[1], target.position[2] + Math.cos(a) * 0.14);
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([dot.position, tip]), new THREE.LineBasicMaterial({ color: SOCKET_COLORS[target.kind] ?? 0xffffff, depthTest: false }));
      line.renderOrder = 12;
      this.helpers.add(dot, line);
    }
  }

  toggleSockets(set, on = !this.showSockets) { this.showSockets = Boolean(on); this.sync(set); return this.showSockets; }

  select(id, set) { this.selected = id; if (set) this.sync(set); }

  /** Drag a prop along the floor with the mouse; the orbit controls rest while it is held. */
  #drag() {
    const { renderer, camera, controls } = this.view;
    const canvas = renderer.domElement;
    const ray = new THREE.Raycaster(); const ndc = new THREE.Vector2();
    const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0); const hit = new THREE.Vector3();
    let held = null;
    const aim = (event) => {
      const rect = canvas.getBoundingClientRect();
      ndc.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
    };
    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || (!this.nodes.size && !this.handles.length)) return;
      aim(event);
      const grabbed = ray.intersectObjects(this.handles, false)[0]?.object.userData;
      if (grabbed?.pathId) { held = { handle: grabbed, grab: [0, 0] }; controls.enabled = false; canvas.setPointerCapture?.(event.pointerId); return; }
      const found = ray.intersectObjects([...this.nodes.values()], true)[0];
      const id = found?.object.userData.propId;
      if (!id) return;
      held = { id, grab: null };
      if (ray.ray.intersectPlane(floor, hit)) { const node = this.nodes.get(id); held.grab = [node.position.x - hit.x, node.position.z - hit.z]; }
      controls.enabled = false;
      canvas.setPointerCapture?.(event.pointerId);
      this.onPick(id);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!held?.grab) return;
      aim(event);
      if (ray.ray.intersectPlane(floor, hit)) {
        if (held.handle) this.onMovePoint(held.handle.pathId, held.handle.index, [hit.x, hit.z]);
        else this.onMove(held.id, [hit.x + held.grab[0], hit.z + held.grab[1]]);
      }
    });
    const release = () => { if (held) { held = null; controls.enabled = true; } };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
  }
}
