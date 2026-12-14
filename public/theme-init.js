;(function () {
  var isFramed
  try {
    isFramed = window.self !== window.top
  } catch (frameErr) {
    isFramed = true
  }
  if (isFramed) {
    document.documentElement.dataset.framed = 'true'
    var revealFrameBlocker = function () {
      try {
        var blocker = typeof document.getElementById === 'function' ? document.getElementById('frame-blocker') : null
        if (blocker && typeof blocker.removeAttribute === 'function') {
          blocker.removeAttribute('hidden')
        }
        var app = typeof document.getElementById === 'function' ? document.getElementById('app') : null
        if (app && typeof app.setAttribute === 'function') {
          app.setAttribute('hidden', '')
          app.setAttribute('inert', '')
          if ('inert' in app) app.inert = true
        }
      } catch (domBlockErr) {}
    }
    revealFrameBlocker()
    if (document.readyState === 'loading' && typeof document.addEventListener === 'function') {
      document.addEventListener('DOMContentLoaded', revealFrameBlocker, { once: true })
    }
    try {
      window.top.location = window.location.href
    } catch (navigationError) {}
    return
  }

  var pref = 'system'
  try {
    var explicit = localStorage.getItem('learnloop:theme')
    if (explicit === 'dark' || explicit === 'light' || explicit === 'system') {
      pref = explicit
    } else {
      var legacyRaw = localStorage.getItem('learnloop:settings-v1')
      if (legacyRaw) {
        try {
          var saved = JSON.parse(legacyRaw)
          if (saved && (saved.theme === 'dark' || saved.theme === 'light' || saved.theme === 'system')) {
            pref = saved.theme
          }
          localStorage.setItem('learnloop:theme', pref)
        } catch (parseErr) {}
        // Leave legacy key cleanup to storageSettings.ts so non-theme preferences can migrate on app boot.
      }
    }
  } catch (storageErr) {}
  var resolved = pref
  if (pref === 'system') {
    try {
      resolved =
        typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
    } catch (mqErr) {
      resolved = 'light'
    }
  }
  try {
    document.documentElement.dataset.theme = resolved
    var color = resolved === 'dark' ? '#070a10' : '#eef4fc'
    var metas = document.querySelectorAll('meta[name="theme-color"]')
    for (var i = 0; i < metas.length; i++) {
      metas[i].setAttribute('content', color)
    }
    var appleStatus = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
    if (appleStatus) {
      appleStatus.setAttribute('content', resolved === 'dark' ? 'black-translucent' : 'default')
    }
  } catch (domErr) {}
})()
