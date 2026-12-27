// .ymap (CMapData): what a map places in the world.
(() => {
globalThis.QCT = globalThis.QCT || {}

// + 0 turns -0 into 0
const round = (v, places) => Math.round(v * 10 ** places) / 10 ** places + 0
const vec = (v, places = 3) => v.map(n => round(n, places))
const list = (s, field) => (s && s.get(field)) || []

function extents(m, name) {
    const min = m.get(`${name}Min`), max = m.get(`${name}Max`)
    return min && max ? { min: vec(min), max: vec(max) } : null
}

function entity(e) {
    const mlo = e.name === QCT.joaatCase('CMloInstanceDef')
    // props store the inverse of their rotation, interiors do not
    const [x, y, z, w] = e.get('rotation')
    return {
        a: e.get('archetypeName'),
        g: e.get('guid'),
        f: e.get('flags'),
        p: vec(e.get('position')),
        r: vec(mlo ? [x, y, z, w] : [-x, -y, -z, w], 4),
        s: vec([e.get('scaleXY'), e.get('scaleZ')]),
        ld: round(e.get('lodDist'), 0),
        cld: round(e.get('childLodDist'), 0),
        ll: e.get('lodLevel'),
        pl: e.get('priorityLevel'),
        pi: e.get('parentIndex'),
        nc: e.get('numChildren'),
        mlo,
        // held by another entity or holding some: the list position and place matter to the LOD links
        tied: e.get('numChildren') > 0 || e.get('parentIndex') >= 0
    }
}

// stored in quarter metres; the heading is a (cos, sin) pair of any length, in the fields named the other way round
function occluderMesh(o) {
    // a mesh with every index zero has no area: switched off, and no longer in anyone's way
    let flat = false
    const size = o.get('dataSize'), corners = o.get('numVertsInBytes')
    if (size > corners) {
        try {
            const at = o.target('verts', size)
            flat = o.data.subarray(at + corners, at + size).every(v => v === 0)
        } catch { /* a mesh that cannot be read counts as in place */ }
    }
    return { bmin: vec(o.get('bmin')), bmax: vec(o.get('bmax')), tris: o.get('numTris') & 0x7fff, flat } // top bit of numTris is a flag
}

function boxOccluder(b, bi) {
    const cos = b.get('iSinZ'), sin = b.get('iCosZ'), length = Math.hypot(cos, sin)
    return {
        bi,
        c: [b.get('iCenterX') / 4, b.get('iCenterY') / 4, b.get('iCenterZ') / 4],
        l: b.get('iLength') / 4,
        w: b.get('iWidth') / 4,
        h: b.get('iHeight') / 4,
        cz: length ? cos / length : 1,
        sz: length ? sin / length : 0
    }
}

QCT.ymap = {
    parse(buf) {
        const m = QCT.meta.open(buf, 'CMapData')
        const entities = list(m, 'entities').filter(Boolean)
        const lod = m.get('LODLightsSOA'), dist = m.get('DistantLODLightsSOA')
        const lights = {
            lod: list(lod, 'hash').length,
            dist: list(dist, 'RGBI').length,
            street: (dist && dist.get('numStreetLights')) || 0
        }
        return {
            name: m.get('name'),
            parent: m.get('parent'),
            flags: m.get('flags'),
            contentFlags: m.get('contentFlags'),
            streamingExtents: extents(m, 'streamingExtents'),
            entitiesExtents: extents(m, 'entitiesExtents'),
            entities: entities.map(entity),
            boxOccluders: list(m, 'boxOccluders').map(boxOccluder),
            occludeModels: list(m, 'occludeModels').map(occluderMesh),
            carGens: list(m, 'carGenerators').map(c => ({ p: vec(c.get('position')), m: c.get('carModel') })),
            physDicts: list(m, 'physicsDictionaries'),
            distLodLights: lights.dist > 0,
            lodLights: lights.lod > 0,
            // entities that are the LOD parent of others
            lodParents: entities.filter(e => e.get('numChildren') > 0).length,
            lights
        }
    }
}
})()
