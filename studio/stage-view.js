// The stage the character performs on: renderer, scene, lights, floor and an
// orbiting camera. It owns no character and no clock; the app hands it the
// model to show and calls render() once per frame.
//
// Units follow the rig contract of renderer/puppet/rig.js: the character is
// one unit tall and, in its own model space, stands with its soles on
// y = -0.5. The stage lifts the model by half a unit so the soles touch the
// floor at y = 0.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CAMERA_VIEWS } from './debug-actions.js';
import { defaultSet } from './set.js';

const FLOOR_RADIUS = 3;
const CHEST_HEIGHT = 0.62;

export class StageView {
  /** @param host element the canvas goes into (it fills it and follows its size) */
  constructor(host) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x0b1020, 1);
    this.renderer.domElement.setAttribute('aria-label', 'Stage view');
    host.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x0b1020, 6, 14);
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.02, 60);
    this.camera.position.set(0.35, 0.95, 2.6);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, CHEST_HEIGHT, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.minDistance = 0.6;
    this.controls.maxDistance = 9;
    this.controls.maxPolarAngle = Math.PI * 0.495;          // never below the floor
    this.controls.update();

    this.applyLights(defaultSet().lights);
    this.#floor();

    this.actorRoot = new THREE.Group();                     // the character's place on the stage
    this.actorRoot.name = 'actor-root';
    this.scene.add(this.actorRoot);

    this.resize();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
  }

  /** Rebuild the lights from a set's `lights` (studio/set.js). Cheap enough to call on every slider move. */
  applyLights(lights) {
    for (const light of this.lightNodes || []) { light.removeFromParent(); light.dispose?.(); }
    this.lightNodes = lights.map((spec) => {
      const light = spec.kind === 'hemisphere'
        ? new THREE.HemisphereLight(spec.color, spec.ground, spec.intensity)
        : new THREE.DirectionalLight(spec.color, spec.intensity);
      if (spec.position) light.position.fromArray(spec.position);
      light.name = `light-${spec.id}`;
      this.scene.add(light);
      return light;
    });
  }

  /** Put the camera where a set's camera says (a cut, or "go to"). The orbit controls follow so a drag starts from there. */
  applyCamera(spec) {
    this.camera.position.fromArray(spec.position);
    this.controls.target.fromArray(spec.target);
    if (this.camera.fov !== spec.fov) { this.camera.fov = spec.fov; this.camera.updateProjectionMatrix(); }
    this.controls.update();
  }

  /** The viewport camera as a set camera (to save it). */
  cameraSpec() {
    const round = (v) => [v.x, v.y, v.z].map((n) => Math.round(n * 1000) / 1000);
    return { position: round(this.camera.position), target: round(this.controls.target), fov: this.camera.fov };
  }

  #floor() {
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(FLOOR_RADIUS, 96),
      new THREE.MeshStandardMaterial({ color: 0x1a2134, roughness: 0.92, metalness: 0 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.name = 'floor';
    this.scene.add(floor);
    const grid = new THREE.GridHelper(FLOOR_RADIUS * 2, 24, 0x3a4766, 0x252e45);
    grid.position.y = 0.001;
    grid.material.transparent = true;
    grid.material.opacity = 0.55;
    this.scene.add(grid);
    this.grid = grid;
  }

  // ---- camera presets and debug overlays (studio/debug-actions.js) ----------------------------

  /** Jump to a named camera preset (CAMERA_VIEWS). */
  setView(name) {
    const view = CAMERA_VIEWS[name];
    if (!view) throw new RangeError(`Unknown camera view "${name}".`);
    this.camera.position.fromArray(view.position);
    this.controls.target.fromArray(view.target);
    this.controls.update();
    return name;
  }

  toggleGrid(on = !this.grid.visible) {
    this.grid.visible = Boolean(on);
    return this.grid.visible;
  }

  /** Bones drawn as lines over the character. Follows the model it was made for. */
  toggleSkeleton(model, on = !this.skeleton) {
    if (this.skeleton) { this.scene.remove(this.skeleton); this.skeleton.dispose(); this.skeleton = null; }
    if (on && model) {
      this.skeleton = new THREE.SkeletonHelper(model);
      this.skeleton.material.depthTest = false;
      this.skeleton.renderOrder = 10;
      this.scene.add(this.skeleton);
    }
    return Boolean(this.skeleton);
  }

  /**
   * The puppet's collision capsules (renderer/puppet/body.js), redrawn every frame from the
   * body's current pose: a line along each capsule's axis and a wire ring of its radius at both ends.
   */
  toggleCapsules(actor, on = !this.capsules) {
    if (this.capsules) {
      this.capsules.group.removeFromParent();
      this.capsules.group.traverse((node) => { node.geometry?.dispose(); node.material?.dispose(); });
      this.capsules = null;
    }
    if (on && actor?.puppet && actor.model) {
      const group = new THREE.Group();
      group.name = 'debug-capsules';
      const material = new THREE.LineBasicMaterial({ color: 0x4fe3c1, depthTest: false, transparent: true, opacity: 0.85 });
      const items = actor.puppet.body.capsules.map((capsule) => {
        const axis = new THREE.Line(new THREE.BufferGeometry().setFromPoints([capsule.a, capsule.b]), material);
        const ring = new THREE.EdgesGeometry(new THREE.SphereGeometry(capsule.radius, 10, 6));
        const endA = new THREE.LineSegments(ring, material);
        const endB = new THREE.LineSegments(ring.clone(), material);
        for (const node of [axis, endA, endB]) { node.renderOrder = 11; group.add(node); }
        return { capsule, axis, endA, endB };
      });
      actor.model.add(group);                 // capsules are in the model's own space
      this.capsules = { group, items, model: actor.model };
    }
    return Boolean(this.capsules);
  }

  /** Per frame, synchronous: keep overlays on the pose that is about to be drawn. */
  updateOverlays() {
    if (!this.capsules) return;
    if (this.capsules.model !== this.model) { this.toggleCapsules(null, false); return; }   // the character was exchanged
    for (const { capsule, axis, endA, endB } of this.capsules.items) {
      const position = axis.geometry.attributes.position;
      position.setXYZ(0, capsule.a.x, capsule.a.y, capsule.a.z);
      position.setXYZ(1, capsule.b.x, capsule.b.y, capsule.b.z);
      position.needsUpdate = true;
      endA.position.copy(capsule.a);
      endB.position.copy(capsule.b);
    }
  }

  /** Where the character stands on the floor and which way it faces (what a StageBody or a baked track says). */
  setRoot({ x, y = 0, z, yaw }) {
    this.actorRoot.position.set(x, y, z);
    this.actorRoot.rotation.y = yaw;
  }

  /** Show this model on the stage (the previous one is removed, not disposed: the caller owns it). */
  setModel(model) {
    if (this.model) this.actorRoot.remove(this.model);
    if (this.skeleton) this.toggleSkeleton(model, true);     // follow the new character
    this.model = model;
    if (model) {
      model.position.set(0, 0.5, 0);                        // soles from y = -0.5 (model space) onto the floor
      this.actorRoot.add(model);
    }
  }

  resize() {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Switches the drawing buffer to an export size (pixel ratio 1, debug overlays hidden) and renders one frame.
   * Returns the canvas and a function that puts the viewport back. The encoding is in `capture.js`.
   */
  beginCapture({ width, height }) {
    const { renderer, camera } = this;
    const ratio = renderer.getPixelRatio();
    const aspect = camera.aspect;
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    // Debug overlays belong to the viewport, not to the picture: leave them out of the frame.
    const hidden = [this.skeleton, this.capsules?.group, this.grid, ...(this.overlayNodes || [])].filter((node) => node?.visible);
    for (const node of hidden) node.visible = false;
    renderer.render(this.scene, camera);
    return {
      canvas: renderer.domElement,
      end: () => {
        for (const node of hidden) node.visible = true;
        renderer.setPixelRatio(ratio);
        camera.aspect = aspect;
        this.resize();
      },
    };
  }

  render() {
    this.controls.update();
    this.updateOverlays();
    this.renderer.render(this.scene, this.camera);
  }

  getDebugState() {
    return {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      camera: this.camera.position.toArray().map((value) => Math.round(value * 1000) / 1000),
    };
  }
}
