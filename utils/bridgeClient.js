var bridgeCrypto = require('./crypto.js')

var CHUNK_SIZE_BYTES = 131072 // 128 KiB
var MAX_CHUNK_SIZE_BYTES = 524288 // 512 KiB
var MAX_TRANSFER_BYTES = 50 * 1024 * 1024
var WINDOW_CHUNKS = 8
var ACK_EVERY_CHUNKS = 4
var HEADER_BYTES = 20
var RECONNECT_DELAYS_MS = [400, 1000, 2000, 4000, 8000]
var TRANSFER_IDLE_TIMEOUT_MS = 30000

function generateHexId(byteLen) {
  var len = byteLen || 16
  var bytes = new Uint8Array(len)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (var i = 0; i < len; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  var out = ''
  for (var j = 0; j < len; j += 1) {
    var h = (bytes[j] & 0xff).toString(16)
    out += h.length === 1 ? '0' + h : h
  }
  return out
}

function hexToBytes16(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-f]{32}$/i.test(hex)) {
    throw new Error('Invalid transferId hex')
  }
  var out = new Uint8Array(16)
  for (var i = 0; i < 16; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function bytes16ToHex(bytes) {
  var out = ''
  for (var i = 0; i < 16; i += 1) {
    var h = (bytes[i] & 0xff).toString(16)
    out += h.length === 1 ? '0' + h : h
  }
  return out
}

function encodeChunkFrame(transferIdHex, chunkIndex, payloadBytes) {
  var idBytes = hexToBytes16(transferIdHex)
  var payload = payloadBytes instanceof Uint8Array
    ? payloadBytes
    : new Uint8Array(payloadBytes || new ArrayBuffer(0))
  var frame = new Uint8Array(HEADER_BYTES + payload.byteLength)
  frame.set(idBytes, 0)
  var idx = chunkIndex >>> 0
  frame[16] = (idx >>> 24) & 0xff
  frame[17] = (idx >>> 16) & 0xff
  frame[18] = (idx >>> 8) & 0xff
  frame[19] = idx & 0xff
  if (payload.byteLength > 0) {
    frame.set(payload, HEADER_BYTES)
  }
  return frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength)
}

function decodeChunkFrame(rawBuffer) {
  var bytes = rawBuffer instanceof Uint8Array
    ? rawBuffer
    : new Uint8Array(rawBuffer)
  if (bytes.byteLength < HEADER_BYTES) return null
  var transferIdHex = bytes16ToHex(bytes.subarray(0, 16))
  var chunkIndex =
    ((bytes[16] << 24) >>> 0) +
    ((bytes[17] << 16) >>> 0) +
    ((bytes[18] << 8) >>> 0) +
    (bytes[19] >>> 0)
  var slice = bytes.subarray(HEADER_BYTES)
  return {
    transferIdHex: transferIdHex,
    chunkIndex: chunkIndex,
    payload: slice,
  }
}

function sanitizeFilename(raw) {
  var str = String(raw || '').replace(/\\/g, '/')
  var parts = str.split('/')
  var base = parts[parts.length - 1] || 'export.bin'
  base = base.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').trim()
  if (!base || base === '.' || base === '..') {
    base = 'export.bin'
  }
  if (base.length <= 96) {
    return base
  }
  var dot = base.lastIndexOf('.')
  if (dot > 0 && dot < base.length - 1) {
    var ext = base.slice(dot)
    if (ext.length <= 16) {
      var stemMax = 96 - ext.length
      if (stemMax > 0) {
        return base.slice(0, stemMax) + ext
      }
    }
  }
  return base.slice(0, 96)
}

function appendQueryToken(wsUrl, token) {
  var sep = wsUrl.indexOf('?') >= 0 ? '&' : '?'
  return wsUrl + sep + 'token=' + encodeURIComponent(token)
}

function concatHeadBytes(prev, nextBytes, maxLen) {
  if (prev.byteLength >= maxLen) return prev
  var take = Math.min(maxLen - prev.byteLength, nextBytes.byteLength)
  var out = new Uint8Array(prev.byteLength + take)
  out.set(prev, 0)
  out.set(nextBytes.subarray(0, take), prev.byteLength)
  return out
}

function ensureDirSync(fs, dir) {
  if (!fs || !dir) return
  try {
    fs.accessSync(dir)
  } catch (e) {
    try {
      fs.mkdirSync(dir, true)
    } catch (err) {
      // ignore if concurrent mkdir succeeded
    }
  }
}

function removeEmptyTxDirSafe(fs, filePath) {
  if (!fs || !filePath || typeof fs.rmdirSync !== 'function') return
  var slash = filePath.lastIndexOf('/')
  if (slash <= 0) return
  var parentDir = filePath.slice(0, slash)
  if (parentDir.indexOf('/xykcb_bridge/') > 0) {
    try {
      fs.rmdirSync(parentDir)
    } catch (e) {
      // ignore missing or non-empty directory
    }
  }
}

function unlinkFileSafe(filePath, wxApi) {
  if (!filePath) return
  var api = wxApi || (typeof wx !== 'undefined' ? wx : null)
  var fs = api && typeof api.getFileSystemManager === 'function' ? api.getFileSystemManager() : null
  if (!fs || typeof fs.unlinkSync !== 'function') return
  try {
    fs.unlinkSync(filePath)
  } catch (e) {
    // ignore missing file
  }
  removeEmptyTxDirSafe(fs, filePath)
}

