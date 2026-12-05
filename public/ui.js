// Shared behaviour for every surface: appearance toggle, "/" focuses search,
// and the top progress bar used by the soft page transitions.
(function () {
  var el = document.documentElement;

  var toggle = document.querySelector('.js-theme-toggle');
  if (toggle) {
    toggle.addEventListener('click', function () {
      var next = el.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      el.setAttribute('data-theme', next);
      try {
        localStorage.setItem('noline-theme', next);
      } catch (e) {}
      window.dispatchEvent(new CustomEvent('site:theme', { detail: { theme: next } }));
    });
  }

  var search = document.querySelector('.topbar-search input');
  if (search) {
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) || '';
      if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        search.focus();
      }
    });
  }

  var bar = document.getElementById('noline-progress');
  var reduce = false;
  try {
    reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (e) {}
  if (bar && !reduce) {
    // Reveal content that arrived hidden while the previous page was leaving.
    el.classList.remove('is-loading');
    var arriving = false;
    try {
      arriving = sessionStorage.getItem('noline-nav') === '1';
      sessionStorage.removeItem('noline-nav');
    } catch (e) {}
    if (arriving) {
      bar.style.transform = 'scaleX(0.7)';
      bar.classList.add('is-active');
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          bar.style.transform = 'scaleX(1)';
          setTimeout(function () {
            bar.classList.remove('is-active');
            setTimeout(function () {
              bar.style.transform = 'scaleX(0)';
            }, 300);
          }, 200);
        });
      });
    }
    document.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a') : null;
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
      var href = a.getAttribute('href') || '';
      if (href === '' || href.charAt(0) !== '/' || href.indexOf('//') === 0) return;
      if (a.hasAttribute('data-no-progress')) return;
      bar.style.transform = 'scaleX(0.28)';
      bar.classList.add('is-active');
      try {
        sessionStorage.setItem('noline-nav', '1');
      } catch (err) {}
      el.classList.add('is-leaving');
    });
  }
})();
