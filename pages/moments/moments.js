var i18n = require('../../utils/i18n.js')
var visuals = require('../../utils/bridgeVisuals.js')

var APPEARANCE_STORAGE_KEY = 'xykcb_miniapp_appearance_v1'
var DEFAULT_BRAND_HEX = '#34c759'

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

function readCachedAppearance(systemInfo) {
  var defaultDark = systemInfo.theme === 'dark'
  var defaultLang = i18n.normalizeLocale(systemInfo.language)
  try {
    var raw = wx.getStorageSync(APPEARANCE_STORAGE_KEY)
    if (raw && typeof raw === 'object') {
      return {
        language: i18n.normalizeLocale(raw.language || defaultLang),
        effectiveDark:
          typeof raw.effectiveDark === 'boolean' ? raw.effectiveDark : defaultDark,
        brandHex: raw.brandHex || DEFAULT_BRAND_HEX,
        title: raw.title || i18n.t(raw.language || defaultLang, 'appTitle'),
      }
    }
  } catch (e) {
    // ignore storage errors
  }
  return {
    language: defaultLang,
    effectiveDark: defaultDark,
    brandHex: DEFAULT_BRAND_HEX,
    title: i18n.t(defaultLang, 'appTitle'),
  }
}

function findIndexPage() {
  if (typeof getCurrentPages !== 'function') return null
  var pages = getCurrentPages()
  if (!pages || pages.length < 2) return null
  for (var i = pages.length - 2; i >= 0; i -= 1) {
    var p = pages[i]
    if (
      p &&
      (p.route === 'pages/index/index' || typeof p._getAppearanceState === 'function')
    ) {
      return p
    }
  }
  return null
}

function getCurrentScene() {
  try {
    if (typeof wx.getEnterOptionsSync === 'function') {
      var enter = wx.getEnterOptionsSync()
      if (enter && typeof enter.scene === 'number') return enter.scene
    }
  } catch (e) {
    // fallback
  }
  try {
    if (typeof wx.getLaunchOptionsSync === 'function') {
      var launch = wx.getLaunchOptionsSync()
      if (launch && typeof launch.scene === 'number') return launch.scene
    }
  } catch (e) {
    // ignore
  }
  return 0
}

Page({
  data: {
    isDark: false,
    isRtl: false,
    brandHex: DEFAULT_BRAND_HEX,
    tileIconUri: '',
    appTitle: '',
    hintText: '',
  },

  onLoad: function (options) {
    var opts = options || {}
    var scene = getCurrentScene()
    var isSinglePage = scene === 1154
    var pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
    var hasParent = Array.isArray(pages) && pages.length >= 2

    if (!isSinglePage && (!hasParent || scene === 1155)) {
      if (typeof wx.reLaunch === 'function') {
        wx.reLaunch({ url: '/pages/index/index', fail: function () {} })
      }
      return
    }

    var indexPage = findIndexPage()
    var sysInfo = getSystemBaseInfo()
    var baseAp =
      indexPage && typeof indexPage._getAppearanceState === 'function'
        ? indexPage._getAppearanceState()
        : readCachedAppearance(sysInfo)

    var lang = i18n.normalizeLocale(decodeParam(opts.lang || '') || baseAp.language || 'zh-cn')
    var isDark =
      opts.dk === '1'
        ? true
        : opts.dk === '0'
          ? false
          : typeof baseAp.effectiveDark === 'boolean'
            ? baseAp.effectiveDark
            : sysInfo.theme === 'dark'
    var brandHex = sanitizeBrandHex(decodeParam(opts.bg || '') || baseAp.brandHex)
    var canInheritTitle =
      Boolean(baseAp.title) && (!opts.lang || i18n.normalizeLocale(baseAp.language) === lang)
    var appTitle =
      decodeParam(opts.title || '') || (canInheritTitle ? baseAp.title : '') || i18n.t(lang, 'appTitle')

    this._lang = lang
    this._isDark = isDark
    this._brandHex = brandHex
    this._appTitle = appTitle
    this._isSinglePage = isSinglePage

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

    if (!isSinglePage && typeof wx.showShareMenu === 'function') {
      wx.showShareMenu({
        withShareTicket: true,
        menus: ['shareAppMessage', 'shareTimeline'],
        fail: function () {},
      })
    }

    var colors = visuals.getBrandColors(brandHex, isDark)
    this.setData({
      isDark: isDark,
      isRtl: lang === 'ar',
      brandHex: colors.brandHex,
      tileIconUri: visuals.buildTileIconUri('logo', colors.iconInk),
      appTitle: appTitle,
      hintText: i18n.t(lang, isSinglePage ? 'momentsSinglePageHint' : 'momentsShareHint'),
    })
  },

  onShareAppMessage: function () {
    return {
      title: this._appTitle || i18n.t(this._lang || 'zh-cn', 'shareTitle'),
      path: '/pages/index/index',
    }
  },

  onShareTimeline: function () {
    var lang = this._lang || 'zh-cn'
    var dk = this._isDark ? '1' : '0'
    var bg = this._brandHex || DEFAULT_BRAND_HEX
    return {
      title: this._appTitle || i18n.t(lang, 'shareTitle'),
      query:
        'lang=' +
        encodeURIComponent(lang) +
        '&dk=' +
        dk +
        '&bg=' +
        encodeURIComponent(bg),
    }
  },
})