function removeTreeFallback(fs, dirPath) {
  var names = fs.readdirSync(dirPath)
  for (var i = 0; i < names.length; i += 1) {
    var fullPath = dirPath + '/' + names[i]
    try {
      fs.unlinkSync(fullPath)
    } catch (e) {
      var removed = false
      if (typeof fs.rmdirSync === 'function') {
        try {
          fs.rmdirSync(fullPath, true)
          removed = true
        } catch (err) {
          // fallback to manual recursion
        }
      }
      if (!removed) {
        try {
          removeTreeFallback(fs, fullPath)
          if (typeof fs.rmdirSync === 'function') {
            fs.rmdirSync(fullPath)
          }
        } catch (innerErr) {
          // ignore single-entry errors
        }
      }
    }
  }
}

function cleanBridgeTempDir(options) {
  var opts = options || {}
  var wxApi = opts.wxApi || (typeof wx !== 'undefined' ? wx : null)
  if (!wxApi || typeof wxApi.getFileSystemManager !== 'function') return
  var userDataPath = opts.userDataPath || (wxApi.env && wxApi.env.USER_DATA_PATH)
  if (!userDataPath) return
  var dir = userDataPath + '/xykcb_bridge'
  var fs = wxApi.getFileSystemManager()
  if (!fs) return
  if (typeof fs.rmdirSync === 'function') {
    try {
      fs.rmdirSync(dir, true)
      return
    } catch (e) {
      // fallback to manual cleanup
    }
  }
  try {
    removeTreeFallback(fs, dir)
    if (typeof fs.rmdirSync === 'function') {
      fs.rmdirSync(dir)
    }
  } catch (e) {
    // directory may not exist yet
  }
}

function BridgeClient(options) {
  this.roomId = options.roomId || ''
  this.sessionKey = options.sessionKey || ''
  this.wsUrl = options.wsUrl
  this.hostToken = options.hostToken
  this.wxApi = options.wxApi || (typeof wx !== 'undefined' ? wx : null)
  this.fs = options.fs || (this.wxApi && this.wxApi.getFileSystemManager ? this.wxApi.getFileSystemManager() : null)
  this.userDataPath = options.userDataPath || (this.wxApi && this.wxApi.env ? this.wxApi.env.USER_DATA_PATH : '')
  this.onAppearanceSync = options.onAppearanceSync || null
  this.onFileReceived = options.onFileReceived || null
  this.onFileProgress = options.onFileProgress || null
  this.onPickImageRequest = options.onPickImageRequest || null
  this.onScanQrRequest = options.onScanQrRequest || null
  this.onIntegrityError = options.onIntegrityError || null
  this.onStatusChange = options.onStatusChange || null
  this.onSessionTerminated = options.onSessionTerminated || null

  this.socketTask = null
  this.isOpen = false
  this.peerVerified = false
  this._myNonce = ''
  this.closedByCaller = false
  this.terminated = false
  this.reconnectAttempt = 0
  this.consecutivePreOpenCloses = 0
  this.reconnectTimer = null

  this.pendingJsonQueue = []
  this.pendingUploads = []
  this.incomingFiles = {}
  this.outgoingUploads = {}
  this.activeUploadCancel = null
  this.uploadBusy = false
  this.activeFileHandlers = 0
  this._errorFallbackTimer = null
  this._fileHandleChain = Promise.resolve()
}

BridgeClient.prototype.connect = function () {
  if (
    this.closedByCaller ||
    this.terminated ||
    !this.wxApi ||
    !this.wsUrl ||
    !this.hostToken ||
    !this.roomId ||
    !this.sessionKey
  ) {
    return
  }
  if (this.socketTask) return

  if (this._errorFallbackTimer) {
    clearTimeout(this._errorFallbackTimer)
    this._errorFallbackTimer = null
  }
  if (this.reconnectTimer) {
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }

  var self = this
  var openedThisSocket = false
  var url = appendQueryToken(this.wsUrl, this.hostToken)
  var task = this.wxApi.connectSocket({
    url: url,
    fail: function () {
      if (self.socketTask === task) {
        self.socketTask = null
        self.isOpen = false
        self.peerVerified = false
        if (self.onStatusChange) self.onStatusChange(false)
        if (!openedThisSocket && self._recordPreOpenFailure()) return
        self._scheduleReconnect()
      }
    },
  })
  this.socketTask = task

  task.onOpen(function () {
    if (self.socketTask !== task) return
    if (self._errorFallbackTimer) {
      clearTimeout(self._errorFallbackTimer)
      self._errorFallbackTimer = null
    }
    openedThisSocket = true
    self.isOpen = true
    self.peerVerified = false
    self.reconnectAttempt = 0
    self.consecutivePreOpenCloses = 0
    if (self.onStatusChange) self.onStatusChange(true)
    self._myNonce = generateHexId(16)
    var mac = bridgeCrypto.hmacSha256Hex(
      self.sessionKey,
      bridgeCrypto.canonicalHello(self.roomId, 'host', self._myNonce)
    )
    self._sendRawJson({ v: 2, type: 'hello', role: 'host', nonce: self._myNonce, mac: mac })
  })

  task.onMessage(function (res) {
    if (self.socketTask !== task || !res) return
    if (typeof res.data === 'string') {
      self._handleTextMessage(res.data)
    } else if (res.data instanceof ArrayBuffer) {
      self._handleBinaryMessage(res.data)
    } else if (ArrayBuffer.isView(res.data)) {
      self._handleBinaryMessage(
        res.data.buffer.slice(res.data.byteOffset, res.data.byteOffset + res.data.byteLength)
      )
    }
  })

  task.onClose(function (ev) {
    if (self.socketTask !== task) return
    if (self._errorFallbackTimer) {
      clearTimeout(self._errorFallbackTimer)
      self._errorFallbackTimer = null
    }
    self.socketTask = null
    self.isOpen = false
    self.peerVerified = false
    if (self.onStatusChange) self.onStatusChange(false)
    var code = ev && typeof ev.code === 'number' ? ev.code : 1006
    if (code === 4000 || code === 4001) {
      self._terminateSession('SESSION_TERMINATED')
      return
    }
    self._abortActiveTransfers('SOCKET_CLOSED')
    if (!self.closedByCaller) {
      if (!openedThisSocket && self._recordPreOpenFailure()) {
        return
      }
      if (openedThisSocket) {
        self.consecutivePreOpenCloses = 0
      }
      self._scheduleReconnect()
    }
  })

  task.onError(function () {
    if (self.socketTask !== task || self.isOpen || self.closedByCaller || self.terminated) return
    if (self._errorFallbackTimer) return
    self._errorFallbackTimer = setTimeout(function () {
      self._errorFallbackTimer = null
      if (self.socketTask !== task || self.isOpen) return
      self.socketTask = null
      self.isOpen = false
      self.peerVerified = false
      if (self.onStatusChange) self.onStatusChange(false)
      self._abortActiveTransfers('SOCKET_ERROR')
      if (!self.closedByCaller && !self.terminated) {
        if (!openedThisSocket && self._recordPreOpenFailure()) {
          return
        }
        self._scheduleReconnect()
      }
    }, 500)
  })
}

