;(function () {
  try {
    var theme = 'light'
    var explicit = localStorage.getItem('learnloop:theme')
    if (explicit === 'dark' || explicit === 'light') {
      theme = explicit
    } else {
      var legacyRaw = localStorage.getItem('learnloop:settings-v1')
      if (legacyRaw) {
        var saved = JSON.parse(legacyRaw)
        if (saved && saved.theme === 'dark') theme = 'dark'
        localStorage.setItem('learnloop:theme', theme)
        localStorage.removeItem('learnloop:settings-v1')
      }
    }
    document.documentElement.dataset.theme = theme
    var meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0F141F' : '#F6F7FB')
  } catch (e) {}
})()
