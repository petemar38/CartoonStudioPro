// What a binary FBX file says that three's FBXLoader does not pass on, read from
// the file itself without loading the scene.
//
// Embedded images. FBXLoader decides what an embedded image is from the
// extension of the file name stored next to it. Exporters do not always write
// one (Blender packs images as "<name>.fbm/Image_0", or just "<name>.fbm"); the
// loader then drops the image and asks the disk for a file that is not there,
// and the character renders without its texture. readFbxFile() finds those
// images and tells what they are from their first bytes, so the character
// loader can hand FBXLoader the bytes it gave up on.
//
// Material factors. FBX stores a Phong material's highlight as a colour and a
// strength (SpecularColor, SpecularFactor). FBXLoader reads the colour and
// ignores the strength, so a material exported at a quarter strength renders
// four times as shiny as its file says. readFbxFile() reports the factor.
//
// Only the node tree is walked: array properties (vertices, weights, ...) are
// skipped by their stored byte length, never inflated. Pure JS (no three, no
// DOM), synchronous, no I/O; it runs once per character load, not per frame.

const MAGIC = 'Kaydara FBX Binary  ';
const HEADER_BYTES = 27;                     // magic (21, NUL-terminated) + 2 unknown bytes + uint32 version
/** FBXLoader (three 0.180) only decodes embedded images whose file name ends in one of these. */
export const FBXLOADER_IMAGE_EXTENSIONS = Object.freeze(['bmp', 'jpg', 'jpeg', 'png', 'tif', 'tga', 'webp']);

const SCALAR_SIZE = { Y: 2, C: 1, I: 4, F: 4, D: 8, L: 8 };

/** True for the binary flavour of FBX (the ASCII one starts with "; FBX"). */
export function isBinaryFbx(buffer) {
  if (!buffer || buffer.byteLength < HEADER_BYTES) return false;
  const bytes = new Uint8Array(buffer, 0, MAGIC.length);
  for (let i = 0; i < MAGIC.length; i += 1) if (bytes[i] !== MAGIC.charCodeAt(i)) return false;
  return true;
}

/** MIME type of an image from its leading bytes, or null if it is none this app can show. */
export function sniffImageMime(bytes) {
  if (!bytes || bytes.length < 12) return null;
  const at = (i) => bytes[i];
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image/png';
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg';
  if (at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) return 'image/webp';
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return 'image/gif';
  if (at(0) === 0x42 && at(1) === 0x4d) return 'image/bmp';
  return null;
}

/** The extension FBXLoader would see in a stored file name (it takes everything after the last dot). */
export function fbxLoaderExtension(fileName) {
  const name = String(fileName || '');
  return name.slice(name.lastIndexOf('.') + 1).toLowerCase();
}

/**
 * Walks the node records of a binary FBX. `visit(node)` is called for every
 * node on the way down; return false from it to skip the node's children.
 * node: { name, depth, properties() -> values (strings, numbers, Uint8Array views for raw data; arrays as null) }
 */
function walk(buffer, visit) {
  const view = new DataView(buffer);
  const version = view.getUint32(23, true);
  const wide = version >= 7500;               // 64-bit record offsets from FBX 7.5 on
  const word = wide ? 8 : 4;
  const sentinel = wide ? 25 : 13;
  const text = new TextDecoder('utf-8');
  const readWord = (offset) => (wide ? Number(view.getBigUint64(offset, true)) : view.getUint32(offset, true));

  const readProperties = (offset, count) => {
    const values = [];
    let at = offset;
    for (let i = 0; i < count; i += 1) {
      const type = String.fromCharCode(view.getUint8(at)); at += 1;
      if (type === 'S' || type === 'R') {
        const length = view.getUint32(at, true); at += 4;
        const bytes = new Uint8Array(buffer, at, length);
        values.push(type === 'S' ? text.decode(bytes) : bytes);
        at += length;
      } else if (type in SCALAR_SIZE) {
        if (type === 'Y') values.push(view.getInt16(at, true));
        else if (type === 'C') values.push(view.getUint8(at) !== 0);
        else if (type === 'I') values.push(view.getInt32(at, true));
        else if (type === 'F') values.push(view.getFloat32(at, true));
        else if (type === 'D') values.push(view.getFloat64(at, true));
        else values.push(Number(view.getBigInt64(at, true)));
        at += SCALAR_SIZE[type];
      } else if ('fdlib'.includes(type)) {
        // Array: length, encoding, stored byte length, then the (possibly deflated) data. Skipped.
        at += 12 + view.getUint32(at + 8, true);
        values.push(null);
      } else {
        throw new Error(`Unreadable FBX property type "${type}" at byte ${at - 1}.`);
      }
    }
    return values;
  };

  const readNode = (offset, depth) => {
    const end = readWord(offset);
    if (end === 0) return offset + sentinel;                       // NULL record: end of a child list
    const propertyCount = readWord(offset + word);
    const propertyBytes = readWord(offset + 2 * word);
    const nameLength = view.getUint8(offset + 3 * word);
    const nameStart = offset + 3 * word + 1;
    const name = text.decode(new Uint8Array(buffer, nameStart, nameLength));
    const propertiesStart = nameStart + nameLength;
    if (end > buffer.byteLength || propertiesStart + propertyBytes > end) throw new Error(`FBX node "${name}" runs past the end of the file.`);
    let cached = null;
    const descend = visit({ name, depth, properties: () => (cached ||= readProperties(propertiesStart, propertyCount)) });
    if (descend !== false) {
      let child = propertiesStart + propertyBytes;
      while (child < end) {
        const next = readNode(child, depth + 1);
        if (next <= child) break;
        child = next;
      }
    }
    return end;
  };

  let offset = HEADER_BYTES;
  while (offset < buffer.byteLength - sentinel) {
    const next = readNode(offset, 0);
    if (next <= offset || readWord(offset) === 0) break;
    offset = next;
  }
  return version;
}

