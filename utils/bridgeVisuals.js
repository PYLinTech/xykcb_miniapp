var BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function utf8ToBase64(str) {
  var utf8 = unescape(encodeURIComponent(String(str || '')))
  var out = ''
  var i = 0
  while (i < utf8.length) {
    var c1 = utf8.charCodeAt(i++) & 0xff
    if (i === utf8.length) {
      out += BASE64_CHARS.charAt(c1 >> 2)
      out += BASE64_CHARS.charAt((c1 & 0x3) << 4)
      out += '=='
      break
    }
    var c2 = utf8.charCodeAt(i++) & 0xff
    if (i === utf8.length) {
      out += BASE64_CHARS.charAt(c1 >> 2)
      out += BASE64_CHARS.charAt(((c1 & 0x3) << 4) | ((c2 & 0xf0) >> 4))
      out += BASE64_CHARS.charAt((c2 & 0xf) << 2)
      out += '='
      break
    }
    var c3 = utf8.charCodeAt(i++) & 0xff
    out += BASE64_CHARS.charAt(c1 >> 2)
    out += BASE64_CHARS.charAt(((c1 & 0x3) << 4) | ((c2 & 0xf0) >> 4))
    out += BASE64_CHARS.charAt(((c2 & 0xf) << 2) | ((c3 & 0xc0) >> 6))
    out += BASE64_CHARS.charAt(c3 & 0x3f)
  }
  return out
}

function toSvgUri(svgMarkup) {
  return 'data:image/svg+xml;base64,' + utf8ToBase64(svgMarkup)
}

function normalizeHex(raw) {
  var val = String(raw || '').trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(val)) return val
  return '#34c759'
}

function getBrandColors(brandHex, isDark) {
  var hex = normalizeHex(brandHex)
  var isYellow = hex === '#ffc107'
  var brandOn = isYellow ? '#1c1917' : '#ffffff'
  var iconInk = isYellow ? (isDark ? '#fde047' : '#92400e') : hex
  return {
    brandHex: hex,
    brandOn: brandOn,
    iconInk: iconInk,
  }
}

function buildTileIconUri(kind, colorHex) {
  var c = String(colorHex || '#34c759')
  if (kind === 'logo') {
    return toSvgUri(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="88 112 920 800">' +
        '<path fill="' +
        c +
        '" d="M758.5,661.6A6.8,6.8 0,0 1,765.7 654.5a129.6,129.6 0,0 0,-7.2 -259.1L694,395.4a6.8,6.8 0,0 1,-7.2 -7.2l-2.9,-22.9a170.2,170.2 0,0 0,-338.4 0l-2.9,21.5a6.8,6.8 0,0 1,-7.2 7.2l-21.5,1.4c-65.9,2.9 -117.6,61.5 -117.6,128.8A131.4,131.4 0,0 0,319.8 654.5a6.8,6.8 0,0 1,7.2 7.2v53a6.8,6.8 0,0 1,-7.2 7.2,197.4 197.4,0 0,1 -38.7,-389.4 238.6,238.6 0,0 1,464.5 -4.3h12.9a196.9,196.9 0,0 1,7.2 393.6,6.8 6.8,0 0,1 -7.2,-7.2v-53zM637.2,509.5a38,38 0,0 1,-76 0c0,-25.8 38.7,-64.4 38.7,-64.4s37.3,38.6 37.3,64.4zM496.7,615.5a55,55 0,0 1,-56 55.8,56.3 56.3,0 0,1 -57.3,-55.8c0,-38.6 57.3,-95.9 57.3,-95.9s55.9,57.2 55.9,95.9zM688.9,774.3a93.2,93.2 0,0 1,-186.4 0c0,-63 93.2,-147.4 93.2,-147.4s93.2,84.4 93.2,147.4z"/>' +
        '</svg>'
    )
  }

  var body = ''
  if (kind === 'scan') {
    body =
      '<path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/>' +
      '<path d="M7 12h10"/>'
  } else if (kind === 'image') {
    body =
      '<rect x="3.5" y="4.5" width="17" height="15" rx="3.5"/>' +
      '<circle cx="9" cy="9.5" r="1.5"/>' +
      '<path d="M4 17l5.2-4.8a1.6 1.6 0 0 1 2.2 0L14 14.6l2.3-2.1a1.6 1.6 0 0 1 2.2 0L20.5 14.5"/>'
  } else if (kind === 'doc') {
    body =
      '<path d="M7 3.5h6.5L18.5 8.5V19a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5Z"/>' +
      '<path d="M13.5 3.5V8.5H18.5"/>' +
      '<path d="M9 12.5h6M9 16h4"/>'
  } else if (kind === 'permission') {
    body =
      '<path d="M12 3.2L18.8 6v5.2c0 4.6-2.9 8.2-6.8 9.6-3.9-1.4-6.8-5-6.8-9.6V6L12 3.2Z"/>' +
      '<rect x="9" y="10.2" width="6" height="4.8" rx="1.2"/>' +
      '<path d="M10.2 10.2V9a1.8 1.8 0 0 1 3.6 0v1.2"/>'
  } else if (kind === 'error') {
    body =
      '<circle cx="12" cy="12" r="9"/>' +
      '<path d="M12 8v4.8"/>' +
      '<circle cx="12" cy="16.2" r="0.9" fill="' +
      c +
      '" stroke="none"/>'
  } else {
    body = '<circle cx="12" cy="12" r="7"/>'
  }

  return toSvgUri(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="' +
      c +
      '" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">' +
      body +
      '</svg>'
  )
}

function buildInlineBadgeUri(kind, colorHex) {
  var c = String(colorHex || '#16a34a')
  var body = ''
  if (kind === 'success') {
    body = '<path stroke-width="2.4" d="M5 12.5l4.5 4.5L19 7.5"/>'
  } else if (kind === 'error') {
    body =
      '<circle cx="12" cy="12" r="9"/>' +
      '<path d="M12 8v4.8"/>' +
      '<circle cx="12" cy="16.2" r="0.9" fill="' +
      c +
      '" stroke="none"/>'
  } else {
    return ''
  }

  return toSvgUri(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="' +
      c +
      '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      body +
      '</svg>'
  )
}

module.exports = {
  getBrandColors: getBrandColors,
  buildTileIconUri: buildTileIconUri,
  buildInlineBadgeUri: buildInlineBadgeUri,
}
