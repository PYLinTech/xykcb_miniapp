var config = require('../../config.js')
var i18n = require('../../utils/i18n.js')
var bridgeClient = require('../../utils/bridgeClient.js')
var visuals = require('../../utils/bridgeVisuals.js')

var MIN_DISPLAY_MS = 800
var SUCCESS_HOLD_MS = 450
var CONNECT_TIMEOUT_MS = 12000
var EXTERNAL_VIEW_FALLBACK_MS = 1500
var DEFAULT_BRAND_HEX = '#34c759'

var DOC_TYPES = {
  doc: true,
  docx: true,
  xls: true,
  xlsx: true,
  ppt: true,
  pptx: true,
  pdf: true,
}

function decodeParam(raw) {
  if (typeof raw !== 'string') return ''
  var normalized = raw.indexOf('+') >= 0 ? raw.replace(/\+/g, ' ') : raw
  if (normalized.indexOf('%') < 0) return normalized
  try {
    return decodeURIComponent(normalized)
  } catch (e) {
    return normalized
  }
}

function sanitizeBrandHex(raw) {
  var val = String(raw || '').trim()
  if (/^#[0-9a-fA-F]{6}$/.test(val)) return val
  return DEFAULT_BRAND_HEX
}

function isDevelopMiniProgram() {
  try {
    if (typeof wx !== 'undefined' && typeof wx.getAccountInfoSync === 'function') {
      var info = wx.getAccountInfoSync()
      return Boolean(info && info.miniProgram && info.miniProgram.envVersion === 'develop')
    }
  } catch (e) {
    // ignore
  }
  return false
}

function isValidWsUrl(raw) {
  if (typeof raw !== 'string') return false
  if (raw.indexOf('@') >= 0 || raw.indexOf('#') >= 0) return false
  if (/^wss:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?(\/[^\s?#]*)?(\?[^\s#]*)?$/i.test(raw)) return true
  if (
    isDevelopMiniProgram() &&
    /^ws:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?(\/[^\s?#]*)?(\?[^\s#]*)?$/i.test(raw)
  ) {
    return true
  }
  return false
}

function getSystemDarkFallback() {
  try {
    if (typeof wx.getAppBaseInfo === 'function') {
      var info = wx.getAppBaseInfo()
      if (info && info.theme === 'dark') return true
    } else if (typeof wx.getSystemInfoSync === 'function') {
      var sys = wx.getSystemInfoSync()
      if (sys && sys.theme === 'dark') return true
    }
  } catch (e) {
    // ignore
  }
  return false
}

function findIndexPage() {
  if (typeof getCurrentPages !== 'function') return null
  var pages = getCurrentPages()
  if (!pages || pages.length < 2) return null
  for (var i = pages.length - 2; i >= 0; i -= 1) {
    var p = pages[i]
    if (
      p &&
      (p.route === 'pages/index/index' ||
        typeof p._attachBridgeSession === 'function' ||
        typeof p._applyAppearanceFromBridge === 'function')
    ) {
      return p
    }
  }
  return null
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

function buildInitialState(mode, act, lang) {
  if (mode === 'ap') {
    return {
      iconKind: 'logo',
      statusText: i18n.t(lang, act === 'lang' ? 'switchingLang' : 'switchingTheme'),
    }
  }
  if (act === 'scan_qr') {
    return { iconKind: 'scan', statusText: i18n.t(lang, 'preparingScan') }
  }
  if (act === 'pick_image') {
    return { iconKind: 'image', statusText: i18n.t(lang, 'preparingPick') }
  }
  if (act === 'save_image') {
    return { iconKind: 'image', statusText: i18n.t(lang, 'receivingImage') }
  }
  if (act === 'save_doc') {
    return { iconKind: 'doc', statusText: i18n.t(lang, 'receivingDoc') }
  }
  return { iconKind: 'logo', statusText: i18n.t(lang, 'exporting') }
}

Page({
  data: {
    isDark: false,
    isRtl: false,
    brandHex: DEFAULT_BRAND_HEX,
    brandOn: '#ffffff',
    viewState: 'working',
    iconKind: 'logo',
    tileIconUri: '',
    inlineBadgeUri: '',
    statusText: '',
    openSettingsLabel: '',
    previewSaveLabel: '',
  },

  onLoad: function (options) {
    var opts = options || {}
    var indexPage = findIndexPage()
    var baseAp =
      indexPage && typeof indexPage._getAppearanceState === 'function'
        ? indexPage._getAppearanceState()
        : {}

    var lang = i18n.normalizeLocale(decodeParam(opts.lang || '') || baseAp.language || 'zh-cn')
    var isDark =
      opts.dk === '1'
        ? true
        : opts.dk === '0'
          ? false
          : typeof baseAp.effectiveDark === 'boolean'
            ? baseAp.effectiveDark
            : getSystemDarkFallback()
    var brandHex = sanitizeBrandHex(decodeParam(opts.bg || '') || baseAp.brandHex)
    var canInheritTitle =
      Boolean(baseAp.title) && (!opts.lang || i18n.normalizeLocale(baseAp.language) === lang)
    var appTitle =
      decodeParam(opts.title || '') || (canInheritTitle ? baseAp.title : '') || i18n.t(lang, 'appTitle')

    var bgColor = isDark ? '#000000' : '#ffffff'
    var frontColor = isDark ? '#ffffff' : '#000000'
    wx.setNavigationBarTitle({ title: appTitle, fail: function () {} })
    wx.setNavigationBarColor({
      frontColor: frontColor,
      backgroundColor: bgColor,
      fail: function () {},
    })
    if (typeof wx.setBackgroundColor === 'function') {
      wx.setBackgroundColor({
        backgroundColor: bgColor,
        backgroundColorTop: bgColor,
        backgroundColorBottom: bgColor,
        fail: function () {},
      })
    }

    var mode = decodeParam(opts.mode || '')
    var act = decodeParam(opts.act || '')
    var colors = visuals.getBrandColors(brandHex, isDark)
    this._mode = mode
    this._act = act
    this._lang = lang
    this._isDark = isDark
    this._iconInk = colors.iconInk
    this._indexPage = indexPage
    this._enteredAt = Date.now()
    this._ready = false
    this._unloaded = false
    this._navigatingBack = false
    this._actionStarted = false
    this._completed = false
    this._userCancelled = false
    this._pendingHandlers = []
    this._closeAfterExternalView = false
    this._externalViewHidden = false
    this._externalBusy = false
    this._pendingExternalResolve = null
    this._pendingExternalResult = null
    this._permResolver = null
    this._navTimer = null
    this._connectTimer = null
    this._externalTimer = null

    var initial = buildInitialState(mode, act, lang)
    this.setData({
      isDark: isDark,
      isRtl: lang === 'ar',
      brandHex: colors.brandHex,
      brandOn: colors.brandOn,
      viewState: 'working',
      iconKind: initial.iconKind,
      tileIconUri: visuals.buildTileIconUri(initial.iconKind, colors.iconInk),
      inlineBadgeUri: '',
      statusText: initial.statusText,
      openSettingsLabel: i18n.t(lang, 'openSettings'),
      previewSaveLabel: i18n.t(lang, 'previewSave'),
    })

    if (indexPage && (opts.lang || opts.tm || opts.dk || opts.title || opts.bg || opts.ts)) {
      if (typeof indexPage._applyAppearanceFromBridge === 'function') {
        var apMsg = { animated: opts.anim === '1' }
        var apTs = Number(decodeParam(opts.ts || '')) || 0
        if (opts.lang) apMsg.language = lang
        if (opts.tm) apMsg.themeMode = decodeParam(opts.tm)
        if (opts.dk === '0' || opts.dk === '1') apMsg.effectiveDark = opts.dk === '1'
        if (opts.bg) apMsg.brandHex = colors.brandHex
        if (opts.title) apMsg.title = appTitle
        if (apTs > 0) apMsg.ts = apTs
        indexPage._applyAppearanceFromBridge(apMsg, 'bridge')
      }
    }

    if ((mode === 'relay' || mode === 'act') && indexPage) {
      if (typeof indexPage._registerBridgeUi === 'function') {
        indexPage._registerBridgeUi(this)
      }
      if (mode === 'relay' && typeof indexPage._attachBridgeSession === 'function') {
        var roomId = decodeParam(opts.r || '').trim()
        var hostToken = decodeParam(opts.t || '').trim()
        var wsUrl = decodeParam(opts.ws || '').trim()
        var sessionKey = decodeParam(opts.k || '').trim()
        var closeToken = decodeParam(opts.c || '').trim()
        var expiresIdleSeconds = Number(decodeParam(opts.idle || '')) || 0
        if (
          /^[a-zA-Z0-9_-]{4,128}$/.test(roomId) &&
          hostToken.length >= 16 &&
          hostToken.length <= 256 &&
          sessionKey.length >= 32 &&
          sessionKey.length <= 256 &&
          isValidWsUrl(wsUrl)
        ) {
          indexPage._attachBridgeSession({
            roomId: roomId,
            hostToken: hostToken,
            wsUrl: wsUrl,
            sessionKey: sessionKey,
            closeToken: closeToken,
            expiresIdleSeconds: expiresIdleSeconds,
          })
        }
      }
      this._startConnectWatchdog()
    }
  },

  onReady: function () {
    this._ready = true
    var pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
    if (!pages || pages.length < 2) {
      if (typeof wx.reLaunch === 'function') {
        wx.reLaunch({ url: '/pages/index/index', fail: function () {} })
      }
      return
    }

    if (this._mode === 'ap') {
      this._completed = true
      this._finishAndBack({ immediate: false })
      return
    }

    var queue = this._pendingHandlers.slice()
    this._pendingHandlers = []
    for (var i = 0; i < queue.length; i += 1) {
      try {
        queue[i]()
      } catch (e) {
        // ignore handler error
      }
    }
  },

  onShow: function () {
    if (this._closeAfterExternalView && this._externalViewHidden && !this._navigatingBack) {
      this._clearExternalTimer()
      this._closeAfterExternalView = false
      this._finishAndBack({ immediate: false, holdMs: 220 })
    }
  },

  onHide: function () {
    if (this._closeAfterExternalView) {
      this._externalViewHidden = true
      this._clearExternalTimer()
    }
  },

  onUnload: function () {
    this._unloaded = true
    this._clearTimers()
    this._resolveExternalView()
    if (this._permResolver) {
      var resolvePerm = this._permResolver
      this._permResolver = null
      resolvePerm({ ok: false, reason: 'USER_CANCELLED' })
    }
    var idxPage = this._indexPage || findIndexPage()
    if (idxPage && typeof idxPage._unregisterBridgeUi === 'function') {
      var cancelled =
        this._userCancelled || (!this._completed && (this._mode === 'relay' || this._mode === 'act'))
      idxPage._unregisterBridgeUi(this, cancelled)
    }
  },

  _setBridgeState: function (opts) {
    if (this._unloaded || !opts) return
    var next = {}
    var viewState = opts.viewState || this.data.viewState
    var iconKind = opts.iconKind || this.data.iconKind
    next.viewState = viewState
    if (iconKind !== this.data.iconKind) {
      next.iconKind = iconKind
      var tileInk =
        iconKind === 'error'
          ? this._isDark
            ? '#f87171'
            : '#dc2626'
          : this._iconInk
      next.tileIconUri = visuals.buildTileIconUri(iconKind, tileInk)
    }
    if (opts.statusText !== undefined) {
      next.statusText = opts.statusText
    }
    if (viewState === 'success') {
      next.inlineBadgeUri = visuals.buildInlineBadgeUri(
        'success',
        this._isDark ? '#4ade80' : '#16a34a'
      )
    } else if (viewState === 'error') {
      next.inlineBadgeUri = visuals.buildInlineBadgeUri(
        'error',
        this._isDark ? '#f87171' : '#dc2626'
      )
    } else {
      next.inlineBadgeUri = ''
    }
    this.setData(next)
  },

  showError: function (text) {
    this._clearConnectWatchdog()
    this._setBridgeState({
      viewState: 'error',
      iconKind: 'error',
      statusText: text || '',
    })
  },

  _clearTimers: function () {
    if (this._navTimer) {
      clearTimeout(this._navTimer)
      this._navTimer = null
    }
    if (this._connectTimer) {
      clearTimeout(this._connectTimer)
      this._connectTimer = null
    }
    this._clearExternalTimer()
  },

  _clearExternalTimer: function () {
    if (this._externalTimer) {
      clearTimeout(this._externalTimer)
      this._externalTimer = null
    }
  },

  _clearConnectWatchdog: function () {
    if (this._connectTimer) {
      clearTimeout(this._connectTimer)
      this._connectTimer = null
    }
  },

  _startConnectWatchdog: function () {
    this._clearConnectWatchdog()
    var self = this
    this._connectTimer = setTimeout(function () {
      self._connectTimer = null
      if (self._unloaded || self._actionStarted || self._completed || self._navigatingBack) return
      self.showError(i18n.t(self._lang, 'connectTimeout'))
    }, CONNECT_TIMEOUT_MS)
  },

  _runWhenReady: function (fn) {
    if (this._unloaded) return
    if (this._ready) {
      fn()
      return
    }
    this._pendingHandlers.push(fn)
  },

  _touchBridgeActivity: function () {
    var idx = this._indexPage
    if (idx && typeof idx._touchBridgeActivity === 'function') {
      idx._touchBridgeActivity()
    }
  },

  _setNativeModalBusy: function (delta) {
    var idx = this._indexPage
    if (idx && typeof idx._setNativeModalBusy === 'function') {
      idx._setNativeModalBusy(delta)
    }
  },

  _getBridgeClient: function () {
    var idx = this._indexPage
    if (idx && typeof idx._getBridgeClient === 'function') {
      return idx._getBridgeClient()
    }
    return null
  },

  _finishAndBack: function (opts) {
    if (this._unloaded || this._navigatingBack) return
    var options = opts || {}
    var immediate = Boolean(options.immediate)
    var minDelay = immediate ? 0 : Math.max(0, MIN_DISPLAY_MS - (Date.now() - this._enteredAt))
    var holdMs = immediate ? 0 : Math.max(0, options.holdMs || 0)
    var waitMs = Math.max(minDelay, holdMs)
    if (this._navTimer) {
      clearTimeout(this._navTimer)
      this._navTimer = null
    }
    var self = this
    this._navTimer = setTimeout(function () {
      self._navTimer = null
      self._navigateBackSafe()
    }, waitMs)
  },

  _navigateBackSafe: function () {
    if (this._unloaded || this._navigatingBack) return
    this._navigatingBack = true
    var self = this
    var fallbackReLaunch = function () {
      if (self._unloaded) return
      if (typeof wx.reLaunch === 'function') {
        wx.reLaunch({ url: '/pages/index/index', fail: function () {} })
      }
    }
    wx.navigateBack({
      delta: 1,
      fail: function () {
        if (self._unloaded) return
        setTimeout(function () {
          if (self._unloaded) return
          wx.navigateBack({
            delta: 1,
            fail: fallbackReLaunch,
          })
        }, 120)
      },
    })
  },

  onTapOpenSettings: function () {
    var handler = this._permOpenSettingsHandler
    if (typeof handler === 'function') {
      handler()
    }
  },

  onTapPreviewSave: function () {
    var handler = this._permPreviewHandler
    if (typeof handler === 'function') {
      handler()
    }
  },

  onFileProgress: function (info) {
    if (this._unloaded || !info) return
    this._clearConnectWatchdog()
    this._actionStarted = true
    var isImg = info.kind === 'image'
    var pct = typeof info.percent === 'number' ? info.percent : 0
    var base = i18n.t(this._lang, isImg ? 'receivingImage' : 'receivingDoc')
    this._setBridgeState({
      viewState: 'working',
      iconKind: isImg ? 'image' : 'doc',
      statusText: pct > 0 && pct < 100 ? base + ' ' + pct + '%' : base,
    })
  },

  handleIntegrityError: function () {
    if (this._unloaded) return
    this._actionStarted = true
    this.showError(i18n.t(this._lang, 'integrityFailed'))
  },

  handleScanQr: function (req) {
    var self = this
    var reqId = req && typeof req.reqId === 'string' ? req.reqId : ''
    if (!reqId || this._unloaded) return
    this._clearConnectWatchdog()
    this._actionStarted = true

    this._runWhenReady(function () {
      var bridge = self._getBridgeClient()
      if (!bridge || self._unloaded) return
      self._setNativeModalBusy(1)
      var finished = false
      var finishModal = function () {
        if (finished) return
        finished = true
        self._setNativeModalBusy(-1)
      }
      wx.scanCode({
        onlyFromCamera: false,
        scanType: ['qrCode'],
        success: function (res) {
          finishModal()
          var activeBridge = self._getBridgeClient()
          if (!activeBridge || self._unloaded) return
          self._touchBridgeActivity()
          var result = res && typeof res.result === 'string' ? res.result : ''
          if (!result) {
            activeBridge.sendOrQueueJson({
              v: 2,
              type: 'scan_qr_error',
              reqId: reqId,
              message: 'EMPTY_QR',
            })
            self.showError(i18n.t(self._lang, 'scanFailed'))
            return
          }
          activeBridge.sendScanQrResult(reqId, result)
          self._completed = true
          self._setBridgeState({
            viewState: 'success',
            iconKind: 'scan',
            statusText: i18n.t(self._lang, 'scanSuccess'),
          })
          self._finishAndBack({ immediate: false, holdMs: SUCCESS_HOLD_MS })
        },
        fail: function (err) {
          finishModal()
          var activeBridge = self._getBridgeClient()
          if (!activeBridge || self._unloaded) return
          self._touchBridgeActivity()
          var msg = String((err && err.errMsg) || '').toLowerCase()
          if (msg.indexOf('cancel') >= 0) {
            self._userCancelled = true
            activeBridge.sendOrQueueJson({
              v: 2,
              type: 'scan_qr_cancel',
              reqId: reqId,
            })
            self._finishAndBack({ immediate: true })
            return
          }
          activeBridge.sendOrQueueJson({
            v: 2,
            type: 'scan_qr_error',
            reqId: reqId,
            message: (err && err.errMsg) || 'SCAN_FAILED',
          })
          self.showError(i18n.t(self._lang, 'scanFailed'))
        },
      })
    })
  },

  handlePickImage: function (req) {
    var self = this
    var reqId = req && typeof req.reqId === 'string' ? req.reqId : ''
    if (!reqId || this._unloaded) return
    var maxBytes =
      typeof req.maxBytes === 'number' && req.maxBytes > 0 ? req.maxBytes : config.MAX_UPLOAD_BYTES
    this._clearConnectWatchdog()
    this._actionStarted = true

    this._runWhenReady(function () {
      var bridge = self._getBridgeClient()
      if (!bridge || self._unloaded) return
      self._setNativeModalBusy(1)
      var finished = false
      var finishModal = function () {
        if (finished) return
        finished = true
        self._setNativeModalBusy(-1)
      }
      wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sourceType: ['album', 'camera'],
        sizeType: ['compressed', 'original'],
        success: function (res) {
          finishModal()
          var activeBridge = self._getBridgeClient()
          if (!activeBridge || self._unloaded) return
          var files = (res && res.tempFiles) || []
          var picked = files[0]
          if (!picked || !picked.tempFilePath) {
            self._userCancelled = true
            activeBridge.sendOrQueueJson({
              v: 2,
              type: 'req_pick_image_cancel',
              reqId: reqId,
            })
            self._finishAndBack({ immediate: true })
            return
          }
          var size = picked.size || 0
          if (size > maxBytes) {
            activeBridge.sendOrQueueJson({
              v: 2,
              type: 'req_pick_image_error',
              reqId: reqId,
              message: 'FILE_TOO_LARGE',
            })
            self.showError(i18n.t(self._lang, 'uploadTooLarge'))
            return
          }
          var pathParts = picked.tempFilePath.split('/')
          var rawName = pathParts[pathParts.length - 1] || 'wallpaper.jpg'
          var uploadBase = i18n.t(self._lang, 'uploading')
          self._touchBridgeActivity()
          self._setBridgeState({
            viewState: 'working',
            iconKind: 'image',
            statusText: uploadBase,
          })
          activeBridge.queueUpload({
            reqId: reqId,
            filePath: picked.tempFilePath,
            filename: rawName,
            mime: guessImageMime(rawName),
            size: size,
            maxBytes: maxBytes,
            onProgress: function (pct) {
              if (!self._unloaded) {
                self.setData({
                  statusText: pct > 0 && pct < 100 ? uploadBase + ' ' + pct + '%' : uploadBase,
                })
              }
            },
            onComplete: function (ok) {
              self._touchBridgeActivity()
              if (self._unloaded) return
              if (ok) {
                self._completed = true
                self._setBridgeState({
                  viewState: 'success',
                  iconKind: 'image',
                  statusText: i18n.t(self._lang, 'uploadSuccess'),
                })
                self._finishAndBack({ immediate: false, holdMs: SUCCESS_HOLD_MS })
              } else {
                self.showError(i18n.t(self._lang, 'uploadFailed'))
              }
            },
          })
        },
        fail: function (err) {
          finishModal()
          var activeBridge = self._getBridgeClient()
          if (!activeBridge || self._unloaded) return
          self._touchBridgeActivity()
          var msg = String((err && err.errMsg) || '').toLowerCase()
          if (msg.indexOf('cancel') >= 0) {
            self._userCancelled = true
            activeBridge.sendOrQueueJson({
              v: 2,
              type: 'req_pick_image_cancel',
              reqId: reqId,
            })
            self._finishAndBack({ immediate: true })
            return
          }
          activeBridge.sendOrQueueJson({
            v: 2,
            type: 'req_pick_image_error',
            reqId: reqId,
            message: (err && err.errMsg) || 'CHOOSE_MEDIA_FAILED',
          })
          self.showError(i18n.t(self._lang, 'uploadFailed'))
        },
      })
    })
  },

  handleIncomingFile: function (meta, filePath) {
    var self = this
    this._clearConnectWatchdog()
    this._actionStarted = true

    if (meta && meta.kind === 'image') {
      return new Promise(function (resolve) {
        self._runWhenReady(function () {
          if (self._unloaded) {
            bridgeClient.unlinkFileSafe(filePath)
            resolve({ ok: false, reason: 'PAGE_UNLOADED' })
            return
          }
          self._setBridgeState({
            viewState: 'working',
            iconKind: 'image',
            statusText: i18n.t(self._lang, 'savingImage'),
          })
          wx.saveImageToPhotosAlbum({
            filePath: filePath,
            success: function () {
              bridgeClient.unlinkFileSafe(filePath)
              self._completed = true
              self._setBridgeState({
                viewState: 'success',
                iconKind: 'image',
                statusText: i18n.t(self._lang, 'imageSaved'),
              })
              self._finishAndBack({ immediate: false, holdMs: 550 })
              resolve({ ok: true, action: 'saved' })
            },
            fail: function (err) {
              var msg = String((err && err.errMsg) || '').toLowerCase()
              if (
                msg.indexOf('auth deny') >= 0 ||
                msg.indexOf('authorize') >= 0 ||
                msg.indexOf('auth denied') >= 0
              ) {
                self._promptAlbumPermission(filePath, resolve)
                return
              }
              self._previewImageAndClose(filePath, resolve)
            },
          })
        })
      })
    }

    var ext = getFileExtension(meta && meta.filename)
    return new Promise(function (resolve) {
      self._runWhenReady(function () {
        if (self._unloaded) {
          bridgeClient.unlinkFileSafe(filePath)
          resolve({ ok: false, reason: 'PAGE_UNLOADED' })
          return
        }
        self._setBridgeState({
          viewState: 'working',
          iconKind: 'doc',
          statusText: i18n.t(self._lang, 'openingDoc'),
        })
        var opts = {
          filePath: filePath,
          showMenu: true,
          success: function () {
            self._completed = true
            self._armExternalViewAutoClose(resolve, { ok: true, action: 'opened' })
          },
          fail: function (err) {
            bridgeClient.unlinkFileSafe(filePath)
            self.showError(i18n.t(self._lang, 'exportFailed'))
            resolve({
              ok: false,
              reason: (err && err.errMsg) || 'OPEN_DOCUMENT_FAILED',
            })
          },
        }
        if (DOC_TYPES[ext]) {
          opts.fileType = ext
        }
        wx.openDocument(opts)
      })
    })
  },

  _resolveExternalView: function () {
    if (this._externalBusy) {
      this._externalBusy = false
      this._setNativeModalBusy(-1)
    }
    if (this._pendingExternalResolve) {
      var fn = this._pendingExternalResolve
      var res = this._pendingExternalResult
      this._pendingExternalResolve = null
      this._pendingExternalResult = null
      fn(res)
    }
  },

  _armExternalViewAutoClose: function (resolve, result) {
    this._closeAfterExternalView = true
    this._externalViewHidden = false
    if (typeof resolve === 'function') {
      this._pendingExternalResolve = resolve
      this._pendingExternalResult = result || { ok: true }
      if (!this._externalBusy) {
        this._externalBusy = true
        this._setNativeModalBusy(1)
      }
    }
    this._clearExternalTimer()
    var self = this
    this._externalTimer = setTimeout(function () {
      self._externalTimer = null
      if (!self._unloaded && self._closeAfterExternalView && !self._navigatingBack) {
        self._closeAfterExternalView = false
        self._finishAndBack({ immediate: false, holdMs: 220 })
      }
    }, EXTERNAL_VIEW_FALLBACK_MS)
  },

  _promptAlbumPermission: function (filePath, resolve) {
    var self = this
    this._setNativeModalBusy(1)
    var settled = false
    var settle = function (result) {
      if (settled) return
      settled = true
      self._permResolver = null
      self._permOpenSettingsHandler = null
      self._permPreviewHandler = null
      self._setNativeModalBusy(-1)
      if (!result || !result.ok) {
        bridgeClient.unlinkFileSafe(filePath)
      }
      resolve(result)
    }

    this._permResolver = settle
    this._permOpenSettingsHandler = function () {
      if (settled) return
      wx.openSetting({
        success: function (setRes) {
          if (settled) return
          if (setRes.authSetting && setRes.authSetting['scope.writePhotosAlbum']) {
            wx.saveImageToPhotosAlbum({
              filePath: filePath,
              success: function () {
                bridgeClient.unlinkFileSafe(filePath)
                self._completed = true
                self._setBridgeState({
                  viewState: 'success',
                  iconKind: 'image',
                  statusText: i18n.t(self._lang, 'imageSaved'),
                })
                self._finishAndBack({ immediate: false, holdMs: 550 })
                settle({ ok: true, action: 'saved' })
              },
              fail: function () {
                self._previewImageAndClose(filePath, settle)
              },
            })
            return
          }
          self._previewImageAndClose(filePath, settle)
        },
        fail: function () {
          self._previewImageAndClose(filePath, settle)
        },
      })
    }

    this._permPreviewHandler = function () {
      if (settled) return
      self._previewImageAndClose(filePath, settle)
    }

    if (this._unloaded) {
      settle({ ok: false, reason: 'PAGE_UNLOADED' })
      return
    }

    this._setBridgeState({
      viewState: 'permission',
      iconKind: 'permission',
      statusText: i18n.t(this._lang, 'albumPermTitle'),
    })
  },

  _previewImageAndClose: function (filePath, resolve) {
    var self = this
    wx.previewImage({
      urls: [filePath],
      current: filePath,
      success: function () {
        self._permResolver = null
        self._completed = true
        self._armExternalViewAutoClose(resolve, { ok: true, action: 'previewed' })
      },
      fail: function (err) {
        bridgeClient.unlinkFileSafe(filePath)
        self.showError(i18n.t(self._lang, 'exportFailed'))
        resolve({
          ok: false,
          reason: (err && err.errMsg) || 'PREVIEW_FAILED',
        })
      },
    })
  },
})