BridgeClient.prototype._recordPreOpenFailure = function () {
  this.consecutivePreOpenCloses += 1
  if (this.consecutivePreOpenCloses >= 3) {
    this._terminateSession('SESSION_TERMINATED')
    return true
  }
  return false
}

BridgeClient.prototype._terminateSession = function (reason) {
  if (this.terminated) return
  var endReason = reason || 'SESSION_TERMINATED'
  this.terminated = true
  if (this._errorFallbackTimer) {
    clearTimeout(this._errorFallbackTimer)
    this._errorFallbackTimer = null
  }
  if (this.reconnectTimer) {
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }
  if (this.socketTask) {
    var task = this.socketTask
    this.socketTask = null
    try {
      task.close({ code: 1000, reason: endReason, fail: function () {} })
    } catch (e) {
      // ignore
    }
  }
  this.isOpen = false
  this.peerVerified = false
  this.pendingJsonQueue = []
  this._abortActiveTransfers(endReason)
  this._drainPendingUploads(endReason)
  if (this.onSessionTerminated) {
    try {
      this.onSessionTerminated(endReason)
    } catch (e) {
      // ignore
    }
  }
}

BridgeClient.prototype.resume = function () {
  if (this.closedByCaller || this.terminated) return
  if (this.isOpen && this.socketTask) {
    if (this.peerVerified) this._flushPending()
    return
  }
  this.reconnectAttempt = 0
  if (this._errorFallbackTimer) {
    clearTimeout(this._errorFallbackTimer)
    this._errorFallbackTimer = null
  }
  if (this.reconnectTimer) {
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }
  this.connect()
}

BridgeClient.prototype.close = function () {
  this.closedByCaller = true
  this.isOpen = false
  this.peerVerified = false
  if (this._errorFallbackTimer) {
    clearTimeout(this._errorFallbackTimer)
    this._errorFallbackTimer = null
  }
  if (this.reconnectTimer) {
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }
  this.pendingJsonQueue = []
  this._abortActiveTransfers('CLOSED')
  this._drainPendingUploads('CLOSED')
  if (this.socketTask) {
    try {
      this.socketTask.close({ code: 1000, reason: 'page_unload', fail: function () {} })
    } catch (e) {
      // ignore
    }
    this.socketTask = null
  }
}

BridgeClient.prototype._drainPendingUploads = function (reason) {
  while (this.pendingUploads.length > 0) {
    var job = this.pendingUploads.shift()
    if (job && typeof job.onComplete === 'function') {
      try {
        job.onComplete(false, reason)
      } catch (e) {
        // ignore callback errors
      }
    }
  }
}

BridgeClient.prototype._abortActiveTransfers = function (reason) {
  if (this.activeUploadCancel) {
    var cancelFn = this.activeUploadCancel
    this.activeUploadCancel = null
    try {
      cancelFn(reason)
    } catch (e) {
      // ignore
    }
  }
  var idKeys = Object.keys(this.incomingFiles)
  for (var i = 0; i < idKeys.length; i += 1) {
    var tx = this.incomingFiles[idKeys[i]]
    if (tx) {
      if (tx.timer) clearTimeout(tx.timer)
      this._unlinkSafe(tx.filePath)
    }
  }
  this.incomingFiles = {}
  var upKeys = Object.keys(this.outgoingUploads)
  for (var j = 0; j < upKeys.length; j += 1) {
    var up = this.outgoingUploads[upKeys[j]]
    if (up) {
      if (up.timer) clearTimeout(up.timer)
      if (up.finish) up.finish(false, reason)
    }
  }
  this.outgoingUploads = {}
}

