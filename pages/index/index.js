var config = require('../../config.js')
var i18n = require('../../utils/i18n.js')

var APPEARANCE_STORAGE_KEY = 'xykcb_miniapp_appearance_v1'
var BRIDGE_IDLE_TEARDOWN_MS = 120000
var BRIDGE_UI_WAIT_MS = 1200
var DEFAULT_APP_TITLE = i18n.t('zh-cn', 'appTitle')
var DEFAULT_BRAND_HEX = '#34c759'
var _bridgeModCache = null

function getBridgeMod() {
  if (!_bridgeModCache) {
    _bridgeModCache = require('../../utils/bridgeClient.js')
  }
  return _bridgeModCache
}

function hasBridgeTempDir() {
  try {
    var userDataPath = wx && wx.env ? wx.env.USER_DATA_PATH : ''
    if (!userDataPath || typeof wx.getFileSystemManager !== 'function') return false
    var fs = wx.getFileSystemManager()
    if (!fs || typeof fs.accessSync !== 'function') return false
    fs.accessSync(userDataPath + '/xykcb_bridge')
    return true
  } catch (e) {
    return false
  }
}

function getSystemBaseInfo() {
  try {
    if (typeof wx.getAppBaseInfo === 'function') {
      return wx.getAppBaseInfo() || {}
    }
  } catch (e) {
    // fallback
  }
  try {
    if (typeof wx.getSystemInfoSync === 'function') {
      return wx.getSystemInfoSync() || {}
    }
  } catch (e) {
    // ignore
  }
  return {}
}

function deleteBridgeSession(session) {
  if (!session || !session.roomId || !session.closeToken) return
  wx.request({
    url: config.API_BASE_URL + '/api/v1/miniapp/bridge/session',
    method: 'DELETE',
    header: { 'Content-Type': 'application/json' },
    data: {
      roomId: session.roomId,
      closeToken: session.closeToken,
    },
    timeout: 3000,
    fail: function () {},
  })
}

function readCachedAppearance(systemInfo) {
  var defaultDark = systemInfo.theme === 'dark'
  var defaultLang = i18n.normalizeLocale(systemInfo.language)
  try {
    var raw = wx.getStorageSync(APPEARANCE_STORAGE_KEY)
    if (raw && typeof raw === 'object') {
      var cachedLang = i18n.normalizeLocale(raw.language || defaultLang)
      return {
        language: cachedLang,
        themeMode: raw.themeMode || 'system',
        effectiveDark:
          typeof raw.effectiveDark === 'boolean' ? raw.effectiveDark : defaultDark,
        brandHex: raw.brandHex || DEFAULT_BRAND_HEX,
        title: raw.title || i18n.t(cachedLang, 'appTitle'),
      }
    }
  } catch (e) {
    // ignore storage errors
  }
  return {
    language: defaultLang,
    themeMode: 'system',
    effectiveDark: defaultDark,
    brandHex: DEFAULT_BRAND_HEX,
    title: i18n.t(defaultLang, 'appTitle'),
  }
}

function saveCachedAppearance(state) {
  try {
    wx.setStorageSync(APPEARANCE_STORAGE_KEY, {
      language: state.language,
      themeMode: state.themeMode,
      effectiveDark: state.effectiveDark,
      brandHex: state.brandHex,
      title: state.title,
    })
  } catch (e) {
    // ignore storage errors
  }
}

function getFileExtension(filename) {
  var str = String(filename || '')
  var dot = str.lastIndexOf('.')
  if (dot < 0 || dot === str.length - 1) return ''
  return str.slice(dot + 1).toLowerCase()
}

function guessImageMime(filename) {
  var ext = getFileExtension(filename)
  if (ext === 'png') return 'image/png'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'gif') return 'image/gif'
  return 'image/jpeg'
}

