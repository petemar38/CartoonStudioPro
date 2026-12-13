// The supplied Cornelius FBX carries no vertex normals. The avatar lit him
// mostly with an ambient light, which needs none; the studio lights him from
// directions, which do. For a mesh without normals this adds smooth ones,
// without touching anything else: every vertex keeps its index, position,
// UVs and skin weights (the puppet's collision body was fitted to those).
//
// FBXLoader delivers the mesh unindexed (three vertices per triangle), so
// three's computeVertexNormals() would give flat, faceted normals. Here the
// face normals are summed per position (vertices closer than `weld` share a
// normal) and every copy of that position gets the sum, normalised.
import * as THREE from 'three';

/** @returns the number of meshes that received normals */
export function ensureSmoothNormals(root, { weld = 1e-5 } = {}) {
  let added = 0;
  root.traverse((node) => {
    if (!node.isMesh || !node.geometry?.attributes?.position || node.geometry.attributes.normal) return;
    addSmoothNormals(node.geometry, weld);
    added += 1;
  });
  return added;
}

export function addSmoothNormals(geometry, weld = 1e-5) {
  const position = geometry.attributes.position;
  const index = geometry.index;
  const count = position.count;
  const triangles = index ? index.count / 3 : count / 3;
  const corner = (t, k) => (index ? index.getX(3 * t + k) : 3 * t + k);
  const scale = 1 / weld;
  const keyOf = (i) => `${Math.round(position.getX(i) * scale)},${Math.round(position.getY(i) * scale)},${Math.round(position.getZ(i) * scale)}`;

  const slot = new Int32Array(count);
  const slots = new Map();
  for (let i = 0; i < count; i += 1) {
    const key = keyOf(i);
    let id = slots.get(key);
    if (id === undefined) { id = slots.size; slots.set(key, id); }
    slot[i] = id;
  }
  const sums = new Float32Array(slots.size * 3);
  const a = new THREE.Vector3(); const b = new THREE.Vector3(); const c = new THREE.Vector3();
  const ab = new THREE.Vector3(); const ac = new THREE.Vector3();
  for (let t = 0; t < triangles; t += 1) {
    const ia = corner(t, 0); const ib = corner(t, 1); const ic = corner(t, 2);
    a.fromBufferAttribute(position, ia); b.fromBufferAttribute(position, ib); c.fromBufferAttribute(position, ic);
    ab.subVectors(b, a); ac.subVectors(c, a);
    const n = ab.cross(ac);                     // area-weighted face normal
    for (const i of [ia, ib, ic]) {
      const s = slot[i] * 3;
      sums[s] += n.x; sums[s + 1] += n.y; sums[s + 2] += n.z;
    }
  }
  const normals = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    const s = slot[i] * 3;
    const x = sums[s]; const y = sums[s + 1]; const z = sums[s + 2];
    const length = Math.hypot(x, y, z) || 1;
    normals[3 * i] = x / length; normals[3 * i + 1] = y / length; normals[3 * i + 2] = z / length;
  }
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return geometry;
}
