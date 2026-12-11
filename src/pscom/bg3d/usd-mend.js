// Copied from app/src/bg3d/usd-mend.js of ps-com (commit 533b010).
// Copied 2026-12-11, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * Mends three.js r187's USD reading before a file is read (the owner's choice (a), 2026-12-10).
 *
 * A .usdc stores a double vector whose components are all small integers "inlined", as signed
 * bytes. three's USDCParser reads Vec2f/Vec3f/Vec4f that way but not Vec2d/Vec3d/Vec4d: it gives
 * back the raw 32-bit payload, so a scale (1, 1, 1) becomes 65793 and a translate (1, 2, 3) stops
 * the reading. Only those three types are read here as three reads the float ones; everything
 * else goes to three's own code. This leans on three's inner names (`_readInlinedValue`, the type
 * numbers below), so three's version is pinned exactly and the tests (tests/pane/usd-mend.test.ts)
 * fail when three changes them, or mends it itself (then this goes).
 *
 * Also: three reads a material only from UsdPreviewSurface (or OpenPBR). Isaac Sim and SimReady
 * write OmniPBR (MDL), which three leaves as its default (a flat colour from displayColor at best):
 * no texture at all (the internal repository's wet floor sign showed it, 2026-12-10). For a
 * material whose shader is OmniPBR, its inputs are put on three's material as
 * examples/simready-warehouse/scripts/build.py does: the diffuse colour (constant × tint, or the
 * texture under the tint), roughness and metallic (their constants, or the ORM / own texture when
 * its influence is at least a half: three cannot mix a constant and a texture), the normal map and
 * the texture scale. A UDIM set gives its first tile only.
 *
 * And: a blocked UV index list (`primvars:st:indices = None`, as SimReady writes) is read by three
 * as a value (["None"]), so every UV came out NaN; indices that are not all numbers are taken as none.
 */
import { LinearSRGBColorSpace, NoColorSpace, RepeatWrapping, SRGBColorSpace } from 'three';
import { USDCParser } from '../../vendor/usd.js';
import { USDComposer } from '../../vendor/usd.js';
// three's TypeEnum (not exported): Vec2d 19, Vec3d 23, Vec4d 27, and how many components each has
const INLINED_DOUBLE_VECTORS = { 19: 2, 23: 3, 27: 4 };
// OmniPBR.mdl's defaults for what a material does not write
const OMNIPBR_DEFAULTS = {
    diffuse_color_constant: [0.2, 0.2, 0.2], diffuse_tint: [1, 1, 1], albedo_brightness: 1,
    reflection_roughness_constant: 0.5, reflection_roughness_texture_influence: 0,
    metallic_constant: 0, metallic_texture_influence: 0, enable_ORM_texture: false, texture_scale: [1, 1],
};
let mended = false;
/** Mend three's USD reading once (more calls do nothing). */
export function mendUsd() {
    if (mended)
        return;
    mended = true;
    const proto = USDCParser.prototype;
    const shipped = proto._readInlinedValue;
    proto.__psShipped = shipped;
    proto._readInlinedValue = function readInlinedValue(valueRep) {
        const count = INLINED_DOUBLE_VECTORS[valueRep.typeEnum];
        if (!count)
            return shipped.call(this, valueRep);
        const view = new DataView(new ArrayBuffer(4));
        view.setUint32(0, valueRep.getInlinedValue() >>> 0, true);
        return Array.from({ length: count }, (_, i) => view.getInt8(i));
    };
    const composer = USDComposer.prototype;
    // A blocked value (`int[] primvars:st:indices = None`, as SimReady writes) comes to three as a
    // value (["None"]), not as none: three then reads every UV as NaN (no texture, and a normal map
    // turns the mesh black). Indices that are not all numbers are none
    const asIndices = (v) => (ArrayBuffer.isView(v) || (Array.isArray(v) && v.every((n) => typeof n === 'number' && Number.isFinite(n))) ? v : undefined);
    const shippedUv = composer._findUVPrimvar;
    composer._findUVPrimvar = function findUVPrimvar(fields) {
        const found = shippedUv.call(this, fields);
        return { ...found, uvIndices: asIndices(found.uvIndices) };
    };
    const shippedUv2 = composer._findUV2Primvar;
    composer._findUV2Primvar = function findUV2Primvar(fields) {
        const found = shippedUv2.call(this, fields);
        return { ...found, uv2Indices: asIndices(found.uv2Indices) };
    };
    const shippedApply = composer._applyMaterial;
    composer._applyMaterial = function applyMaterial(material, materialPath) {
        shippedApply.call(this, material, materialPath);
        const shaders = this.shadersByMaterialPath?.get(materialPath) ?? [];
        const idOf = (path) => this._getAttributes(path)['info:id'] ?? this.specsByPath[path]?.fields?.['info:id'];
        // three's own materials stay three's
        if (shaders.some((path) => ['UsdPreviewSurface', 'ND_UsdPreviewSurface_surfaceshader', 'arnold:openpbr_surface'].includes(idOf(path))))
            return;
        for (const path of shaders) {
            const attrs = this._getAttributes(path);
            const source = String(attrs['info:mdl:sourceAsset'] ?? '');
            if (attrs['info:mdl:sourceAsset:subIdentifier'] === 'OmniPBR' || /(^|\/)OmniPBR\.mdl$/i.test(source)) {
                applyOmniPbr(this, material, attrs);
                return;
            }
        }
    };
}
/** An OmniPBR shader's inputs on three's material (see the top of this file). */
function applyOmniPbr(composer, material, attrs) {
    const input = (name) => attrs[`inputs:${name}`] ?? OMNIPBR_DEFAULTS[name];
    const asset = (name) => {
        const v = attrs[`inputs:${name}`];
        const path = typeof v === 'string' ? v : typeof v?.path === 'string' ? v.path : '';
        return path.replace(/^@|@$/g, '').replace(/<UDIM>/g, '1001');
    };
    const scale = input('texture_scale');
    const texture = (name, colorSpace) => {
        const path = asset(name);
        if (!path)
            return null;
        const loaded = composer._loadTextureFromPath(path);
        if (!loaded)
            return null;
        loaded.colorSpace = colorSpace;
        loaded.wrapS = loaded.wrapT = RepeatWrapping;
        if (Array.isArray(scale) && scale.length === 2)
            loaded.repeat.set(scale[0], scale[1]);
        return loaded;
    };
    const brightness = Number(input('albedo_brightness')) || 1;
    const tint = input('diffuse_tint').map((v) => v * brightness);
    const diffuse = texture('diffuse_texture', SRGBColorSpace);
    if (diffuse) {
        material.map = diffuse;
        material.color.setRGB(tint[0], tint[1], tint[2], LinearSRGBColorSpace);
    }
    else {
        const c = input('diffuse_color_constant');
        material.color.setRGB(c[0] * tint[0], c[1] * tint[1], c[2] * tint[2], LinearSRGBColorSpace);
    }
    const normal = texture('normalmap_texture', NoColorSpace);
    if (normal)
        material.normalMap = normal;
    // Roughness and metallic: OmniPBR mixes constant and texture by their influence; three cannot
    const orm = input('enable_ORM_texture') ? texture('ORM_texture', NoColorSpace) : null;
    const roughnessMap = Number(input('reflection_roughness_texture_influence')) >= 0.5 ? orm ?? texture('reflectionroughness_texture', NoColorSpace) : null;
    const metalnessMap = Number(input('metallic_texture_influence')) >= 0.5 ? orm ?? texture('metallic_texture', NoColorSpace) : null;
    material.roughness = roughnessMap ? 1 : Number(input('reflection_roughness_constant'));
    material.metalness = metalnessMap ? 1 : Number(input('metallic_constant'));
    if (roughnessMap)
        material.roughnessMap = roughnessMap;
    if (metalnessMap)
        material.metalnessMap = metalnessMap;
    material.needsUpdate = true;
}
