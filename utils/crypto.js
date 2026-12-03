var SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]

function utf8ToBytes(raw) {
  var str = String(raw || '')
  var bytes = []
  for (var i = 0; i < str.length; i += 1) {
    var code = str.charCodeAt(i)
    if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      var next = str.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        var cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
        bytes.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        )
        i += 1
      } else {
        bytes.push(0xef, 0xbf, 0xbd)
      }
    } else if (code >= 0xd800 && code <= 0xdfff) {
      bytes.push(0xef, 0xbf, 0xbd)
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    }
  }
  return new Uint8Array(bytes)
}

function Sha256() {
  this._h = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]
  this._block = new Uint8Array(64)
  this._blockLen = 0
  this._bytesTotal = 0
  this._w = new Int32Array(64)
}

Sha256.prototype._compress = function (block, off) {
  var w = this._w
  for (var i = 0; i < 16; i += 1) {
    var b = off + i * 4
    w[i] =
      ((block[b] << 24) |
        (block[b + 1] << 16) |
        (block[b + 2] << 8) |
        block[b + 3]) |
      0
  }
  for (var j = 16; j < 64; j += 1) {
    var v15 = w[j - 15]
    var v2 = w[j - 2]
    var s0 = ((v15 >>> 7) | (v15 << 25)) ^ ((v15 >>> 18) | (v15 << 14)) ^ (v15 >>> 3)
    var s1 = ((v2 >>> 17) | (v2 << 15)) ^ ((v2 >>> 19) | (v2 << 13)) ^ (v2 >>> 10)
    w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0
  }

  var h = this._h
  var a = h[0]
  var b0 = h[1]
  var c = h[2]
  var d = h[3]
  var e = h[4]
  var f = h[5]
  var g = h[6]
  var hh = h[7]

  for (var k = 0; k < 64; k += 1) {
    var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
    var ch = (e & f) ^ (~e & g)
    var temp1 = (hh + S1 + ch + SHA256_K[k] + w[k]) | 0
    var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
    var maj = (a & b0) ^ (a & c) ^ (b0 & c)
    var temp2 = (S0 + maj) | 0

    hh = g
    g = f
    f = e
    e = (d + temp1) | 0
    d = c
    c = b0
    b0 = a
    a = (temp1 + temp2) | 0
  }

  h[0] = (h[0] + a) | 0
  h[1] = (h[1] + b0) | 0
  h[2] = (h[2] + c) | 0
  h[3] = (h[3] + d) | 0
  h[4] = (h[4] + e) | 0
  h[5] = (h[5] + f) | 0
  h[6] = (h[6] + g) | 0
  h[7] = (h[7] + hh) | 0
}

Sha256.prototype.update = function (input) {
  var data = input instanceof Uint8Array
    ? input
    : ArrayBuffer.isView(input)
      ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      : typeof input === 'string'
        ? utf8ToBytes(input)
        : new Uint8Array(input || new ArrayBuffer(0))
  var len = data.byteLength
  if (len === 0) return this
  this._bytesTotal += len

  var pos = 0
  if (this._blockLen > 0) {
    var need = 64 - this._blockLen
    if (len < need) {
      this._block.set(data, this._blockLen)
      this._blockLen += len
      return this
    }
    this._block.set(data.subarray(0, need), this._blockLen)
    this._compress(this._block, 0)
    this._blockLen = 0
    pos = need
  }

  while (pos + 64 <= len) {
    this._compress(data, pos)
    pos += 64
  }

  if (pos < len) {
    var tail = data.subarray(pos)
    this._block.set(tail, 0)
    this._blockLen = tail.byteLength
  }
  return this
}

Sha256.prototype.digestBytes = function () {
  var hSaved = this._h.slice()
  var blockSaved = new Uint8Array(this._block)
  var blockLenSaved = this._blockLen

  var pad = new Uint8Array(64)
  pad.set(this._block.subarray(0, this._blockLen), 0)
  var idx = this._blockLen
  pad[idx] = 0x80
  idx += 1
  if (idx > 56) {
    while (idx < 64) {
      pad[idx] = 0
      idx += 1
    }
    this._compress(pad, 0)
    pad.fill(0)
  } else {
    while (idx < 56) {
      pad[idx] = 0
      idx += 1
    }
  }

  var bitLenHi = Math.floor((this._bytesTotal * 8) / 0x100000000) >>> 0
  var bitLenLo = (this._bytesTotal * 8) >>> 0
  pad[56] = (bitLenHi >>> 24) & 0xff
  pad[57] = (bitLenHi >>> 16) & 0xff
  pad[58] = (bitLenHi >>> 8) & 0xff
  pad[59] = bitLenHi & 0xff
  pad[60] = (bitLenLo >>> 24) & 0xff
  pad[61] = (bitLenLo >>> 16) & 0xff
  pad[62] = (bitLenLo >>> 8) & 0xff
  pad[63] = bitLenLo & 0xff
  this._compress(pad, 0)

  var out = new Uint8Array(32)
  for (var i = 0; i < 8; i += 1) {
    var v = this._h[i] >>> 0
    out[i * 4] = (v >>> 24) & 0xff
    out[i * 4 + 1] = (v >>> 16) & 0xff
    out[i * 4 + 2] = (v >>> 8) & 0xff
    out[i * 4 + 3] = v & 0xff
  }

  this._h = hSaved
  this._block = blockSaved
  this._blockLen = blockLenSaved
  return out
}