BridgeClient.prototype._unlinkSafe = function (filePath) {
  if (!filePath || !this.fs || typeof this.fs.unlinkSync !== 'function') return
  try {
    this.fs.unlinkSync(filePath)
  } catch (e) {
    // ignore missing file
  }
  removeEmptyTxDirSafe(this.fs, filePath)
}

BridgeClient.prototype._scheduleReconnect = function () {
  if (this.closedByCaller || this.terminated || this.reconnectTimer) return
  var self = this
  var idx = Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)
  var delay = RECONNECT_DELAYS_MS[idx]
  this.reconnectAttempt += 1
  this.reconnectTimer = setTimeout(function () {
    self.reconnectTimer = null
    self.connect()
  }, delay)
}

BridgeClient.prototype._sendRawJson = function (payload) {
  if (!this.isOpen || !this.socketTask) return false
  try {
    this.socketTask.send({ data: JSON.stringify(payload), fail: function () {} })
    return true
  } catch (e) {
    return false
  }
}

BridgeClient.prototype._sendRawBinary = function (arrayBuffer, onFail) {
  if (!this.isOpen || !this.socketTask) return false
  try {
    this.socketTask.send({
      data: arrayBuffer,
      fail: function () {
        if (onFail) onFail()
      },
    })
    return true
  } catch (e) {
    return false
  }
}

BridgeClient.prototype.sendOrQueueJson = function (payload) {
  if (this.closedByCaller || this.terminated) return
  if (this.peerVerified && this._sendRawJson(payload)) return
  if (this.pendingJsonQueue.length < 64) {
    this.pendingJsonQueue.push(payload)
  }
  this.resume()
}

BridgeClient.prototype.sendScanQrResult = function (reqId, rawValue) {
  var mac = bridgeCrypto.hmacSha256Hex(
    this.sessionKey,
    bridgeCrypto.canonicalQrResult(this.roomId, reqId, rawValue)
  )
  this.sendOrQueueJson({
    v: 2,
    type: 'scan_qr_result',
    reqId: reqId,
    rawValue: rawValue,
    mac: mac,
  })
}

BridgeClient.prototype.queueUpload = function (job) {
  if (!job) return
  if (this.closedByCaller || this.terminated) {
    if (typeof job.onComplete === 'function') {
      job.onComplete(false, 'SESSION_CLOSED')
    }
    return
  }
  this.pendingUploads.push(job)
  if (!this.isOpen || !this.peerVerified) {
    this.resume()
    return
  }
  this._pumpUploads()
}

BridgeClient.prototype._flushPending = function () {
  if (!this.peerVerified) return
  while (this.pendingJsonQueue.length > 0 && this.isOpen) {
    var msg = this.pendingJsonQueue[0]
    if (!this._sendRawJson(msg)) break
    this.pendingJsonQueue.shift()
  }
  this._pumpUploads()
}

BridgeClient.prototype._ensureDir = function (dir) {
  ensureDirSync(this.fs, dir)
  return dir
}

BridgeClient.prototype._ensureBridgeDir = function () {
  return this._ensureDir(this.userDataPath + '/xykcb_bridge')
}

BridgeClient.prototype._failIncoming = function (id, reason) {
  var tx = this.incomingFiles[id]
  if (!tx) return
  if (tx.timer) clearTimeout(tx.timer)
  delete this.incomingFiles[id]
  this._unlinkSafe(tx.filePath)
  this.sendOrQueueJson({
    v: 2,
    type: 'file_done',
    id: id,
    ok: false,
    reason: reason,
  })
  if (this.onIntegrityError && (reason === 'INTEGRITY_CHECK_FAILED' || reason === 'INVALID_DOCUMENT_FORMAT' || reason === 'INVALID_IMAGE_FORMAT')) {
    this.onIntegrityError(reason, tx.meta)
  }
}

BridgeClient.prototype._markPeerVerified = function () {
  var newly = !this.peerVerified
  this.peerVerified = true
  if (newly) {
    this._flushPending()
  }
}

