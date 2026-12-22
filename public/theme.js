(function () {
  var theme;
  try {
    theme = localStorage.getItem('polytool.theme');
  } catch (e) {
    /* storage may be blocked */
  }
  if (theme !== 'dark' && theme !== 'light') theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
})();