Sha256.prototype.digestHex = function () {
  return bytesToHex(this.digestBytes())
}

function bytesToHex(bytes) {
  var out = ''
  for (var i = 0; i < bytes.byteLength; i += 1) {
    var h = (bytes[i] & 0xff).toString(16)
    out += h.length === 1 ? '0' + h : h
  }
  return out
}

function sha256Bytes(input) {
  return new Sha256().update(input).digestBytes()
}

function sha256Hex(input) {
  return bytesToHex(sha256Bytes(input))
}

function hmacSha256Hex(keyStr, messageStr) {
  var keyBytes = utf8ToBytes(keyStr)
  if (keyBytes.byteLength > 64) {
    keyBytes = sha256Bytes(keyBytes)
  }
  var iPad = new Uint8Array(64)
  var oPad = new Uint8Array(64)
  for (var i = 0; i < 64; i += 1) {
    var k = i < keyBytes.byteLength ? keyBytes[i] : 0
    iPad[i] = k ^ 0x36
    oPad[i] = k ^ 0x5c
  }
  var inner = new Sha256().update(iPad).update(utf8ToBytes(messageStr)).digestBytes()
  return new Sha256().update(oPad).update(inner).digestHex()
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  var diff = a.length ^ b.length
  var len = Math.min(a.length, b.length)
  for (var i = 0; i < len; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

function canonicalHello(roomId, role, nonce) {
  return 'hello\n' + roomId + '\n' + role + '\n' + nonce
}

function canonicalHelloAck(roomId, role, nonce) {
  return 'hello_ack\n' + roomId + '\n' + role + '\n' + nonce
}

function canonicalAppearance(roomId, p) {
  return (
    'ap\n' +
    roomId +
    '\n' +
    String(p.language || '') +
    '\n' +
    String(p.themeMode || '') +
    '\n' +
    (p.effectiveDark ? '1' : '0') +
    '\n' +
    String(p.brandHex || '') +
    '\n' +
    String(p.title || '')
  )
}

function canonicalTransfer(dir, roomId, id, reqId, kind, filename, mime, size, totalChunks, sha256) {
  return (
    dir +
    '\n' +
    roomId +
    '\n' +
    id +
    '\n' +
    reqId +
    '\n' +
    kind +
    '\n' +
    filename +
    '\n' +
    mime +
    '\n' +
    String(size) +
    '\n' +
    String(totalChunks) +
    '\n' +
    sha256
  )
}

function canonicalQrResult(roomId, reqId, rawValue) {
  return 'qr\n' + roomId + '\n' + reqId + '\n' + rawValue
}

function detectImageMimeFromMagic(bytes) {
  if (!bytes || bytes.byteLength < 3) return ''
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif'
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  return ''
}

function hasValidImageMagic(bytes) {
  return Boolean(detectImageMimeFromMagic(bytes))
}

function hasValidDocumentMagic(bytes, filename) {
  var lower = String(filename || '').toLowerCase()
  if (
    lower.slice(-5) === '.xlsx' ||
    lower.slice(-5) === '.docx' ||
    lower.slice(-5) === '.pptx' ||
    lower.slice(-4) === '.zip'
  ) {
    return (
      bytes &&
      bytes.byteLength >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04
    )
  }
  if (lower.slice(-4) === '.pdf') {
    return (
      bytes &&
      bytes.byteLength >= 5 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46 &&
      bytes[4] === 0x2d
    )
  }
  return Boolean(bytes && bytes.byteLength > 0)
}

module.exports = {
  Sha256: Sha256,
  utf8ToBytes: utf8ToBytes,
  bytesToHex: bytesToHex,
  sha256Hex: sha256Hex,
  hmacSha256Hex: hmacSha256Hex,
  constantTimeEqual: constantTimeEqual,
  canonicalHello: canonicalHello,
  canonicalHelloAck: canonicalHelloAck,
  canonicalAppearance: canonicalAppearance,
  canonicalTransfer: canonicalTransfer,
  canonicalQrResult: canonicalQrResult,
  detectImageMimeFromMagic: detectImageMimeFromMagic,
  hasValidImageMagic: hasValidImageMagic,
  hasValidDocumentMagic: hasValidDocumentMagic,
}