BridgeClient.prototype._handleTextMessage = function (raw) {
  var msg
  try {
    msg = JSON.parse(raw)
  } catch (e) {
    return
  }
  var type = msg && typeof msg.type === 'string' ? msg.type : ''
  var self = this

  if (type === 'hello') {
    if (msg.v !== 2 || msg.role !== 'web' || typeof msg.nonce !== 'string' || typeof msg.mac !== 'string') {
      return
    }
    var expectedHello = bridgeCrypto.hmacSha256Hex(
      this.sessionKey,
      bridgeCrypto.canonicalHello(this.roomId, 'web', msg.nonce)
    )
    if (!bridgeCrypto.constantTimeEqual(msg.mac, expectedHello)) return
    var ackMac = bridgeCrypto.hmacSha256Hex(
      this.sessionKey,
      bridgeCrypto.canonicalHelloAck(this.roomId, 'host', msg.nonce)
    )
    this._sendRawJson({ v: 2, type: 'hello_ack', role: 'host', nonce: msg.nonce, mac: ackMac })
    this._markPeerVerified()
    return
  }

  if (type === 'hello_ack') {
    if (
      msg.v !== 2 ||
      msg.role !== 'web' ||
      typeof msg.nonce !== 'string' ||
      typeof msg.mac !== 'string' ||
      !this._myNonce ||
      !bridgeCrypto.constantTimeEqual(msg.nonce, this._myNonce)
    ) {
      return
    }
    var expectedAck = bridgeCrypto.hmacSha256Hex(
      this.sessionKey,
      bridgeCrypto.canonicalHelloAck(this.roomId, 'web', msg.nonce)
    )
    if (!bridgeCrypto.constantTimeEqual(msg.mac, expectedAck)) return
    this._markPeerVerified()
    return
  }

  if (!this.peerVerified) return

  if (type === 'appearance_sync') {
    var apMac = typeof msg.mac === 'string' ? msg.mac : ''
    var expectedAp = bridgeCrypto.hmacSha256Hex(
      this.sessionKey,
      bridgeCrypto.canonicalAppearance(this.roomId, msg)
    )
    if (!bridgeCrypto.constantTimeEqual(apMac, expectedAp)) return
    if (this.onAppearanceSync) this.onAppearanceSync(msg)
    return
  }

  if (type === 'req_pick_image') {
    if (msg.v !== 2) return
    if (this.onPickImageRequest) this.onPickImageRequest(msg)
    return
  }

  if (type === 'req_scan_qr') {
    if (msg.v !== 2) return
    if (this.onScanQrRequest) this.onScanQrRequest(msg)
    return
  }

  if (type === 'file_offer') {
    var id = typeof msg.id === 'string' ? msg.id : ''
    if (!/^[0-9a-f]{32}$/i.test(id) || !this.fs || !this.userDataPath) return
    if (this.incomingFiles[id]) return
    if (Object.keys(this.incomingFiles).length >= 4) {
      this._sendRawJson({ v: 2, type: 'file_done', id: id, ok: false, reason: 'TOO_MANY_TRANSFERS' })
      return
    }

    var kind = msg.kind === 'image' ? 'image' : 'document'
    var rawFilename = typeof msg.filename === 'string' ? msg.filename : 'export.bin'
    var mime = typeof msg.mime === 'string' ? msg.mime : ''
    var size = typeof msg.size === 'number' ? Math.floor(msg.size) : 0
    var chunkSize = typeof msg.chunkSize === 'number' ? Math.floor(msg.chunkSize) : 0
    var totalChunks = typeof msg.totalChunks === 'number' ? Math.floor(msg.totalChunks) : 0
    var sha256 = typeof msg.sha256 === 'string' ? msg.sha256.toLowerCase() : ''
    var fileMac = typeof msg.mac === 'string' ? msg.mac.toLowerCase() : ''

    var expectedFileMac = bridgeCrypto.hmacSha256Hex(
      this.sessionKey,
      bridgeCrypto.canonicalTransfer(
        'w2h',
        this.roomId,
        id,
        '',
        kind,
        rawFilename,
        mime,
        size,
        totalChunks,
        sha256
      )
    )

    if (
      msg.v !== 2 ||
      size <= 0 ||
      size > MAX_TRANSFER_BYTES ||
      chunkSize <= 0 ||
      chunkSize > MAX_CHUNK_SIZE_BYTES ||
      totalChunks !== Math.ceil(size / chunkSize) ||
      !/^[0-9a-f]{64}$/.test(sha256) ||
      !bridgeCrypto.constantTimeEqual(fileMac, expectedFileMac)
    ) {
      this._sendRawJson({ v: 2, type: 'file_done', id: id, ok: false, reason: 'INTEGRITY_CHECK_FAILED' })
      if (this.onIntegrityError) this.onIntegrityError('INTEGRITY_CHECK_FAILED', { filename: rawFilename })
      return
    }

    var dir = this._ensureBridgeDir()
    var safeName = sanitizeFilename(rawFilename)
    var txDir = this._ensureDir(dir + '/' + String(Date.now()))
    var filePath = txDir + '/' + safeName
    var tx = {
      id: id,
      meta: {
        id: id,
        kind: kind,
        filename: safeName,
        mime: mime,
        size: size,
        chunkSize: chunkSize,
        totalChunks: totalChunks,
        sha256: sha256,
      },
      dirPath: txDir,
      filePath: filePath,
      totalChunks: totalChunks,
      chunkSize: chunkSize,
      nextExpected: 0,
      pendingChunks: {},
      receivedCount: 0,
      writtenBytes: 0,
      lastPercent: -1,
      headBytes: new Uint8Array(0),
      hasher: new bridgeCrypto.Sha256(),
      timer: setTimeout(function () {
        self._failIncoming(id, 'TRANSFER_TIMEOUT')
      }, TRANSFER_IDLE_TIMEOUT_MS),
    }
    this.incomingFiles[id] = tx
    if (this.onFileProgress) {
      tx.lastPercent = 0
      this.onFileProgress({ id: tx.id, kind: tx.meta.kind, filename: tx.meta.filename, percent: 0 })
    }
    this._sendRawJson({ v: 2, type: 'file_ack', id: id, acked: -1, received: 0 })
    return
  }

  if (type === 'upload_ack') {
    var upId = typeof msg.id === 'string' ? msg.id : ''
    var up = this.outgoingUploads[upId]
    if (!up) return
    if (typeof msg.acked === 'number' && msg.acked > up.ackedIndex) {
      up.ackedIndex = msg.acked
    }
    if (up.onAck) up.onAck()
    return
  }

  if (type === 'upload_done') {
    var doneId = typeof msg.id === 'string' ? msg.id : ''
    var doneUp = this.outgoingUploads[doneId]
    if (!doneUp) return
    doneUp.finish(Boolean(msg.ok), typeof msg.reason === 'string' ? msg.reason : undefined)
  }
}

