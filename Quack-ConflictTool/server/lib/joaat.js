// Jenkins one-at-a-time hash over the string's character codes: how the game names things.
(() => {
globalThis.QCT = globalThis.QCT || {}

function joaatCase(str) {
    const s = String(str)
    let h = 0
    for (let i = 0; i < s.length; i++) {
        h = (h + s.charCodeAt(i)) | 0
        h = (h + (h << 10)) | 0
        h ^= h >>> 6
    }
    h = (h + (h << 3)) | 0
    h ^= h >>> 11
    h = (h + (h << 15)) | 0
    return h >>> 0
}

QCT.joaatCase = joaatCase
// the game folds ASCII letters only
QCT.joaat = str => joaatCase(String(str).replace(/[A-Z]+/g, s => s.toLowerCase()))
})()