/**
 * @param buffer ArrayBuffer of the whole file
 * @returns {
 *   version,
 *   media: [{ id, name, fileName, relativeFileName, bytes (Uint8Array view into `buffer`), mime (sniffed, or null),
 *             loaderExtension, decodedByLoader }]     images packed into the file ("Video" objects with "Content");
 *             `decodedByLoader` is false where FBXLoader would drop the image
 *   materials: [{ id, name, shadingModel, properties: { <name>: number | number[] | string } }]
 * }
 * A file that is not binary FBX yields empty lists (FBXLoader reads ASCII FBX by itself).
 */
export function readFbxFile(buffer) {
  if (!isBinaryFbx(buffer)) return { version: 0, media: [], materials: [] };
  const media = []; const materials = [];
  let video = null; let material = null;
  const version = walk(buffer, (node) => {
    if (node.depth === 0) return node.name === 'Objects';
    if (node.depth === 1) {
      video = null; material = null;
      if (node.name === 'Video') {
        const [id, name] = node.properties();
        video = { id: Number(id), name: String(name || '').split('\u0000')[0], fileName: '', relativeFileName: '', bytes: null };
        media.push(video);
        return true;
      }
      if (node.name === 'Material') {
        const [id, name] = node.properties();
        material = { id: Number(id), name: String(name || '').split('\u0000')[0], shadingModel: '', properties: {} };
        materials.push(material);
        return true;
      }
      return false;
    }
    if (node.depth === 2 && video) {
      if (node.name === 'Filename' || node.name === 'FileName') video.fileName = String(node.properties()[0] ?? '');
      else if (node.name === 'RelativeFilename') video.relativeFileName = String(node.properties()[0] ?? '');
      else if (node.name === 'Content') {
        const value = node.properties()[0];
        if (value instanceof Uint8Array && value.byteLength > 0) video.bytes = value;
      }
      return false;
    }
    if (node.depth === 2 && material) {
      if (node.name === 'ShadingModel') material.shadingModel = String(node.properties()[0] ?? '');
      return node.name === 'Properties70';
    }
    if (node.depth === 3 && material && node.name === 'P') {
      // P: name, type, sub-type, flags, value(s)
      const [name, , , , ...values] = node.properties();
      if (typeof name === 'string' && values.length) material.properties[name] = values.length === 1 ? values[0] : values;
    }
    return false;
  });
  return {
    version,
    materials,
    media: media.filter((entry) => entry.bytes).map((entry) => {
      const loaderExtension = fbxLoaderExtension(entry.relativeFileName || entry.fileName);
      return { ...entry, mime: sniffImageMime(entry.bytes), loaderExtension, decodedByLoader: FBXLOADER_IMAGE_EXTENSIONS.includes(loaderExtension) };
    }),
  };
}

/**
 * The highlight strength a material's file gives it and FBXLoader leaves out: SpecularFactor, where the
 * highlight is stored the way Blender's exporter stores it (SpecularColor, no ready-made "Specular").
 * @returns number, or null if there is nothing to apply
 */
export function specularFactorOf(material) {
  const { properties } = material;
  if ('Specular' in properties || !('SpecularColor' in properties)) return null;
  const factor = Number(properties.SpecularFactor);
  return Number.isFinite(factor) && factor >= 0 && factor !== 1 ? factor : null;
}