BridgeClient.prototype._handleBinaryMessage = function (rawBuffer) {
  if (!this.peerVerified) return
  var frame = decodeChunkFrame(rawBuffer)
  if (!frame) return
  var tx = this.incomingFiles[frame.transferIdHex]
  if (!tx) return

  if (
    frame.chunkIndex < tx.nextExpected ||
    frame.chunkIndex >= tx.totalChunks ||
    frame.payload.byteLength > tx.chunkSize
  ) {
    this._failIncoming(tx.id, 'INTEGRITY_CHECK_FAILED')
    return
  }

  var existing = tx.pendingChunks[frame.chunkIndex]
  if (existing !== undefined) {
    if (existing.byteLength !== frame.payload.byteLength) {
      this._failIncoming(tx.id, 'INTEGRITY_CHECK_FAILED')
    }
    return
  }

  var self = this
  if (tx.timer) clearTimeout(tx.timer)
  tx.timer = setTimeout(function () {
    self._failIncoming(tx.id, 'TRANSFER_TIMEOUT')
  }, TRANSFER_IDLE_TIMEOUT_MS)

  tx.pendingChunks[frame.chunkIndex] = frame.payload
  tx.receivedCount += 1

  try {
    while (tx.pendingChunks[tx.nextExpected] !== undefined) {
      var chunkBytes = tx.pendingChunks[tx.nextExpected]
      delete tx.pendingChunks[tx.nextExpected]
      if (tx.writtenBytes + chunkBytes.byteLength > tx.meta.size) {
        this._failIncoming(tx.id, 'INTEGRITY_CHECK_FAILED')
        return
      }
      var chunkBuf = chunkBytes.buffer.slice(
        chunkBytes.byteOffset,
        chunkBytes.byteOffset + chunkBytes.byteLength
      )
      if (tx.nextExpected === 0) {
        this._ensureDir(tx.dirPath)
        this.fs.writeFileSync(tx.filePath, chunkBuf)
      } else {
        this.fs.appendFileSync(tx.filePath, chunkBuf)
      }
      tx.hasher.update(chunkBytes)
      if (tx.headBytes.byteLength < 16) {
        tx.headBytes = concatHeadBytes(tx.headBytes, chunkBytes, 16)
      }
      tx.writtenBytes += chunkBytes.byteLength
      tx.nextExpected += 1
    }
  } catch (e) {
    this._failIncoming(tx.id, 'DISK_WRITE_FAILED')
    return
  }

  if (tx.receivedCount === tx.totalChunks || tx.receivedCount % ACK_EVERY_CHUNKS === 0) {
    this._sendRawJson({
      v: 2,
      type: 'file_ack',
      id: tx.id,
      acked: tx.nextExpected - 1,
      received: tx.receivedCount,
    })
  }

  if (this.onFileProgress && tx.meta.size > 0) {
    var pct = Math.min(99, Math.round((tx.writtenBytes / tx.meta.size) * 100))
    if (pct !== tx.lastPercent) {
      tx.lastPercent = pct
      this.onFileProgress({ id: tx.id, kind: tx.meta.kind, filename: tx.meta.filename, percent: pct })
    }
  }

  if (tx.nextExpected < tx.totalChunks) return

  if (tx.timer) clearTimeout(tx.timer)
  delete this.incomingFiles[tx.id]

  var actualSha = tx.hasher.digestHex()
  if (
    tx.writtenBytes !== tx.meta.size ||
    !bridgeCrypto.constantTimeEqual(actualSha, tx.meta.sha256)
  ) {
    this._unlinkSafe(tx.filePath)
    this.sendOrQueueJson({ v: 2, type: 'file_done', id: tx.id, ok: false, reason: 'INTEGRITY_CHECK_FAILED' })
    if (this.onIntegrityError) this.onIntegrityError('INTEGRITY_CHECK_FAILED', tx.meta)
    return
  }

  if (tx.meta.kind === 'image' && !bridgeCrypto.hasValidImageMagic(tx.headBytes)) {
    this._unlinkSafe(tx.filePath)
    this.sendOrQueueJson({ v: 2, type: 'file_done', id: tx.id, ok: false, reason: 'INVALID_IMAGE_FORMAT' })
    if (this.onIntegrityError) this.onIntegrityError('INVALID_IMAGE_FORMAT', tx.meta)
    return
  }
  if (tx.meta.kind === 'document' && !bridgeCrypto.hasValidDocumentMagic(tx.headBytes, tx.meta.filename)) {
    this._unlinkSafe(tx.filePath)
    this.sendOrQueueJson({ v: 2, type: 'file_done', id: tx.id, ok: false, reason: 'INVALID_DOCUMENT_FORMAT' })
    if (this.onIntegrityError) this.onIntegrityError('INVALID_DOCUMENT_FORMAT', tx.meta)
    return
  }

  if (this.onFileProgress && tx.lastPercent !== 100) {
    tx.lastPercent = 100
    this.onFileProgress({ id: tx.id, kind: tx.meta.kind, filename: tx.meta.filename, percent: 100 })
  }

  this._fileHandleChain = this._fileHandleChain.then(function () {
    self.activeFileHandlers += 1
    var doneGuard = false
    var releaseHandler = function () {
      if (doneGuard) return
      doneGuard = true
      self.activeFileHandlers = Math.max(0, self.activeFileHandlers - 1)
    }
    return Promise.resolve(
      self.onFileReceived ? self.onFileReceived(tx.meta, tx.filePath) : { ok: true, action: 'saved' }
    )
      .then(function (result) {
        releaseHandler()
        var r = result || { ok: true }
        self.sendOrQueueJson({
          v: 2,
          type: 'file_done',
          id: tx.id,
          ok: Boolean(r.ok),
          action: r.action,
          reason: r.reason,
        })
      })
      .catch(function (err) {
        releaseHandler()
        self.sendOrQueueJson({
          v: 2,
          type: 'file_done',
          id: tx.id,
          ok: false,
          reason: (err && err.message) || 'NATIVE_HANDLE_FAILED',
        })
      })
  })
}

