;(function () {
  var theme = 'light'
  try {
    var explicit = localStorage.getItem('learnloop:theme')
    if (explicit === 'dark' || explicit === 'light') {
      theme = explicit
    } else {
      var legacyRaw = localStorage.getItem('learnloop:settings-v1')
      if (legacyRaw) {
        try {
          var saved = JSON.parse(legacyRaw)
          if (saved && saved.theme === 'dark') theme = 'dark'
          localStorage.setItem('learnloop:theme', theme)
        } catch (parseErr) {}
        try {
          localStorage.removeItem('learnloop:settings-v1')
        } catch (rmErr) {}
      }
    }
  } catch (storageErr) {}
  try {
    document.documentElement.dataset.theme = theme
    var meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#17140f' : '#f4efe4')
  } catch (domErr) {}
})()
