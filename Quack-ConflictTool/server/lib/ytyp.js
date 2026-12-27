// .ytyp (CMapTypes): the object definitions a map adds.
(() => {
globalThis.QCT = globalThis.QCT || {}

QCT.ytyp = {
    parse(buf) {
        const t = QCT.meta.open(buf, 'CMapTypes')
        const mloType = QCT.joaatCase('CMloArchetypeDef')
        const archetypes = (t.get('archetypes') || []).filter(Boolean).map(a => ({
            name: a.get('name'),
            assetName: a.get('assetName'),
            assetType: a.get('assetType'),
            lodDist: a.get('lodDist'),
            bbMin: a.get('bbMin'),
            bbMax: a.get('bbMax'),
            mlo: a.name === mloType
        }))
        return { name: t.get('name'), archetypes, mloCount: archetypes.filter(a => a.mlo).length }
    }
}
})()