BridgeClient.prototype._pumpUploads = function () {
  if (this.uploadBusy || !this.isOpen || !this.peerVerified || this.pendingUploads.length === 0) return
  var job = this.pendingUploads.shift()
  this.uploadBusy = true
  var self = this
  this._runUploadJob(job)
    .catch(function () {})
    .then(function () {
      self.uploadBusy = false
      self._pumpUploads()
    })
}

BridgeClient.prototype._readFileChunk = function (filePath, position, length) {
  var fs = this.fs
  return new Promise(function (resolve, reject) {
    if (!fs) {
      reject(new Error('FS_UNAVAILABLE'))
      return
    }
    function normalizeData(data) {
      var ab = null
      if (data instanceof ArrayBuffer) {
        ab = data
      } else if (ArrayBuffer.isView(data)) {
        ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
      }
      if (!ab || (length > 0 && ab.byteLength !== length)) {
        return null
      }
      return ab
    }
    if (typeof fs.readFile === 'function') {
      fs.readFile({
        filePath: filePath,
        position: position,
        length: length,
        success: function (res) {
          var ab = normalizeData(res && res.data)
          if (!ab) {
            reject(new Error('DISK_READ_TRUNCATED'))
            return
          }
          resolve(ab)
        },
        fail: function (err) {
          reject(new Error((err && err.errMsg) || 'DISK_READ_FAILED'))
        },
      })
      return
    }
    if (typeof fs.readFileSync === 'function') {
      try {
        var syncData = fs.readFileSync(filePath, undefined, position, length)
        var abSync = normalizeData(syncData)
        if (!abSync) {
          reject(new Error('DISK_READ_FAILED'))
          return
        }
        resolve(abSync)
      } catch (e) {
        reject(e)
      }
      return
    }
    reject(new Error('FS_UNAVAILABLE'))
  })
}