Page({
  data: {
    webUrl: '',
  },

  onLoad: function () {
    var baseInfo = getSystemBaseInfo()
    this._systemTheme = baseInfo.theme === 'dark' ? 'dark' : 'light'
    this._appearance = readCachedAppearance(baseInfo)
    this._bridge = null
    this._session = null
    this._bridgeUi = null
    this._bridgeAbortedAt = 0
    this._pendingBridgeUiEvents = []
    this._pendingBridgeUiTimer = null
    this._idleTimer = null
    this._bridgeLastActivityAt = 0
    this._bridgeIdleTimeoutMs = BRIDGE_IDLE_TEARDOWN_MS
    this._cleanupTimer = null
    this._unloaded = false
    this._loadingVisible = false
    this._pageVisible = true
    this._deferredActions = []
    this._deferredTimer = null
    this._appearanceDirty = false
    this._pendingAppearanceAnimated = false
    this._appearanceLastTs = 0
    this._nativeModalBusy = 0
    this._webErrorReloadCount = 0

    this.setData({ webUrl: this._buildWebUrl() })

    this._applyNativeAppearance(false, true)
    this._bindThemeListener()

    if (typeof wx.showShareMenu === 'function') {
      wx.showShareMenu({
        withShareTicket: true,
        menus: ['shareAppMessage'],
        fail: function () {},
      })
    }

    var self = this
    this._cleanupTimer = setTimeout(function () {
      self._cleanupTimer = null
      if (
        !self._unloaded &&
        !self._bridge &&
        !self._session &&
        !self._bridgeUi &&
        hasBridgeTempDir()
      ) {
        getBridgeMod().cleanBridgeTempDir()
      }
    }, 5000)
  },

  _bindThemeListener: function () {
    var self = this
    this._themeListener = function (res) {
      self._systemTheme = res && res.theme === 'dark' ? 'dark' : 'light'
      if (self._appearance && self._appearance.themeMode === 'system') {
        self._applyNativeAppearance(false, false)
      }
    }
    if (typeof wx.onThemeChange === 'function') {
      wx.onThemeChange(this._themeListener)
    }
  },

  onShow: function () {
    this._pageVisible = true
    if (this._appearanceDirty) {
      var anim = Boolean(this._pendingAppearanceAnimated)
      this._appearanceDirty = false
      this._pendingAppearanceAnimated = false
      this._applyNativeAppearance(anim, false)
    }
    this._flushDeferredActions()
    if (this._bridge) {
      if (this._bridge.terminated || this._isBridgeIdleExpired()) {
        this._teardownBridge()
      } else {
        this._bridge.resume()
      }
    }
  },

  onHide: function () {
    this._pageVisible = false
  },

  onUnload: function () {
    this._unloaded = true
    this._pageVisible = false
    if (this._cleanupTimer) {
      clearTimeout(this._cleanupTimer)
      this._cleanupTimer = null
    }
    if (this._deferredTimer) {
      clearTimeout(this._deferredTimer)
      this._deferredTimer = null
    }
    this._deferredActions = []
    this._clearPendingBridgeUiEvents('PAGE_UNLOADED')
    this._hideLoading()
    if (typeof wx.offThemeChange === 'function' && this._themeListener) {
      wx.offThemeChange(this._themeListener)
    }
    this._teardownBridge()
  },

  onWebViewMessage: function (e) {
    var list = (e && e.detail && e.detail.data) || []
    if (!Array.isArray(list) || list.length === 0) return
    for (var i = list.length - 1; i >= 0; i -= 1) {
      var item = list[i]
      if (item && item.type === 'appearance_sync') {
        this._applyAppearanceFromBridge(item, 'postMessage')
        break
      }
    }
  },

  onWebViewError: function () {
    this._teardownBridge()
    if (this._webErrorReloadCount >= 2) return
    this._webErrorReloadCount += 1
    var nextUrl = this._buildWebUrl()
    var sep = nextUrl.indexOf('?') >= 0 ? '&' : '?'
    this.setData({ webUrl: nextUrl + sep + '_r=' + this._webErrorReloadCount })
  },

  onShareAppMessage: function () {
    var lang = (this._appearance && this._appearance.language) || 'zh-cn'
    var title =
      (this._appearance && this._appearance.title) || i18n.t(lang, 'shareTitle')
    return {
      title: title,
      path: '/pages/index/index',
    }
  },

  _buildWebUrl: function () {
    var isDark = this._isCurrentDark()
    var lang = (this._appearance && this._appearance.language) || 'zh-cn'
    var tm = (this._appearance && this._appearance.themeMode) || 'system'
    return (
      config.WEB_BASE_URL +
      '?_ap=' +
      encodeURIComponent(lang + '.' + tm + '.' + (isDark ? '1' : '0'))
    )
  },

  _isCurrentDark: function () {
    var ap = this._appearance || { themeMode: 'system', effectiveDark: false }
    return ap.themeMode === 'system' ? this._systemTheme === 'dark' : Boolean(ap.effectiveDark)
  },

  _getAppearanceState: function () {
    var ap = this._appearance || {}
    return {
      language: ap.language || 'zh-cn',
      themeMode: ap.themeMode || 'system',
      effectiveDark: this._isCurrentDark(),
      brandHex: ap.brandHex || DEFAULT_BRAND_HEX,
      title: ap.title || i18n.t(ap.language || 'zh-cn', 'appTitle'),
    }
  },

  _getBridgeClient: function () {
    return this._bridge
  },

  _registerBridgeUi: function (page) {
    this._bridgeUi = page || null
    this._bridgeAbortedAt = 0
    if (page && this._pendingBridgeUiEvents.length > 0) {
      this._drainPendingBridgeUiEventsTo(page)
    }
  },

  _unregisterBridgeUi: function (page, userCancelled) {
    if (this._bridgeUi === page) {
      this._bridgeUi = null
    }
    if (userCancelled) {
      this._bridgeAbortedAt = Date.now()
    }
  },

  _setNativeModalBusy: function (delta) {
    this._nativeModalBusy = Math.max(0, this._nativeModalBusy + delta)
  },

  _enqueuePendingBridgeUiEvent: function (ev) {
    if (this._unloaded || !ev) {
      if (ev && ev.kind === 'file') {
        getBridgeMod().unlinkFileSafe(ev.filePath)
        ev.resolve({ ok: false, reason: 'PAGE_UNLOADED' })
      }
      return
    }
    if (ev.kind === 'progress') {
      var replaced = false
      for (var i = 0; i < this._pendingBridgeUiEvents.length; i += 1) {
        var cur = this._pendingBridgeUiEvents[i]
        if (cur.kind === 'progress' && cur.info && ev.info && cur.info.id === ev.info.id) {
          this._pendingBridgeUiEvents[i] = ev
          replaced = true
          break
        }
      }
      if (!replaced) {
        this._pendingBridgeUiEvents.push(ev)
      }
    } else {
      this._pendingBridgeUiEvents.push(ev)
    }
    if (!this._pendingBridgeUiTimer) {
      var self = this
      this._pendingBridgeUiTimer = setTimeout(function () {
        self._flushPendingBridgeUiFallback()
      }, BRIDGE_UI_WAIT_MS)
    }
  },

  _drainPendingBridgeUiEventsTo: function (page) {
    if (this._pendingBridgeUiTimer) {
      clearTimeout(this._pendingBridgeUiTimer)
      this._pendingBridgeUiTimer = null
    }
    var queue = this._pendingBridgeUiEvents.slice()
    this._pendingBridgeUiEvents = []
    for (var i = 0; i < queue.length; i += 1) {
      var ev = queue[i]
      if (ev.kind === 'progress') {
        if (typeof page.onFileProgress === 'function') {
          page.onFileProgress(ev.info)
        }
      } else if (ev.kind === 'file') {
        if (typeof page.handleIncomingFile === 'function') {
          Promise.resolve(page.handleIncomingFile(ev.meta, ev.filePath)).then(
            ev.resolve,
            function (err) {
              ev.resolve({
                ok: false,
                reason: (err && err.message) || 'NATIVE_HANDLE_FAILED',
              })
            }
          )
        } else {
          this._handleIncomingFile(ev.meta, ev.filePath).then(ev.resolve, function (err) {
            ev.resolve({
              ok: false,
              reason: (err && err.message) || 'NATIVE_HANDLE_FAILED',
            })
          })
        }
      } else if (ev.kind === 'pick') {
        if (typeof page.handlePickImage === 'function') {
          page.handlePickImage(ev.req)
        } else {
          this._handlePickImageRequest(ev.req)
        }
      } else if (ev.kind === 'scan') {
        if (typeof page.handleScanQr === 'function') {
          page.handleScanQr(ev.req)
        } else {
          this._handleScanQrRequest(ev.req)
        }
      } else if (ev.kind === 'integrity') {
        if (typeof page.handleIntegrityError === 'function') {
          page.handleIntegrityError(ev.reason, ev.meta)
        }
      }
    }
  },

  _flushPendingBridgeUiFallback: function () {
    this._pendingBridgeUiTimer = null
    if (this._unloaded) {
      this._clearPendingBridgeUiEvents('PAGE_UNLOADED')
      return
    }
    if (this._bridgeUi) {
      this._drainPendingBridgeUiEventsTo(this._bridgeUi)
      return
    }
    var queue = this._pendingBridgeUiEvents.slice()
    this._pendingBridgeUiEvents = []
    var lang = (this._appearance && this._appearance.language) || 'zh-cn'
    for (var i = 0; i < queue.length; i += 1) {
      var ev = queue[i]
      if (ev.kind === 'file') {
        this._handleIncomingFile(ev.meta, ev.filePath).then(ev.resolve, function (err) {
          ev.resolve({
            ok: false,
            reason: (err && err.message) || 'NATIVE_HANDLE_FAILED',
          })
        })
      } else if (ev.kind === 'pick') {
        this._handlePickImageRequest(ev.req)
      } else if (ev.kind === 'scan') {
        this._handleScanQrRequest(ev.req)
      } else if (ev.kind === 'integrity') {
        wx.showToast({ title: i18n.t(lang, 'integrityFailed'), icon: 'none', fail: function () {} })
      }
    }
  },

  _clearPendingBridgeUiEvents: function (reason) {
    if (this._pendingBridgeUiTimer) {
      clearTimeout(this._pendingBridgeUiTimer)
      this._pendingBridgeUiTimer = null
    }
    var queue = this._pendingBridgeUiEvents.slice()
    this._pendingBridgeUiEvents = []
    for (var i = 0; i < queue.length; i += 1) {
      var ev = queue[i]
      if (ev.kind === 'file') {
        getBridgeMod().unlinkFileSafe(ev.filePath)
        ev.resolve({ ok: false, reason: reason || 'CLOSED' })
      }
    }
  },

  _applyAppearanceFromBridge: function (msg, source) {
    if (!msg || typeof msg !== 'object') return
    var msgTs = typeof msg.ts === 'number' && isFinite(msg.ts) ? msg.ts : Number(msg.ts) || 0
    if (
      source === 'postMessage' &&
      this._appearanceLastTs > 0 &&
      (msgTs === 0 || msgTs < this._appearanceLastTs)
    ) {
      return
    }
    if (msgTs > this._appearanceLastTs) {
      this._appearanceLastTs = msgTs
    } else if ((source === 'bridge' || source === 'ws') && this._appearanceLastTs === 0) {
      this._appearanceLastTs = Date.now()
    }
    var prevLang = (this._appearance && this._appearance.language) || 'zh-cn'
    var prevMode = (this._appearance && this._appearance.themeMode) || 'system'
    var prevDark = this._isCurrentDark()
    var prevTitle = (this._appearance && this._appearance.title) || i18n.t(prevLang, 'appTitle')

    var lang = msg.language ? i18n.normalizeLocale(msg.language) : prevLang
    var themeMode =
      msg.themeMode === 'light' || msg.themeMode === 'dark' || msg.themeMode === 'system'
        ? msg.themeMode
        : prevMode
    var effectiveDark =
      typeof msg.effectiveDark === 'boolean'
        ? msg.effectiveDark
        : themeMode === 'dark'
          ? true
          : themeMode === 'light'
            ? false
            : this._systemTheme === 'dark'
    var title = msg.title || i18n.t(lang, 'appTitle')
    this._appearance = {
      language: lang,
      themeMode: themeMode,
      effectiveDark: effectiveDark,
      brandHex: msg.brandHex || (this._appearance && this._appearance.brandHex) || DEFAULT_BRAND_HEX,
      title: title,
    }
    saveCachedAppearance(this._appearance)

    var nextDark = this._isCurrentDark()
    var navChanged =
      nextDark !== prevDark || lang !== prevLang || title !== prevTitle || themeMode !== prevMode
    if (!this._pageVisible) {
      if (navChanged) {
        this._appearanceDirty = true
        this._pendingAppearanceAnimated = Boolean(msg.animated)
      }
      return
    }
    this._appearanceDirty = false
    this._pendingAppearanceAnimated = false
    if (navChanged) {
      this._applyNativeAppearance(Boolean(msg.animated))
    }
  },

  _resolveBridgeIdleTimeoutMs: function (expiresIdleSeconds) {
    var sec = typeof expiresIdleSeconds === 'number' ? expiresIdleSeconds : Number(expiresIdleSeconds) || 0
    if (sec > 0 && isFinite(sec)) {
      return Math.min(BRIDGE_IDLE_TEARDOWN_MS, Math.max(30000, Math.round((sec - 15) * 1000)))
    }
    return BRIDGE_IDLE_TEARDOWN_MS
  },

  _isBridgeBusy: function () {
    if (!this._bridge) return false
    var hasActiveIncoming = Object.keys(this._bridge.incomingFiles || {}).length > 0
    var hasActiveOutgoing = Object.keys(this._bridge.outgoingUploads || {}).length > 0
    var hasPendingUploads = (this._bridge.pendingUploads || []).length > 0
    var hasActiveHandlers = (this._bridge.activeFileHandlers || 0) > 0
    return Boolean(
      this._bridge.uploadBusy ||
        hasActiveIncoming ||
        hasActiveOutgoing ||
        hasPendingUploads ||
        hasActiveHandlers ||
        this._nativeModalBusy > 0 ||
        this._bridgeUi
    )
  },

  _isBridgeIdleExpired: function () {
    if (!this._bridge || this._bridgeLastActivityAt <= 0 || this._isBridgeBusy()) {
      return false
    }
    return Date.now() - this._bridgeLastActivityAt >= this._bridgeIdleTimeoutMs
  },

  _attachBridgeSession: function (session) {
    if (this._unloaded || !session || !session.roomId) return
    if (
      this._session &&
      this._session.roomId === session.roomId &&
      this._bridge &&
      !this._bridge.terminated &&
      !this._isBridgeIdleExpired()
    ) {
      this._touchBridgeActivity()
      this._bridge.resume()
      return
    }
    this._teardownBridge()
    this._bridgeIdleTimeoutMs = this._resolveBridgeIdleTimeoutMs(session.expiresIdleSeconds)
    this._session = session
    this._startBridgeClient(session)
    this._touchBridgeActivity()
  },

  _touchBridgeActivity: function () {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer)
      this._idleTimer = null
    }
    if (this._unloaded || !this._bridge) return
    this._bridgeLastActivityAt = Date.now()
    var self = this
    this._idleTimer = setTimeout(function () {
      self._idleTimer = null
      if (!self._bridge) return
      if (self._isBridgeBusy()) {
        self._touchBridgeActivity()
        return
      }
      self._teardownBridge()
    }, this._bridgeIdleTimeoutMs)
  },

  _runWhenVisible: function (fn) {
    if (this._unloaded) return
    if (this._pageVisible) {
      fn()
      return
    }
    this._deferredActions.push(fn)
  },

  _flushDeferredActions: function () {
    if (this._deferredTimer) {
      clearTimeout(this._deferredTimer)
      this._deferredTimer = null
    }
    if (this._unloaded || this._deferredActions.length === 0) return
    var queue = this._deferredActions.slice()
    this._deferredActions = []
    for (var i = 0; i < queue.length; i += 1) {
      try {
        queue[i]()
      } catch (e) {
        // ignore deferred callback errors
      }
    }
  },

  _showLoading: function (title) {
    this._loadingVisible = true
    wx.showLoading({ title: title, mask: true, fail: function () {} })
  },

  _hideLoading: function () {
    if (!this._loadingVisible) return
    this._loadingVisible = false
    wx.hideLoading({ fail: function () {} })
  },

  _teardownBridge: function () {
    this._clearPendingBridgeUiEvents('BRIDGE_CLOSED')
    if (this._idleTimer) {
      clearTimeout(this._idleTimer)
      this._idleTimer = null
    }
    this._bridgeLastActivityAt = 0
    this._bridgeIdleTimeoutMs = BRIDGE_IDLE_TEARDOWN_MS
    if (this._bridge) {
      this._bridge.close()
      this._bridge = null
    }
    if (this._session) {
      var session = this._session
      this._session = null
      deleteBridgeSession(session)
    }
  },

  _applyNativeAppearance: function (animated, isInitialBoot) {
    var ap = this._appearance || {
      language: 'zh-cn',
      themeMode: 'system',
      effectiveDark: false,
      title: i18n.t('zh-cn', 'appTitle'),
    }
    var isDark = this._isCurrentDark()
    var bgColor = isDark ? '#000000' : '#ffffff'
    var frontColor = isDark ? '#ffffff' : '#000000'
    var lang = i18n.normalizeLocale(ap.language)
    var title = ap.title || i18n.t(lang, 'appTitle')

    if (!isInitialBoot || title !== DEFAULT_APP_TITLE) {
      wx.setNavigationBarTitle({ title: title, fail: function () {} })
    }
    if (typeof wx.setBackgroundColor === 'function') {
      wx.setBackgroundColor({
        backgroundColor: bgColor,
        backgroundColorTop: bgColor,
        backgroundColorBottom: bgColor,
        fail: function () {},
      })
    }
    if (!isInitialBoot || ap.themeMode !== 'system') {
      var colorOpts = {
        frontColor: frontColor,
        backgroundColor: bgColor,
        fail: function () {},
      }
      if (animated) {
        colorOpts.animation = {
          duration: 320,
          timingFunc: 'easeInOut',
        }
      }
      wx.setNavigationBarColor(colorOpts)
    }
  },

  _startBridgeClient: function (session) {
    var self = this
    var bridgeMod = getBridgeMod()
    var client = new bridgeMod.BridgeClient({
      roomId: session.roomId,
      sessionKey: session.sessionKey,
      wsUrl: session.wsUrl,
      hostToken: session.hostToken,
      onAppearanceSync: function (msg) {
        self._touchBridgeActivity()
        self._applyAppearanceFromBridge(msg, 'ws')
      },
      onFileProgress: function (info) {
        self._touchBridgeActivity()
        if (self._bridgeUi && typeof self._bridgeUi.onFileProgress === 'function') {
          self._bridgeUi.onFileProgress(info)
          return
        }
        self._enqueuePendingBridgeUiEvent({ kind: 'progress', info: info })
      },
      onFileReceived: function (meta, filePath) {
        self._touchBridgeActivity()
        if (self._bridgeUi && typeof self._bridgeUi.handleIncomingFile === 'function') {
          return self._bridgeUi.handleIncomingFile(meta, filePath)
        }
        return new Promise(function (resolve) {
          self._enqueuePendingBridgeUiEvent({
            kind: 'file',
            meta: meta,
            filePath: filePath,
            resolve: resolve,
          })
        })
      },
      onPickImageRequest: function (req) {
        self._touchBridgeActivity()
        if (self._bridgeUi && typeof self._bridgeUi.handlePickImage === 'function') {
          self._bridgeUi.handlePickImage(req)
          return
        }
        if (self._bridgeAbortedAt && Date.now() - self._bridgeAbortedAt < 3000) {
          self._bridgeAbortedAt = 0
          client.sendOrQueueJson({
            v: 2,
            type: 'req_pick_image_cancel',
            reqId: (req && req.reqId) || '',
          })
          return
        }
        self._enqueuePendingBridgeUiEvent({ kind: 'pick', req: req })
      },
      onScanQrRequest: function (req) {
        self._touchBridgeActivity()
        if (self._bridgeUi && typeof self._bridgeUi.handleScanQr === 'function') {
          self._bridgeUi.handleScanQr(req)
          return
        }
        if (self._bridgeAbortedAt && Date.now() - self._bridgeAbortedAt < 3000) {
          self._bridgeAbortedAt = 0
          client.sendOrQueueJson({
            v: 2,
            type: 'scan_qr_cancel',
            reqId: (req && req.reqId) || '',
          })
          return
        }
        self._enqueuePendingBridgeUiEvent({ kind: 'scan', req: req })
      },
      onIntegrityError: function (reason, meta) {
        if (self._bridgeUi && typeof self._bridgeUi.handleIntegrityError === 'function') {
          self._bridgeUi.handleIntegrityError(reason, meta)
          return
        }
        self._enqueuePendingBridgeUiEvent({ kind: 'integrity', reason: reason, meta: meta })
      },
      onSessionTerminated: function () {
        if (self._bridge !== client) return
        if (self._idleTimer) {
          clearTimeout(self._idleTimer)
          self._idleTimer = null
        }
        self._bridge = null
        self._session = null
        self._bridgeLastActivityAt = 0
        self._bridgeIdleTimeoutMs = BRIDGE_IDLE_TEARDOWN_MS
        self._clearPendingBridgeUiEvents('SESSION_TERMINATED')
      },
    })
    this._bridge = client
    client.connect()
  },

  _handleIncomingFile: function (meta, filePath) {
    var self = this
    var lang = (this._appearance && this._appearance.language) || 'zh-cn'
    if (meta.kind === 'image') {
      return new Promise(function (resolve) {
        self._runWhenVisible(function () {
          self._saveImageWithFallback(filePath, lang).then(resolve)
        })
      })
    }
    var ext = getFileExtension(meta.filename)
    var supportedTypes = {
      doc: true,
      docx: true,
      xls: true,
      xlsx: true,
      ppt: true,
      pptx: true,
      pdf: true,
    }
    return new Promise(function (resolve) {
      self._runWhenVisible(function () {
        var opts = {
          filePath: filePath,
          showMenu: true,
          success: function () {
            resolve({ ok: true, action: 'opened' })
          },
          fail: function (err) {
            getBridgeMod().unlinkFileSafe(filePath)
            wx.showToast({ title: i18n.t(lang, 'exportFailed'), icon: 'none', fail: function () {} })
            resolve({
              ok: false,
              reason: (err && err.errMsg) || 'OPEN_DOCUMENT_FAILED',
            })
          },
        }
        if (supportedTypes[ext]) {
          opts.fileType = ext
        }
        wx.openDocument(opts)
      })
    })
  },

  _saveImageWithFallback: function (filePath, lang) {
    var self = this
    return new Promise(function (resolve) {
      wx.saveImageToPhotosAlbum({
        filePath: filePath,
        success: function () {
          getBridgeMod().unlinkFileSafe(filePath)
          resolve({ ok: true, action: 'saved' })
        },
        fail: function (err) {
          var msg = String((err && err.errMsg) || '').toLowerCase()
          if (msg.indexOf('auth deny') >= 0 || msg.indexOf('authorize') >= 0 || msg.indexOf('auth denied') >= 0) {
            self._nativeModalBusy += 1
            var modalDone = function () {
              self._nativeModalBusy = Math.max(0, self._nativeModalBusy - 1)
            }
            wx.showModal({
              title: i18n.t(lang, 'albumPermTitle'),
              content: i18n.t(lang, 'albumPermContent'),
              confirmText: i18n.t(lang, 'openSettings'),
              cancelText: i18n.t(lang, 'cancel'),
              success: function (modalRes) {
                if (modalRes.confirm) {
                  wx.openSetting({
                    success: function (setRes) {
                      if (setRes.authSetting && setRes.authSetting['scope.writePhotosAlbum']) {
                        wx.saveImageToPhotosAlbum({
                          filePath: filePath,
                          success: function () {
                            modalDone()
                            getBridgeMod().unlinkFileSafe(filePath)
                            resolve({ ok: true, action: 'saved' })
                          },
                          fail: function () {
                            modalDone()
                            self._previewImageFallback(filePath, resolve)
                          },
                        })
                        return
                      }
                      modalDone()
                      self._previewImageFallback(filePath, resolve)
                    },
                    fail: function () {
                      modalDone()
                      self._previewImageFallback(filePath, resolve)
                    },
                  })
                } else {
                  modalDone()
                  self._previewImageFallback(filePath, resolve)
                }
              },
              fail: function () {
                modalDone()
                self._previewImageFallback(filePath, resolve)
              },
            })
            return
          }
          self._previewImageFallback(filePath, resolve)
        },
      })
    })
  },

  _previewImageFallback: function (filePath, resolve) {
    wx.previewImage({
      urls: [filePath],
      current: filePath,
      success: function () {
        resolve({ ok: true, action: 'previewed' })
      },
      fail: function (err) {
        getBridgeMod().unlinkFileSafe(filePath)
        resolve({
          ok: false,
          reason: (err && err.errMsg) || 'PREVIEW_FAILED',
        })
      },
    })
  },

  _handlePickImageRequest: function (req) {
    var self = this
    var reqId = req && typeof req.reqId === 'string' ? req.reqId : ''
    if (!reqId || !this._bridge || this._unloaded) return
    var maxBytes =
      typeof req.maxBytes === 'number' && req.maxBytes > 0
        ? req.maxBytes
        : config.MAX_UPLOAD_BYTES
    var lang = (this._appearance && this._appearance.language) || 'zh-cn'

    this._runWhenVisible(function () {
      if (!self._bridge || self._unloaded) return
      self._nativeModalBusy += 1
      var finishPicker = function () {
        self._nativeModalBusy = Math.max(0, self._nativeModalBusy - 1)
      }
      wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sourceType: ['album', 'camera'],
        sizeType: ['compressed', 'original'],
        success: function (res) {
          finishPicker()
          if (!self._bridge || self._unloaded) return
          var files = (res && res.tempFiles) || []
          var picked = files[0]
          if (!picked || !picked.tempFilePath) {
            self._bridge.sendOrQueueJson({
              v: 2,
              type: 'req_pick_image_cancel',
              reqId: reqId,
            })
            return
          }
          var size = picked.size || 0
          if (size > maxBytes) {
            wx.showToast({ title: i18n.t(lang, 'uploadTooLarge'), icon: 'none', fail: function () {} })
            self._bridge.sendOrQueueJson({
              v: 2,
              type: 'req_pick_image_error',
              reqId: reqId,
              message: 'FILE_TOO_LARGE',
            })
            return
          }
          var pathParts = picked.tempFilePath.split('/')
          var rawName = pathParts[pathParts.length - 1] || 'wallpaper.jpg'
          self._touchBridgeActivity()
          self._showLoading(i18n.t(lang, 'uploading'))
          self._bridge.queueUpload({
            reqId: reqId,
            filePath: picked.tempFilePath,
            filename: rawName,
            mime: guessImageMime(rawName),
            size: size,
            maxBytes: maxBytes,
            onComplete: function (ok) {
              self._hideLoading()
              self._touchBridgeActivity()
              if (!ok && !self._unloaded) {
                wx.showToast({ title: i18n.t(lang, 'uploadFailed'), icon: 'none', fail: function () {} })
              }
            },
          })
        },
        fail: function (err) {
          finishPicker()
          if (!self._bridge || self._unloaded) return
          var msg = String((err && err.errMsg) || '').toLowerCase()
          if (msg.indexOf('cancel') >= 0) {
            self._bridge.sendOrQueueJson({
              v: 2,
              type: 'req_pick_image_cancel',
              reqId: reqId,
            })
            return
          }
          self._bridge.sendOrQueueJson({
            v: 2,
            type: 'req_pick_image_error',
            reqId: reqId,
            message: (err && err.errMsg) || 'CHOOSE_MEDIA_FAILED',
          })
        },
      })
    })
  },

  _handleScanQrRequest: function (req) {
    var self = this
    var reqId = req && typeof req.reqId === 'string' ? req.reqId : ''
    if (!reqId || !this._bridge || this._unloaded) return
    var lang = (this._appearance && this._appearance.language) || 'zh-cn'

    this._runWhenVisible(function () {
      if (!self._bridge || self._unloaded) return
      self._nativeModalBusy += 1
      var finishScan = function () {
        self._nativeModalBusy = Math.max(0, self._nativeModalBusy - 1)
      }
      wx.scanCode({
        onlyFromCamera: false,
        scanType: ['qrCode'],
        success: function (res) {
          finishScan()
          if (!self._bridge || self._unloaded) return
          self._touchBridgeActivity()
          var result = res && typeof res.result === 'string' ? res.result : ''
          if (!result) {
            wx.showToast({ title: i18n.t(lang, 'scanFailed'), icon: 'none', fail: function () {} })
            self._bridge.sendOrQueueJson({
              v: 2,
              type: 'scan_qr_error',
              reqId: reqId,
              message: 'EMPTY_QR',
            })
            return
          }
          self._bridge.sendScanQrResult(reqId, result)
        },
        fail: function (err) {
          finishScan()
          if (!self._bridge || self._unloaded) return
          self._touchBridgeActivity()
          var msg = String((err && err.errMsg) || '').toLowerCase()
          if (msg.indexOf('cancel') >= 0) {
            self._bridge.sendOrQueueJson({
              v: 2,
              type: 'scan_qr_cancel',
              reqId: reqId,
            })
            return
          }
          wx.showToast({ title: i18n.t(lang, 'scanFailed'), icon: 'none', fail: function () {} })
          self._bridge.sendOrQueueJson({
            v: 2,
            type: 'scan_qr_error',
            reqId: reqId,
            message: (err && err.errMsg) || 'SCAN_FAILED',
          })
        },
      })
    })
  },
})