BridgeClient.prototype._runUploadJob = function (job) {
  var self = this
  return new Promise(function (resolve) {
    if (!self.fs) {
      self.sendOrQueueJson({ v: 2, type: 'req_pick_image_error', reqId: job.reqId, message: 'FS_UNAVAILABLE' })
      if (job.onComplete) job.onComplete(false, 'FS_UNAVAILABLE')
      resolve()
      return
    }

    var totalBytes = 0
    try {
      var stat = self.fs.statSync(job.filePath)
      totalBytes = stat && stat.size ? stat.size : 0
    } catch (e) {
      totalBytes = 0
    }
    if (!totalBytes || totalBytes <= 0) {
      totalBytes = job.size || 0
    }
    var effectiveMax = Math.min(
      MAX_TRANSFER_BYTES,
      typeof job.maxBytes === 'number' && job.maxBytes > 0 ? job.maxBytes : MAX_TRANSFER_BYTES
    )
    if (totalBytes <= 0 || totalBytes > effectiveMax) {
      self.sendOrQueueJson({ v: 2, type: 'req_pick_image_error', reqId: job.reqId, message: 'FILE_TOO_LARGE' })
      if (job.onComplete) job.onComplete(false, 'FILE_TOO_LARGE')
      resolve()
      return
    }

    var hasher = new bridgeCrypto.Sha256()
    var headBytes = new Uint8Array(0)
    var totalChunks = Math.ceil(totalBytes / CHUNK_SIZE_BYTES)
    var lastPercent = -1
    var emitProgress = function (pct) {
      if (typeof job.onProgress !== 'function') return
      var clamped = Math.max(0, Math.min(100, Math.round(pct)))
      if (clamped !== lastPercent) {
        lastPercent = clamped
        job.onProgress(clamped)
      }
    }
    emitProgress(0)
    var scanCancelled = false
    var scanReason = ''
    self.activeUploadCancel = function (reason) {
      scanCancelled = true
      scanReason = reason || 'UPLOAD_ABORTED'
    }

    function failBeforeOffer(errCode) {
      self.activeUploadCancel = null
      self.sendOrQueueJson({ v: 2, type: 'req_pick_image_error', reqId: job.reqId, message: errCode })
      if (job.onComplete) job.onComplete(false, errCode)
      resolve()
    }

    function scanChunk(chunkIdx) {
      if (scanCancelled || self.closedByCaller || self.terminated || !self.isOpen || !self.peerVerified) {
        failBeforeOffer(scanReason || 'SOCKET_CLOSED')
        return
      }
      if (chunkIdx >= totalChunks) {
        emitProgress(20)
        self.activeUploadCancel = null
        startTransfer()
        return
      }
      var pos = chunkIdx * CHUNK_SIZE_BYTES
      var len = Math.min(CHUNK_SIZE_BYTES, totalBytes - pos)
      self._readFileChunk(job.filePath, pos, len).then(
        function (scanBuf) {
          if (scanCancelled || self.closedByCaller || self.terminated || !self.isOpen || !self.peerVerified) {
            failBeforeOffer(scanReason || 'SOCKET_CLOSED')
            return
          }
          var scanBytes = new Uint8Array(scanBuf)
          hasher.update(scanBytes)
          if (headBytes.byteLength < 16) {
            headBytes = concatHeadBytes(headBytes, scanBytes, 16)
          }
          emitProgress(((chunkIdx + 1) / totalChunks) * 20)
          scanChunk(chunkIdx + 1)
        },
        function () {
          failBeforeOffer('DISK_READ_FAILED')
        }
      )
    }

    function startTransfer() {
      var detectedMime = bridgeCrypto.detectImageMimeFromMagic(headBytes)
      if (!detectedMime) {
        self.sendOrQueueJson({ v: 2, type: 'req_pick_image_error', reqId: job.reqId, message: 'INVALID_IMAGE_FORMAT' })
        if (job.onComplete) job.onComplete(false, 'INVALID_IMAGE_FORMAT')
        resolve()
        return
      }

      var sha256 = hasher.digestHex()
      var transferId = generateHexId(16)
      var filename = sanitizeFilename(job.filename || 'wallpaper.jpg')
      var mime = detectedMime || job.mime || 'image/jpeg'
      var mac = bridgeCrypto.hmacSha256Hex(
        self.sessionKey,
        bridgeCrypto.canonicalTransfer(
          'h2w',
          self.roomId,
          transferId,
          job.reqId,
          'image',
          filename,
          mime,
          totalBytes,
          totalChunks,
          sha256
        )
      )

      var settled = false
      var nextIndex = 0
      var pumping = false
      var state = {
        id: transferId,
        ackedIndex: -1,
        timer: null,
        onAck: null,
        finish: null,
      }

      function resetTimer() {
        if (state.timer) clearTimeout(state.timer)
        state.timer = setTimeout(function () {
          finish(false, 'UPLOAD_TIMEOUT')
        }, TRANSFER_IDLE_TIMEOUT_MS)
      }

      function finish(ok, reason) {
        if (settled) return
        settled = true
        if (state.timer) clearTimeout(state.timer)
        delete self.outgoingUploads[transferId]
        if (ok) {
          emitProgress(100)
        } else {
          self.sendOrQueueJson({
            v: 2,
            type: 'req_pick_image_error',
            reqId: job.reqId,
            message: reason || 'UPLOAD_FAILED',
          })
        }
        if (job.onComplete) job.onComplete(ok, reason)
        resolve()
      }

      state.finish = finish
      state.onAck = function () {
        resetTimer()
        pumpChunks()
      }
      self.outgoingUploads[transferId] = state
      resetTimer()

      var offerSent = self._sendRawJson({
        v: 2,
        type: 'upload_offer',
        reqId: job.reqId,
        id: transferId,
        filename: filename,
        mime: mime,
        size: totalBytes,
        chunkSize: CHUNK_SIZE_BYTES,
        totalChunks: totalChunks,
        sha256: sha256,
        mac: mac,
      })
      if (!offerSent) {
        finish(false, 'SEND_OFFER_FAILED')
        return
      }

      function pumpChunks() {
        if (settled || pumping) return
        if (nextIndex >= totalChunks || nextIndex - state.ackedIndex > WINDOW_CHUNKS) return
        pumping = true

        function step() {
          if (settled || nextIndex >= totalChunks || nextIndex - state.ackedIndex > WINDOW_CHUNKS) {
            pumping = false
            return
          }
          var position = nextIndex * CHUNK_SIZE_BYTES
          var length = Math.min(CHUNK_SIZE_BYTES, totalBytes - position)
          var sendIndex = nextIndex
          self._readFileChunk(job.filePath, position, length).then(
            function (sliceBuf) {
              if (settled) {
                pumping = false
                return
              }
              if (!self.isOpen || !self.peerVerified || self.closedByCaller || self.terminated) {
                pumping = false
                finish(false, 'SOCKET_CLOSED')
                return
              }
              var frameBuf = encodeChunkFrame(transferId, sendIndex, sliceBuf)
              if (!self._sendRawBinary(frameBuf, function () { finish(false, 'SEND_CHUNK_FAILED') })) {
                pumping = false
                finish(false, 'SEND_CHUNK_FAILED')
                return
              }
              nextIndex += 1
              emitProgress(Math.min(99, 20 + (nextIndex / totalChunks) * 79))
              resetTimer()
              step()
            },
            function () {
              pumping = false
              finish(false, 'DISK_READ_FAILED')
            }
          )
        }

        step()
      }

      pumpChunks()
    }

    scanChunk(0)
  })
}

module.exports = {
  CHUNK_SIZE_BYTES: CHUNK_SIZE_BYTES,
  WINDOW_CHUNKS: WINDOW_CHUNKS,
  ACK_EVERY_CHUNKS: ACK_EVERY_CHUNKS,
  HEADER_BYTES: HEADER_BYTES,
  encodeChunkFrame: encodeChunkFrame,
  decodeChunkFrame: decodeChunkFrame,
  sanitizeFilename: sanitizeFilename,
  unlinkFileSafe: unlinkFileSafe,
  cleanBridgeTempDir: cleanBridgeTempDir,
  BridgeClient: BridgeClient,
}
